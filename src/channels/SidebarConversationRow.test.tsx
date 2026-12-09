import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { Configuration } from "../../vendor/mattermost/index.js";
import * as platform from "../build-platform.ts";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import { accountPresence } from "../mattermost/account-presence.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import { ChannelsFrame } from "./ChannelsFrame.tsx";
import { DisplayPreferences } from "./display-preferences.ts";
import { ProfileCardSettings } from "./profile-card-settings.ts";
import { SidebarConversationRow } from "./SidebarConversationRow.tsx";
import { useWorkspaceQuickSwitch } from "./WorkspaceQuickSwitch.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function MobileSidebar({
  userId,
  children,
}: {
  userId: string;
  children: ReactNode;
}) {
  const finder = useWorkspaceQuickSwitch(
    {
      connection: {
        readSavedProfiles: async () => ({ profiles: {}, usernames: {} }),
      },
      serverUrl: "https://chat.example.test",
      teamName: "aurora",
      online: true,
      snapshot: null,
      preferences: null,
      visible: { profiles: {}, usernames: {} },
      userId,
      language: "en",
      recent: new Set(),
      unavailable: "No channel list",
      sessionIssue: () => {},
    },
    () => {},
    async () => {},
  );
  return (
    <>
      <ChannelsFrame
        compact
        labels={{
          navigation: "Channels",
          chooseTeam: "Switch team",
          account: "Account",
          closeThread: "Close thread",
        }}
        teamName="Aurora"
        accountName="Alex"
        channel={null}
        emptyTitle="Choose a channel"
        page="navigation"
        onNavigation={() => {}}
        onTeam={() => {}}
        onAccount={() => {}}
        navigation={
          <>
            {finder.trigger}
            {children}
          </>
        }
      >
        {null}
      </ChannelsFrame>
      {finder.dialog}
    </>
  );
}

test("shares the avatar setting and pauses a visible peer under the channel finder", async () => {
  const mobile = vi.spyOn(platform, "isMobile", "get").mockReturnValue(true);
  const nativeDialog = HTMLDialogElement.prototype;
  nativeDialog.showModal = function () {
    this.open = true;
  };
  nativeDialog.close = function () {
    this.open = false;
  };
  onTestFinished(() => {
    mobile.mockRestore();
    Reflect.deleteProperty(nativeDialog, "showModal");
    Reflect.deleteProperty(nativeDialog, "close");
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const visibility = new Map<Element, (visible: boolean) => void>();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        visibility.set(target, (isIntersecting) =>
          this.callback(
            [{ target, isIntersecting } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          ),
        );
      }
      unobserve(target: Element) {
        visibility.delete(target);
      }
    },
  );
  const peer = "p".repeat(26);
  const own = "u".repeat(26);
  const transport = vi.fn(async () =>
    Response.json([
      {
        user_id: peer,
        status: "away",
        manual: true,
        last_activity_at: 0,
        dnd_end_time: 0,
      },
    ]),
  );
  const presence = accountPresence(
    new Configuration({ fetchApi: transport }),
    own,
  );
  const subscribe = presence.watch;
  const stop = vi.fn();
  const watch = vi
    .spyOn(presence, "watch")
    .mockImplementation((ids, listener) => {
      const unsubscribe = subscribe(ids, listener);
      return () => {
        stop(ids);
        unsubscribe();
      };
    });
  const workspace = {
    online: true,
    userId: own,
    connection: { presence },
    policy: { server: { value: { userStatusesEnabled: true } } },
  } as TeamWorkspace;
  const direct = {
    id: "direct",
    kind: "D" as const,
    displayName: "Vera",
    title: "Vera",
    profile: channelProfile({ id: peer, username: "vera" }),
    current: true,
    archived: false,
    muted: false,
    messages: 0,
    mentions: 0,
    unread: false,
    urgent: false,
    self: false,
    bot: false,
    guest: false,
    deactivated: false,
  };
  const choose = vi.fn();
  const sidebar = (showPostPresence?: false) => (
    <ProfileCardSettings value={{ workspace }}>
      <DisplayPreferences
        value={{
          useMilitaryTime: false,
          oneClickReactionsEnabled: true,
          showPostPresence,
        }}
      >
        <MobileSidebar userId={own}>
          <SidebarConversationRow row={direct} language="en" choose={choose} />
          <SidebarConversationRow
            row={{ ...direct, kind: "G", title: "Group" }}
            language="en"
            choose={choose}
          />
          <SidebarConversationRow
            row={{
              ...direct,
              title: "Bot",
              profile: { ...direct.profile, id: "b".repeat(26), isBot: true },
            }}
            language="en"
            choose={choose}
          />
          <SidebarConversationRow
            row={{
              ...direct,
              title: "Deleted",
              profile: { ...direct.profile, id: "d".repeat(26), deleteAt: 123 },
            }}
            language="en"
            choose={choose}
          />
        </MobileSidebar>
      </DisplayPreferences>
    </ProfileCardSettings>
  );
  const view = render(sidebar(false));
  presence.setActive(true);
  try {
    const row = view.getByRole("button", { name: "Vera" });
    const avatar = row.querySelector(".sidebar-conversation-row__initial");
    if (!avatar) throw Error("Missing direct avatar");
    expect(visibility.size).toBe(0);
    expect(avatar.hasAttribute("data-presence")).toBe(false);
    view.rerender(sidebar());
    expect([...visibility.keys()]).toEqual([avatar]);
    expect(watch).not.toHaveBeenCalled();
    await act(async () => visibility.get(avatar)?.(true));
    await waitFor(() =>
      expect(avatar.getAttribute("data-presence")).toBe("away"),
    );
    expect(row.getAttribute("aria-description")).toBe("Away");
    expect(watch).toHaveBeenCalledExactlyOnceWith([peer], expect.any(Function));
    expect(transport).toHaveBeenCalledTimes(1);
    const finder = view.getByRole("button", { name: "Find a channel" });
    fireEvent.click(finder);
    const dialog = view.getByRole("dialog", { name: "Find a channel" });
    expect(dialog.dataset.presentation).toBe("screen");
    await waitFor(() => expect(stop).toHaveBeenCalledExactlyOnceWith([peer]));
    expect(avatar.hasAttribute("data-presence")).toBe(false);
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(document.activeElement).toBe(finder);
    await waitFor(() => expect(visibility.has(avatar)).toBe(true));
    await act(async () => visibility.get(avatar)?.(true));
    expect(watch).toHaveBeenCalledTimes(2);
    expect(avatar.getAttribute("data-presence")).toBe("away");
    view.rerender(sidebar(false));
    expect(stop).toHaveBeenNthCalledWith(2, [peer]);
    expect(visibility.size).toBe(0);
    expect(avatar.hasAttribute("data-presence")).toBe(false);
    expect(row.hasAttribute("aria-description")).toBe(false);
  } finally {
    view.unmount();
    presence.close();
  }
});
