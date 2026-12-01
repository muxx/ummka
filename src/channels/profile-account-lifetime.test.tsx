import { invoke } from "@tauri-apps/api/core";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { Configuration, UsersApi } from "../../vendor/mattermost/index.js";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import { openAccountRestConnection } from "../mattermost/native-rest.ts";
import {
  sidebarPreferences,
  workspaceServerPolicy,
} from "../mattermost/workspace-preferences.ts";
import { fixture, home, root, user } from "./navigation-app.test-utils.tsx";
import { observeVisiblePerson } from "./visible-person-observation.ts";

vi.mock("../mattermost/device-launch.ts", () => ({
  getDeviceLaunchContext: vi.fn(),
}));
vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: vi.fn(async () => ({ unregister: () => {} })),
}));
vi.mock("../mattermost/native-rest.ts", async (actual) => ({
  ...(await actual<typeof import("../mattermost/native-rest.ts")>()),
  openAccountRestConnection: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", async (actual) => ({
  ...(await actual<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

const peer = "p".repeat(26);
const cached = channelProfile({
  id: peer,
  username: "peer",
  firstName: "Cached",
  lastName: "Name",
  updateAt: 10,
});
const post = { ...root, channelId: home, userId: peer };
const url = "https://example.test";
afterEach(() => vi.restoreAllMocks());

test.each(["close", "sign-out cleanup"] as const)(
  "%s clears the exact name from the live channel, while closing only the source keeps it",
  async (mode) => {
    const originals = await vi.importActual<
      typeof import("../mattermost/native-rest.ts")
    >("../mattermost/native-rest.ts");
    let output = "no logout";
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "open_rest_connection") return 9;
      if (command === "close_rest_connection") {
        output = "native handle closed";
        return;
      }
      if (command === "read_saved_profiles")
        return { profiles: { [peer]: cached }, usernames: {} };
      if (command === "begin_channel_profile_load") return 10;
      if (command === "store_channel_profiles") {
        expect(args).toMatchObject({ rid: 9, load: 10 });
        const { profiles } = args as { profiles: Array<{ id: string }> };
        return {
          profiles: profiles.map((profile) => ({
            ...profile,
            nameObservation: "10",
          })),
          visibility: Object.fromEntries(
            profiles.map(({ id }) => [
              id,
              { grantedThrough: "10", deniedThrough: "0" },
            ]),
          ),
        };
      }
      if (command === "sign_out_account") {
        expect(args).toEqual({ rid: 9 });
        output = "server acknowledged logout, cleanup failed";
        return {
          status: "server_confirmed_local_removal_failed",
          cause: "credential_storage_unavailable",
        };
      }
      if (command === "pending_channels_link") return null;
      if (command === "list_installations") return [url];
      if (command === "read_installation_selection")
        return { selected: url, installations: [url] };
      throw Error("Unexpected native call " + command);
    });
    const real = await originals.openAccountRestConnection(url, user);
    const users = new UsersApi(
      new Configuration({
        basePath: url,
        fetchApi: async () =>
          Response.json({
            id: peer,
            username: "peer",
            first_name: "Exact",
            last_name: "Name",
            update_at: 10,
          }),
      }),
    );
    const getUserRaw = users.getUserRaw.bind(users);
    const read = vi
      .spyOn(UsersApi.prototype, "getUserRaw")
      .mockImplementation(getUserRaw);
    const { account } = fixture();
    account.readChannelWindow.mockResolvedValue({
      posts: [post],
      newer: { kind: "end" },
      older: { kind: "end" },
      firstInaccessiblePostTime: 0,
    });
    account.readWorkspaceSettings.mockResolvedValue({
      server: workspaceServerPolicy(
        { TeammateNameDisplay: "full_name", CollapsedThreads: "always_off" },
        {},
      ),
      preferences: sidebarPreferences(user, []),
    });
    account.refreshSavedProfiles.mockResolvedValue([cached]);
    const excluded = new Set([
      "rid",
      "lifetime",
      "close",
      "signOut",
      "signOutOnDevice",
      "readSavedProfiles",
      "readConversationRecipient",
    ]);
    for (const [key, value] of Object.entries(account))
      if (!excluded.has(key)) Object.assign(real, { [key]: value });
    vi.mocked(openAccountRestConnection).mockResolvedValue(real);
    const row = () =>
      document.querySelector(`article[data-post-id="${post.id}"]`);
    await waitFor(() => expect(row()?.textContent).toContain("Cached Name"));
    const source = new AbortController();
    const viewer = observeVisiblePerson(real, peer, source.signal, true);
    await waitFor(() => expect(viewer.getSnapshot().status).toBe("ready"));
    expect(read).toHaveBeenCalledExactlyOnceWith(
      { userId: peer },
      expect.anything(),
    );
    await waitFor(() => expect(row()?.textContent).toContain("Exact Name"));
    const another = observeVisiblePerson(
      real,
      peer,
      new AbortController().signal,
      false,
    );
    act(() => source.abort("source closed"));
    expect(viewer.getSnapshot()).toEqual({ status: "closed", value: null });
    expect(real.lifetime.aborted).toBe(false);
    expect(row()?.textContent).toContain("Exact Name");
    expect(another.getSnapshot().value?.firstName).toBe("Exact");

    if (mode === "close") {
      await act(async () => {
        const closed = real.close();
        expect(real.lifetime.aborted).toBe(true);
        expect(another.getSnapshot()).toEqual({
          status: "closed",
          value: null,
        });
        await closed;
      });
      expect(output).toBe("native handle closed");
    } else {
      fireEvent.click(screen.getByRole("button", { name: "Account" }));
      fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
      fireEvent.click(
        within(
          screen.getByRole("dialog", { name: "Sign out of this account?" }),
        ).getByRole("button", { name: "Sign out" }),
      );
      const modal = await screen.findByRole("dialog", {
        name: "Account data is still on this device",
      });
      expect(real.lifetime.aborted).toBe(true);
      expect(another.getSnapshot()).toEqual({ status: "closed", value: null });
      expect(output).toBe("server acknowledged logout, cleanup failed");
      fireEvent.click(within(modal).getByRole("button", { name: "Later" }));
      expect(screen.queryByRole("dialog")).toBeNull();
    }
    expect(row()?.textContent).toContain("Unknown user");
    expect(row()?.textContent).not.toContain("Exact Name");
  },
);
