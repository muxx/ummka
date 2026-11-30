import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import "../channels/workspace-dom.test-utils.ts";
import type { ChannelProfile } from "../mattermost/channel-profiles.ts";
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
}: {
  current: TeamWorkspace;
  cached?: ChannelProfile;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Account
      </button>
      {open && (
        <AccountSessionWindow
          key={current.connection.rid}
          workspace={current}
          language="en"
          accountName="Irina Severova"
          address="first.example.test/mm"
          ownProfile={cached}
          onDismiss={() => setOpen(false)}
          onTeamChoice={() => {}}
          onPresenceAnnouncement={() => {}}
        />
      )}
    </>
  );
}
function fixture(
  options: { profile?: OwnProfile; cached?: ChannelProfile } = {},
) {
  const read = vi
    .fn<Connection["readOwnProfileEditability"]>()
    .mockResolvedValue(options.profile ?? initial);
  const write = vi.fn<Connection["patchOwnProfileFields"]>();
  const connection = {
    rid: 1,
    readOwnProfileEditability: read,
    patchOwnProfileFields: write,
  } as unknown as Connection;
  const workspace = {
    userId: owner,
    connection,
    online: true,
    serverUrl: "https://first.example.test/mm",
    policy: { server: { status: "ready", value: null } },
    exit: { cleanup: null },
    sessionIssue: vi.fn(),
  } as unknown as TeamWorkspace;

  const view = render(
    <TestAccount current={workspace} cached={options.cached} />,
  );
  function show(current: Partial<TeamWorkspace>) {
    view.rerender(
      <TestAccount
        current={{ ...workspace, ...current }}
        cached={options.cached}
      />,
    );
  }
  return { read, write, view, show, sessionIssue: workspace.sessionIssue };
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
  click("Edit profile");
  await waitFor(() => expect(textBox("First name").value).toBe("Irina"));
}
function refusal(code: string, message: string) {
  return new ResponseError(
    Response.json({ status_code: 409, id: code, message }, { status: 409 }),
  );
}
const provider = "api.user.patch_user.login_provider_attribute_set.app_error";

test("reads under Account, changes selected fields only, disables duplicate activation and updates the card", async () => {
  const f = fixture();
  let confirm!: (result: ChannelProfile) => void;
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
  click("Save");
  expect(f.write.mock.calls.map(([fields]) => fields)).toEqual([
    { firstName: "Vera", position: "" },
  ]);
  expect(textBox("First name").readOnly).toBe(true);
  await act(async () =>
    confirm({ ...identity, firstName: "Vera", position: "" }),
  );
  const card = within(
    await screen.findByRole("dialog", { name: "My profile" }),
  );
  expect(card.getByText("Vera Severova")).toBeTruthy();
  expect(card.getByRole("status").textContent).toBe("Profile saved");
  expect(document.activeElement).toBe(
    card.getByRole("button", { name: "Edit profile" }),
  );
  back();
  expect(document.activeElement).toBe(button("My profile"));
  expect(f.read).toHaveBeenCalledOnce();
});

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
    if (outcome === "applied") {
      await screen.findByText("Vera Lesnaya");
      expect(screen.getByText("Profile saved")).toBeTruthy();
    } else {
      await screen.findByRole("button", { name: "Save" });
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
  },
);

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

test("keeps input offline and restores the selection when dismissing discard with Back or Escape", async () => {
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
  for (const dismiss of [() => click("Cancel"), back]) {
    dismiss();
    expect(document.activeElement).toBe(button("Keep editing"));
    back();
    expect(document.activeElement).toBe(last);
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
  expect(document.activeElement).toBe(button("Edit profile"));
  expect(f.write).not.toHaveBeenCalled();
});

test("closing or replacing the signed scope prevents a late PATCH from updating the new card", async () => {
  const f = fixture();
  let confirm!: (result: ChannelProfile) => void;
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
      readOwnProfileEditability: async () => ({
        ...initial,
        values: { ...initial.values, lastName: "North" },
      }),
    } as unknown as Connection,
    serverUrl: "https://second.example.test/mm",
  });
  expect(signal?.aborted).toBe(true);
  click("My profile");
  await screen.findByText("Irina North");
  await act(async () => confirm({ ...identity, lastName: "Lesnaya" }));
  expect(screen.queryByText("Irina Lesnaya")).toBeNull();
  expect(screen.queryByText("Profile saved")).toBeNull();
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
