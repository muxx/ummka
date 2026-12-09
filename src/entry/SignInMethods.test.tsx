import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { targetPlatform } from "../build-platform";
import { tooltipText } from "../controls/tooltip-text.test-utils.ts";
import {
  cancelBrowserSignIn,
  signInWithBrowser,
} from "../mattermost/browser-sign-in";
import {
  dismissPasswordSignIn,
  presentPasswordSignIn,
} from "../mattermost/password-sign-in";
import { SignInMethods } from "./SignInMethods";

vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: vi.fn(async () => ({ unregister: vi.fn() })),
}));
vi.mock("../mattermost/browser-sign-in", () => ({
  cancelBrowserSignIn: vi.fn(),
  signInWithBrowser: vi.fn(),
}));
vi.mock("../mattermost/password-sign-in", () => ({
  presentPasswordSignIn: vi.fn(),
  dismissPasswordSignIn: vi.fn(),
}));
const signIn = vi.mocked(signInWithBrowser);
const cancel = vi.mocked(cancelBrowserSignIn);
const profile = {
  version: "10.10.1",
  serverUrl: "https://chat.example.test/work",
  siteName: "Test server",
  passwordIdentifiers: [],
  guestMagicLink: false,
  ssoProviders: ["gitlab" as const, "google" as const],
};
const changed = vi.fn();
function mount() {
  return render(
    <SignInMethods
      language="en"
      profile={profile}
      onAccountChanged={changed}
      onBack={vi.fn()}
    />,
  );
}
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  signIn.mockReset();
  cancel.mockReset().mockResolvedValue(true);
  changed.mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
  delete document.documentElement.dataset.appearance;
  delete document.documentElement.dataset.appearancePreference;
  delete document.documentElement.dataset.keyboardNavigation;
});
test("renders sign-in methods on WebViews without Intl.ListFormat", () => {
  vi.stubGlobal(
    "Intl",
    Object.create(Intl, { ListFormat: { value: undefined } }),
  );
  mount();
  expect(screen.getByText("GitLab")).toBeDefined();
});
const browser = test.skipIf(targetPlatform === "linux");
browser(
  "opens a server-advertised provider and rereads the account after success",
  async () => {
    signIn.mockResolvedValue("a".repeat(26));
    mount();
    fireEvent.click(screen.getByRole("button", { name: "GitLab" }));
    expect(signIn).toHaveBeenCalledWith(
      profile.serverUrl,
      "gitlab",
      expect.any(Function),
    );
    await waitFor(() =>
      expect(changed).toHaveBeenCalledExactlyOnceWith({
        serverUrl: profile.serverUrl,
        siteName: profile.siteName,
        userId: "a".repeat(26),
      }),
    );
  },
);
browser(
  "cancels once after receiving the native request ID and restores keyboard focus",
  async () => {
    let reject!: (reason: unknown) => void;
    signIn.mockImplementation(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    );
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Google" }));
    const heading = screen.getByRole("heading", {
      name: "Continue in your browser",
    });
    expect(document.activeElement).toBe(heading);
    expect(screen.getByText(tooltipText(profile.serverUrl)).textContent).toBe(
      "chat.example.test/work",
    );
    const button = screen
      .getAllByRole("button", { name: "Cancel sign-in" })
      .at(-1);
    if (!button) throw Error("Missing cancel control");
    fireEvent.click(button);
    fireEvent.click(button);
    expect(cancel).not.toHaveBeenCalled();
    await act(async () => signIn.mock.calls[0][2]("second-request"));
    expect(cancel.mock.calls).toEqual([["second-request"]]);
    await act(async () => reject({ kind: "browser", cause: "cancelled" }));
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Google" }),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  },
);
browser.each([
  [{ kind: "browser", cause: "unsupported" }, "supports secure sign-in"],
  [{ kind: "browser", cause: "unavailable" }, "open the system browser"],
  [{ kind: "browser", cause: "busy" }, "in progress"],
  [{ kind: "not_saved", revocation_confirmed: false }, "hasn’t confirmed"],
  [{ kind: "not_saved", revocation_confirmed: true }, "session was closed"],
  [
    { kind: "invalid_response", detail: "private diagnostic" },
    "verify the sign-in",
  ],
  [
    {
      kind: "server",
      error: { message: "User-visible message", detail: "private diagnostic" },
    },
    "User-visible message",
  ],
] as const)("describes a native rejection", async (error, message) => {
  signIn.mockRejectedValue(error);
  mount();
  fireEvent.click(screen.getByRole("button", { name: "GitLab" }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain(message);
  expect(alert.textContent).not.toContain("private diagnostic");
  expect(changed).not.toHaveBeenCalled();
});
browser("a different device selection returns to current context", async () => {
  signIn.mockRejectedValue({ kind: "selection_changed" });
  mount();
  fireEvent.click(screen.getByRole("button", { name: "GitLab" }));
  await waitFor(() => expect(changed).toHaveBeenCalledOnce());
});
browser(
  "closing the window before the native reservation cancels only the old dialog",
  async () => {
    let finish!: (user: string) => void;
    signIn.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const view = mount();
    fireEvent.click(screen.getByRole("button", { name: "GitLab" }));
    view.unmount();
    await act(async () => {
      signIn.mock.calls[0][2]("old-request");
      finish("old-user");
    });
    expect(cancel.mock.calls).toEqual([["old-request"]]);
    expect(changed).not.toHaveBeenCalled();
  },
);

const linux = test.skipIf(targetPlatform !== "linux");
const passwordProfile = {
  ...profile,
  passwordIdentifiers: ["email", "username"] as ("email" | "username")[],
};

linux.each([false, true])(
  "Linux explains browser-only sign-in before opening a provider (system link: %s)",
  (fromLink) => {
    const leave = vi.fn();
    render(
      <SignInMethods
        profile={profile}
        language="en"
        onAccountChanged={changed}
        onBack={leave}
        link={fromLink ? { deliveryId: "example", dismiss: leave } : undefined}
      />,
    );
    expect(
      screen.getByText(/This server only allows browser sign-in/),
    ).toBeDefined();
    expect(
      screen.getAllByText("Not yet available in Ummka for Linux"),
    ).toHaveLength(2);
    expect(screen.queryByRole("button", { name: /GitLab|Google/ })).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 1 }),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: fromLink ? "Don’t open this link" : "Cancel",
      }),
    );
    expect(leave).toHaveBeenCalledOnce();
    expect(signIn).not.toHaveBeenCalled();
  },
);
linux("Linux focuses password sign-in on a mixed-method server", () => {
  render(
    <SignInMethods
      profile={{ ...profile, passwordIdentifiers: ["email"] }}
      language="en"
      onAccountChanged={changed}
    />,
  );
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Email" }),
  );
  expect(
    screen.queryByText(/This server only allows browser sign-in/),
  ).toBeNull();
  expect(screen.queryByRole("button", { name: "GitLab" })).toBeNull();
});
linux(
  "Linux password method starts one native form and opens its saved account",
  async () => {
    document.documentElement.dataset.appearance = "dark";
    document.documentElement.dataset.appearancePreference = "dark";
    const present = vi.mocked(presentPasswordSignIn);
    let finish!: (value: {
      status: "signed_in";
      user_id: string;
      keyboard_navigation: boolean;
    }) => void;
    present.mockReset().mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(
      <SignInMethods
        profile={passwordProfile}
        language="en"
        onAccountChanged={changed}
      />,
    );
    const button = screen.getByRole("button", { name: "Email or username" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(present).toHaveBeenCalledExactlyOnceWith(
      {
        serverUrl: profile.serverUrl,
        siteName: profile.siteName,
        loginLabel: "Email or username",
        appearance: "dark",
        highContrast: false,
        keyboardNavigation: false,
        language: "en",
        passwordIdentifiers: ["email", "username"],
      },
      expect.any(Function),
    );
    expect(screen.queryByRole("textbox")).toBeNull();
    await act(async () =>
      finish({
        status: "signed_in",
        user_id: "signed-user",
        keyboard_navigation: false,
      }),
    );
    expect(changed).toHaveBeenCalledExactlyOnceWith({
      userId: "signed-user",
      serverUrl: profile.serverUrl,
      siteName: profile.siteName,
    });
  },
);

linux(
  "Linux keeps the server's LDAP field name in the method and native form",
  async () => {
    const present = vi
      .mocked(presentPasswordSignIn)
      .mockResolvedValue({ status: "back", keyboard_navigation: false });
    render(
      <SignInMethods
        profile={{
          ...profile,
          passwordIdentifiers: ["username", "ldap"],
          ldapLoginFieldName: "Employee number",
        }}
        language="en"
        onAccountChanged={changed}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Username or Employee number" }),
    );
    await waitFor(() =>
      expect(present).toHaveBeenLastCalledWith(
        expect.objectContaining({
          loginLabel: "Username or Employee number",
          passwordIdentifiers: ["username", "ldap"],
        }),
        expect.any(Function),
      ),
    );
  },
);

linux(
  "Linux passes an email-only installation profile to the native form",
  async () => {
    const present = vi
      .mocked(presentPasswordSignIn)
      .mockResolvedValue({ status: "back", keyboard_navigation: false });
    render(
      <SignInMethods
        profile={{ ...profile, passwordIdentifiers: ["email"] }}
        language="en"
        onAccountChanged={changed}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Email" }));
    await waitFor(() =>
      expect(present).toHaveBeenCalledWith(
        expect.objectContaining({
          loginLabel: "Email",
          passwordIdentifiers: ["email"],
        }),
        expect.any(Function),
      ),
    );
  },
);

linux(
  "Linux password form carries keyboard navigation and desktop contrast into GTK",
  async () => {
    document.documentElement.dataset.appearancePreference = "dark";
    document.documentElement.dataset.keyboardNavigation = "";
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("(prefers-contrast: more)"),
    }));
    const present = vi
      .mocked(presentPasswordSignIn)
      .mockResolvedValue({ status: "back", keyboard_navigation: false });
    render(
      <SignInMethods
        profile={passwordProfile}
        language="en"
        onAccountChanged={changed}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Email or username" }));
    await waitFor(() =>
      expect(present).toHaveBeenLastCalledWith(
        expect.objectContaining({
          appearance: "dark",
          highContrast: true,
          keyboardNavigation: true,
        }),
        expect.any(Function),
      ),
    );
  },
);

linux(
  "Linux password Back restores the method and Cancel respects the entry context",
  async () => {
    const present = vi.mocked(presentPasswordSignIn);
    const back = vi.fn(),
      dismiss = vi.fn();
    const common = {
      profile: passwordProfile,
      language: "en" as const,
      onAccountChanged: changed,
      onBack: back,
    };
    const page = render(<SignInMethods {...common} />);
    const button = screen.getByRole("button", { name: "Email or username" });
    present
      .mockReset()
      .mockResolvedValueOnce({ status: "back", keyboard_navigation: true })
      .mockResolvedValueOnce({ status: "back", keyboard_navigation: false })
      .mockResolvedValue({ status: "cancelled", keyboard_navigation: false });
    fireEvent.click(button);
    await waitFor(() => expect(document.activeElement).toBe(button));
    expect(
      document.documentElement.hasAttribute("data-keyboard-navigation"),
    ).toBe(true);
    expect(back).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() =>
      expect(
        document.documentElement.hasAttribute("data-keyboard-navigation"),
      ).toBe(false),
    );
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    await waitFor(() => expect(back).toHaveBeenCalledOnce());
    page.rerender(<SignInMethods {...common} restored />);
    fireEvent.click(button);
    await screen.findByText("Password sign-in canceled");
    page.rerender(
      <SignInMethods {...common} link={{ deliveryId: "incoming", dismiss }} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Email or username" }));
    await screen.findByText("The message will still open when you sign in.");
    expect(dismiss).not.toHaveBeenCalled();
    expect(back).toHaveBeenCalledOnce();
  },
);

linux(
  "Linux password presentation closes if its owner left before reservation",
  async () => {
    const present = vi.mocked(presentPasswordSignIn);
    const dismiss = vi.mocked(dismissPasswordSignIn);
    dismiss.mockReset().mockResolvedValue(true);
    present.mockReset().mockImplementation(() => new Promise(() => {}));
    const page = render(
      <SignInMethods
        profile={passwordProfile}
        language="en"
        onAccountChanged={changed}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Email or username" }));
    page.unmount();
    present.mock.calls[0][1]("old-native-request");
    expect(dismiss).toHaveBeenCalledExactlyOnceWith("old-native-request");
    expect(changed).not.toHaveBeenCalled();
  },
);
