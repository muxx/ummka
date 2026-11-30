import assert from "node:assert/strict";
import { accountPostAcknowledgements } from "../../../src/mattermost/account-post-acknowledgements.ts";
import {
  Configuration,
  PostsApi,
  ResponseError,
  SystemApi,
} from "../../../vendor/mattermost/index.js";

export async function checkPostAcknowledgementRefusals(
  base: string,
  member: { userId: string; token: string },
  target: { postId: string; channelId: string },
  version: string,
) {
  const requests: (string | undefined)[] = [];
  const config = new Configuration({
    basePath: base,
    accessToken: member.token,
  });
  const license = await (
    await new SystemApi(config).getClientLicenseRaw({ format: "old" })
  ).raw.json();
  assert.equal(license.IsLicensed, "false");
  const posts = new PostsApi(
    new Configuration({
      basePath: base,
      accessToken: member.token,
      fetchApi(input, init) {
        assert.equal(
          String(input),
          `${base}/api/v4/users/me/posts/${target.postId}/ack`,
        );
        assert.equal(
          new Headers(init?.headers).get("Authorization"),
          `Bearer ${member.token}`,
        );
        assert.equal(init?.body, undefined);
        requests.push(init?.method);
        return fetch(input, init);
      },
    }),
  );
  const account = accountPostAcknowledgements(
    posts,
    member.userId,
    (request, signal = new AbortController().signal) => request(signal),
  );
  for (const [verb, send] of [
    ["POST", () => account.addOwnPostAcknowledgement(target)],
    ["DELETE", () => account.removeOwnPostAcknowledgement(target.postId)],
  ] as const) {
    const result = await send().catch((error: unknown) => error);
    assert.ok(result instanceof ResponseError);
    assert.equal(result.response.status, 501);
    const body = await result.response.json();
    assert.equal(body.status_code, 501);
    assert.equal(
      body.id,
      verb === "POST" ? "<untranslated>" : "license_error.feature_unavailable",
    );
    console.log(
      `Mattermost ${version} own acknowledgement ${verb}: HTTP 501 ${body.id}`,
    );
  }
  assert.deepEqual(requests, ["POST", "DELETE"]);
}
