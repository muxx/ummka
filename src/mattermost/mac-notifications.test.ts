import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { afterEach, expect, test, vi } from "vitest";
import type { DesktopAccount } from "./desktop-account-connections.ts";
import { macNotifications } from "./mac-notifications.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: vi.fn() }));
afterEach(() => vi.resetAllMocks());

test("a background server updates the Dock, clicks carry its account, and a retired login contributes nothing", async () => {
  const badge = vi.fn().mockResolvedValue(undefined);
  vi.mocked(getCurrentWindow).mockReturnValue({
    setBadgeLabel: badge,
  } as unknown as ReturnType<typeof getCurrentWindow>);
  const show = vi.fn();
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name === "post_mac_notification") show(args);
    return true as never;
  });
  const a = macNotifications("ru");
  function account(server: string, rid: number) {
    const state = { mentions: 0, unread: false };
    const owner = new AbortController();
    const connection = {
      rid,
      subscribeDesktopReads: () => () => {},
      lifetime: owner.signal,
      readDesktopUnread: vi.fn(async () => ({ ...state })),
      prepareDesktopPost: vi.fn(async () => ({
        team: "garden",
        teamId: "t",
        channelId: "c",
        postId: "p",
        rootId: null,
        title: "дежурство",
        body: "упомянули вас",
        force: false,
      })),
    };
    const login = {
      serverUrl: server,
      userId: "u",
      connection,
    } as unknown as DesktopAccount;
    a.listener.opened(login);
    return { login, state, owner, connection };
  }
  const north = account("https://north.test", 1),
    south = account("https://south.test", 2);
  const reading = vi.fn(() => true);
  a.registerReading(north.login.serverUrl, "u", reading);
  await vi.waitFor(() =>
    expect(south.connection.readDesktopUnread).toHaveBeenCalledOnce(),
  );
  const post = {
    kind: "created",
    channelId: "c",
    postId: "p",
    rootId: null,
    audience: { mentioned: true, following: false },
    notification: {},
  } as const;
  south.state.unread = true;
  a.listener.notice(
    south.login,
    { kind: "ownReadChange", scope: "channelViews", channelTimes: {} },
    south.owner.signal,
  );
  a.listener.notice(south.login, { kind: "reconcile" }, south.owner.signal);
  await vi.waitFor(() => expect(badge).toHaveBeenLastCalledWith("•"));
  south.state.mentions = 1;
  a.listener.notice(
    south.login,
    { kind: "posts", changes: [post] },
    south.owner.signal,
  );
  await vi.waitFor(() => expect(show).toHaveBeenCalledOnce());
  expect(badge).toHaveBeenLastCalledWith("1");
  expect(show.mock.calls[0][0]).toMatchObject({
    rid: 2,
    notice: { postId: "p", title: "south.test · дежурство" },
  });
  expect(reading).not.toHaveBeenCalled();
  a.listener.notice(
    south.login,
    { kind: "posts", changes: [post] },
    south.owner.signal,
  );
  a.listener.notice(
    north.login,
    { kind: "posts", changes: [post] },
    north.owner.signal,
  );
  await vi.waitFor(() => expect(reading).toHaveBeenCalledOnce());
  expect(show).toHaveBeenCalledOnce();
  a.listener.closed(south.login.serverUrl, "u", true);
  await vi.waitFor(() => expect(badge).toHaveBeenLastCalledWith(undefined));
  expect(invoke).toHaveBeenCalledWith(
    "clear_mac_notifications",
    expect.objectContaining({ server: south.login.serverUrl, user: "u" }),
  );
  a.listener.closed(north.login.serverUrl, "u", false);
});
