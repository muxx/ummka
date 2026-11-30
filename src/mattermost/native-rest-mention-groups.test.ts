import { invoke } from "@tauri-apps/api/core";
import { beforeEach, expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { openAccountRestConnection } from "./native-rest.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const basePath = "https://chat.example.test/team";
const first = "a".repeat(26);
const second = "b".repeat(26);
const ridFor = new Map([
  [first, 41],
  [second, 42],
]);
const group = (index: number, name: string | undefined) => ({
  id: String(index).padStart(26, "g"),
  name,
  display_name: "Same title",
  source: "custom",
  allow_reference: true,
  delete_at: 0,
  remote_id: null,
});
const firstPage = Array.from({ length: 60 }, (_, i) => group(i, `north-${i}`));

beforeEach(() => {
  ipc.mockReset();
});

type GroupRequest = {
  rid: number;
  exchange: number;
  parameters: URLSearchParams;
};
type GroupReply = { body: unknown; status?: number };

function installServer(
  reply: (request: GroupRequest) => GroupReply | Promise<GroupReply>,
  onFirstBodyEnd?: () => void,
) {
  const requests: GroupRequest[] = [];
  const bodies = new Map<number, ArrayBuffer>();
  const bodyReads: number[] = [];
  let exchange = 0;
  ipc.mockImplementation(async (command, input) => {
    const request = input as Record<string, unknown> | undefined;
    switch (command) {
      case "open_rest_connection":
        expect(request?.basePath).toBe(basePath);
        expect(ridFor.has(String(request?.userId))).toBe(true);
        return ridFor.get(String(request?.userId));
      case "prepare_rest_request":
        return ++exchange;
      case "send_rest_request": {
        expect(request?.method).toBe("GET");
        const url = new URL(String(request?.url));
        expect(url.origin + url.pathname).toBe(`${basePath}/api/v4/groups`);
        const sent = {
          rid: Number(request?.connection),
          exchange: Number(request?.exchange),
          parameters: url.searchParams,
        };
        requests.push(sent);
        const response = await reply(sent);
        const data = new TextEncoder().encode(JSON.stringify(response.body));
        const body = new ArrayBuffer(data.byteLength);
        new Uint8Array(body).set(data);
        bodies.set(sent.exchange, body);
        return { status: response.status ?? 200, headers: [], hasBody: true };
      }
      case "read_rest_body": {
        const id = Number(request?.exchange);
        bodyReads.push(id);
        const body = bodies.get(id);
        if (body) {
          bodies.delete(id);
          return body;
        }
        if (id === requests[0]?.exchange) onFirstBodyEnd?.();
        return new ArrayBuffer(0);
      }
      case "cancel_rest_request":
      case "close_rest_connection":
        return undefined;
      default:
        throw Error(`Unexpected IPC command ${command}`);
    }
  });
  return { requests, bodyReads };
}

function sentParameters(requests: readonly GroupRequest[]) {
  return requests.map(({ rid, parameters }) => [
    rid,
    [...parameters.entries()].sort(),
  ]);
}

const memberQuery = (userId: string) => [
  ["filter_allow_reference", "true"],
  ["filter_has_member", userId],
  ["page", "0"],
  ["per_page", "0"],
];

const searchQuery = (q: string, page: string) => [
  ["filter_allow_reference", "true"],
  ["page", page],
  ["per_page", "60"],
  ["q", q],
];

test("the signed connection reads every tied membership once per account", async () => {
  const last = group(304, "north-last");
  const tail = [
    { ...group(300, "archived"), delete_at: 1 },
    { ...group(301, "blocked"), allow_reference: false },
    group(302, ""),
    group(303, undefined),
  ];
  const { requests } = installServer(({ parameters }) => {
    if (parameters.has("q") || parameters.get("filter_has_member") === second)
      return { body: [group(201, "south")] };
    if (parameters.get("per_page") === "0")
      return { body: [...firstPage, last, ...tail] };
    if (parameters.get("page") === "0") return { body: firstPage };
    // SQL only orders by displayName. A separate offset query may return
    // a previous member and skip the last distinct group with that same title.
    return { body: [firstPage[59], ...tail] };
  });
  const account = await openAccountRestConnection(basePath, first);
  const other = await openAccountRestConnection(basePath, second);

  await expect(account.readOwnMentionGroups()).resolves.toEqual([
    ...firstPage.map(({ name }) => name),
    "north-last",
  ]);
  await expect(other.readOwnMentionGroups()).resolves.toEqual(["south"]);
  await expect(account.searchMentionGroups("south")).resolves.toMatchObject([
    { name: "south" },
  ]);

  expect(sentParameters(requests)).toEqual([
    [41, memberQuery(first)],
    [42, memberQuery(second)],
    [41, searchQuery("south", "0")],
  ]);
  await Promise.all([account.close(), other.close()]);
});

test.each(["repeat", "server error"] as const)(
  "an outgoing search with a later %s returns no partial result",
  async (kind) => {
    const { requests } = installServer(({ parameters }) =>
      parameters.get("page") === "0" || kind === "repeat"
        ? { body: firstPage }
        : { status: 501, body: { id: "api.license_error" } },
    );
    const account = await openAccountRestConnection(basePath, first);
    const read = account.searchMentionGroups("north");
    if (kind === "repeat") {
      await expect(read).rejects.toThrow(
        "Mattermost group search page did not advance.",
      );
    } else {
      const failure: unknown = await read.catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(ResponseError);
      const { response } = failure as ResponseError;
      expect(response.status).toBe(501);
      await expect(response.json()).resolves.toEqual({
        id: "api.license_error",
      });
    }
    expect(sentParameters(requests)).toEqual([
      [41, searchQuery("north", "0")],
      [41, searchQuery("north", "1")],
    ]);
    await account.close();
  },
);

test("aborting when the membership response ends discards the result", async () => {
  const abort = new AbortController();
  const reason = new Error("settings refresh superseded");
  const { requests } = installServer(
    () => ({ body: firstPage }),
    () => abort.abort(reason),
  );
  const account = await openAccountRestConnection(basePath, first);
  await expect(account.readOwnMentionGroups(abort.signal)).rejects.toBe(reason);
  expect(sentParameters(requests)).toEqual([[41, memberQuery(first)]]);
  await account.close();
});

test.each(["caller", "owner"] as const)(
  "%s cancellation stops the one pending membership request and discards its delayed result",
  async (kind) => {
    let release!: () => void;
    const blocked = new Promise<void>((complete) => {
      release = complete;
    });
    const { requests, bodyReads } = installServer(async ({ rid }) => {
      if (rid === 42) return { body: [group(201, "south")] };
      await blocked;
      return { body: [group(303, "old-account")] };
    });
    const account = await openAccountRestConnection(basePath, first);
    const controller = new AbortController();
    const reason = new Error("settings refresh superseded");
    const cancelled = expect(
      account.readOwnMentionGroups(controller.signal),
    ).rejects.toBe(kind === "caller" ? reason : "cancelled");
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    if (kind === "caller") controller.abort(reason);
    else await account.close();
    await cancelled;
    if (kind === "caller") await account.close();
    expect(ipc).toHaveBeenCalledWith("cancel_rest_request", {
      connection: 41,
      exchange: requests[0]?.exchange,
    });
    const other = await openAccountRestConnection(basePath, second);
    release();
    await expect(other.readOwnMentionGroups()).resolves.toEqual(["south"]);
    expect(bodyReads).not.toContain(requests[0]?.exchange);
    await expect(account.readOwnMentionGroups()).rejects.toBe(
      "unknown_connection",
    );
    expect(sentParameters(requests)).toEqual([
      [41, memberQuery(first)],
      [42, memberQuery(second)],
    ]);
    await other.close();
  },
);

test("a malformed membership row invalidates the complete response", async () => {
  const { requests } = installServer(() => ({
    body: [group(1, "visible"), { ...group(2, "invalid"), source: null }],
  }));
  const account = await openAccountRestConnection(basePath, first);
  await expect(account.readOwnMentionGroups()).rejects.toThrow(
    "Invalid Mattermost group directory.",
  );
  expect(sentParameters(requests)).toEqual([[41, memberQuery(first)]]);
  await account.close();
});
