import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { receivedIntegrationCards } from "../../../src/mattermost/integration-cards.ts";
import {
  Configuration,
  PostsApi,
  ResponseError,
  SystemApi,
} from "../../../vendor/mattermost/index.js";

const firstUrl = "http://images.example.test:8099/sample.png";
const secondUrl = "http://images.example.test:8099/card-second.png";

export async function checkIntegrationImageProxy(
  base: string,
  adminHeaders: Record<string, string>,
  reader: { token: string; roles: string },
  channelId: string,
  version: string,
) {
  assert.equal(reader.roles, "system_user");
  const redirect = { redirect: "manual" } as const;
  const config = new Configuration({
    basePath: base,
    accessToken: reader.token,
  });
  const system = new SystemApi(config);
  const anonymous = new SystemApi(new Configuration({ basePath: base }));
  await assert.rejects(
    () => system.getImageByUrlRaw({ url: firstUrl }, redirect),
    (error: unknown) =>
      error instanceof ResponseError && error.response.status === 400,
  );

  const enabled = await fetch(`${base}/api/v4/config/patch`, {
    method: "PUT",
    headers: { ...adminHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({ ImageProxySettings: { Enable: true } }),
  });
  assert.equal(enabled.status, 200);
  await assert.rejects(
    () => anonymous.getImageByUrlRaw({ url: firstUrl }, redirect),
    (error: unknown) =>
      error instanceof ResponseError && error.response.status === 401,
  );
  const local = "/static/card-image.png";
  await assert.rejects(
    () => system.getImageByUrlRaw({ url: local }, redirect),
    (error: unknown) => {
      assert.ok(error instanceof ResponseError);
      assert.equal(error.response.status, 302);
      assert.equal(error.response.headers.get("location"), base + local);
      return true;
    },
  );

  // Two ordered attachments have independent image URLs and empty field arrays.
  const posts = new PostsApi(config);
  const post = await posts.createPost({
    createPostRequest: {
      channelId,
      message: "",
      props: {
        attachments: [
          { title: "Release details", fields: [] },
          { title: "First preview", fields: [], image_url: firstUrl },
          { title: "Second preview", fields: [], image_url: secondUrl },
        ],
      },
    },
  });
  assert.ok(post.id);
  const read = await posts.getPost({ postId: post.id });
  const cards = receivedIntegrationCards(read, "complete");
  assert.deepEqual(
    cards.map(({ title, image, fields }) => [title, image?.url, fields]),
    [
      ["Release details", undefined, []],
      ["First preview", firstUrl, []],
      ["Second preview", secondUrl, []],
    ],
  );
  const images = cards.flatMap(({ image }) => (image ? [image] : []));
  const checksums = await Promise.all(
    images.map(async ({ url }) => {
      const response = await system.getImageByUrlRaw({ url }, redirect);
      assert.equal(response.raw.status, 200);
      assert.equal(response.raw.headers.get("content-type"), "image/png");
      const body = await response.value();
      return createHash("sha256")
        .update(Buffer.from(await body.arrayBuffer()))
        .digest("hex");
    }),
  );
  assert.deepEqual(checksums, [
    "b808a522634fd94d5f67a0dd06a64a1ca7a28a3e1956ba996014a314e0f1f2ff",
    "f4a97f3555ddf07d67f36d3d1508bc330519022dc9887d61cf503ed3100cb700",
  ]);
  console.log(
    `Mattermost ${version} verified GetImageByUrl as a normal user: two ordered image/png bodies match their fixture bytes, disabled (400), anonymous (401), and local redirect (302 without following).`,
  );
}
