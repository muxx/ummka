import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import type { OwnAccountSecurity } from "../mattermost/own-account-security.ts";
import { AccountSecuritySettings } from "./AccountSecuritySettings.tsx";
import type { TeamWorkspace } from "./AccountTeamWindow.tsx";

afterEach(cleanup);

type Props = Parameters<typeof AccountSecuritySettings>[0];
const emailAccount: OwnAccountSecurity = {
  signIn: "email",
  passwordChangedAt: Date.UTC(2026, 10, 12, 12),
  mfa: { active: false, required: false },
  signInTransfer: false,
  accessTokens: false,
  oauthApps: false,
  deactivation: false,
  deleteAccountLink: null,
};
const everything: OwnAccountSecurity = {
  ...emailAccount,
  mfa: { active: true, required: true },
  signInTransfer: true,
  accessTokens: true,
  oauthApps: true,
  deactivation: true,
  deleteAccountLink: "https://help.example.test/delete",
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function setup(
  options: {
    online?: boolean;
    reads?: Promise<OwnAccountSecurity>[];
    openInBrowser?: Props["openInBrowser"];
    language?: Props["language"];
  } = {},
) {
  const reads = [...(options.reads ?? [Promise.resolve(emailAccount)])];
  const read = vi.fn(
    (_signal?: AbortSignal) =>
      reads.shift() ?? Promise.reject(Error("No read")),
  );
  const sessionIssue = vi.fn();
  const workspace = {
    connection: { readOwnAccountSecurity: read },
    online: options.online ?? true,
    serverUrl: "https://chat.example.test/mm",
    sessionIssue,
  } as unknown as TeamWorkspace;
  const view = render(
    <AccountSecuritySettings
      workspace={workspace}
      language={options.language ?? "en"}
      openInBrowser={options.openInBrowser}
    />,
  );
  return {
    read,
    sessionIssue,
    online(next: boolean) {
      view.rerender(
        <AccountSecuritySettings
          workspace={{ ...workspace, online: next }}
          language={options.language ?? "en"}
          openInBrowser={options.openInBrowser}
        />,
      );
    },
  };
}

function row(name: string) {
  const label = screen.getByText(name, {
    selector: ".account-security__label",
  });
  const node = label.closest<HTMLElement>(".account-security__row");
  if (!node) throw Error(`Missing row ${name}`);
  return within(node);
}

test("shows one loading status, then the account's sign-in facts", async () => {
  const pending = deferred<OwnAccountSecurity>();
  setup({ reads: [pending.promise] });
  expect(screen.getByRole("status").textContent).toBe(
    "Loading sign-in details…",
  );
  await act(async () => pending.resolve(emailAccount));
  expect(
    row("Password").getByText(/For signing in with email/).textContent,
  ).toBe("For signing in with email and password. Changed Nov 12, 2026");
  expect(row("Two-factor authentication").getByText("Off")).toBeTruthy();
  expect(row("Access history")).toBeTruthy();
  expect(row("Active sessions")).toBeTruthy();
  for (const hidden of ["Sign-in method", "Integrations", "Account"])
    expect(screen.queryByText(hidden)).toBeNull();
});

test("without a browser opener the rows explain where to change them", async () => {
  setup({ reads: [Promise.resolve(everything)] });
  expect(
    await screen.findByText(
      "Change them in the chat.example.test/mm web app: Profile → Security.",
    ),
  ).toBeTruthy();
  expect(screen.queryAllByRole("button")).toEqual([]);
  expect(
    screen.getAllByRole("heading", { level: 4 }).map((h) => h.textContent),
  ).toEqual(["Sign-in", "Integrations", "Account"]);
  expect(
    row("Delete account").getByText(
      "On your administrator’s page at help.example.test",
    ),
  ).toBeTruthy();
  expect(
    row("Two-factor authentication").getByText(
      "On: a code from your app when you sign in. Required on this server",
    ),
  ).toBeTruthy();
});

test("the web app entry and direct administrator link open their advertised destinations", async () => {
  const openInBrowser = vi.fn();
  setup({ reads: [Promise.resolve(everything)], openInBrowser });
  await screen.findByText(
    "Change them in the chat.example.test/mm web app: Profile → Security.",
  );
  const expected: [string, string][] = [
    ["Open web app", "https://chat.example.test/mm/"],
    ["Go: Delete account", "https://help.example.test/delete"],
  ];
  expect(screen.getAllByRole("button").map((b) => b.ariaLabel)).toEqual(
    expected.map(([name]) => name),
  );
  for (const [name, url] of expected) {
    openInBrowser.mockClear();
    const button = screen.getByRole("button", { name });
    expect(button.getAttribute("aria-description")).toBe(
      "Opens in your browser",
    );
    fireEvent.click(button);
    expect(openInBrowser).toHaveBeenCalledExactlyOnceWith(url);
  }
});

test("a new two-factor setup opens the WebApp setup page", async () => {
  const openInBrowser = vi.fn();
  setup({ openInBrowser });
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Set up: Two-factor authentication",
    }),
  );
  expect(openInBrowser).toHaveBeenCalledWith(
    "https://chat.example.test/mm/mfa/setup",
  );
});

test("SSO accounts get a provider note and no password action", async () => {
  const openInBrowser = vi.fn();
  const reads = (["gitlab", "saml", "magic_link", null] as const).map(
    (signIn) =>
      Promise.resolve({
        ...emailAccount,
        signIn,
        passwordChangedAt: null,
        mfa: null,
      }),
  );
  const texts = [
    "Вход через GitLab — пароль меняется там",
    "Вход через SAML — пароль меняется там",
    "Вход по ссылке из письма, пароля нет",
    "Вход через внешний сервис — пароль меняется там",
  ];
  for (const [index, read] of reads.entries()) {
    setup({ reads: [read], openInBrowser, language: "ru" });
    expect(await screen.findByText(texts[index])).toBeTruthy();
    expect(row("Пароль").queryByRole("button")).toBeNull();
    expect(screen.queryByText("Двухэтапная проверка")).toBeNull();
    cleanup();
  }
});

test("offline before the first read waits for the connection", async () => {
  const view = setup({ online: false });
  expect(screen.getByRole("status").textContent).toBe(
    "You’re offline. Sign-in details will load when you reconnect.",
  );
  expect(view.read).not.toHaveBeenCalled();
  view.online(true);
  expect(await screen.findByText("Password")).toBeTruthy();
  expect(view.read).toHaveBeenCalledOnce();
});

test("going offline keeps the details and blocks opening pages", async () => {
  const openInBrowser = vi.fn();
  const view = setup({
    openInBrowser,
    reads: [Promise.resolve(emailAccount), Promise.resolve(emailAccount)],
  });
  const button = await screen.findByRole("button", {
    name: "Open web app",
  });
  view.online(false);
  expect(screen.getByRole("status").textContent).toBe(
    "You’re offline. You can open these pages when you reconnect.",
  );
  expect(button.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(button);
  expect(openInBrowser).not.toHaveBeenCalled();
  view.online(true);
  await vi.waitFor(() => expect(view.read).toHaveBeenCalledTimes(2));
});

test.each([false, true])(
  "returning from MFA setup preserves keyboard focus (focus moved: %s)",
  async (moved) => {
    const refreshed = deferred<OwnAccountSecurity>();
    const view = setup({
      openInBrowser: vi.fn(),
      reads: [
        Promise.resolve({
          ...emailAccount,
          mfa: { active: false, required: false },
        }),
        refreshed.promise,
      ],
    });
    const setupButton = await screen.findByRole("button", { name: /^Set up/ });
    setupButton.focus();
    const open = screen.getByRole("button", { name: "Open web app" });
    fireEvent.click(setupButton);
    if (moved) open.focus();
    fireEvent.focus(window);
    fireEvent.focus(window);
    expect(view.read).toHaveBeenCalledTimes(2);
    expect(setupButton.isConnected).toBe(true);
    refreshed.resolve({
      ...emailAccount,
      mfa: { active: true, required: false },
    });
    await vi.waitFor(() =>
      expect(screen.queryByRole("button", { name: /^Set up/ })).toBeNull(),
    );
    expect(document.activeElement).toBe(open);
  },
);
test("a failed read offers Retry and reads again", async () => {
  const view = setup({
    reads: [Promise.reject(TypeError("offline")), Promise.resolve(everything)],
  });
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe("Couldn’t load sign-in details");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("Personal access tokens")).toBeTruthy();
  expect(view.read).toHaveBeenCalledTimes(2);
});

test("an expired session goes to the workspace session handler", async () => {
  const view = setup({
    reads: [
      Promise.reject(
        new ResponseError(new Response(null, { status: 401 }), "Unauthorized"),
      ),
    ],
  });
  await vi.waitFor(() =>
    expect(view.sessionIssue).toHaveBeenCalledWith("unauthorized"),
  );
});

test("closing the section cancels the pending read", async () => {
  const pending = deferred<OwnAccountSecurity>();
  const view = setup({ reads: [pending.promise] });
  const signal = view.read.mock.calls[0]?.[0];
  cleanup();
  expect(signal?.aborted).toBe(true);
  pending.resolve(emailAccount);
});

test("another login never shows the previous login's details", async () => {
  const later = deferred<OwnAccountSecurity>();
  const workspace = (read: () => Promise<OwnAccountSecurity>) =>
    ({
      connection: { readOwnAccountSecurity: read },
      online: true,
      serverUrl: "https://chat.example.test/mm",
      sessionIssue: vi.fn(),
    }) as unknown as TeamWorkspace;
  const first = workspace(() => Promise.resolve(everything));
  const second = vi.fn(() => later.promise);
  const view = render(
    <AccountSecuritySettings workspace={first} language="en" />,
  );
  expect(await screen.findByText("Personal access tokens")).toBeTruthy();
  view.rerender(
    <AccountSecuritySettings workspace={workspace(second)} language="en" />,
  );
  expect(screen.queryByText("Personal access tokens")).toBeNull();
  expect(screen.getByRole("status").textContent).toBe(
    "Loading sign-in details…",
  );
  await act(async () => later.resolve(emailAccount));
  expect(second).toHaveBeenCalledOnce();
  expect(screen.getByText("Password")).toBeTruthy();
  expect(screen.queryByText("Personal access tokens")).toBeNull();
});
