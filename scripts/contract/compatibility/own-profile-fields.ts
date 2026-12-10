import assert from "node:assert/strict";
import {
  patchAccountDisplayLanguage,
  readAccountDisplayLanguage,
} from "../../../src/mattermost/account-display-language.ts";
import { prepareOwnProfileEditability } from "../../../src/mattermost/own-profile-editability.ts";
import { patchOwnProfileFields } from "../../../src/mattermost/own-profile-fields.ts";
import { loadWorkspaceConfiguration } from "../../../src/mattermost/workspace-server.ts";
import {
  type Configuration,
  ResponseError,
  type User,
  UsersApi,
} from "../../../vendor/mattermost/index.js";

const providerConflict =
  "api.user.patch_user.login_provider_attribute_set.app_error";
const fields = ({
  firstName,
  lastName,
  nickname,
  position,
}: Pick<User, "firstName" | "lastName" | "nickname" | "position">) => ({
  firstName: firstName ?? "",
  lastName: lastName ?? "",
  nickname: nickname ?? "",
  position: position ?? "",
});

async function checkOwnership(
  config: Configuration,
  original: User,
  version: string,
  externalNames: boolean,
) {
  assert.ok(original.id);
  assert.ok(
    typeof original.updateAt === "number" &&
      Number.isSafeInteger(original.updateAt) &&
      original.updateAt > 0,
  );
  const policy = (await loadWorkspaceConfiguration(config)).ownProfilePolicy;
  assert.equal(policy?.mailLock, "none");
  const project = await prepareOwnProfileEditability(
    config,
    original.id,
    () => policy,
  );
  const name = externalNames ? "provider" : "editable";
  assert.deepEqual(project(policy), {
    id: original.id,
    username: original.username,
    updateAt: original.updateAt,
    authService: externalNames ? "gitlab" : "",
    values: fields(original),
    editability: {
      firstName: name,
      lastName: name,
      nickname: "editable",
      position: "editable",
    },
  });
  console.log(
    `Mattermost ${version} verified the signed four-field profile rules for ${externalNames ? "GitLab" : "a password account"}.`,
  );
}

export async function checkOwnProfileFields(
  config: Configuration,
  id: string,
  version: string,
) {
  const user = new UsersApi(config);
  const read = () => user.getUser({ userId: "me" });
  const { server } = await loadWorkspaceConfiguration(config);
  assert.deepEqual(server.availableDisplayLanguages, ["en"]);
  assert.equal(server.defaultDisplayLanguage, "en");
  const original = await read();
  assert.equal(original.id, id);
  await checkOwnership(config, original, version, false);
  const { signal } = new AbortController();
  const originalLocale = original.locale;
  assert.ok(originalLocale === "en" || originalLocale === "ru");
  try {
    for (const locale of ["ru", "en"] as const) {
      assert.equal(
        (await patchAccountDisplayLanguage(config, id, locale, signal)).locale,
        locale,
      );
      assert.equal(
        (await readAccountDisplayLanguage(config, id, signal)).locale,
        locale,
      );
      assert.deepEqual(fields(await read()), fields(original));
    }
    // The test server can clear the locale outside Ummka’s restricted write surface.
    const token = await config.accessToken?.();
    assert.ok(token);
    const cleared = await fetch(`${config.basePath}/api/v4/users/me/patch`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ locale: "" }),
      signal,
    });
    assert.equal(cleared.status, 200);
    await cleared.body?.cancel();
    assert.equal(
      (await readAccountDisplayLanguage(config, id, signal)).locale,
      "",
    );
    assert.deepEqual(fields(await read()), fields(original));
  } finally {
    await patchAccountDisplayLanguage(config, id, originalLocale, signal);
  }
  console.log(
    `Mattermost ${version} verified signed language changes and readback after clearing the account locale.`,
  );
  const before = fields(original);
  let expected = before;
  try {
    for (const patch of [
      { nickname: "Связь", position: "Инженер" },
      { firstName: "Алёна" },
      { lastName: "Северова" },
      { nickname: "" },
    ]) {
      const confirmed = await patchOwnProfileFields(config, id, patch);
      expected = { ...expected, ...patch };
      assert.equal(confirmed.id, id);
      assert.deepEqual(confirmed.values, expected);
      const current = await read();
      assert.equal(current.id, id);
      assert.ok(
        typeof confirmed.updateAt === "number" && confirmed.updateAt > 0,
      );
      assert.equal(current.updateAt, confirmed.updateAt);
      assert.deepEqual(fields(current), expected);
      assert.equal(current.username, original.username);
      assert.equal(current.email, original.email);
      assert.equal(current.authService, original.authService);
    }
  } finally {
    await patchOwnProfileFields(config, id, before);
  }
  console.log(
    `Mattermost ${version} verified the generated signed self patch, four independent fields, explicit empty string and exact account readback.`,
  );
}

export async function checkProviderOwnProfileFields(
  config: Configuration,
  original: User,
  version: string,
) {
  assert.ok(original.id);
  await checkOwnership(config, original, version, true);
  const { id } = original;
  const actor = new UsersApi(config);
  const before = fields(original);
  const refused = await patchOwnProfileFields(config, id, {
    firstName: `${before.firstName} changed`,
    nickname: "Would change on a partial refusal",
  }).catch((error: unknown) => error);
  assert.ok(refused instanceof ResponseError);
  assert.equal(refused.response.status, 409);
  assert.equal((await refused.response.json()).id, providerConflict);
  assert.deepEqual(fields(await actor.getUser({ userId: "me" })), before);
  const patch = { nickname: "Утро", position: "Дежурный" };
  try {
    const changed = await patchOwnProfileFields(config, id, patch);
    assert.deepEqual(changed.values, { ...before, ...patch });
    assert.deepEqual(fields(await actor.getUser({ userId: "me" })), {
      ...before,
      ...patch,
    });
  } finally {
    await patchOwnProfileFields(config, id, {
      nickname: before.nickname,
      position: before.position,
    });
  }
  console.log(
    `Mattermost ${version} preserved the GitLab provider 409 identifier and still allowed nickname and position in a separate explicit patch.`,
  );
}
