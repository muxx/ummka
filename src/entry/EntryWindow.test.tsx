import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import * as platform from "../build-platform";
import { isAndroid } from "../build-platform";
import { AppUpdates } from "../updates/AppUpdates";
import * as updates from "../updates/client";
import { EntryWindow } from "./EntryWindow";
import { SavedServerPicker } from "./SavedServerPicker";
import { ServerSignIn } from "./ServerSignIn";

vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: vi.fn(async () => ({ unregister: vi.fn() })),
}));

afterEach(cleanup);

test("keeps content in one main landmark and Back outside the drag target", () => {
  const goBack = vi.fn();
  const { rerender } = render(
    <EntryWindow>
      <h1>Connect a server</h1>
    </EntryWindow>,
  );
  expect(
    within(screen.getByRole("main")).getByRole("heading").textContent,
  ).toBe("Connect a server");
  const mobile = ["android", "ios"].includes(
    process.env.TAURI_ENV_PLATFORM ?? "",
  );
  expect(screen.getByRole("main").closest("[data-mobile]") !== null).toBe(
    mobile,
  );
  expect(screen.queryByRole("button")).toBeNull();
  rerender(
    <EntryWindow back={{ label: "Go back", activate: goBack }}>
      <input aria-label="Server address" />
    </EntryWindow>,
  );
  const back = screen.getByRole("button", { name: "Go back" });
  expect(back.hasAttribute("data-tauri-drag-region")).toBe(false);
  expect(
    screen.getByRole("textbox").closest("[data-tauri-drag-region]"),
  ).toBeNull();
  fireEvent.click(back);
  expect(goBack).toHaveBeenCalledOnce();
});

test.skipIf(!isAndroid)(
  "only the GitHub release offers Android updates at first run",
  async () => {
    const check = vi.spyOn(updates, "checkUpdate").mockResolvedValue(null);
    const { unmount } = render(
      <AppUpdates language="en">
        <EntryWindow>Connect</EntryWindow>
      </AppUpdates>,
    );
    try {
      const button = screen.queryByRole("button", {
        name: "Check for updates",
      });
      const release = process.env.UMMKA_RELEASE_UPDATES === "1";
      expect(Boolean(button)).toBe(release);
      expect(check).toHaveBeenCalledTimes(release ? 1 : 0);
      if (button) {
        fireEvent.click(button);
        await screen.findByText(/is up to date/);
      }
    } finally {
      unmount();
      check.mockRestore();
    }
  },
);

function holdInstaller() {
  let reject!: (error: Error) => void;
  const stubs = [
    vi.spyOn(platform, "updatesFromGitHub", "get").mockReturnValue(true),
    vi.spyOn(platform, "usesMacOSOverlay", "get").mockReturnValue(!isAndroid),
    vi
      .spyOn(updates, "checkUpdate")
      .mockResolvedValue({ version: "0.1.6", downloaded: true }),
    vi.spyOn(updates, "nativeUpdateMenu").mockResolvedValue(() => {}),
    vi.spyOn(updates, "installUpdate").mockImplementation(
      () =>
        new Promise((_ok, fail) => {
          reject = fail;
        }),
    ),
  ];
  onTestFinished(() => {
    for (const stub of stubs) stub.mockRestore();
  });
  return () => reject(new Error("installer unavailable"));
}

test("the saved server picker preserves its route until update handoff is complete", async () => {
  const fail = holdInstaller();
  const close = vi.fn(),
    add = vi.fn();
  render(
    <AppUpdates language="en">
      <SavedServerPicker
        language="en"
        installations={["https://chat.example.test"]}
        currentUrl="https://chat.example.test"
        currentName="Chat"
        focusAdd={false}
        onClose={close}
        onChoose={vi.fn()}
        onAdd={add}
      />
    </AppUpdates>,
  );
  const back = screen.getByRole("button", { name: "Back to sign-in" });
  const addServer = screen.getByRole("button", { name: "Add server" });
  const trigger = await screen.findByRole("button", {
    name: isAndroid ? "Install" : "Restart",
  });
  trigger.focus();
  fireEvent.click(trigger);
  await waitFor(() => expect(updates.installUpdate).toHaveBeenCalledOnce());
  fireEvent.click(back);
  fireEvent.click(addServer);
  expect(close).not.toHaveBeenCalled();
  expect(add).not.toHaveBeenCalled();
  await act(async () => fail());
  await screen.findByRole("button", { name: "Retry" });
  fireEvent.click(addServer);
  fireEvent.click(back);
  expect(add).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});

test("the server address stays read-only until the update handoff ends", async () => {
  const fail = holdInstaller();
  render(
    <AppUpdates language="en">
      <ServerSignIn
        language="en"
        connect={vi.fn()}
        onAccountChanged={vi.fn()}
      />
    </AppUpdates>,
  );
  const address = screen.getByRole<HTMLInputElement>("textbox");
  fireEvent.change(address, { target: { value: "chat.example.test" } });
  fireEvent.click(
    await screen.findByRole("button", {
      name: isAndroid ? "Install" : "Restart",
    }),
  );
  await waitFor(() => expect(updates.installUpdate).toHaveBeenCalledOnce());
  expect(address.readOnly).toBe(true);
  fireEvent.change(address, { target: { value: "unconfirmed.example.test" } });
  expect(address.value).toBe("chat.example.test");
  await act(async () => fail());
  expect(address.readOnly).toBe(false);
  fireEvent.change(address, { target: { value: "new.example.test" } });
  expect(address.value).toBe("new.example.test");
});
