import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { Configuration } from "../../vendor/mattermost/index.js";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import { accountPresence } from "../mattermost/account-presence.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import { DisplayPreferences } from "./display-preferences.ts";
import { ProfileCardSettings } from "./profile-card-settings.ts";
import { SidebarConversationRow } from "./SidebarConversationRow.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("observes visible personal conversations independently of post badges", async () => {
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
  const watch = vi.spyOn(presence, "watch");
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
  const view = render(
    <ProfileCardSettings value={{ workspace }}>
      <DisplayPreferences
        value={{
          useMilitaryTime: false,
          oneClickReactionsEnabled: true,
          showPostPresence: false,
        }}
      >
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
      </DisplayPreferences>
    </ProfileCardSettings>,
  );
  presence.setActive(true);
  try {
    const row = view.getByRole("button", { name: "Vera" });
    const avatar = row.querySelector(".sidebar-conversation-row__initial");
    if (!avatar) throw Error("Missing direct avatar");
    expect([...visibility.keys()]).toEqual([avatar]);
    expect(watch).not.toHaveBeenCalled();
    await act(async () => visibility.get(avatar)?.(true));
    await waitFor(() =>
      expect(avatar.getAttribute("data-presence")).toBe("away"),
    );
    expect(row.getAttribute("aria-description")).toBe("Away");
    expect(watch).toHaveBeenCalledExactlyOnceWith([peer], expect.any(Function));
    expect(transport).toHaveBeenCalledTimes(1);
    await act(async () => visibility.get(avatar)?.(false));
    expect(avatar.hasAttribute("data-presence")).toBe(false);
    expect(row.hasAttribute("aria-description")).toBe(false);
  } finally {
    view.unmount();
    presence.close();
  }
});
