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
  onFirstPageEnd?: () => void,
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
        if (id === requests[0]?.exchange) onFirstPageEnd?.();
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

const memberQuery = (userId: string, page: string) => [
  ["filter_allow_reference", "true"],
  ["filter_has_member", userId],
  ["page", page],
  ["per_page", "60"],
];

test("the public signed connection reads both users' complete groups separately", async () => {
  const { requests } = installServer(({ parameters }) => {
    if (parameters.has("q")) return { body: [group(201, "south")] };
    if (parameters.get("filter_has_member") === second)
      return { body: [group(201, "south")] };
    if (parameters.get("page") === "0") return { body: firstPage };
    return {
      body: [
        { ...group(300, "archived"), delete_at: 1 },
        { ...group(301, "blocked"), allow_reference: false },
        group(302, ""),
        group(303, undefined),
        group(304, "north-last"),
      ],
    };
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
    [41, memberQuery(first, "0")],
    [41, memberQuery(first, "1")],
    [42, memberQuery(second, "0")],
    [
      41,
      [
        ["filter_allow_reference", "true"],
        ["page", "0"],
        ["per_page", "60"],
        ["q", "south"],
      ],
    ],
  ]);
  await Promise.all([account.close(), other.close()]);
});

test.each(["repeat", "server error"] as const)(
  "a %s on a later page prevents a partial result",
  async (kind) => {
    const { requests } = installServer(({ parameters }) =>
      parameters.get("page") === "0" || kind === "repeat"
        ? { body: firstPage }
        : { status: 501, body: { id: "api.license_error" } },
    );
    const account = await openAccountRestConnection(basePath, first);
    const read = account.readOwnMentionGroups();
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
      [41, memberQuery(first, "0")],
      [41, memberQuery(first, "1")],
    ]);
    await account.close();
  },
);

test("aborting at the first page boundary prevents the next GET", async () => {
  const abort = new AbortController();
  const reason = new Error("picker closed");
  const { requests } = installServer(
    () => ({ body: firstPage }),
    () => abort.abort(reason),
  );
  const account = await openAccountRestConnection(basePath, first);
  await expect(account.readOwnMentionGroups(abort.signal)).rejects.toBe(reason);
  expect(sentParameters(requests)).toEqual([[41, memberQuery(first, "0")]]);
  await account.close();
});

test("closing the owner cancels its pending next page and excludes a delayed result", async () => {
  let release!: () => void;
  const blocked = new Promise<void>((complete) => {
    release = complete;
  });
  const { requests, bodyReads } = installServer(async ({ rid, parameters }) => {
    if (rid === 42) return { body: [group(201, "south")] };
    if (parameters.get("page") === "0") return { body: firstPage };
    await blocked;
    return { body: [group(303, "old-account")] };
  });
  const account = await openAccountRestConnection(basePath, first);
  const cancelled = expect(account.readOwnMentionGroups()).rejects.toBe(
    "cancelled",
  );
  await vi.waitFor(() => expect(requests).toHaveLength(2));
  await account.close();
  await cancelled;
  expect(ipc).toHaveBeenCalledWith("cancel_rest_request", {
    connection: 41,
    exchange: requests[1]?.exchange,
  });
  const other = await openAccountRestConnection(basePath, second);
  release();
  await expect(other.readOwnMentionGroups()).resolves.toEqual(["south"]);
  expect(bodyReads).not.toContain(requests[1]?.exchange);
  await expect(account.readOwnMentionGroups()).rejects.toBe(
    "unknown_connection",
  );
  expect(sentParameters(requests)).toEqual([
    [41, memberQuery(first, "0")],
    [41, memberQuery(first, "1")],
    [42, memberQuery(second, "0")],
  ]);
  await other.close();
});
