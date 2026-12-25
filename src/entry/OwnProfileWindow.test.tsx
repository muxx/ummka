import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import "../channels/workspace-dom.test-utils.ts";
import { isMobile } from "../build-platform.ts";
import { statusExpiryLabel } from "../channels/CustomUserStatus.tsx";
import { DisplayPreferences } from "../channels/display-preferences.ts";
import { ProfileCardSettings } from "../channels/profile-card-settings.ts";
import {
  useAccountPolicy,
  useDeviceOnline,
} from "../channels/use-workspace-read.ts";
import {
  useWorkspaceFeedback,
  workspaceFeedbackDuration,
} from "../channels/WorkspaceFeedback.tsx";
import { accountProfilesFor } from "../mattermost/account-profile-observations.ts";
import type { ChannelProfile } from "../mattermost/channel-profiles.ts";
import { StatusWriteRefusal } from "../mattermost/own-custom-status.ts";
import { sidebarPreferences } from "../mattermost/workspace-preferences.ts";
import { AccountSessionWindow } from "./AccountSessionWindow.tsx";
import type { TeamWorkspace } from "./AccountTeamWindow.tsx";
import type { OwnProfile } from "./own-profile-edit.ts";

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
});
afterEach(() =>
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView"),
);
afterEach(cleanup);
const owner = "a".repeat(26);
const identity: ChannelProfile = {
  id: owner,
  username: "anna",
  remoteUsername: "",
  firstName: "Irina",
  lastName: "Severova",
  nickname: "",
  position: "Backend",
  isBot: false,
  isGuest: false,
  updateAt: 1,
  deleteAt: 0,
  lastPictureUpdate: null,
};
const initial: OwnProfile = {
  id: owner,
  username: "anna",
  authService: "",
  values: {
    firstName: "Irina",
    lastName: "Severova",
    nickname: "",
    position: "Backend",
  },
  editability: {
    firstName: "editable",
    lastName: "editable",
    nickname: "editable",
    position: "editable",
  },
};
type Connection = TeamWorkspace["connection"];
function TestAccount({
  current,
  cached,
  announce = () => {},
}: {
  current: TeamWorkspace;
  cached?: ChannelProfile;
  announce?: (value: string, tone?: "success" | "error") => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Account
      </button>
      {open && (
        <ProfileCardSettings
          value={{
            statusProfiles: accountProfilesFor(current.connection.lifetime),
          }}
        >
          <AccountSessionWindow
            key={current.connection.rid}
            workspace={current}
            language="en"
            accountName="Irina Severova"
            address="first.example.test/mm"
            ownProfile={cached}
            onDismiss={() => setOpen(false)}
            anchor={() => null}
            compact={false}
            onAccountAnnouncement={announce}
          />
        </ProfileCardSettings>
      )}
    </>
  );
}
function fixture(
  options: {
    profile?: OwnProfile;
    cached?: ChannelProfile;
    customStatuses?: boolean;
    timeZone?: string;
  } = {},
) {
  const read = vi
    .fn<Connection["readOwnProfileEditability"]>()
    .mockResolvedValue(options.profile ?? initial);
  const write = vi.fn<Connection["patchOwnProfileFields"]>();
  const connection = {
    rid: 1,
    lifetime: new AbortController().signal,
    readOwnProfileEditability: read,
    patchOwnProfileFields: write,
  } as unknown as Connection;
  const workspace = {
    userId: owner,
    connection,
    online: true,
    serverUrl: "https://first.example.test/mm",
    policy: {
      server: {
        status: "ready",
        value: options.customStatuses
          ? { customUserStatusesEnabled: true }
          : null,
      },
    },
    exit: { cleanup: null },
    sessionIssue: vi.fn(),
  } as unknown as TeamWorkspace;

  const announce = vi.fn();
  const accountView = (current: TeamWorkspace, timeZone = options.timeZone) => (
    <DisplayPreferences value={{ timeZone }}>
      <TestAccount
        current={current}
        cached={options.cached}
        announce={announce}
      />
    </DisplayPreferences>
  );
  const view = render(accountView(workspace));
  function show(current: Partial<TeamWorkspace>, timeZone?: string) {
    view.rerender(accountView({ ...workspace, ...current }, timeZone));
  }
  return {
    connection,
    workspace,
    read,
    write,
    view,
    show,
    announce,
    sessionIssue: workspace.sessionIssue,
  };
}
const button = (name: string) => screen.getByRole("button", { name });
const textBox = (name: string) =>
  screen.getByRole<HTMLInputElement>("textbox", { name });
function click(name: string) {
  fireEvent.click(button(name));
}
function input(name: string, value: string) {
  fireEvent.input(textBox(name), { target: { value } });
}
function back() {
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true }),
  );
}
async function open() {
  click("Account");
  click("My profile");
  expect(screen.getByRole("dialog", { name: "Edit profile" })).toBeTruthy();
  await waitFor(() => expect(textBox("First name").value).toBe("Irina"));
}
function refusal(code: string, message: string) {
  return new ResponseError(
    Response.json({ status_code: 409, id: code, message }, { status: 409 }),
  );
}
const provider = "api.user.patch_user.login_provider_attribute_set.app_error";

test.each(["warm", "partial", "cold"])(
  "reads under Account, changes selected fields only, disables duplicate activation and returns to the workspace (%s shared profile)",
  async (cacheState) => {
    const f = fixture();
    const profiles = accountProfilesFor(f.connection.lifetime);
    if (cacheState !== "cold") {
      const initialRead = profiles.begin([owner]);
      initialRead.publish(
        [owner],
        () =>
          cacheState === "partial" ? { ...identity, lastName: "" } : identity,
        "exact",
      );
      initialRead.stop();
    }
    const crossed = profiles.begin([owner]);
    let confirm!: (
      result: Awaited<ReturnType<Connection["patchOwnProfileFields"]>>,
    ) => void;
    f.write.mockReturnValue(
      new Promise((resolve) => {
        confirm = resolve;
      }),
    );
    await open();
    expect(screen.getByText("@anna")).toBeTruthy();
    expect(button("Save").getAttribute("aria-disabled")).toBe("true");
    input("First name", "Vera");
    input("Position", "");
    click("Save");
    expect(button("Save").getAttribute("aria-busy")).toBe("true");
    expect(
      screen.getByText("Saving…").classList.contains("form-progress"),
    ).toBe(true);
    click("Save");
    expect(f.write.mock.calls.map(([fields]) => fields)).toEqual([
      { firstName: "Vera", position: "" },
    ]);
    expect(textBox("First name").readOnly).toBe(true);
    await act(async () =>
      confirm({
        id: owner,
        username: identity.username,
        updateAt: 2,
        values: {
          firstName: "Vera",
          lastName: "Severova",
          nickname: "Previous nickname",
          position: "",
        },
      }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(f.announce).toHaveBeenCalledWith("Profile saved", "success");
    if (cacheState === "cold") expect(profiles.confirmed(owner)).toBeNull();
    crossed.publish(
      [owner],
      () => ({
        ...identity,
        lastName: "North",
        nickname: "Other signed name",
        lastPictureUpdate: 18,
      }),
      "exact",
    );
    crossed.stop();
    expect(profiles.confirmed(owner)).toMatchObject({
      firstName: "Vera",
      lastName: "North",
      nickname: "Other signed name",
      lastPictureUpdate: 18,
      position: "",
    });
    expect(f.read).toHaveBeenCalledOnce();
  },
);

test("shows cached values before confirmation and exact GitLab ownership with selectable names", async () => {
  const f = fixture({ cached: identity });
  let deliver!: (profile: OwnProfile) => void;
  f.read.mockReturnValue(
    new Promise((resolve) => {
      deliver = resolve;
    }),
  );
  await open();
  expect(textBox("Last name").readOnly).toBe(true);
  expect(textBox("Nickname").readOnly).toBe(true);
  await act(async () =>
    deliver({
      ...initial,
      authService: "gitlab",
      editability: {
        ...initial.editability,
        firstName: "provider",
        lastName: "provider",
      },
    }),
  );
  expect(
    screen.getByText("First and last names are managed in GitLab"),
  ).toBeTruthy();
  expect(textBox("Last name").readOnly).toBe(true);
  expect(textBox("Nickname").readOnly).toBe(false);
  input("Nickname", "@anna");
  expect(screen.getByText("Your username @anna stays the same")).toBeTruthy();
});

test.each(["applied", "previous", "different"] as const)(
  "checking a lost response reconciles only attempted fields with %s values",
  async (outcome) => {
    const f = fixture();
    f.write.mockRejectedValue(new TypeError("lost reply"));
    await open();
    input("First name", "Vera");
    input("Last name", "Lesnaya");
    click("Save");
    await screen.findByRole("button", { name: "Check" });
    expect(f.read).toHaveBeenCalledOnce();
    f.read.mockResolvedValue({
      ...initial,
      values: {
        ...initial.values,
        nickname: "unrelated signed change",
        firstName: outcome === "previous" ? "Irina" : "Vera",
        lastName:
          outcome === "applied"
            ? "Lesnaya"
            : outcome === "previous"
              ? "Severova"
              : "Third value",
      },
    });
    click("Check");
    const unknown = "We couldn’t confirm whether the profile was saved";
    expect(screen.getByText(unknown)).toBeTruthy();
    if (outcome === "applied") {
      await waitFor(() =>
        expect(f.announce).toHaveBeenCalledWith("Profile saved", "success"),
      );
      expect(screen.queryByRole("dialog")).toBeNull();
    } else {
      await screen.findByRole("button", { name: "Save" });
      expect(screen.queryByText(unknown)).toBeNull();
      expect(textBox("First name").value).toBe("Vera");
      expect(textBox("Last name").value).toBe("Lesnaya");
      if (outcome === "previous")
        expect(screen.getByText("The profile did not change")).toBeTruthy();
      else {
        expect(
          screen.getByText("On the server now: “Third value”"),
        ).toBeTruthy();
        expect(document.activeElement).toBe(textBox("Last name"));
      }
    }
    expect(f.read).toHaveBeenCalledTimes(2);
    expect(f.write).toHaveBeenCalledOnce();
    if (outcome !== "applied") {
      const notice =
        outcome === "previous"
          ? "The profile did not change"
          : "On the server now: “Third value”";
      const row = screen.getByText(notice);
      f.write.mockImplementationOnce(() => new Promise<never>(() => {}));
      click("Save");
      expect(screen.getByText(notice)).toBe(row);
      expect(
        screen.getByText("Saving…").closest('[aria-busy="true"]'),
      ).toBeNull();
    }
  },
);

test("going offline during a profile save keeps the footer stable until the answer", async () => {
  const f = fixture();
  let reject!: () => void;
  f.write.mockImplementationOnce(
    () =>
      new Promise<never>((_, fail) => {
        reject = () => fail(new TypeError("disconnected"));
      }),
  );
  await open();
  input("Nickname", "new name");
  click("Save");
  const notice = screen
    .getByText("Saving…")
    .parentElement?.querySelector(".window-form-status");
  expect(notice?.textContent).toBe("");
  for (const status of ["refreshing", "offline"] as const) {
    f.show({
      online: false,
      policy: { ...f.workspace.policy, server: { status, value: null } },
    });
    expect(notice?.textContent).toBe("");
  }
  await act(async () => reject());
  expect(notice?.textContent).toContain("You’re offline");

  f.show({
    online: true,
    policy: {
      ...f.workspace.policy,
      server: { status: "refreshing", value: null },
    },
  });
  const warning = screen.getByRole("alert");
  expect(notice?.textContent).toBe("");
  f.read.mockImplementationOnce(() => new Promise<never>(() => {}));
  click("Check");
  expect(notice?.textContent).toBe("");
  expect(screen.getByRole("alert")).toBe(warning);
  expect(f.read).toHaveBeenCalledTimes(2);
  expect(f.write).toHaveBeenCalledOnce();
});

test("a repeated failed profile check announces a fresh result after the pending interval", async () => {
  const f = fixture();
  f.write.mockRejectedValue(new TypeError("lost reply"));
  await open();
  input("Nickname", "new name");
  click("Save");
  await screen.findByRole("button", { name: "Check" });
  f.read.mockRejectedValue(new TypeError("offline"));
  click("Check");
  const first = await screen.findByText(
    "Couldn’t check the profile. Try again.",
  );
  click("Check");
  expect(screen.getByRole("alert")).toBe(first);
  await waitFor(() => expect(screen.getByRole("alert")).not.toBe(first));
  expect(screen.getByRole("alert").textContent).toBe(first.textContent);
});

test("the previous notice remains until the field refusal read settles", async () => {
  const f = fixture();
  f.write
    .mockRejectedValueOnce(new TypeError("lost reply"))
    .mockRejectedValueOnce(refusal(provider, "locked"));
  await open();
  input("Last name", "Lesnaya");
  click("Save");
  await screen.findByRole("button", { name: "Check" });
  click("Check");
  const row = await screen.findByText("The profile did not change");
  let settle!: (value: typeof initial) => void;
  f.read.mockImplementationOnce(
    () =>
      new Promise<typeof initial>((resolve) => {
        settle = resolve;
      }),
  );
  click("Save");
  await waitFor(() => expect(f.read).toHaveBeenCalledTimes(3));
  expect(screen.getByText("The profile did not change")).toBe(row);
  expect(button("Save").getAttribute("aria-busy")).toBe("true");
  await act(async () => settle(initial));
  expect(screen.queryByText("The profile did not change")).toBeNull();
  expect(
    screen.getByText(/This field is managed by your sign-in provider/),
  ).toBeTruthy();
});

test.each([false, true])(
  "attributes provider 409 to a field only when the sent patch uniquely identifies it (%s)",
  async (multiple) => {
    const f = fixture();
    f.write.mockRejectedValue(
      refusal(provider, "Result names first_name in a different locale"),
    );
    await open();
    input("Last name", "Lesnaya");
    if (multiple) input("Nickname", "new");
    click("Save");
    if (multiple) {
      expect((await screen.findByRole("alert")).textContent).toContain(
        "provider manages one of these fields",
      );
      expect(document.activeElement).toBe(button("Save"));
    } else {
      expect(
        await screen.findByText(
          "This field is managed by your sign-in provider. On the server now: “Severova”",
        ),
      ).toBeTruthy();
      expect(document.activeElement).toBe(textBox("Last name"));
      expect(textBox("Last name").getAttribute("aria-invalid")).toBe("true");
    }
    expect(textBox("Last name").value).toBe("Lesnaya");
    expect(f.read).toHaveBeenCalledTimes(multiple ? 1 : 2);
    expect(f.write).toHaveBeenCalledOnce();
  },
);

test("keeps input offline and restores the selection after cancelling discard", async () => {
  const f = fixture();
  await open();
  const last = textBox("Last name");
  last.focus();
  input("Last name", "Lesnaya");
  last.setSelectionRange(1, 4, "backward");
  f.show({ online: false });
  expect(last.readOnly).toBe(false);
  click("Save");
  expect(f.write).not.toHaveBeenCalled();
  const clickBackdrop = () => {
    const dialog = last.closest("dialog");
    if (!dialog) throw Error("Profile editor is closed");
    const backdrop = { clientX: 900, clientY: 900, isPrimary: true, detail: 1 };
    fireEvent.pointerDown(dialog, backdrop);
    fireEvent.pointerUp(dialog, backdrop);
    fireEvent.click(dialog, backdrop);
  };
  for (const dismiss of [() => click("Cancel"), back, clickBackdrop]) {
    dismiss();
    expect(document.activeElement).toBe(button("Keep editing"));
    expect(last.closest("dialog")?.open).toBe(true);
    expect(last.closest("form")?.hidden).toBe(false);
    vi.mocked(last.scrollIntoView).mockClear();
    back();
    expect(document.activeElement).toBe(last);
    expect(vi.mocked(last.scrollIntoView).mock.contexts).toEqual([last]);
    expect(last.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    expect([
      last.selectionStart,
      last.selectionEnd,
      last.selectionDirection,
    ]).toEqual([1, 4, "backward"]);
  }
  f.show({ online: true });
  expect(button("Save").getAttribute("aria-disabled")).toBeNull();
  click("Cancel");
  click("Discard changes");
  expect(document.activeElement).toBe(button("My profile"));
  expect(f.write).not.toHaveBeenCalled();
});

test("closing or replacing the signed scope prevents a late PATCH from updating the new editor", async () => {
  const f = fixture();
  let confirm!: (
    result: Awaited<ReturnType<Connection["patchOwnProfileFields"]>>,
  ) => void;
  f.write.mockReturnValue(
    new Promise((resolve) => {
      confirm = resolve;
    }),
  );
  await open();
  input("Last name", "Lesnaya");
  click("Save");
  const signal = f.write.mock.calls[0][1];
  f.show({
    connection: {
      rid: 2,
      lifetime: new AbortController().signal,
      readOwnProfileEditability: async () => ({
        ...initial,
        values: { ...initial.values, lastName: "North" },
      }),
    } as unknown as Connection,
    serverUrl: "https://second.example.test/mm",
  });
  expect(signal?.aborted).toBe(true);
  click("My profile");
  await screen.findByDisplayValue("North");
  await act(async () =>
    confirm({
      id: owner,
      username: identity.username,
      updateAt: 2,
      values: {
        firstName: null,
        lastName: "Lesnaya",
        nickname: null,
        position: null,
      },
    }),
  );
  expect(textBox("Last name").value).toBe("North");
  expect(f.announce).not.toHaveBeenCalled();
});

test("known read-only fields remain reachable by keyboard", async () => {
  const f = fixture({
    profile: {
      ...initial,
      editability: {
        firstName: "administrator",
        lastName: "administrator",
        nickname: "administrator",
        position: "administrator",
      },
    },
  });
  await open();
  const user = userEvent.setup();
  expect(document.activeElement).toBe(textBox("First name"));
  for (const label of ["Last name", "Nickname", "Position"]) {
    await user.tab();
    expect(document.activeElement).toBe(textBox(label));
  }
  await user.tab();
  expect(document.activeElement).toBe(button("Cancel"));
  await user.tab();
  expect(document.activeElement).toBe(button("Save"));
  click("Save");
  expect(f.write).not.toHaveBeenCalled();
});

function AccountWithLivePolicy({ current }: { current: TeamWorkspace }) {
  const online = useDeviceOnline();
  const policy = useAccountPolicy(current.connection, online);
  return (
    <>
      <span data-testid="actual-policy-state">{policy.server.status}</span>
      <TestAccount current={{ ...current, online, policy }} />
    </>
  );
}

test.each([true, false])(
  "keeps an open profile editor writable after a preference read (failed: %s)",
  async (failed) => {
    const snapshot = {
      server: {
        collapsedThreads: "disabled",
        nameFormat: "username",
        lockNameFormat: false,
        separateUnreads: false,
        userStatusesEnabled: true,
      },
      syncedDraftsAllowed: false,
      preferences: sidebarPreferences(owner, []),
    };
    const settings = vi.fn(async () => structuredClone(snapshot));
    const read = vi
      .fn()
      .mockResolvedValueOnce(initial)
      .mockReturnValue(new Promise(() => {}));
    const write = vi
      .fn<Connection["patchOwnProfileFields"]>()
      .mockResolvedValue({
        id: owner,
        username: identity.username,
        updateAt: 12,
        values: { ...initial.values, lastName: "New name" },
      });
    const subscribe = vi.fn((_changed: () => void) => () => {});
    const connection = {
      rid: 1,
      lifetime: new AbortController().signal,
      readWorkspaceSettings: settings,
      refreshWorkspaceServerPolicy: vi.fn().mockResolvedValue(true),
      subscribeToWorkspacePreferences: subscribe,
      readOwnProfileEditability: read,
      patchOwnProfileFields: write,
    } as unknown as Connection;
    const current = {
      connection,
      userId: owner,
      exit: { cleanup: null },
      sessionIssue: vi.fn(),
    } as unknown as TeamWorkspace;
    render(<AccountWithLivePolicy current={current} />);
    await screen.findByText("ready");
    await open();
    const field = textBox("Last name");
    input("Last name", "New name");
    expect(field.readOnly).toBe(false);
    expect(read).toHaveBeenCalledOnce();

    if (failed) settings.mockRejectedValueOnce("history_storage_unavailable");
    else snapshot.preferences.collapsedThreads = true;
    await act(async () => subscribe.mock.calls[0][0]());

    expect(screen.getByTestId("actual-policy-state").textContent).toBe("ready");
    expect(textBox("Last name")).toBe(field);
    expect(field.value).toBe("New name");
    expect(field.readOnly).toBe(false);
    expect(read).toHaveBeenCalledOnce();
    click("Save");
    expect(write).toHaveBeenCalledExactlyOnceWith(
      { lastName: "New name" },
      expect.any(AbortSignal),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(read).toHaveBeenCalledOnce();
  },
);

test.each([
  "before the cached policy read",
  "during signed policy refresh",
  "without a settled offline snapshot",
  "after the cached policy read fails",
] as const)("keeps profile writes disabled on reconnect %s", async (point) => {
  let online = true;
  const device = vi
    .spyOn(window.navigator, "onLine", "get")
    .mockImplementation(() => online);
  const write = vi.fn().mockReturnValue(new Promise(() => {}));
  const read = vi
    .fn()
    .mockResolvedValueOnce(initial)
    .mockResolvedValue({
      ...initial,
      editability: { ...initial.editability, lastName: "administrator" },
    });
  let finishCache!: () => void;
  let finishRefresh!: () => void;
  const cache = new Promise<void>((resolve) => {
    finishCache = resolve;
  });
  const refresh = new Promise<boolean>((resolve) => {
    finishRefresh = () => resolve(true);
  });
  let holdCache = false;
  let failCache = false;
  const settings = async () => {
    if (holdCache) await cache;
    if (failCache) throw "history_storage_unavailable";
    return { server: null, preferences: null };
  };
  const refreshSettings = vi
    .fn()
    .mockResolvedValueOnce(true)
    .mockReturnValue(refresh);
  const connection = {
    rid: 1,
    lifetime: new AbortController().signal,
    readWorkspaceSettings: settings,
    refreshWorkspaceServerPolicy: refreshSettings,
    subscribeToWorkspacePreferences: () => () => {},
    readOwnProfileEditability: read,
    patchOwnProfileFields: write,
  } as unknown as Connection;
  const current = {
    connection,
    userId: owner,
    exit: { cleanup: null },
    sessionIssue: vi.fn(),
  } as unknown as TeamWorkspace;
  try {
    render(<AccountWithLivePolicy current={current} />);
    await screen.findByText("ready");
    await open();
    input("Last name", "Kept after reconnect");
    holdCache = point === "without a settled offline snapshot";
    await act(async () => {
      online = false;
      window.dispatchEvent(new Event("offline"));
    });
    if (!holdCache)
      expect(screen.getByTestId("actual-policy-state").textContent).toBe(
        "offline",
      );
    expect(textBox("Last name").value).toBe("Kept after reconnect");
    failCache = point === "after the cached policy read fails";
    holdCache = !failCache;
    await act(async () => {
      online = true;
      window.dispatchEvent(new Event("online"));
    });
    if (point === "during signed policy refresh") {
      holdCache = false;
      await act(async () => finishCache());
      expect(screen.getByTestId("actual-policy-state").textContent).toBe(
        "refreshing",
      );
    }
    if (failCache)
      expect(screen.getByTestId("actual-policy-state").textContent).toBe(
        "storage",
      );
    click("Save");
    expect(write).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledOnce();
    expect(textBox("Last name").value).toBe("Kept after reconnect");
    holdCache = false;
    if (failCache) {
      failCache = false;
      click("Retry");
    }
    await act(async () => {
      finishCache();
      finishRefresh();
    });
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(refreshSettings).toHaveBeenCalledTimes(2);
    expect(textBox("Last name").readOnly).toBe(true);
    expect(textBox("Last name").value).toBe("Kept after reconnect");
    expect(button("Save").getAttribute("aria-disabled")).toBe("true");
    input("Position", "New team role");
    click("Save");
    expect(write).toHaveBeenCalledExactlyOnceWith(
      { position: "New team role" },
      expect.any(AbortSignal),
    );
  } finally {
    device.mockRestore();
  }
});

test("My profile opens the editor directly and Back restores the menu item", async () => {
  const f = fixture({ customStatuses: true, cached: identity });
  await open();
  expect(screen.queryByRole("dialog", { name: "My profile" })).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Set a custom status" }),
  ).toBeNull();
  back();
  expect(document.activeElement).toBe(button("My profile"));
  expect(button("Set a custom status")).toBeTruthy();
  expect(f.write).not.toHaveBeenCalled();
});

test("the account menu reads status on entry and confirms each write without opening the profile", async () => {
  const f = fixture({ customStatuses: true });
  const current = {
    duration: "",
    status: { emoji: "headphones", text: "", expiresAt: null },
  } as const;
  f.connection.readOwnCustomStatus = vi
    .fn<Connection["readOwnCustomStatus"]>()
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(null);
  f.connection.readRecentCustomStatuses = vi
    .fn()
    .mockResolvedValue([{ emoji: "headphones", text: "", duration: "" }]);
  f.connection.writeOwnCustomStatus = vi.fn().mockResolvedValue(undefined);
  for (const action of ["Save", "Clear status"]) {
    click("Account");
    click("Set a custom status");
    if (action === "Save") {
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Emoji only, headphones, No expiry",
        }),
      );
    } else {
      await screen.findByRole("button", {
        name: "Emoji: headphones. Choose another",
      });
    }
    click(action);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  }
  expect(f.read).not.toHaveBeenCalled();
  expect(f.connection.readOwnCustomStatus).toHaveBeenCalledTimes(4);
  expect(f.connection.writeOwnCustomStatus).toHaveBeenCalledTimes(2);
});

test("a lost status write is verified without sending it again, including an emoji-only preset", async () => {
  const f = fixture({ customStatuses: true });
  f.connection.readOwnCustomStatus = vi
    .fn<Connection["readOwnCustomStatus"]>()
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({
      status: { emoji: "headphones", text: "", expiresAt: null },
      duration: "",
    });
  f.connection.readRecentCustomStatuses = vi.fn().mockResolvedValue([
    { emoji: "headphones", text: "", duration: "" },
    { emoji: "palm_tree", text: "", duration: "" },
  ]);
  const write = vi
    .fn<Connection["writeOwnCustomStatus"]>()
    .mockRejectedValue(TypeError("Lost reply"));
  f.connection.writeOwnCustomStatus = write;
  click("Account");
  click("Set a custom status");
  const recent = await screen.findByRole("button", {
    name: "Emoji only, headphones, No expiry",
  });
  expect(
    screen.getByRole("button", { name: "Emoji only, palm tree, No expiry" }),
  ).toBeTruthy();
  expect(screen.getAllByText("Emoji only")).toHaveLength(2);
  fireEvent.click(recent);
  click("Save");
  await screen.findByRole("button", { name: "Check" });
  expect(write).toHaveBeenCalledTimes(1);
  click("Check");
  expect(button("Check").getAttribute("aria-busy")).toBe("true");
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Custom status" })).toBeNull(),
  );
  expect(write).toHaveBeenCalledTimes(1);
  expect(f.connection.readOwnCustomStatus).toHaveBeenCalledTimes(2);
});

test("the status menu preserves expiry and an offline draft, then closes after saving", async () => {
  const f = fixture({ customStatuses: true, cached: identity });
  const expiresAt = Date.now() + 3_600_000;
  f.connection.readOwnCustomStatus = vi
    .fn<Connection["readOwnCustomStatus"]>()
    .mockResolvedValueOnce({
      duration: "one_hour",
      status: { emoji: "headphones", text: "Focus", expiresAt },
    })
    .mockResolvedValueOnce({
      duration: "one_hour",
      status: { emoji: "headphones", text: "New", expiresAt },
    });
  f.connection.readRecentCustomStatuses = vi.fn().mockResolvedValue([]);
  const write = vi.fn<Connection["writeOwnCustomStatus"]>().mockResolvedValue();
  f.connection.writeOwnCustomStatus = write;
  click("Account");
  click("Set a custom status");
  await waitFor(() => expect(textBox("Status").value).toBe("Focus"));
  f.show({ online: false });
  expect((button("Clear status") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(textBox("Status"), { target: { value: "New" } });
  expect((button("Save") as HTMLButtonElement).disabled).toBe(true);
  f.show({ online: true });
  click("Save");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(write.mock.calls[0][0]).toEqual({
    emoji: "headphones",
    text: "New",
    duration: "one_hour",
    expiresAt: new Date(expiresAt).toISOString(),
  });
  expect(f.announce).toHaveBeenCalledWith("Status saved", "success");
});

function chooseTime(field: "Hours" | "Minutes", value: string) {
  fireEvent.click(
    screen.getByRole("button", { name: new RegExp(`^${field} `) }),
  );
  fireEvent.click(screen.getByRole("option", { name: value }));
}
test("editing custom status from the avatar menu keeps one time zone until the editor closes", async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2027-07-01T22:00:00Z"));
    const { connection, show } = fixture({
      customStatuses: true,
      cached: { ...identity, timeZone: "UTC", timeZoneAutomatic: true },
      timeZone: "Asia/Vladivostok",
    });
    connection.readOwnCustomStatus = vi.fn().mockResolvedValue({
      duration: "date_and_time",
      status: {
        emoji: "apple",
        text: "Focus",
        expiresAt: Date.parse("2027-07-01T23:45:00Z"),
      },
    });
    connection.readRecentCustomStatuses = vi.fn().mockResolvedValue([]);
    connection.writeOwnCustomStatus = vi.fn().mockResolvedValue(undefined);
    click("Account");
    click("Set a custom status");
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: /Clear after/ }));
    fireEvent.click(
      screen.getByRole("option", { name: "Choose date and time" }),
    );
    const date = screen.getByLabelText<HTMLInputElement>("Date");
    expect(date.value).toBe("2027-07-02");
    expect(button("Hours 9 AM")).toBeTruthy();
    chooseTime("Hours", "10 AM");
    chooseTime("Minutes", "37");
    show({}, "UTC");
    expect(date.value).toBe("2027-07-02");
    expect(screen.getByText(/10:37 AM/)).toBeTruthy();
    click("Save");
    await act(async () => {});
    expect(connection.writeOwnCustomStatus).toHaveBeenCalledWith(
      expect.objectContaining({ expiresAt: "2027-07-02T00:37:00.000Z" }),
    );
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

test("a submitted status is verified after dismissal without closing the reopened account menu", async () => {
  const f = fixture({ customStatuses: true });
  let finish!: () => void;
  const result = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const write = vi.fn<Connection["writeOwnCustomStatus"]>(() => result);
  f.connection.writeOwnCustomStatus = write;
  f.connection.readOwnCustomStatus = vi
    .fn<Connection["readOwnCustomStatus"]>()
    .mockResolvedValueOnce(null)
    .mockImplementation(async () => {
      const sent = write.mock.calls[0][0];
      if (!sent) throw Error("Expected a status write");
      return {
        duration: sent.duration ?? "",
        status: {
          emoji: sent.emoji,
          text: sent.text,
          expiresAt: sent.expiresAt ? Date.parse(sent.expiresAt) : null,
        },
      };
    });
  f.connection.readRecentCustomStatuses = vi.fn().mockResolvedValue([]);
  click("Account");
  click("Set a custom status");
  await waitFor(() =>
    expect(textBox("Status").hasAttribute("aria-busy")).toBe(false),
  );
  fireEvent.change(textBox("Status"), { target: { value: "Reading" } });
  click("Save");
  click("Close");
  click("Account");
  finish();
  await waitFor(() =>
    expect(f.connection.readOwnCustomStatus).toHaveBeenCalledTimes(2),
  );
  expect(f.announce).toHaveBeenCalledWith("Status saved", "success");
  expect(button("My profile")).toBeTruthy();
  expect(write).toHaveBeenCalledOnce();
});

test("verifies a detached lost response when the device reconnects, without a second write", async () => {
  const f = fixture({ customStatuses: true });
  const online = vi
    .spyOn(window.navigator, "onLine", "get")
    .mockReturnValue(true);
  let reject!: (error: Error) => void;
  try {
    const write = vi.fn<Connection["writeOwnCustomStatus"]>(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail;
        }),
    );
    f.connection.writeOwnCustomStatus = write;
    const read = vi
      .fn<Connection["readOwnCustomStatus"]>()
      .mockResolvedValueOnce(null)
      .mockImplementation(async () => {
        const sent = write.mock.calls[0][0];
        if (!sent) throw Error("Expected a status write");
        return {
          duration: sent.duration ?? "",
          status: {
            emoji: sent.emoji,
            text: sent.text,
            expiresAt: Date.parse(sent.expiresAt ?? ""),
          },
        };
      });
    f.connection.readOwnCustomStatus = read;
    f.connection.readRecentCustomStatuses = vi.fn().mockResolvedValue([]);
    click("Account");
    click("Set a custom status");
    await waitFor(() =>
      expect(textBox("Status").hasAttribute("aria-busy")).toBe(false),
    );
    fireEvent.change(textBox("Status"), { target: { value: "Testing" } });
    click("Save");
    click("Close");
    online.mockReturnValue(false);
    await act(async () => reject(new TypeError("disconnected")));
    expect(read).toHaveBeenCalledTimes(1);
    online.mockReturnValue(true);
    fireEvent(window, new Event("online"));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    fireEvent(window, new Event("online"));
    expect(read).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenCalledOnce();
  } finally {
    online.mockRestore();
  }
});

test.each(["no expiry", "later expiry"])(
  "shows the server’s %s and keeps the original exact draft after a conflicting read",
  async (kind) => {
    const f = fixture({
      customStatuses: true,
      cached: { ...identity, timeZone: "UTC" },
    });
    const expiresAt =
      Math.floor((Date.now() + 7200000) / 60000) * 60000 + 59999;
    const before = {
      duration: "one_hour",
      status: { emoji: "eyes", text: "Focus", expiresAt },
    };
    const serverEnd = kind === "no expiry" ? null : expiresAt + 7200000;
    const other = {
      duration: serverEnd === null ? "" : "date_and_time",
      status: { emoji: "eyes", text: "Focus", expiresAt: serverEnd },
    };
    f.connection.readOwnCustomStatus = vi
      .fn<Connection["readOwnCustomStatus"]>()
      .mockResolvedValueOnce(before)
      .mockResolvedValueOnce(other)
      .mockResolvedValue({
        ...before,
        status: { ...before.status, text: "Edited" },
      });
    f.connection.readRecentCustomStatuses = vi.fn().mockResolvedValue([]);
    const write = vi
      .fn<Connection["writeOwnCustomStatus"]>()
      .mockRejectedValueOnce(
        new ResponseError(new Response("timeout", { status: 408 }), "timeout"),
      )
      .mockResolvedValue();
    f.connection.writeOwnCustomStatus = write;
    click("Account");
    click("Set a custom status");
    await waitFor(() => expect(textBox("Status").value).toBe("Focus"));
    fireEvent.change(textBox("Status"), { target: { value: "Edited" } });
    click("Save");
    await screen.findByRole("button", { name: "Check" });
    click("Check");
    const alert = await screen.findByRole("alert");
    await waitFor(() =>
      expect(alert.textContent).toContain(
        serverEnd === null
          ? "No expiry"
          : statusExpiryLabel(serverEnd, Date.now(), "en", "UTC"),
      ),
    );
    click("Save");
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(write.mock.calls.map(([value]) => value?.expiresAt)).toEqual([
      new Date(expiresAt).toISOString(),
      new Date(expiresAt).toISOString(),
    ]);
  },
);

test("a confirmed disable hides the custom status actions in the account menu and own profile", async () => {
  const f = fixture({ customStatuses: true });
  const deny = vi.fn(() =>
    f.show({
      policy: {
        ...f.workspace.policy,
        server: { ...f.workspace.policy.server, value: null },
      },
    }),
  );
  f.show({ policy: { ...f.workspace.policy, disableCustomStatuses: deny } });
  f.connection.readOwnCustomStatus = vi.fn().mockResolvedValue(null);
  f.connection.readRecentCustomStatuses = vi.fn().mockResolvedValue([]);
  f.connection.writeOwnCustomStatus = vi
    .fn()
    .mockRejectedValue(
      new StatusWriteRefusal(new Response(null, { status: 501 }), "disabled"),
    );
  click("Account");
  click("Set a custom status");
  await waitFor(() =>
    expect(textBox("Status").hasAttribute("aria-busy")).toBe(false),
  );
  fireEvent.change(textBox("Status"), { target: { value: "Working" } });
  click("Save");
  await screen.findByText("Custom statuses are disabled on this server.");
  expect(deny).toHaveBeenCalledOnce();
  click("Back");
  expect(
    screen.queryByRole("button", { name: "Set a custom status" }),
  ).toBeNull();
  click("My profile");
  expect(
    screen.queryByRole("button", { name: "Set a custom status" }),
  ).toBeNull();
});

test("an open status editor keeps its draft and blocks writes after a signed config omits the capability", async () => {
  const f = fixture({ customStatuses: true });
  f.connection.readOwnCustomStatus = vi.fn().mockResolvedValue(null);
  f.connection.readRecentCustomStatuses = vi.fn().mockResolvedValue([]);
  f.connection.writeOwnCustomStatus = vi.fn();
  click("Account");
  click("Set a custom status");
  await waitFor(() =>
    expect(textBox("Status").hasAttribute("aria-busy")).toBe(false),
  );
  fireEvent.change(textBox("Status"), { target: { value: "Draft" } });
  f.show({
    policy: { ...f.workspace.policy, server: { status: "ready", value: null } },
  });
  expect((button("Save") as HTMLButtonElement).disabled).toBe(true);
  expect(textBox("Status").value).toBe("Draft");
  const form = button("Save").closest("form");
  if (!form) throw Error("Status form is missing.");
  fireEvent.submit(form);
  expect(f.connection.writeOwnCustomStatus).not.toHaveBeenCalled();
  f.show({});
  expect((button("Save") as HTMLButtonElement).disabled).toBe(false);
});

test("a kept status expiry switches the draft to end of day at the exact second", async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-12-08T10:20:00Z"));
    const f = fixture({ customStatuses: true });
    const expiresAt = Date.now() + 6000;
    f.connection.readOwnCustomStatus = vi.fn().mockResolvedValue({
      duration: "one_hour",
      status: { emoji: "eyes", text: "Focus", expiresAt },
    });
    f.connection.readRecentCustomStatuses = vi.fn().mockResolvedValue([]);
    f.connection.writeOwnCustomStatus = vi.fn();
    click("Account");
    click("Set a custom status");
    await act(async () => {});
    fireEvent.change(textBox("Status"), { target: { value: "Edited" } });
    expect(
      screen.getByRole("button", { name: /Clear after.*Keep current expiry/ }),
    ).toBeTruthy();
    act(() => vi.advanceTimersByTime(6000));
    expect(screen.getByText(/Your status expired/)).toBeTruthy();
    expect(
      screen.queryByRole("button", {
        name: /Clear after.*Keep current expiry/,
      }),
    ).toBeNull();
    click("Save");
    expect(f.connection.writeOwnCustomStatus).toHaveBeenCalledWith(
      expect.objectContaining({ text: "Edited", duration: "today" }),
    );
    await act(async () => {});
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

test.each([
  ["Save", false],
  ["Clear status", false],
  ["Save", true],
] as const)(
  "an uncertain %s restores Check focus unless focus moved (%s)",
  async (action, moved) => {
    const f = fixture({ customStatuses: true });
    f.connection.readOwnCustomStatus = vi.fn().mockResolvedValue({
      duration: "",
      status: { emoji: "headphones", text: "", expiresAt: null },
    });
    f.connection.readRecentCustomStatuses = vi.fn().mockResolvedValue([]);
    let reject!: (error: Error) => void;
    f.connection.writeOwnCustomStatus = vi.fn(
      () =>
        new Promise<void>((_resolve, fail) => {
          reject = fail;
        }),
    );
    click("Account");
    click("Set a custom status");
    await screen.findByRole("button", {
      name: "Emoji: headphones. Choose another",
    });
    if (action === "Save")
      fireEvent.change(textBox("Status"), { target: { value: "Edited" } });
    button(action).focus();
    click(action);
    f.show({ online: false });
    if (moved) button("Cancel").focus();
    await act(async () => reject(new TypeError("disconnected")));
    expect((button("Check") as HTMLButtonElement).disabled).toBe(true);
    f.show({ online: true });
    expect(document.activeElement).toBe(button(moved ? "Cancel" : "Check"));
  },
);

test("announces the default speech balloon after typing with no selected emoji", async () => {
  const f = fixture({ customStatuses: true });
  f.connection.readOwnCustomStatus = vi.fn().mockResolvedValue(null);
  f.connection.readRecentCustomStatuses = vi.fn().mockResolvedValue([]);
  click("Account");
  click("Set a custom status");
  await waitFor(() =>
    expect(textBox("Status").hasAttribute("aria-busy")).toBe(false),
  );
  expect(button("Choose emoji")).toBeTruthy();
  fireEvent.change(textBox("Status"), { target: { value: "Working" } });
  expect(button("Default emoji: speech balloon. Choose another")).toBeTruthy();
});

test.each(["Save", "Clear status"])(
  "confirmed refusal returns focus to the available %s action",
  async (action) => {
    const f = fixture({ customStatuses: true });
    f.connection.readOwnCustomStatus = vi.fn().mockResolvedValue({
      duration: "",
      status: { emoji: "eyes", text: "On duty", expiresAt: null },
    });
    f.connection.readRecentCustomStatuses = vi.fn().mockResolvedValue([]);
    let refuse!: (error: Error) => void;
    f.connection.writeOwnCustomStatus = vi.fn(
      () =>
        new Promise<void>((_done, reject) => {
          refuse = reject;
        }),
    );
    click("Account");
    click("Set a custom status");
    await screen.findByRole("button", { name: "Emoji: eyes. Choose another" });
    if (action === "Save")
      fireEvent.change(textBox("Status"), { target: { value: "Edited" } });
    const actionButton = button(action);
    const clear = button("Clear status");
    actionButton.focus();
    click(action);
    expect(document.activeElement).toBe(actionButton);
    expect(actionButton.getAttribute("aria-busy")).toBe("true");
    expect(button("Clear status")).toBe(clear);
    const inactive = button(action === "Save" ? "Clear status" : "Save");
    expect(fireEvent.mouseDown(inactive)).toBe(false);
    expect(fireEvent.pointerDown(inactive)).toBe(false);
    fireEvent.click(inactive);
    expect(document.activeElement).toBe(actionButton);
    expect(button("Save").getAttribute("aria-disabled")).toBe("true");
    expect(
      document.querySelector(".own-profile-footer .form-progress")?.textContent,
    ).toBe(action === "Save" ? "Saving…" : "Clearing…");
    click("Clear status");
    const form = actionButton.closest("form");
    if (!form) throw Error("Status form missing");
    fireEvent.submit(form);
    expect(f.connection.writeOwnCustomStatus).toHaveBeenCalledOnce();
    await act(async () =>
      refuse(
        new StatusWriteRefusal(new Response(null, { status: 403 }), "refused"),
      ),
    );
    expect(document.activeElement).toBe(button(action));
    for (const key of ["Enter", " "]) {
      expect(fireEvent.keyDown(actionButton, { key, repeat: true })).toBe(
        false,
      );
    }
    const error = screen.getByRole("alert");
    click(action);
    expect(f.connection.writeOwnCustomStatus).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("alert")).toBe(error);
    f.show({ online: false });
    expect(screen.getByText("Offline").closest("header")).toBeTruthy();
    expect(
      document.querySelector(".own-profile-footer .window-form-status")
        ?.textContent,
    ).toBe("");
    f.show({ online: true });
    expect(screen.queryByText("Offline")).toBeNull();
    expect(fireEvent.keyDown(actionButton, { key: " " })).toBe(false);
    fireEvent.pointerDown(inactive);
    await act(async () =>
      refuse(
        new StatusWriteRefusal(new Response(null, { status: 403 }), "refused"),
      ),
    );
    fireEvent.keyUp(actionButton, { key: " " });
    fireEvent.pointerUp(inactive);
    fireEvent.click(inactive, { detail: 1 });
    expect(f.connection.writeOwnCustomStatus).toHaveBeenCalledTimes(2);
    fireEvent.mouseDown(actionButton);
    fireEvent.click(actionButton, { detail: 1 });
    expect(f.connection.writeOwnCustomStatus).toHaveBeenCalledTimes(3);
  },
);

test("a pending Clear keeps an empty draft still and an initially disabled Save out of the tab order", async () => {
  const status = { emoji: "eyes", text: "Focus", expiresAt: null };
  const f = fixture({
    customStatuses: true,
    cached: { ...identity, customStatus: { updateAt: 5, status } },
  });
  f.connection.readOwnCustomStatus = vi
    .fn()
    .mockResolvedValue({ duration: "", status });
  let finish!: () => void;
  f.connection.readRecentCustomStatuses = vi.fn(
    () =>
      new Promise<[]>((resolve) => {
        finish = () => resolve([]);
      }),
  );
  let refuse!: () => void;
  f.connection.writeOwnCustomStatus = vi.fn(
    () =>
      new Promise<never>((_, reject) => {
        refuse = () =>
          reject(
            new StatusWriteRefusal(
              new Response(null, { status: 403 }),
              "refused",
            ),
          );
      }),
  );
  click("Account");
  click("Focus");
  await waitFor(() =>
    expect(button("Clear field").hasAttribute("disabled")).toBe(false),
  );
  click("Clear field");
  expect(button("Save").hasAttribute("disabled")).toBe(true);
  button("Clear status").focus();
  click("Clear status");
  await act(async () => finish());
  expect(screen.queryByText("Suggestions")).toBeNull();
  expect(button("Save").tabIndex).toBe(-1);
  button("Cancel").focus();
  await act(async () => refuse());
  expect(document.activeElement).toBe(button("Cancel"));
  expect(screen.getByText("Suggestions")).toBeTruthy();
});
test("each completed emoji refusal returns focus to the emoji button", async () => {
  const f = fixture({ customStatuses: true });
  f.connection.readOwnCustomStatus = vi.fn().mockResolvedValue({
    duration: "",
    status: { emoji: "eyes", text: "Focus", expiresAt: null },
  });
  f.connection.readRecentCustomStatuses = vi.fn().mockResolvedValue([]);
  f.connection.writeOwnCustomStatus = vi.fn(async () => {
    throw new StatusWriteRefusal(new Response(null, { status: 400 }), "emoji");
  });
  click("Account");
  click("Set a custom status");
  const emoji = await screen.findByRole("button", {
    name: "Emoji: eyes. Choose another",
  });
  input("Status", "Edited");
  for (let i = 1; i <= 2; i++) {
    button("Save").focus();
    await act(async () => click("Save"));
    expect(f.connection.writeOwnCustomStatus).toHaveBeenCalledTimes(i);
    expect(document.activeElement).toBe(emoji);
  }
});

test("a touch starting on unavailable Clear cannot become a delete after a refused save", async () => {
  const f = fixture({ customStatuses: true });
  f.connection.readOwnCustomStatus = vi.fn().mockResolvedValue({
    duration: "",
    status: { emoji: "eyes", text: "Focus", expiresAt: null },
  });
  f.connection.readRecentCustomStatuses = vi.fn().mockResolvedValue([]);
  let refuse!: () => void;
  f.connection.writeOwnCustomStatus = vi.fn(
    () =>
      new Promise<never>((_, reject) => {
        refuse = () =>
          reject(
            new StatusWriteRefusal(
              new Response(null, { status: 403 }),
              "refused",
            ),
          );
      }),
  );
  click("Account");
  click("Set a custom status");
  await screen.findByRole("button", { name: "Emoji: eyes. Choose another" });
  input("Status", "Edited");
  click("Save");
  const clear = button("Clear status");
  fireEvent.touchStart(clear, { touches: [{ identifier: 1 }] });
  fireEvent.mouseDown(button("Save"));
  fireEvent.mouseUp(button("Save"));
  fireEvent.click(button("Save"), { detail: 1 });
  await act(async () => refuse());
  // An uncancellable touch can still dispatch a compatibility click.
  expect(fireEvent.touchEnd(clear, { cancelable: false })).toBe(true);
  fireEvent.mouseDown(clear);
  fireEvent.mouseUp(clear);
  fireEvent.click(clear, { detail: 1 });
  expect(f.connection.writeOwnCustomStatus).toHaveBeenCalledOnce();
  fireEvent.touchStart(clear, { touches: [{ identifier: 2 }] });
  expect(fireEvent.touchEnd(clear)).toBe(true);
  fireEvent.mouseDown(clear);
  fireEvent.click(clear, { detail: 1 });
  expect(f.connection.writeOwnCustomStatus).toHaveBeenCalledTimes(2);
  fireEvent.mouseDown(button("Save"));
  fireEvent.mouseUp(document.body);
  await act(async () => refuse());
  fireEvent.mouseDown(button("Save"));
  fireEvent.mouseUp(button("Save"));
  fireEvent.click(button("Save"), { detail: 1 });
  expect(f.connection.writeOwnCustomStatus).toHaveBeenCalledTimes(3);
  fireEvent.touchStart(clear, { touches: [{ identifier: 3 }] });
  await act(async () => refuse());
  expect(fireEvent.touchEnd(clear)).toBe(false);
  // No PointerEvent or sourceCapabilities on this input path.
  fireEvent.mouseDown(clear);
  fireEvent.mouseUp(clear);
  fireEvent.click(clear, { detail: 1 });
  expect(f.connection.writeOwnCustomStatus).toHaveBeenCalledTimes(4);
});

test.each([
  ["End of today", "2026-12-13T00:00:00.000Z"],
  ["End of this week", "2026-12-12T23:59:59.999Z"],
  ["30 minutes", "2026-12-13T00:29:00.000Z"],
])(
  "a pending %s save uses the deadline sent to the server",
  async (label, expiresAt) => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-12T23:59:55Z"));
      const f = fixture({ customStatuses: true, timeZone: "UTC" });
      f.connection.readOwnCustomStatus = vi.fn().mockResolvedValue(null);
      f.connection.readRecentCustomStatuses = vi.fn().mockResolvedValue([]);
      f.connection.writeOwnCustomStatus = vi.fn(
        () => new Promise<never>(() => {}),
      );
      click("Account");
      click("Set a custom status");
      await act(async () => {});
      input("Status", "Focus");
      fireEvent.click(screen.getByRole("button", { name: /Clear after/ }));
      fireEvent.click(screen.getByRole("option", { name: label }));
      click("Save");
      expect(f.connection.writeOwnCustomStatus).toHaveBeenCalledWith(
        expect.objectContaining({ expiresAt }),
      );
      act(() => vi.advanceTimersByTime(6000));
      if (label === "30 minutes") {
        expect(screen.getByText(/^Visible /).textContent).toContain("12:29");
        act(() => vi.advanceTimersByTime(29 * 60000));
      }
      expect(button("Save").getAttribute("aria-busy")).toBe("true");
      expect(screen.getByText("Your status expired.").tagName).toBe("SMALL");
      expect(screen.queryByText(/^Visible /)).toBeNull();
      expect(f.connection.writeOwnCustomStatus).toHaveBeenCalledOnce();
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  },
);

test.each(["refusal", "lost reply"])(
  "an expired custom deadline keeps its notice until the attempt settles after a %s",
  async (result) => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-08T12:29:55Z"));
      const f = fixture({
        customStatuses: true,
        cached: { ...identity, timeZone: "UTC" },
      });
      f.connection.readOwnCustomStatus = vi.fn().mockResolvedValue(null);
      f.connection.readRecentCustomStatuses = vi.fn().mockResolvedValue([]);
      let fail!: () => void;
      f.connection.writeOwnCustomStatus = vi.fn(
        () =>
          new Promise<never>((_, reject) => {
            fail = () =>
              reject(
                result === "lost reply"
                  ? new TypeError("lost reply")
                  : new StatusWriteRefusal(
                      new Response(null, { status: 403 }),
                      "refused",
                    ),
              );
          }),
      );
      click("Account");
      click("Set a custom status");
      await act(async () => {});
      input("Status", "Focus");
      fireEvent.click(screen.getByRole("button", { name: /Clear after/ }));
      fireEvent.click(
        screen.getByRole("option", { name: "Choose date and time" }),
      );
      chooseTime("Hours", "12 PM");
      chooseTime("Minutes", "30");
      click("Save");
      expect(button("Save").getAttribute("aria-busy")).toBe("true");
      act(() => vi.advanceTimersByTime(6000));
      expect(screen.queryByText("Choose a future date and time.")).toBeNull();
      const notice = screen.getByText("Your status expired.");
      expect(notice.tagName).toBe("SMALL");
      await act(async () => fail());
      if (result === "lost reply") {
        expect(screen.getByText("Your status expired.")).toBe(notice);
        let finish!: () => void;
        f.connection.readOwnCustomStatus = vi.fn(
          () =>
            new Promise<null>((resolve) => {
              finish = () => resolve(null);
            }),
        );
        click("Check");
        expect(button("Check").getAttribute("aria-busy")).toBe("true");
        expect(screen.getByText("Your status expired.")).toBe(notice);
        expect(screen.queryByText("Choose a future date and time.")).toBeNull();
        await act(async () => finish());
      }
      expect(screen.queryByText("Your status expired.")).toBeNull();
      expect(screen.getByText("Choose a future date and time.")).toBeTruthy();
      expect(f.connection.writeOwnCustomStatus).toHaveBeenCalledOnce();
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  },
);

test("expiry while clearing preserves the busy button and its focus", async () => {
  vi.useFakeTimers();
  try {
    const f = fixture({ customStatuses: true });
    f.connection.readOwnCustomStatus = vi.fn().mockResolvedValue({
      duration: "one_hour",
      status: { emoji: "eyes", text: "Focus", expiresAt: Date.now() + 6000 },
    });
    f.connection.readRecentCustomStatuses = vi.fn().mockResolvedValue([]);
    let lose!: () => void;
    f.connection.writeOwnCustomStatus = vi.fn(
      () =>
        new Promise<void>((_, reject) => {
          lose = () => reject(new TypeError("lost reply"));
        }),
    );
    click("Account");
    click("Set a custom status");
    await act(async () => {});
    const clear = button("Clear status");
    clear.focus();
    click("Clear status");
    act(() => vi.advanceTimersByTime(6000));
    expect(screen.getByText(/Your status expired/)).toBeTruthy();
    expect(button("Clear status")).toBe(clear);
    expect(
      screen.getByText("Your status expired.").closest(".own-status-fields"),
    ).toBeTruthy();
    expect(clear.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(clear);
    await act(async () => lose());
    const notice = screen.getByText(/Your status expired/);
    expect(notice.closest(".own-profile-footer")).toBeTruthy();
    f.connection.readOwnCustomStatus = vi.fn(
      () => new Promise<never>(() => {}),
    );
    click("Check");
    expect(button("Check").getAttribute("aria-busy")).toBe("true");
    expect(screen.getByText(/Your status expired/)).toBe(notice);
    expect(f.connection.writeOwnCustomStatus).toHaveBeenCalledOnce();
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

test("keeps status feedback for the full reading interval after the profile card closes", async () => {
  vi.useFakeTimers();
  const account = { lifetime: new AbortController().signal };
  const card = document.createElement("dialog");
  document.body.append(card);
  card.showModal();
  const { result } = renderHook(() => useWorkspaceFeedback(account, "team"));
  try {
    act(() =>
      result.current.report("Status saved", {
        tone: "success",
        scope: "account",
      }),
    );
    expect(result.current.notice).toBeNull();
    act(() => vi.advanceTimersByTime(workspaceFeedbackDuration + 500));
    await act(async () => card.close());
    expect(result.current.notice?.message).toBe("Status saved");
    expect(result.current.notice?.shown).toBe(true);
    act(() => vi.advanceTimersByTime(workspaceFeedbackDuration));
    expect(result.current.notice?.shown).toBe(false);
  } finally {
    card.remove();
    cleanup();
    vi.useRealTimers();
  }
});

test("the avatar menu names an emoji-only custom status", () => {
  fixture({
    customStatuses: true,
    cached: {
      ...identity,
      customStatus: {
        updateAt: 5,
        status: {
          emoji: "headphones",
          text: "",
          expiresAt: null,
        },
      },
    },
  });
  click("Account");
  expect(
    screen.getByRole("button", {
      name: "Edit custom status",
      description: "headphones",
    }),
  ).toBeTruthy();
  expect(screen.queryByText(":headphones:")).toBeNull();
  expect(
    document.querySelector(
      '[data-sidebar-menu-option="custom"] [data-tooltip]',
    ),
  ).toBeNull();
  click("Edit custom status");
  expect(screen.getByRole("dialog", { name: "Custom status" })).toBeTruthy();
});

test("the avatar menu uses the deadline alone for a timed emoji", () => {
  const expiresAt = Date.now() + 3600000;
  fixture({
    customStatuses: true,
    cached: {
      ...identity,
      customStatus: {
        updateAt: 5,
        status: { emoji: "palm_tree", text: "", expiresAt },
      },
    },
  });
  click("Account");
  expect(
    screen.getByRole("button", {
      name: /^Until /u,
      description: "palm tree. Edit custom status",
    }),
  ).toBeTruthy();
  expect(
    document.querySelector('[data-sidebar-menu-option="custom"] small'),
  ).toBeNull();
});

test.each(["profile", "recent"])(
  "the status editor waits for %s before revealing either group",
  async (slow) => {
    const f = fixture({ customStatuses: true });
    let release!: () => void;
    const gate = new Promise<void>((done) => {
      release = done;
    });
    f.connection.readOwnCustomStatus = vi.fn(async () => {
      if (slow === "profile") await gate;
      return null;
    });
    f.connection.readRecentCustomStatuses = vi.fn(async () => {
      if (slow === "recent") await gate;
      return [
        {
          text: "In a meeting",
          emoji: "calendar",
          duration: "one_hour" as const,
        },
      ];
    });
    click("Account");
    click("Set a custom status");
    await act(async () => {});
    expect(f.connection.readOwnCustomStatus).toHaveBeenCalledOnce();
    expect(f.connection.readRecentCustomStatuses).toHaveBeenCalledOnce();
    expect(screen.queryByText("Suggestions")).toBeNull();
    expect(screen.queryByText("In a meeting")).toBeNull();
    const field = textBox("Status");
    fireEvent.change(field, { target: { value: "Typing" } });
    field.setSelectionRange(2, 2);
    expect((button("Save") as HTMLButtonElement).disabled).toBe(
      slow === "profile",
    );
    await act(async () => release());
    expect(field.value).toBe("Typing");
    expect(field.selectionStart).toBe(2);
    expect(screen.queryByText("Suggestions")).toBeNull();
    fireEvent.change(field, { target: { value: "" } });
    expect(screen.getAllByText("In a meeting")).toHaveLength(1);
    expect(screen.getByText("Suggestions")).toBeTruthy();
  },
);

test.each([
  "profile",
  "history after profile failure",
  "profile retry",
  "history retry",
])("the mounted status region announces slow reads for %s", async (slow) => {
  vi.useFakeTimers();
  try {
    const f = fixture({ customStatuses: true });
    const pending = () => new Promise<never>(() => {});
    f.connection.readOwnCustomStatus =
      slow === "profile"
        ? vi.fn(pending)
        : slow === "profile retry"
          ? vi.fn(pending).mockRejectedValueOnce(new Error())
          : slow === "history retry"
            ? vi.fn().mockResolvedValue(null)
            : vi.fn().mockRejectedValue(new Error());
    f.connection.readRecentCustomStatuses =
      slow === "history retry"
        ? vi.fn(pending).mockRejectedValueOnce(new Error())
        : slow.startsWith("profile")
          ? vi.fn().mockResolvedValue([])
          : vi.fn(pending);
    click("Account");
    click("Set a custom status");
    if (slow.endsWith("retry")) {
      await act(async () => vi.advanceTimersByTimeAsync(1500));
      click("Retry");
    }
    const region = document.querySelector(".own-status-fields .form-progress");
    await act(async () => vi.advanceTimersByTimeAsync(999));
    expect(region?.textContent).toBe("");
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(region?.textContent).toBe("Loading status…");
    fireEvent.change(textBox("Status"), { target: { value: "Typing" } });
    expect(region?.textContent).toBe("");
  } finally {
    vi.useRealTimers();
  }
});

test.each([
  { online: true, clearing: false },
  { online: true, clearing: true },
  { online: false, clearing: false },
  { online: false, clearing: true },
])(
  "keep the opening layout when history settles (initially online: $online, clearing: $clearing)",
  async ({ online, clearing }) => {
    const f = fixture({ customStatuses: true });
    let finish!: () => void;
    f.connection.readOwnCustomStatus = vi.fn().mockResolvedValue({
      duration: "",
      status: { emoji: "eyes", text: "On duty", expiresAt: null },
    });
    f.connection.readRecentCustomStatuses = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve([]);
        }),
    );
    f.connection.writeOwnCustomStatus = vi.fn(
      () => new Promise<void>(() => {}),
    );
    f.show({ online });
    click("Account");
    click("Set a custom status");
    if (!online) f.show({ online: true });
    const field = textBox("Status");
    const fields = field.closest(".own-status-fields");
    expect(fields?.hasAttribute("data-reserve-choices")).toBe(true);
    await act(async () => {});
    expect(field.value).toBe("On duty");
    expect(fields?.hasAttribute("data-reserve-choices")).toBe(true);
    expect((button("Clear status") as HTMLButtonElement).disabled).toBe(false);
    if (clearing) {
      click("Clear status");
      expect(button("Clear status").getAttribute("aria-busy")).toBe("true");
      expect(fields?.hasAttribute("data-reserve-choices")).toBe(true);
    }
    await act(async () => finish());
    expect(fields?.hasAttribute("data-reserve-choices")).toBe(clearing);
  },
);

test("reconnecting after a failed profile read disables Retry and announces the active read", async () => {
  const f = fixture({ customStatuses: true });
  f.connection.readOwnCustomStatus = vi
    .fn()
    .mockRejectedValueOnce(new Error())
    .mockImplementation(() => new Promise<never>(() => {}));
  f.connection.readRecentCustomStatuses = vi.fn().mockResolvedValue([]);
  click("Account");
  click("Set a custom status");
  const retry = await screen.findByRole("button", { name: "Retry" });
  vi.useFakeTimers();
  try {
    f.show({ online: false });
    f.show({ online: true });
    await act(async () => vi.advanceTimersByTimeAsync(1100));
    expect(retry.hasAttribute("disabled")).toBe(true);
    fireEvent.click(retry);
    expect(f.connection.readOwnCustomStatus).toHaveBeenCalledTimes(2);
    expect(
      screen.getByText("Loading status…").classList.contains("form-progress"),
    ).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

test.each(["cleared", "failed", "reconnected"])(
  "a cached status keeps the compact opening height while history waits (%s)",
  async (result) => {
    const f = fixture({
      customStatuses: true,
      cached: {
        ...identity,
        customStatus: {
          updateAt: 5,
          status: { emoji: "eyes", text: "On duty", expiresAt: null },
        },
      },
    });
    f.connection.readOwnCustomStatus =
      result !== "failed"
        ? vi.fn().mockResolvedValue(null)
        : vi.fn().mockRejectedValue(new Error());
    let finish!: () => void;
    f.connection.readRecentCustomStatuses = vi.fn(
      () =>
        new Promise<[]>((resolve) => {
          finish = () => resolve([]);
        }),
    );
    const style = document.createElement("style");
    style.textContent = ".own-status-fields { height: 194.5px; }";
    document.head.append(style);
    try {
      if (result === "reconnected") f.show({ online: false });
      click("Account");
      click("On duty");
      if (result === "reconnected") f.show({ online: true });
      const field = textBox("Status");
      const fields = field.closest<HTMLElement>(".own-status-fields");
      expect(field.value).toBe("On duty");
      await act(async () => {});
      expect(field.value).toBe(result !== "failed" ? "" : "On duty");
      expect(fields?.style.height).toBe(isMobile ? "" : "194.5px");
      await act(async () => finish());
      expect(fields?.style.height).toBe("");
    } finally {
      style.remove();
    }
  },
);

test("history arriving during profile retry keeps the draft anchored and held Enter cannot submit", async () => {
  const f = fixture({ customStatuses: true });
  let finish!: () => void;
  let retryDone!: () => void;
  f.connection.readOwnCustomStatus = vi
    .fn()
    .mockRejectedValueOnce(new Error())
    .mockImplementation(
      () =>
        new Promise<null>((resolve) => {
          retryDone = () => resolve(null);
        }),
    );
  f.connection.readRecentCustomStatuses = vi.fn(
    () =>
      new Promise<[]>((resolve) => {
        finish = () => resolve([]);
      }),
  );
  f.connection.writeOwnCustomStatus = vi.fn();
  click("Account");
  click("Set a custom status");
  input("Status", "Typing");
  const field = textBox("Status");
  const retry = await screen.findByRole("button", { name: "Retry" });
  retry.focus();
  fireEvent.click(retry);
  await act(async () => finish());
  expect(
    field.closest(".own-status-fields")?.hasAttribute("data-reserve-choices"),
  ).toBe(true);
  await act(async () => retryDone());
  expect(document.activeElement).toBe(field);
  expect(
    field.closest(".own-status-fields")?.hasAttribute("data-reserve-choices"),
  ).toBe(false);
  expect(fireEvent.keyDown(field, { key: "Enter", repeat: true })).toBe(false);
  expect(f.connection.writeOwnCustomStatus).not.toHaveBeenCalled();
  fireEvent.keyUp(field, { key: "Enter" });
  expect(fireEvent.keyDown(field, { key: "Enter" })).toBe(true);
  const form = field.closest("form");
  if (!form) throw new Error("Missing status form");
  fireEvent.submit(form);
  await waitFor(() =>
    expect(f.connection.writeOwnCustomStatus).toHaveBeenCalledOnce(),
  );
});

test("a typed draft retains the opening layout when profile fails before history", async () => {
  const f = fixture({ customStatuses: true });
  f.connection.readOwnCustomStatus = vi.fn().mockRejectedValue(new Error());
  f.connection.readRecentCustomStatuses = vi.fn(
    () => new Promise<never>(() => {}),
  );
  click("Account");
  click("Set a custom status");
  input("Status", "Typing");
  await screen.findByRole("alert");
  const field = textBox("Status");
  expect(
    field.closest(".own-status-fields")?.hasAttribute("data-reserve-choices"),
  ).toBe(true);
  expect(field.value).toBe("Typing");
});

test("retrying history before the first profile arrives does not reveal partial choices", async () => {
  const f = fixture({ customStatuses: true });
  let profile!: () => void;
  let history!: () => void;
  f.connection.readOwnCustomStatus = vi.fn(
    () =>
      new Promise<null>((resolve) => {
        profile = () => resolve(null);
      }),
  );
  f.connection.readRecentCustomStatuses = vi
    .fn()
    .mockRejectedValueOnce(new Error())
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          history = () =>
            resolve([{ text: "Break", emoji: "coffee", duration: "one_hour" }]);
        }),
    );
  click("Account");
  click("Set a custom status");
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  await act(async () => profile());
  expect(screen.queryByText("Suggestions")).toBeNull();
  await act(async () => history());
  expect(screen.getByText("Suggestions")).toBeTruthy();
  expect(screen.getByText("Recent")).toBeTruthy();
});

test("disconnecting and resuming the first reads keeps the draft reservation", async () => {
  const f = fixture({ customStatuses: true });
  f.connection.readOwnCustomStatus = vi.fn(() => new Promise<never>(() => {}));
  f.connection.readRecentCustomStatuses = vi.fn(
    () => new Promise<never>(() => {}),
  );
  click("Account");
  click("Set a custom status");
  input("Status", "Typing");
  for (const online of [false, true]) {
    f.show({ online });
    expect(
      textBox("Status")
        .closest(".own-status-fields")
        ?.hasAttribute("data-reserve-choices"),
    ).toBe(true);
    expect(textBox("Status").value).toBe("Typing");
  }
});

test("an empty profile keeps the action row reserved until history returns", async () => {
  const f = fixture({ customStatuses: true });
  f.connection.readOwnCustomStatus = vi.fn().mockResolvedValue(null);
  let finish!: () => void;
  f.connection.readRecentCustomStatuses = vi.fn(
    () =>
      new Promise<[]>((resolve) => {
        finish = () => resolve([]);
      }),
  );
  click("Account");
  click("Set a custom status");
  const clear = document.querySelector<HTMLButtonElement>(".own-status-clear");
  expect(clear?.style.visibility).toBe("hidden");
  await act(async () => {});
  expect(clear?.isConnected).toBe(true);
  expect(clear?.disabled).toBe(true);
  f.connection.writeOwnCustomStatus = vi.fn(() => new Promise<never>(() => {}));
  input("Status", "Typing");
  click("Save");
  await act(async () => finish());
  expect(clear?.isConnected).toBe(true);
  expect(clear?.style.visibility).toBe("hidden");
  expect(button("Save").getAttribute("aria-busy")).toBe("true");
});

test("an offline history retry preserves the failure and waits for an explicit retry", async () => {
  const f = fixture({ customStatuses: true });
  f.connection.readOwnCustomStatus = vi.fn().mockResolvedValue(null);
  f.connection.readRecentCustomStatuses = vi
    .fn()
    .mockRejectedValueOnce(new Error())
    .mockResolvedValue([]);
  click("Account");
  click("Set a custom status");
  const retry = await screen.findByRole("button", { name: "Retry" });
  retry.focus();
  f.show({ online: false });
  expect(retry.hasAttribute("disabled")).toBe(true);
  expect(document.activeElement).toBe(textBox("Status"));
  fireEvent.click(retry);
  f.show({ online: true });
  await act(async () => {});
  expect(button("Retry")).toBe(retry);
  expect(f.connection.readRecentCustomStatuses).toHaveBeenCalledOnce();
  click("Retry");
  await act(async () => {});
  expect(f.connection.readRecentCustomStatuses).toHaveBeenCalledTimes(2);
});

test("going offline from history Retry returns keyboard input to the draft", async () => {
  const f = fixture({ customStatuses: true });
  f.connection.readOwnCustomStatus = vi.fn().mockResolvedValue(null);
  f.connection.readRecentCustomStatuses = vi
    .fn()
    .mockRejectedValue(new Error());
  click("Account");
  click("Set a custom status");
  const retry = await screen.findByRole("button", { name: "Retry" });
  retry.focus();
  f.show({ online: false });
  await userEvent.setup().keyboard("Typing");
  expect(textBox("Status").value).toBe("Typing");
});

test("retrying a profile read keeps the feedback beside a typed draft", async () => {
  const f = fixture({ customStatuses: true });
  f.connection.readOwnCustomStatus = vi
    .fn()
    .mockRejectedValueOnce(new Error())
    .mockImplementation(() => new Promise<never>(() => {}));
  f.connection.readRecentCustomStatuses = vi.fn().mockResolvedValue([]);
  click("Account");
  click("Set a custom status");
  input("Status", "Typing");
  const retry = await screen.findByRole("button", { name: "Retry" });
  const alert = screen.getByRole("alert");
  fireEvent.click(retry);
  await act(async () => {});
  expect(screen.getByRole("alert")).toBe(alert);
  expect(retry.hasAttribute("disabled")).toBe(true);
  expect(document.activeElement).toBe(textBox("Status"));
  expect(textBox("Status").value).toBe("Typing");
  expect(f.connection.readOwnCustomStatus).toHaveBeenCalledTimes(2);
});

test("retrying history after two failures leaves the failed profile untouched", async () => {
  const f = fixture({ customStatuses: true });
  f.connection.readOwnCustomStatus = vi
    .fn()
    .mockRejectedValueOnce(new Error())
    .mockResolvedValue(null);
  f.connection.readRecentCustomStatuses = vi
    .fn()
    .mockRejectedValueOnce(new Error())
    .mockResolvedValue([]);
  click("Account");
  click("Set a custom status");
  fireEvent.click(
    await screen.findByRole("button", { name: /Retry · Recent/ }),
  );
  await act(async () => {});
  expect(f.connection.readOwnCustomStatus).toHaveBeenCalledOnce();
  expect(f.connection.readRecentCustomStatuses).toHaveBeenCalledTimes(2);
  expect(button("Retry").closest(".own-status-fields")).toBeTruthy();
  click("Retry");
  await act(async () => {});
  expect(f.connection.readOwnCustomStatus).toHaveBeenCalledTimes(2);
  expect(f.connection.readRecentCustomStatuses).toHaveBeenCalledTimes(2);
  expect(document.activeElement).toBe(textBox("Status"));
});

test("reconnection restores typing when the focused offline suggestion goes away", async () => {
  const f = fixture({ customStatuses: true });
  f.connection.readOwnCustomStatus = vi.fn(() => new Promise<never>(() => {}));
  f.connection.readRecentCustomStatuses = vi.fn(
    () => new Promise<never>(() => {}),
  );
  f.show({ online: false });
  click("Account");
  click("Set a custom status");
  const option = screen.getByRole("button", { name: /In a meeting/ });
  option.focus();
  expect(document.activeElement).toBe(option);
  f.show({ online: true });
  expect(document.activeElement).toBe(textBox("Status"));
  fireEvent.change(textBox("Status"), { target: { value: "Typing" } });
  expect(textBox("Status").value).toBe("Typing");
});

test("a failed recent list leaves suggestions usable and retries only that read", async () => {
  const f = fixture({ customStatuses: true });
  f.connection.readOwnCustomStatus = vi.fn().mockResolvedValue(null);
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  f.connection.readRecentCustomStatuses = vi
    .fn()
    .mockRejectedValueOnce(new Error())
    .mockImplementation(async () => {
      await gate;
      return [
        { text: "In a meeting", emoji: "calendar", duration: "one_hour" },
      ];
    });
  click("Account");
  click("Set a custom status");
  const suggestions = await screen.findByText("Suggestions");
  button("Retry").focus();
  click("Retry");
  expect(document.activeElement).toBe(textBox("Status"));
  expect(screen.getByText("Suggestions")).toBe(suggestions);
  await act(async () => {});
  expect(f.connection.readOwnCustomStatus).toHaveBeenCalledOnce();
  expect(f.connection.readRecentCustomStatuses).toHaveBeenCalledTimes(2);
  const keyboard = userEvent.setup();
  const choice = screen.getByRole("button", { name: /In a meeting/ });
  for (let i = 0; i < 8 && document.activeElement !== choice; i++)
    await keyboard.tab();
  expect(document.activeElement).toBe(choice);
  const field = textBox("Status");
  const reveal = vi.fn();
  Object.defineProperty(field, "scrollIntoView", { value: reveal });
  await act(async () => finish());
  expect(reveal).toHaveBeenCalledWith({ block: "nearest" });
  expect(choice.isConnected).toBe(false);
  expect(document.activeElement).toBe(textBox("Status"));
  await keyboard.keyboard("Draft");
  expect(textBox("Status").value).toBe("Draft");
});

test("a reopened status editor keeps text typed before the previous write resolves", async () => {
  const f = fixture({ customStatuses: true });
  let release!: () => void;
  const gate = new Promise<void>((done) => {
    release = done;
  });
  let stored: Awaited<ReturnType<Connection["readOwnCustomStatus"]>> = null;
  let writes = 0;
  f.connection.readOwnCustomStatus = vi.fn(async () => stored);
  f.connection.readRecentCustomStatuses = vi.fn().mockResolvedValue([]);
  f.connection.writeOwnCustomStatus = vi.fn(async (value) => {
    if (++writes === 1) await gate;
    stored = value
      ? {
          duration: value.duration ?? "",
          status: {
            emoji: value.emoji,
            text: value.text,
            expiresAt: value.expiresAt ? Date.parse(value.expiresAt) : null,
          },
        }
      : null;
  });
  const open = () => {
    click("Account");
    click("Set a custom status");
  };
  open();
  await waitFor(() =>
    expect(textBox("Status").hasAttribute("aria-busy")).toBe(false),
  );
  fireEvent.change(textBox("Status"), { target: { value: "First" } });
  click("Save");
  click("Close");
  open();
  expect(textBox("Status").readOnly).toBe(false);
  fireEvent.change(textBox("Status"), { target: { value: "Second" } });
  expect((button("Save") as HTMLButtonElement).disabled).toBe(true);
  expect(f.connection.readOwnCustomStatus).toHaveBeenCalledTimes(1);
  expect(f.connection.readRecentCustomStatuses).toHaveBeenCalledTimes(1);
  await act(async () => release());
  expect(f.connection.readRecentCustomStatuses).toHaveBeenCalledTimes(2);
  await waitFor(() =>
    expect((button("Save") as HTMLButtonElement).disabled).toBe(false),
  );
  expect(textBox("Status").value).toBe("Second");
  expect(button("Clear status")).toBeTruthy();
  click("Save");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(await f.connection.readOwnCustomStatus()).toMatchObject({
    status: { text: "Second" },
  });
  expect(writes).toBe(2);
});

test("rechecks a detached write when a reconnect occurred during its interrupted read", async () => {
  const f = fixture({ customStatuses: true });
  let interrupt!: (reason: Error) => void;
  f.connection.readOwnCustomStatus = vi
    .fn<Connection["readOwnCustomStatus"]>()
    .mockResolvedValueOnce(null)
    .mockImplementationOnce(
      () =>
        new Promise((_done, reject) => {
          interrupt = reject;
        }),
    )
    .mockResolvedValueOnce(null);
  f.connection.readRecentCustomStatuses = vi.fn().mockResolvedValue([]);
  f.connection.writeOwnCustomStatus = vi
    .fn()
    .mockRejectedValue(new TypeError("disconnected"));
  click("Account");
  click("Set a custom status");
  await waitFor(() =>
    expect(textBox("Status").hasAttribute("aria-busy")).toBe(false),
  );
  fireEvent.change(textBox("Status"), { target: { value: "First" } });
  click("Save");
  await screen.findByRole("button", { name: "Check" });
  click("Close");
  fireEvent(window, new Event("online"));
  await act(async () => interrupt(new TypeError("interrupted read")));
  expect(f.connection.readOwnCustomStatus).toHaveBeenCalledTimes(3);
  expect(f.connection.writeOwnCustomStatus).toHaveBeenCalledOnce();
});

test("shows deferred status feedback after an earlier error for a full visible interval", async () => {
  vi.useFakeTimers();
  const account = { lifetime: new AbortController().signal };
  const dialog = document.createElement("dialog");
  document.body.append(dialog);
  const { result } = renderHook(() => useWorkspaceFeedback(account, "team"));
  try {
    act(() => result.current.report("Earlier error", { tone: "error" }));
    dialog.showModal();
    act(() =>
      result.current.report("Status saved", {
        tone: "success",
        scope: "account",
      }),
    );
    expect(result.current.notice?.message).toBe("Earlier error");
    act(() => vi.advanceTimersByTime(workspaceFeedbackDuration));
    expect(result.current.notice).toBeNull();
    await act(async () => dialog.close());
    expect(result.current.notice?.message).toBe("Status saved");
    expect(result.current.notice?.shown).toBe(true);
    act(() => vi.advanceTimersByTime(workspaceFeedbackDuration));
    expect(result.current.notice?.shown).toBe(false);
  } finally {
    dialog.remove();
    cleanup();
    vi.useRealTimers();
  }
});

test("the calendar minimum follows midnight in the zone captured at opening", async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-12-24T20:59:30Z"));
    const f = fixture({ customStatuses: true, timeZone: "Europe/Moscow" });
    f.connection.readOwnCustomStatus = vi.fn().mockResolvedValue(null);
    f.connection.readRecentCustomStatuses = vi.fn().mockResolvedValue([]);
    click("Account");
    click("Set a custom status");
    await act(async () => {});
    input("Status", "Focus");
    fireEvent.click(screen.getByRole("button", { name: /Clear after/ }));
    fireEvent.click(
      screen.getByRole("option", { name: "Choose date and time" }),
    );
    const date = screen.getByLabelText<HTMLInputElement>("Date");
    expect(date.min).toBe("2026-12-24");
    f.show({}, "America/New_York");
    act(() => vi.advanceTimersByTime(30000));
    expect(date.min).toBe("2026-12-25");
    fireEvent.change(date, { target: { value: "2026-12-24" } });
    expect(date.validity.rangeUnderflow).toBe(true);
    expect(button("Save").hasAttribute("disabled")).toBe(true);
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

test("selecting a custom expiry seeds a future time when the previous half-hour has passed", async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-12-08T12:28:00Z"));
    const f = fixture({
      customStatuses: true,
      cached: { ...identity, timeZone: "UTC" },
    });
    f.connection.readOwnCustomStatus = vi.fn().mockResolvedValue(null);
    f.connection.readRecentCustomStatuses = vi.fn().mockResolvedValue([]);
    click("Account");
    click("Set a custom status");
    await act(async () => {});
    fireEvent.change(textBox("Status"), { target: { value: "Focus" } });
    function select(name: string) {
      fireEvent.click(screen.getByRole("button", { name: /Clear after/ }));
      fireEvent.click(screen.getByRole("option", { name }));
    }
    select("1 hour");
    act(() => vi.advanceTimersByTime(180000));
    select("Choose date and time");
    const date = () => screen.getByLabelText<HTMLInputElement>("Date");
    expect(date().value).toBe("2026-12-08");
    expect(button("Hours 1 PM")).toBeTruthy();
    expect(button("Minutes 00")).toBeTruthy();
    fireEvent.keyDown(button("Hours 1 PM"), { key: "ArrowDown" });
    const hours = screen.getByRole("listbox");
    fireEvent.keyDown(hours, { key: "Home" });
    fireEvent.keyDown(hours, { key: "Enter" });
    const warning = screen.getByText("Choose a future date and time.");
    expect(document.activeElement).toBe(button("Hours 12 AM"));
    for (const control of [button("Hours 12 AM"), button("Minutes 00")]) {
      expect(control.getAttribute("aria-invalid")).toBe("true");
      expect(control.getAttribute("aria-describedby")).toBe(warning.id);
    }
    const row = warning.closest(".own-status-time");
    expect(row?.contains(button("Hours 12 AM"))).toBe(true);
    expect(vi.mocked(warning.scrollIntoView).mock.contexts).toContain(row);
    Object.defineProperty(row, "offsetHeight", { value: 130 });
    vi.mocked(warning.scrollIntoView).mockClear();
    chooseTime("Minutes", "01");
    expect(vi.mocked(warning.scrollIntoView).mock.contexts).toContain(
      button("Hours 12 AM"),
    );
    expect(warning.scrollIntoView).toHaveBeenCalledWith({ block: "start" });
    chooseTime("Minutes", "00");
    chooseTime("Hours", "2 PM");
    expect(button("Hours 2 PM").hasAttribute("aria-invalid")).toBe(false);
    expect(button("Minutes 00").hasAttribute("aria-describedby")).toBe(false);
    chooseTime("Minutes", "59");
    fireEvent.change(date(), { target: { value: "" } });
    expect((button("Save") as HTMLButtonElement).disabled).toBe(true);
    chooseTime("Minutes", "37");
    fireEvent.change(date(), { target: { value: "2026-12-08" } });
    select("4 hours");
    select("Choose date and time");
    expect(button("Hours 2 PM")).toBeTruthy();
    expect(button("Minutes 37")).toBeTruthy();
    select("4 hours");
    vi.setSystemTime(new Date("2026-12-08T15:10:00Z"));
    select("Choose date and time");
    expect(button("Hours 3 PM")).toBeTruthy();
    expect(button("Minutes 30")).toBeTruthy();
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

test("retains the chosen instant through the repeated hour on a system with a text date field", async () => {
  const readType = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "type",
  )?.get;
  if (!readType) throw Error("Input type getter is unavailable.");
  vi.spyOn(HTMLInputElement.prototype, "type", "get").mockImplementation(
    function (this: HTMLInputElement) {
      return this.getAttribute("type") === "date"
        ? "text"
        : readType.call(this);
    },
  );
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-11-01T05:29:00Z"));
    const f = fixture({
      customStatuses: true,
      cached: { ...identity, timeZone: "America/New_York" },
    });
    f.connection.readOwnCustomStatus = vi.fn().mockResolvedValue(null);
    f.connection.readRecentCustomStatuses = vi.fn().mockResolvedValue([]);
    click("Account");
    click("Set a custom status");
    await act(async () => {});
    fireEvent.change(textBox("Status"), { target: { value: "Focus" } });
    fireEvent.click(screen.getByRole("button", { name: /Clear after/ }));
    fireEvent.click(
      screen.getByRole("option", { name: "Choose date and time" }),
    );
    const field = screen.getByLabelText<HTMLInputElement>("Date");
    expect(screen.getByText("For example, 2027-01-31").id).toBe(
      field.getAttribute("aria-describedby"),
    );
    expect(
      field
        .closest(".own-status-calendar")
        ?.contains(screen.getByText("For example, 2027-01-31")),
    ).toBe(true);
    field.focus();
    vi.mocked(field.scrollIntoView).mockClear();
    fireEvent.change(field, { target: { value: "2026-11-01T" } });
    const error = screen.getByText("Choose a future date and time.");
    expect(field.getAttribute("aria-describedby")).toContain(error.id);
    expect(document.activeElement).toBe(field);
    expect(vi.mocked(field.scrollIntoView).mock.contexts).toEqual([
      field.closest(".own-status-day"),
    ]);
    expect(field.value).toBe("2026-11-01T");
    expect((button("Save") as HTMLButtonElement).disabled).toBe(true);
    chooseTime("Minutes", "31");
    const time = button("Hours 1 AM").closest(".own-status-time");
    expect(time?.contains(button("Minutes 31"))).toBe(true);
    expect(
      time?.contains(screen.getByText("Choose a future date and time.")),
    ).toBe(true);
    fireEvent.change(field, { target: { value: "2026-11-01" } });
    expect(button("Hours 1 AM")).toBeTruthy();
    expect(button("Minutes 31")).toBeTruthy();
    expect((button("Save") as HTMLButtonElement).disabled).toBe(false);
    act(() => vi.advanceTimersByTime(180000));
    expect(field.value).toBe("2026-11-01");
    expect(button("Minutes 31")).toBeTruthy();
    expect((button("Save") as HTMLButtonElement).disabled).toBe(true);
    chooseTime("Minutes", "32");
    expect((button("Save") as HTMLButtonElement).disabled).toBe(false);
  } finally {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

test("selecting a saved custom expiry restores its instant in the second repeated hour", async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-10-25T12:28:00Z"));
    const at = "2026-11-01T06:45:00.000Z";
    const f = fixture({
      customStatuses: true,
      cached: { ...identity, timeZone: "America/New_York" },
    });
    f.connection.readOwnCustomStatus = vi.fn().mockResolvedValue({
      duration: "date_and_time",
      status: { emoji: "apple", text: "Focus", expiresAt: Date.parse(at) },
    });
    f.connection.readRecentCustomStatuses = vi.fn().mockResolvedValue([]);
    f.connection.writeOwnCustomStatus = vi.fn().mockResolvedValue(undefined);
    click("Account");
    click("Set a custom status");
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: /Clear after/ }));
    fireEvent.click(
      screen.getByRole("option", { name: "Choose date and time" }),
    );
    expect(screen.getByLabelText<HTMLInputElement>("Date").value).toBe(
      "2026-11-01",
    );
    fireEvent.change(textBox("Status"), { target: { value: "Focus again" } });
    click("Save");
    await act(async () => {});
    expect(f.connection.writeOwnCustomStatus).toHaveBeenCalledWith(
      expect.objectContaining({ expiresAt: at }),
    );
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

test("starts the account notice interval when workspace revocation feedback clears", () => {
  vi.useFakeTimers();
  try {
    const account = { lifetime: new AbortController().signal };
    const { result, rerender } = renderHook(
      ({ hidden }) => useWorkspaceFeedback(account, "team", hidden),
      { initialProps: { hidden: true } },
    );
    act(() =>
      result.current.report("Status saved", {
        tone: "success",
        scope: "account",
      }),
    );
    act(() => vi.advanceTimersByTime(workspaceFeedbackDuration + 20));
    expect(result.current.notice).toBeNull();
    rerender({ hidden: false });
    act(() => vi.advanceTimersByTime(workspaceFeedbackDuration - 1));
    expect(result.current.notice?.shown).toBe(true);
    act(() => vi.advanceTimersByTime(1));
    expect(result.current.notice?.shown).toBe(false);
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

test("the active team presents detached feedback from the same signed account", () => {
  const account = new AbortController();
  const connection = { lifetime: account.signal };
  const first = renderHook(() => useWorkspaceFeedback(connection, "first"));
  const report = first.result.current.report;
  first.unmount();
  act(() => report("Status saved", { tone: "success", scope: "account" }));
  const second = renderHook(() => useWorkspaceFeedback(connection, "second"));
  expect(second.result.current.notice?.message).toBe("Status saved");
  act(() =>
    second.result.current.report("Channel added to favorites", {
      tone: "success",
      check: true,
    }),
  );
  expect(second.result.current.notice?.message).toBe(
    "Channel added to favorites",
  );
  expect(second.result.current.notice?.options.check).toBe(true);
  second.unmount();
  const third = renderHook(() => useWorkspaceFeedback(connection, "third"));
  expect(third.result.current.notice?.shown).toBe(false);
  act(() => report("Status cleared", { tone: "success", scope: "account" }));
  expect(third.result.current.notice?.message).toBe("Status cleared");
  act(() => account.abort());
  act(() => report("Stale status", { tone: "success", scope: "account" }));
  expect(third.result.current.notice).toBeNull();
});

test.each(["waiting for reconnect", "reading"])(
  "a newer submission retires an older detached status check while %s",
  async (phase) => {
    const f = fixture({ customStatuses: true });
    type Status = Awaited<ReturnType<Connection["readOwnCustomStatus"]>>;
    let settle!: (status: Status) => void;
    let olderSignal: AbortSignal | undefined;
    let stored: Status = null;
    const read = vi
      .fn<Connection["readOwnCustomStatus"]>()
      .mockResolvedValueOnce(null)
      .mockImplementationOnce(async (active) => {
        olderSignal = active;
        if (phase === "waiting for reconnect")
          throw new TypeError("disconnected");
        return new Promise<Status>((done) => {
          settle = done;
        });
      })
      .mockImplementation(async () => stored);
    f.connection.readOwnCustomStatus = read;
    f.connection.readRecentCustomStatuses = vi.fn().mockResolvedValue([]);
    f.connection.writeOwnCustomStatus = vi
      .fn<Connection["writeOwnCustomStatus"]>()
      .mockRejectedValueOnce(new TypeError("response lost"))
      .mockImplementation(async (value) => {
        if (!value) throw Error("Missing status");
        stored = {
          duration: value.duration ?? "",
          status: {
            emoji: value.emoji,
            text: value.text,
            expiresAt: value.expiresAt ? Date.parse(value.expiresAt) : null,
          },
        };
      });
    const open = async () => {
      click("Account");
      click("Set a custom status");
      await waitFor(() =>
        expect(textBox("Status").hasAttribute("aria-busy")).toBe(false),
      );
    };
    await open();
    fireEvent.change(textBox("Status"), { target: { value: "First" } });
    click("Save");
    await screen.findByRole("button", { name: "Check" });
    click("Close");
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    await open();
    fireEvent.change(textBox("Status"), { target: { value: "Second" } });
    click("Save");
    await waitFor(() =>
      expect(f.announce).toHaveBeenLastCalledWith("Status saved", "success"),
    );
    expect(olderSignal?.aborted).toBe(true);
    const completed = f.announce.mock.calls.length;
    const reads = read.mock.calls.length;
    if (phase === "reading") await act(async () => settle(null));
    fireEvent(window, new Event("online"));
    await act(async () => {});
    expect(read).toHaveBeenCalledTimes(reads);
    expect(f.announce).toHaveBeenCalledTimes(completed);
    expect(f.connection.writeOwnCustomStatus).toHaveBeenCalledTimes(2);
  },
);

test.each([true, false])(
  "initial status editor focus follows keyboard navigation (%s)",
  async (keyboard) => {
    document.documentElement.toggleAttribute(
      "data-keyboard-navigation",
      keyboard,
    );
    try {
      const f = fixture({ customStatuses: true });
      f.connection.readOwnCustomStatus = vi.fn().mockResolvedValue(null);
      f.connection.readRecentCustomStatuses = vi.fn().mockResolvedValue([]);
      click("Account");
      click("Set a custom status");
      const field = textBox("Status");
      expect(document.activeElement).toBe(
        isMobile && !keyboard ? field.closest(".modal-scroll") : field,
      );
      await act(async () => {});
    } finally {
      document.documentElement.removeAttribute("data-keyboard-navigation");
    }
  },
);
