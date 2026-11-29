import { expect, test, vi } from "vitest";
import { Configuration, ResponseError } from "../../vendor/mattermost/index.js";
import {
  readCustomEmoji,
  readCustomEmojiImage,
  readCustomEmojiPage,
  searchCustomEmoji,
} from "./account-custom-emoji.ts";

const name = "fixture+wave";
const image = {
  id: "e".repeat(26),
  creator_id: "u".repeat(26),
  name,
  create_at: 5,
  update_at: 10,
  delete_at: 0,
};
const missing = "app.emoji.get_by_name.no_result";
const disabled = "api.emoji.disabled.app_error";
function fixture(response: Response) {
  const fetchApi = vi.fn<typeof fetch>(async () => response);
  return {
    fetchApi,
    config: new Configuration({
      basePath: "https://chat.example/prefix",
      fetchApi,
    }),
  };
}

test.each([image.creator_id, "", "legacy"])(
  "reads the exact emoji and preserves its creator metadata",
  async (creator) => {
    const { config, fetchApi } = fixture(
      Response.json({ ...image, creator_id: creator }),
    );
    await expect(readCustomEmoji(config, name)).resolves.toEqual({
      kind: "found",
      emoji: {
        id: image.id,
        name,
        creatorId: creator,
        createAt: 5,
        updateAt: 10,
        deleteAt: 0,
      },
    });
    expect(fetchApi.mock.calls[0]?.[0]).toBe(
      "https://chat.example/prefix/api/v4/emoji/name/fixture%2Bwave",
    );
  },
);
test.each([
  [404, missing, "missing"],
  [501, disabled, "disabled"],
] as const)("recognizes the Mattermost %s result", async (status, id, kind) => {
  const { config } = fixture(
    Response.json({ status_code: status, id }, { status }),
  );
  await expect(readCustomEmoji(config, name)).resolves.toEqual({ kind });
});
test.each([
  [401, 401, missing],
  [500, 500, disabled],
  [404, 404, disabled],
  [501, 501, missing],
  [404, 404, "gateway.missing"],
  [404, 200, missing],
] as const)("keeps unmatched failures observable", async (status, code, id) => {
  const wire = { status_code: code, id };
  const { config } = fixture(Response.json(wire, { status }));
  const cause: unknown = await readCustomEmoji(config, name).catch((e) => e);
  expect(cause).toBeInstanceOf(ResponseError);
  if (!(cause instanceof ResponseError)) throw Error("Missing HTTP failure");
  expect(await cause.response.json()).toEqual(wire);
});
test("preserves a proxy's plain-text 404 response", async () => {
  const { config } = fixture(
    new Response("proxy unavailable", { status: 404 }),
  );
  const cause: unknown = await readCustomEmoji(config, name).catch((e) => e);
  if (!(cause instanceof ResponseError)) throw Error("Missing HTTP failure");
  expect(await cause.response.text()).toBe("proxy unavailable");
});
test.each([
  null,
  { ...image, name: "Fixture+Wave" },
  { ...image, id: "short" },
  { ...image, creator_id: null },
  { ...image, create_at: -1 },
  { ...image, update_at: 0 },
  { ...image, delete_at: 8 },
  { ...image, delete_at: undefined },
])("rejects a misdirected or invalid response", async (row) => {
  const { config } = fixture(Response.json(row));
  await expect(readCustomEmoji(config, name)).rejects.toThrow(TypeError);
});
test.each(["", "a".repeat(65), "wave/hand", "wave\n", "🙂"])(
  "rejects invalid names before sending a request",
  async (invalid) => {
    const { config, fetchApi } = fixture(Response.json(image));
    await expect(readCustomEmoji(config, invalid)).rejects.toThrow(TypeError);
    expect(fetchApi).not.toHaveBeenCalled();
  },
);
test("drops an aborted lookup, including when the network already completed", async () => {
  const controller = new AbortController();
  const fetchApi = vi.fn<typeof fetch>(async () => {
    controller.abort();
    return Response.json(image);
  });
  const config = new Configuration({
    basePath: "https://chat.example",
    fetchApi,
  });
  await expect(
    readCustomEmoji(config, name, controller.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
  await expect(
    readCustomEmoji(config, name, controller.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(fetchApi).toHaveBeenCalledTimes(1);
});

test("lists a signed, sorted page and preserves active emoji identity", async () => {
  const { config, fetchApi } = fixture(Response.json([image]));
  await expect(
    readCustomEmojiPage(config, { page: 2, perPage: 50 }),
  ).resolves.toMatchObject({
    kind: "ready",
    emoji: [{ id: image.id, name }],
  });
  expect(fetchApi.mock.calls[0]?.[0]).toBe(
    "https://chat.example/prefix/api/v4/emoji?page=2&per_page=50&sort=name",
  );
  expect(fetchApi.mock.calls[0]?.[1]?.method).toBe("GET");
});

test("searches by substring with a read-only POST and retains a successful empty result", async () => {
  const { config, fetchApi } = fixture(Response.json([]));
  await expect(searchCustomEmoji(config, "+wave")).resolves.toEqual({
    kind: "ready",
    emoji: [],
  });
  expect(fetchApi.mock.calls[0]?.[0]).toBe(
    "https://chat.example/prefix/api/v4/emoji/search",
  );
  expect(fetchApi.mock.calls[0]?.[1]).toMatchObject({
    method: "POST",
    body: JSON.stringify({ term: "+wave", prefix_only: false }),
  });
});

test.each([
  undefined,
  10,
  { ...image, delete_at: 5 },
  { ...image, name: "bad/route" },
  { ...image, id: "short" },
])(
  "rejects invalid or deleted results from catalog and search",
  async (invalid) => {
    const page = fixture(Response.json([invalid])).config;
    const matching = fixture(Response.json([invalid])).config;
    await expect(
      readCustomEmojiPage(page, { page: 0, perPage: 10 }),
    ).rejects.toThrow(TypeError);
    await expect(searchCustomEmoji(matching, "wave")).rejects.toThrow(
      TypeError,
    );
  },
);

test("recognizes disabled at each endpoint and keeps ordinary access refusals and mismatched errors", async () => {
  const unavailable = (status: number, id = disabled, bodyStatus = status) =>
    fixture(Response.json({ id, status_code: bodyStatus }, { status })).config;
  await expect(searchCustomEmoji(unavailable(403), "name")).resolves.toEqual({
    kind: "disabled",
  });
  await expect(
    readCustomEmojiPage(unavailable(501), { page: 0, perPage: 20 }),
  ).resolves.toEqual({ kind: "disabled" });
  await expect(
    readCustomEmojiImage(unavailable(501), image.id),
  ).resolves.toEqual({ kind: "disabled" });
  for (const config of [
    unavailable(403, "api.context.permissions.app_error"),
    unavailable(403, disabled, 501),
    unavailable(501),
  ]) {
    await expect(searchCustomEmoji(config, "name")).rejects.toBeInstanceOf(
      ResponseError,
    );
  }
  await expect(
    readCustomEmojiImage(unavailable(404, "app.emoji.get.no_result"), image.id),
  ).resolves.toEqual({ kind: "missing" });
  await expect(
    readCustomEmojiImage(
      unavailable(404, "api.emoji.get_image.read.app_error"),
      image.id,
    ),
  ).rejects.toBeInstanceOf(ResponseError);
});

test("loads the binary image from its signed route and rejects a non-image response", async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const { config, fetchApi } = fixture(
    new Response(png, { headers: { "Content-Type": "image/png" } }),
  );
  const result = await readCustomEmojiImage(config, image.id);
  expect(result.kind).toBe("found");
  if (result.kind === "found") {
    expect(result.image.type).toBe("image/png");
    expect(new Uint8Array(await result.image.arrayBuffer())).toEqual(png);
  }
  expect(fetchApi.mock.calls[0]?.[0]).toBe(
    `https://chat.example/prefix/api/v4/emoji/${image.id}/image`,
  );
  const proxy = fixture(
    new Response("<html>", { headers: { "Content-Type": "text/html" } }),
  );
  await expect(readCustomEmojiImage(proxy.config, image.id)).rejects.toThrow(
    TypeError,
  );
});

test("validates selectors before dispatch and ignores a response completed after abort", async () => {
  const { config, fetchApi } = fixture(Response.json([]));
  for (const page of [
    { page: -1, perPage: 2 },
    { page: 0, perPage: 201 },
    { page: 0, perPage: 0.2 },
  ])
    await expect(readCustomEmojiPage(config, page)).rejects.toThrow(TypeError);
  await expect(searchCustomEmoji(config, "")).rejects.toThrow(TypeError);
  await expect(readCustomEmojiImage(config, "bad/id")).rejects.toThrow(
    TypeError,
  );
  expect(fetchApi).not.toHaveBeenCalled();
  const controller = new AbortController();
  fetchApi.mockImplementationOnce(async () => {
    controller.abort("filter changed");
    return Response.json([image]);
  });
  await expect(
    searchCustomEmoji(config, "name", controller.signal),
  ).rejects.toBe("filter changed");
});
