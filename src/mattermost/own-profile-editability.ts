import {
  type Configuration,
  type PatchUserRequest,
  UsersApi,
} from "../../vendor/mattermost/index.js";
import {
  type ChannelPermission,
  loadSystemPermission,
} from "./channel-permissions.ts";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";
import { observedOwnProfileFields } from "./own-profile-fields.ts";

type Field = keyof PatchUserRequest;
type Decision =
  | "editable"
  | "provider"
  | "administrator"
  | "unconfirmed"
  | "indeterminate";

type Fields<T> = Record<Field, T>;
type Lock = "none" | "name_and_username" | "all";
type ProviderMapping = boolean | "indeterminate" | null;
export type OwnProfilePolicy = {
  mailLock: Lock | null;
  ldap: Fields<ProviderMapping>;
  saml: Fields<ProviderMapping>;
};

function fieldValues<T>(project: (field: Field) => T): Fields<T> {
  return {
    firstName: project("firstName"),
    lastName: project("lastName"),
    nickname: project("nickname"),
    position: project("position"),
  };
}

function clientFlag(value: unknown) {
  if (value === "true") return true;
  if (value === "false") return false;
  return null;
}

export function ownProfilePolicy(
  config: Record<string, unknown>,
  license: Record<string, unknown>,
): OwnProfilePolicy {
  const keys: Fields<string> = {
    firstName: "FirstNameAttributeSet",
    lastName: "LastNameAttributeSet",
    nickname: "NicknameAttributeSet",
    position: "PositionAttributeSet",
  };
  function mappings(service: "Ldap" | "Saml", feature: "LDAP" | "SAML") {
    return fieldValues<ProviderMapping>((field) => {
      const reported = clientFlag(config[service + keys[field]]);
      if (reported !== false) return reported;
      // A disabled entitlement masks configured attributes. The server's
      // write path selects the registered implementation independently.
      return license[feature] === "true" ? false : "indeterminate";
    });
  }
  const lock = config.LockProfileFieldsForEmailUsers;
  const legacy =
    !Object.hasOwn(config, "LockProfileFieldsForEmailUsers") &&
    typeof config.Version === "string" &&
    /^10\.10\.[0-9]+(?:[-+][a-zA-Z0-9.-]+)?$/u.test(config.Version) &&
    Object.values(keys).every(
      (key) =>
        clientFlag(config[`Ldap${key}`]) !== null &&
        clientFlag(config[`Saml${key}`]) !== null,
    );
  return {
    mailLock:
      lock === "none" || lock === "name_and_username" || lock === "all"
        ? lock
        : legacy
          ? "none"
          : null,
    ldap: mappings("Ldap", "LDAP"),
    saml: mappings("Saml", "SAML"),
  };
}

const oauth = new Set(["gitlab", "google", "office365", "openid"]);

function isNameField(field: Field) {
  return field === "firstName" || field === "lastName";
}

function mapped(mapping: ProviderMapping): Decision {
  if (mapping === null) return "unconfirmed";
  if (mapping === "indeterminate") return mapping;
  return mapping ? "provider" : "editable";
}

function fieldDecision(
  field: Field,
  values: Fields<string | null>,
  auth: string | null,
  policy: OwnProfilePolicy | undefined,
  exemption: ChannelPermission,
): Decision {
  if (auth !== null && oauth.has(auth))
    return isNameField(field) ? "provider" : "editable";
  if (auth === "ldap") return mapped(policy?.ldap[field] ?? null);
  if (auth === "saml") {
    const ldap = policy?.ldap[field] ?? null;
    const saml = policy?.saml[field] ?? null;
    // Both server versions can use LDAP for a SAML user. The sync switch
    // is absent from the client settings, so disagreement is inconclusive.
    if (ldap === null || saml === null) return "unconfirmed";
    return ldap === saml ? mapped(saml) : "indeterminate";
  }
  if (auth !== "") return "unconfirmed";
  const lock = policy?.mailLock;
  if (!lock) return "unconfirmed";
  if (lock === "none" || exemption === "allowed") return "editable";
  if (isNameField(field) && values[field] === "") return "editable";
  if (lock === "name_and_username" && !isNameField(field)) return "editable";
  return exemption === "unknown" ||
    (isNameField(field) && values[field] === null)
    ? "unconfirmed"
    : "administrator";
}

function text(value: unknown) {
  return typeof value === "string" ? value : null;
}

export async function prepareOwnProfileEditability(
  config: Configuration,
  userId: string,
  policy: () => OwnProfilePolicy | undefined,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (!isMattermostId(userId)) throw TypeError("Invalid Mattermost account.");
  try {
    const response = await new UsersApi(config).getUserRaw(
      { userId: "me" },
      { signal },
    );
    if (response.raw.status !== 200) {
      void response.raw.body?.cancel().catch(() => {});
      throw TypeError("Incomplete Mattermost own profile response.");
    }
    const own = await response.value();
    signal?.throwIfAborted();
    if (own?.id !== userId)
      throw TypeError("Unexpected Mattermost own profile identity.");
    const values = observedOwnProfileFields(own);
    const auth = text(own.authService);
    const username = text(own.username);
    const lock = policy()?.mailLock;
    const exemption =
      auth === "" &&
      typeof own.roles === "string" &&
      (lock === "all" ||
        (lock === "name_and_username" &&
          (values.firstName !== "" || values.lastName !== "")))
        ? await loadSystemPermission(
            config,
            own.roles,
            "edit_other_users",
            signal,
          )
        : "unknown";
    return (current: OwnProfilePolicy | undefined) => ({
      id: userId,
      username: username?.trim() ? username : null,
      ...(isMattermostTime(own.updateAt, 1) && { updateAt: own.updateAt }),
      authService: auth,
      values,
      editability: fieldValues((field) =>
        fieldDecision(field, values, auth, current, exemption),
      ),
    });
  } finally {
    signal?.throwIfAborted();
  }
}
