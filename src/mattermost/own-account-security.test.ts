import { expect, test, vi } from "vitest";
import { Configuration, ResponseError } from "../../vendor/mattermost/index.js";
import { directoryProblem } from "./account-directory-error.ts";
import {
  ownAccountSecurity,
  readOwnAccountSecurity,
} from "./own-account-security.ts";

const owner = "a".repeat(26);
const email = { authService: "", roles: "system_user" };
const hidden = {
  signInTransfer: false,
  accessTokens: false,
  oauthApps: false,
  deactivation: false,
  deleteAccountLink: null,
};

test("an email account shows its password age and no optional rows by default", () => {
  expect(
    ownAccountSecurity(
      { ...email, lastPasswordUpdate: 1_700_000_000_000 },
      {},
      {},
    ),
  ).toEqual({
    signIn: "email",
    passwordChangedAt: 1_700_000_000_000,
    mfa: null,
    ...hidden,
  });
});

test("sign-in services map to known providers and keep unknown ones unnamed", () => {
  for (const service of [
    "gitlab",
    "google",
    "office365",
    "openid",
    "ldap",
    "saml",
    "magic_link",
  ])
    expect(
      ownAccountSecurity(
        { authService: service, lastPasswordUpdate: 5 },
        {},
        {},
      ),
    ).toMatchObject({ signIn: service, passwordChangedAt: null });
  expect(ownAccountSecurity({ authService: "cas" }, {}, {}).signIn).toBeNull();
  expect(ownAccountSecurity({}, {}, {}).signIn).toBeNull();
});

test("two-factor rows follow EnableMultifactorAuthentication for email and LDAP only", () => {
  const config = { EnableMultifactorAuthentication: "true" };
  expect(ownAccountSecurity(email, config, {}).mfa).toEqual({
    active: false,
    required: false,
  });
  expect(
    ownAccountSecurity({ authService: "ldap", mfaActive: true }, config, {})
      .mfa,
  ).toEqual({ active: true, required: false });
  for (const service of ["gitlab", "saml", "magic_link"])
    expect(ownAccountSecurity({ authService: service }, config, {}).mfa).toBe(
      null,
    );
  expect(ownAccountSecurity(email, {}, {}).mfa).toBeNull();
});

test("two-factor is required only with an MFA license and the enforcement flag", () => {
  const config = {
    EnableMultifactorAuthentication: "true",
    EnforceMultifactorAuthentication: "true",
  };
  expect(
    ownAccountSecurity(email, config, { IsLicensed: "true", MFA: "true" }).mfa,
  ).toEqual({ active: false, required: true });
  expect(
    ownAccountSecurity(email, config, { IsLicensed: "true", MFA: "false" }).mfa
      ?.required,
  ).toBe(false);
  expect(ownAccountSecurity(email, config, {}).mfa?.required).toBe(false);
});

test("switching the sign-in method needs the transfer flag and another method", () => {
  const transfer = {
    ExperimentalEnableAuthenticationTransfer: "true",
    EnableSignUpWithGitLab: "true",
  };
  expect(ownAccountSecurity(email, transfer, {}).signInTransfer).toBe(true);
  expect(
    ownAccountSecurity(
      email,
      { ExperimentalEnableAuthenticationTransfer: "true" },
      {},
    ).signInTransfer,
  ).toBe(false);
  // An SSO account can only switch back to email when email sign-up and sign-in are on.
  const gitlab = { authService: "gitlab" };
  expect(ownAccountSecurity(gitlab, transfer, {}).signInTransfer).toBe(false);
  const emailAllowed = {
    ...transfer,
    EnableSignUpWithEmail: "true",
    EnableSignInWithUsername: "true",
  };
  expect(ownAccountSecurity(gitlab, emailAllowed, {}).signInTransfer).toBe(
    true,
  );
  expect(
    ownAccountSecurity({ authService: "magic_link" }, emailAllowed, {})
      .signInTransfer,
  ).toBe(false);
});

test("access tokens need the server flag and the token or admin role", () => {
  const config = { EnableUserAccessTokens: "true" };
  expect(ownAccountSecurity(email, config, {}).accessTokens).toBe(false);
  for (const roles of [
    "system_user system_user_access_token",
    "system_admin system_user",
  ])
    expect(
      ownAccountSecurity({ ...email, roles }, config, {}).accessTokens,
    ).toBe(true);
  expect(
    ownAccountSecurity(
      { ...email, roles: "system_user_access_tokens" },
      config,
      {},
    ).accessTokens,
  ).toBe(false);
  expect(
    ownAccountSecurity({ ...email, roles: "system_user_access_token" }, {}, {})
      .accessTokens,
  ).toBe(false);
});

test("OAuth apps, deactivation and the delete link follow the client settings", () => {
  const config = {
    EnableOAuthServiceProvider: "true",
    EnableUserDeactivation: "true",
    DeleteAccountLink: " https://help.example.test/delete?me=1 ",
  };
  expect(ownAccountSecurity(email, config, {})).toMatchObject({
    oauthApps: true,
    deactivation: true,
    deleteAccountLink: "https://help.example.test/delete?me=1",
  });
  expect(
    ownAccountSecurity({ authService: "gitlab" }, config, {}).deactivation,
  ).toBe(false);
  for (const link of [
    "",
    "javascript:alert(1)",
    "mailto:admin@example.test",
    "https://user:secret@help.example.test/",
    "not a link",
    5,
  ])
    expect(
      ownAccountSecurity(email, { DeleteAccountLink: link }, {})
        .deleteAccountLink,
    ).toBeNull();
});

function reader(
  respond: (path: string) => Response = (path) =>
    path.includes("/users/me")
      ? Response.json({
          id: owner,
          auth_service: "",
          mfa_active: true,
          last_password_update: 1_700_000_000_000,
          roles: "system_user",
        })
      : path.includes("/config/client")
        ? Response.json({ EnableMultifactorAuthentication: "true" })
        : Response.json({ IsLicensed: "false" }),
) {
  const fetchApi = vi.fn<typeof fetch>(async (input) => respond(String(input)));
  return {
    fetchApi,
    config: new Configuration({ basePath: "https://chat.test/mm", fetchApi }),
  };
}

test("reads the signed-in account with the client settings and license", async () => {
  const { config, fetchApi } = reader();
  await expect(readOwnAccountSecurity(config, owner)).resolves.toEqual({
    signIn: "email",
    passwordChangedAt: 1_700_000_000_000,
    mfa: { active: true, required: false },
    ...hidden,
  });
  expect(fetchApi.mock.calls.map(([url]) => String(url)).sort()).toEqual([
    "https://chat.test/mm/api/v4/config/client?format=old",
    "https://chat.test/mm/api/v4/license/client?format=old",
    "https://chat.test/mm/api/v4/users/me",
  ]);
  for (const [, init] of fetchApi.mock.calls)
    expect(init?.method ?? "GET").toBe("GET");
});

test("rejects another identity, an invalid account and server refusals", async () => {
  await expect(
    readOwnAccountSecurity(
      reader((path) =>
        path.includes("/users/me")
          ? Response.json({ id: "b".repeat(26), auth_service: "" })
          : Response.json({}),
      ).config,
      owner,
    ),
  ).rejects.toThrow("Unexpected Mattermost own profile identity.");
  await expect(readOwnAccountSecurity(reader().config, "me")).rejects.toThrow(
    TypeError,
  );
  await expect(
    readOwnAccountSecurity(
      reader(() => Response.json({}, { status: 401 })).config,
      owner,
    ),
  ).rejects.toBeInstanceOf(ResponseError);
});

test("an aborted read stops before and after the requests", async () => {
  const controller = new AbortController();
  controller.abort();
  const { config, fetchApi } = reader();
  await expect(
    readOwnAccountSecurity(config, owner, controller.signal),
  ).rejects.toThrow();
  expect(fetchApi).not.toHaveBeenCalled();
});

test("security releases all failed responses when parallel account reads are refused", async () => {
  const cancelled = vi.fn();
  const { config, fetchApi } = reader(
    () =>
      new Response(new ReadableStream({ cancel: cancelled }), { status: 503 }),
  );
  const error = await readOwnAccountSecurity(config, owner).catch(
    (error) => error,
  );
  expect(error).toBeInstanceOf(ResponseError);
  directoryProblem(error);
  expect(fetchApi).toHaveBeenCalledTimes(3);
  await vi.waitFor(() => expect(cancelled).toHaveBeenCalledTimes(3));
});
