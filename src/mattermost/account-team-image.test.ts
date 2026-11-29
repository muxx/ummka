// @vitest-environment node
import { readFile } from "node:fs/promises";
import { expect, test, vi } from "vitest";
import { Configuration, ResponseError } from "../../vendor/mattermost/index.js";
import { readTeamImage } from "./account-team-image.ts";

const png = await readFile(
  new URL(
    "../../src-tauri/icons/linux/hicolor/48x48/apps/ummka.png",
    import.meta.url,
  ),
);
const team = { id: "a".repeat(26), lastTeamIconUpdate: 1739251600000 };
const headers = {
  "content-type": "image/png",
  etag: String(team.lastTeamIconUpdate),
};
function setup() {
  const fetchApi = vi.fn<typeof fetch>();
  const config = new Configuration({
    basePath: "https://chat.test/sub",
    fetchApi,
  });
  return {
    fetchApi,
    read: (signal?: AbortSignal) => readTeamImage(config, team, signal),
    config,
  };
}

function openBody(init: ResponseInit = { headers }) {
  const cancel = vi.fn();
  const pull = vi.fn();
  const body = new ReadableStream({ pull, cancel }, { highWaterMark: 0 });
  return { response: new Response(body, init), pull, cancel };
}

test("reads the requested version once with the generated team route and does not read absent versions", async () => {
  const { config, fetchApi, read } = setup();
  for (const lastTeamIconUpdate of [undefined, null, 0]) {
    await expect(
      readTeamImage(config, { ...team, lastTeamIconUpdate }),
    ).resolves.toBeNull();
  }
  for (const lastTeamIconUpdate of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await expect(
      readTeamImage(config, { ...team, lastTeamIconUpdate }),
    ).rejects.toThrow("version");
  }
  await expect(readTeamImage(config, { ...team, id: "foo" })).rejects.toThrow(
    "identity",
  );
  await expect(read(AbortSignal.abort("already changed"))).rejects.toBe(
    "already changed",
  );
  expect(fetchApi).not.toHaveBeenCalled();

  const controller = new AbortController();
  fetchApi.mockResolvedValueOnce(new Response(png, { headers }));
  const image = await read(controller.signal);
  expect(image?.type).toBe("image/png");
  expect(image && Buffer.from(await image.arrayBuffer())).toEqual(png);
  expect(fetchApi).toHaveBeenCalledExactlyOnceWith(
    `https://chat.test/sub/api/v4/teams/${team.id}/image?_=${team.lastTeamIconUpdate}`,
    expect.objectContaining({ method: "GET", signal: controller.signal }),
  );
});

test("discards unread bytes for a changed, deleted or missing version and preserves permission failures", async () => {
  const { read, fetchApi } = setup();
  for (const etag of [
    "0",
    "5",
    undefined,
    `W/"${headers.etag}"`,
    `"${headers.etag}"`,
  ]) {
    const body = openBody({
      headers:
        etag === undefined
          ? { "content-type": "image/png" }
          : { ...headers, etag },
    });
    fetchApi.mockResolvedValueOnce(body.response);
    await expect(read()).rejects.toThrow("version changed");
    expect(body.cancel).toHaveBeenCalledOnce();
    expect(body.pull).not.toHaveBeenCalled();
  }
  for (const status of [401, 403, 404]) {
    const body = openBody({ status });
    fetchApi.mockResolvedValueOnce(body.response);
    await expect(read()).rejects.toMatchObject({
      name: ResponseError.name,
      response: { status },
    });
    expect(body.cancel).toHaveBeenCalledOnce();
    expect(body.pull).not.toHaveBeenCalled();
  }
});

test("rejects invalid PNG metadata, header or encoded size and closes unfinished bodies", async () => {
  const { read, fetchApi } = setup();
  for (const init of [
    { status: 206, headers },
    { headers: { ...headers, "content-type": "image/jpeg" } },
    { headers: { ...headers, "content-length": "1048577" } },
  ]) {
    const body = openBody(init);
    fetchApi.mockResolvedValueOnce(body.response);
    await expect(read()).rejects.toThrow(
      "Invalid Mattermost team icon response",
    );
    expect(body.cancel).toHaveBeenCalledOnce();
    expect(body.pull).not.toHaveBeenCalled();
  }
  for (const bytes of [png.subarray(0, 32), new Uint8Array(64)]) {
    fetchApi.mockResolvedValueOnce(new Response(bytes, { headers }));
    await expect(read()).rejects.toThrow("team icon header");
  }
  const cancel = vi.fn();
  let blocksRead = 0;
  fetchApi.mockResolvedValueOnce(
    new Response(
      new ReadableStream(
        {
          pull(stream) {
            blocksRead++;
            stream.enqueue(new Uint8Array(131072));
          },
          cancel,
        },
        { highWaterMark: 0 },
      ),
      { headers },
    ),
  );
  await expect(read()).rejects.toThrow("team icon is too large");
  expect(blocksRead).toBe(9);
  expect(cancel).toHaveBeenCalledOnce();
});

test("cancels a successful response that arrives after the caller switched teams", async () => {
  const { read, fetchApi } = setup();
  const body = openBody();
  let release!: (response: Response) => void;
  fetchApi.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      release = resolve;
    }),
  );
  const controller = new AbortController();
  const pending = read(controller.signal);
  await vi.waitFor(() => expect(fetchApi).toHaveBeenCalledOnce());
  const reason = Error("Team changed");
  controller.abort(reason);
  release(body.response);
  await expect(pending).rejects.toBe(reason);
  expect(body.cancel).toHaveBeenCalledOnce();
  expect(body.pull).not.toHaveBeenCalled();
});
