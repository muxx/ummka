import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import {
  cancelBrowserSignIn,
  signInWithBrowser,
} from "../mattermost/browser-sign-in";
import { SignInMethods } from "./SignInMethods";

vi.mock("../build-platform", async (load) => ({
  ...(await load<typeof import("../build-platform")>()),
  targetPlatform: "ios",
  isMobile: true,
  isDesktop: false,
  isAndroid: false,
  usesMacOSOverlay: false,
}));
vi.mock("../mattermost/browser-sign-in", () => ({
  cancelBrowserSignIn: vi.fn(),
  signInWithBrowser: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

function open(only = false, pendingLink = false) {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const changed = vi.fn();
  const back = vi.fn();
  const profile = {
    serverUrl: "https://chat.example.org/mattermost",
    version: "12.1.0",
    siteName: "Северное сияние",
    passwordIdentifiers: [],
    guestMagicLink: false,
    ssoProviders: only
      ? ["gitlab" as const]
      : ["gitlab" as const, "google" as const],
  };
  render(
    <SignInMethods
      language="en"
      profile={profile}
      onAccountChanged={changed}
      onBack={back}
      link={pendingLink ? { deliveryId: "incoming", dismiss: back } : undefined}
      onOtherServer={pendingLink ? back : undefined}
    />,
  );
  const button = screen.getByRole("button", {
    name: only ? "Sign in with GitLab" : "GitLab",
  });
  const attempt = () => {
    let resolve!: (user: string) => void;
    let reject!: (reason: unknown) => void;
    vi.mocked(signInWithBrowser).mockReturnValueOnce(
      new Promise<string>((done, fail) => {
        resolve = done;
        reject = fail;
      }),
    );
    fireEvent.click(button);
    const call = vi.mocked(signInWithBrowser).mock.calls.at(-1);
    if (!call?.[4]) throw Error("No progress observer");
    call[2]("current");
    return { resolve, reject, returned: call[4] };
  };
  return { changed, back, button, attempt };
}

test("iOS keeps the method focused across cancellation and ignores previous returns during retry", async () => {
  const { changed, button, attempt, back } = open();
  const first = attempt();
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(
    screen.getByRole("button", { name: "Google" }).hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(button);
  expect(signInWithBrowser).toHaveBeenCalledOnce();
  await act(async () => first.reject({ kind: "browser", cause: "cancelled" }));
  expect(document.activeElement).toBe(button);
  expect(
    document.getElementById(button.getAttribute("aria-describedby") ?? "")
      ?.textContent,
  ).toContain("canceled");
  expect(screen.getByText("Did the page show an error?")).toBeTruthy();
  // At 200% text a partially visible provider must not move on either transition.
  const focus = vi.spyOn(button, "focus");
  const second = attempt();
  expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
  focus.mockClear();
  act(() => first.returned());
  expect(screen.getByRole("button", { name: "Cancel sign-in" })).toBeTruthy();
  screen.getByRole("button", { name: "Cancel sign-in" }).focus();
  act(() => second.returned());
  expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  focus.mockRestore();
  expect(document.activeElement).toBe(button);
  expect(screen.queryByRole("button", { name: "Cancel sign-in" })).toBeNull();
  expect(button.textContent).toContain("Finishing sign-in");
  fireEvent.click(button);
  expect(signInWithBrowser).toHaveBeenCalledTimes(2);
  expect(cancelBrowserSignIn).not.toHaveBeenCalled();
  expect(back).not.toHaveBeenCalled();
  expect(changed).not.toHaveBeenCalled();
  await act(async () => second.resolve("a".repeat(26)));
  expect(changed).toHaveBeenCalledOnce();
});

test.each([
  { kind: "invalid_response" },
  { kind: "not_saved", revocation_confirmed: true },
  { kind: "not_saved", revocation_confirmed: false },
  { kind: "server", error: { status_code: 401, message: "Invalid session" } },
  { kind: "server", error: { status_code: 503, message: "Unavailable" } },
])(
  "iOS starts a fresh attempt after verification fails with $kind",
  async (failure) => {
    const { changed, attempt } = open(true);
    const first = attempt();
    act(() => first.returned());
    await act(async () => first.reject(failure));
    if (failure.kind === "not_saved") {
      expect(screen.getByRole("alert").textContent).toContain(
        failure.revocation_confirmed
          ? "session was closed"
          : "hasn’t confirmed",
      );
    }
    const retry = screen
      .getByRole("alert")
      .parentElement?.querySelector("button");
    expect(retry).toBe(document.activeElement);
    vi.mocked(signInWithBrowser).mockResolvedValueOnce("a".repeat(26));
    await act(async () => {
      if (retry) fireEvent.click(retry);
    });
    expect(signInWithBrowser).toHaveBeenCalledTimes(2);
    expect(changed).toHaveBeenCalledOnce();
  },
);

test("a pending link keeps both footer rows while the system owns sign-in", async () => {
  const { attempt, back, button } = open(true, true);
  const other = screen.getByRole("button", { name: "Another server" });
  const decline = screen.getByRole("button", { name: "Don’t open this link" });
  const request = attempt();
  function checkFooter(returned: boolean) {
    expect(screen.getAllByRole("button", { name: "Cancel sign-in" })).toContain(
      decline,
    );
    expect(decline.hasAttribute("disabled")).toBe(returned);
    expect(other.isConnected).toBe(true);
    expect(other.hasAttribute("disabled")).toBe(true);
    fireEvent.click(other);
    expect(back).not.toHaveBeenCalled();
  }
  checkFooter(false);
  decline.focus();
  act(() => request.returned());
  expect(document.activeElement).toBe(button);
  checkFooter(true);
  fireEvent.click(decline);
  expect(cancelBrowserSignIn).not.toHaveBeenCalled();
  await act(async () =>
    request.reject({ kind: "browser", cause: "cancelled" }),
  );
  expect(screen.getByRole("button", { name: "Don’t open this link" })).toBe(
    decline,
  );
  expect(other.hasAttribute("disabled")).toBe(false);
  expect(back).not.toHaveBeenCalled();
});
