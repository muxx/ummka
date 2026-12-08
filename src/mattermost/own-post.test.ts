import { expect, test, vi } from "vitest";
import {
  Configuration,
  PostsApi,
  ResponseError,
} from "../../vendor/mattermost/index.js";
import {
  deletePublishedPost,
  editPublishedPostMessage,
  type PublishedPostEdit,
} from "./published-post-mutation.ts";

const accountId = "u".repeat(26);
const target = {
  id: "p".repeat(26),
  channelId: "c".repeat(26),
  userId: accountId,
  rootId: "r".repeat(26),
};
const source = "  Сохрани **Markdown**\nещё строка  ";
const firstFile = "a".repeat(26);
const secondFile = "b".repeat(26);
const wire = {
  id: target.id,
  user_id: accountId,
  channel_id: target.channelId,
  root_id: target.rootId,
  create_at: 100,
  update_at: 200,
  edit_at: 200,
  delete_at: 0,
  hashtags: "",
  type: "",
  is_pinned: true,
  message: "server presentation",
  message_source: source,
};
function client(fetchApi: typeof fetch) {
  return new PostsApi(
    new Configuration({ basePath: "https://example.test/sub", fetchApi }),
  );
}

test("edits exactly the requested message and returns the server projection", async () => {
  const fetchApi = vi.fn<typeof fetch>(async () => Response.json(wire));
  const signal = new AbortController().signal;
  const row = await editPublishedPostMessage(
    client(fetchApi),
    accountId,
    target,
    source,
    signal,
  );
  expect(fetchApi).toHaveBeenCalledExactlyOnceWith(
    `https://example.test/sub/api/v4/posts/${target.id}/patch`,
    expect.objectContaining({
      method: "PUT",
      body: JSON.stringify({ message: source }),
      signal,
    }),
  );
  expect(row).toMatchObject({
    ...target,
    message: wire.message,
    messageSource: source,
    editAt: 200,
    isPinned: true,
  });
});

test("moderates a foreign post using the signed connection and keeps its author and files", async () => {
  const author = "v".repeat(26);
  const foreign = { ...target, userId: author };
  const confirmation = { ...wire, user_id: author, file_ids: [firstFile] };
  const fetchApi = vi.fn<typeof fetch>();
  const api = client(fetchApi);

  await expect(
    editPublishedPostMessage(api, accountId, foreign, {
      message: source,
      fileIds: [],
    }),
  ).rejects.toThrow("Editing attachments requires the original author.");
  expect(fetchApi).not.toHaveBeenCalled();

  fetchApi.mockResolvedValueOnce(Response.json(confirmation));
  const result = await editPublishedPostMessage(
    api,
    accountId,
    foreign,
    source,
  );
  expect(fetchApi.mock.lastCall?.[1]?.body).toBe(
    JSON.stringify({ message: source }),
  );
  expect(result).toMatchObject({
    ...foreign,
    attachments: { fileIds: [firstFile] },
  });

  fetchApi.mockResolvedValueOnce(Response.json(wire));
  await expect(
    editPublishedPostMessage(api, accountId, foreign, source),
  ).rejects.toThrow("Mattermost confirmed a different published post.");

  fetchApi.mockResolvedValueOnce(Response.json({ status: "OK" }));
  await deletePublishedPost(api, foreign);
  expect(fetchApi).toHaveBeenLastCalledWith(
    `https://example.test/sub/api/v4/posts/${foreign.id}`,
    expect.objectContaining({ method: "DELETE" }),
  );
});

test.each([
  { requested: [firstFile, secondFile], confirmed: [secondFile] },
  { requested: [], confirmed: [] },
])(
  "writes the full set, including [] and keeps only confirmed IDs ($confirmed)",
  async ({ requested, confirmed }) => {
    const fetchApi = vi.fn<typeof fetch>(async () =>
      Response.json({ ...wire, file_ids: confirmed }),
    );
    const signal = new AbortController().signal;
    const row = await editPublishedPostMessage(
      client(fetchApi),
      accountId,
      target,
      { message: source, fileIds: requested },
      signal,
    );
    expect(fetchApi).toHaveBeenCalledExactlyOnceWith(
      `https://example.test/sub/api/v4/posts/${target.id}/patch`,
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ message: source, file_ids: requested }),
        signal,
      }),
    );
    expect(row.attachments?.fileIds).toEqual(confirmed);
  },
);

test.each([
  { fileIds: null },
  { fileIds: undefined },
  { fileIds: firstFile },
  { fileIds: ["bad"] },
  { fileIds: [firstFile, firstFile] },
  { fileIds: Array(1) },
])(
  "rejects an invalid explicit file list before issuing a write ($fileIds)",
  async ({ fileIds }) => {
    const fetchApi = vi.fn<typeof fetch>();
    await expect(
      editPublishedPostMessage(client(fetchApi), accountId, target, {
        message: source,
        fileIds,
      } as PublishedPostEdit),
    ).rejects.toThrow("Invalid Mattermost post file IDs.");
    expect(fetchApi).not.toHaveBeenCalled();
  },
);

test.each([
  { id: accountId },
  { user_id: target.id },
  { channel_id: target.id },
  { root_id: "" },
  { delete_at: 201 },
  { update_at: false },
  { file_ids: [firstFile, firstFile] },
  { file_ids: ["bad"] },
])(
  "rejects confirmation for a different or malformed post (%j)",
  async (changes) => {
    const fetchApi = vi.fn<typeof fetch>(async () =>
      Response.json({ ...wire, ...changes }),
    );
    await expect(
      editPublishedPostMessage(client(fetchApi), accountId, target, source),
    ).rejects.toThrow(TypeError);
    expect(fetchApi).toHaveBeenCalledTimes(1);
  },
);

test("requires HTTP 200 for either operation and an explicit OK for deletion", async () => {
  const fetchApi = vi.fn<typeof fetch>();
  const api = client(fetchApi);
  fetchApi.mockResolvedValueOnce(Response.json(wire, { status: 202 }));
  await expect(
    editPublishedPostMessage(api, accountId, target, source),
  ).rejects.toThrow(TypeError);
  for (const response of [
    Response.json({ status: "pending" }),
    Response.json({ status: "OK" }, { status: 202 }),
    new Response(null, { status: 204 }),
  ]) {
    fetchApi.mockResolvedValueOnce(response);
    await expect(deletePublishedPost(api, target)).rejects.toThrow(TypeError);
  }
  fetchApi.mockResolvedValueOnce(Response.json({ status: "OK" }));
  const signal = new AbortController().signal;
  await deletePublishedPost(api, target, signal);
  expect(fetchApi).toHaveBeenLastCalledWith(
    `https://example.test/sub/api/v4/posts/${target.id}`,
    expect.objectContaining({ method: "DELETE", signal }),
  );
  expect(fetchApi.mock.lastCall?.[1]?.body).toBeUndefined();
});

test("invalid and cancelled targets cannot dispatch mutations", async () => {
  const fetchApi = vi.fn<typeof fetch>();
  const api = client(fetchApi);
  for (const changes of [
    { id: "bad" },
    { userId: "bad" },
    { channelId: "bad" },
    { rootId: target.id },
  ]) {
    await expect(
      deletePublishedPost(api, { ...target, ...changes }),
    ).rejects.toThrow(TypeError);
    await expect(
      editPublishedPostMessage(
        api,
        accountId,
        { ...target, ...changes },
        source,
      ),
    ).rejects.toThrow(TypeError);
  }
  const signal = AbortSignal.abort();
  await expect(
    editPublishedPostMessage(api, accountId, target, source, signal),
  ).rejects.toMatchObject({ name: "AbortError" });
  await expect(deletePublishedPost(api, target, signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(fetchApi).not.toHaveBeenCalled();
});

test.each(["edit", "delete"])(
  "%s never retries on refusal or a lost response",
  async (action) => {
    const fetchApi = vi.fn<typeof fetch>();
    const api = client(fetchApi);
    const run = () =>
      action === "edit"
        ? editPublishedPostMessage(api, accountId, target, source)
        : deletePublishedPost(api, target);
    fetchApi.mockResolvedValueOnce(
      Response.json(
        { id: "api.context.permissions.app_error" },
        { status: 403 },
      ),
    );
    await expect(run()).rejects.toBeInstanceOf(ResponseError);
    fetchApi.mockRejectedValueOnce(new TypeError("connection lost"));
    await expect(run()).rejects.toThrow();
    expect(fetchApi).toHaveBeenCalledTimes(2);
  },
);
