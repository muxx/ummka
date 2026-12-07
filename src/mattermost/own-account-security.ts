import {
  type Configuration,
  SystemApi,
  UsersApi,
} from "../../vendor/mattermost/index.js";
import { readClientObject } from "./installation-profile.ts";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";
import { readDirectory } from "./navigation-data.ts";

/** Mattermost `User.auth_service` values. An empty string is email sign-in. */
export type SignInMethod =
  | "email"
  | "gitlab"
  | "google"
  | "office365"
  | "openid"
  | "ldap"
  | "saml"
  | "magic_link";

export type OwnAccountSecurity = Readonly<{
  /** Null when the server reports a sign-in service this client does not know. */
  signIn: SignInMethod | null;
  /** Last password change for email sign-in, in Unix milliseconds. */
  passwordChangedAt: number | null;
  /** Null when two-factor authentication is unavailable for this account. */
  mfa: Readonly<{ active: boolean; required: boolean }> | null;
  signInTransfer: boolean;
  accessTokens: boolean;
  oauthApps: boolean;
  deactivation: boolean;
  /** The administrator's page for deleting an account, Mattermost 12.1.0+. */
  deleteAccountLink: string | null;
}>;

type ClientFields = Record<string, unknown>;

const methods = new Map<string, SignInMethod>([
  ["", "email"],
  ["gitlab", "gitlab"],
  ["google", "google"],
  ["office365", "office365"],
  ["openid", "openid"],
  ["ldap", "ldap"],
  ["saml", "saml"],
  ["magic_link", "magic_link"],
]);

function flag(fields: ClientFields, key: string) {
  return fields[key] === "true";
}

function hasRole(roles: unknown, role: string) {
  return typeof roles === "string" && roles.split(" ").includes(role);
}

function externalLink(value: unknown) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    return (url.protocol === "https:" || url.protocol === "http:") &&
      url.hostname &&
      !url.username &&
      !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}

/**
 * Project the visibility rules of the WebApp security tab onto one account.
 * Sources: mattermost v12.1.0 and v10.10.1
 * webapp/channels/src/components/user_settings/security/index.ts,
 * security/mfa_section/index.ts and user_settings/advanced (deactivation).
 */
export function ownAccountSecurity(
  user: {
    authService?: unknown;
    lastPasswordUpdate?: unknown;
    mfaActive?: unknown;
    roles?: unknown;
  },
  config: ClientFields,
  license: ClientFields,
): OwnAccountSecurity {
  const service =
    typeof user.authService === "string" ? user.authService : undefined;
  const signIn = service === undefined ? null : (methods.get(service) ?? null);
  const email = signIn === "email";
  const mfaRequired =
    flag(license, "IsLicensed") &&
    flag(license, "MFA") &&
    flag(config, "EnforceMultifactorAuthentication");
  const otherMethods = [
    "EnableSignUpWithGitLab",
    "EnableSignUpWithGoogle",
    "EnableSignUpWithOffice365",
    "EnableSignUpWithOpenId",
    "EnableLdap",
    "EnableSaml",
  ].some((key) => flag(config, key));
  const emailAllowed =
    flag(config, "EnableSignUpWithEmail") &&
    (flag(config, "EnableSignInWithEmail") ||
      flag(config, "EnableSignInWithUsername"));
  return {
    signIn,
    passwordChangedAt:
      email && isMattermostTime(user.lastPasswordUpdate, 1)
        ? user.lastPasswordUpdate
        : null,
    mfa:
      flag(config, "EnableMultifactorAuthentication") &&
      (email || signIn === "ldap")
        ? { active: user.mfaActive === true, required: mfaRequired }
        : null,
    // A magic link account has no other method to switch to.
    signInTransfer:
      flag(config, "ExperimentalEnableAuthenticationTransfer") &&
      otherMethods &&
      service !== undefined &&
      (email || (emailAllowed && signIn !== "magic_link")),
    accessTokens:
      flag(config, "EnableUserAccessTokens") &&
      (hasRole(user.roles, "system_user_access_token") ||
        hasRole(user.roles, "system_admin")),
    oauthApps: flag(config, "EnableOAuthServiceProvider"),
    deactivation: email && flag(config, "EnableUserDeactivation"),
    deleteAccountLink: externalLink(config.DeleteAccountLink),
  };
}

/** Read the signed-in account and the client settings that gate its security rows. */
export async function readOwnAccountSecurity(
  config: Configuration,
  userId: string,
  signal?: AbortSignal,
): Promise<OwnAccountSecurity> {
  signal?.throwIfAborted();
  if (!isMattermostId(userId)) throw TypeError("Invalid Mattermost account.");
  const system = new SystemApi(config);
  const format = { format: "old" };
  const [own, settings, license] = await readDirectory(signal, (request) =>
    Promise.all([
      request((options) =>
        new UsersApi(config).getUser({ userId: "me" }, options),
      ),
      request((options) =>
        readClientObject(system.getClientConfigRaw(format, options)),
      ),
      request((options) =>
        readClientObject(system.getClientLicenseRaw(format, options)),
      ),
    ]),
  );
  signal?.throwIfAborted();
  if (own?.id !== userId)
    throw TypeError("Unexpected Mattermost own profile identity.");
  return ownAccountSecurity(own, settings, license);
}
