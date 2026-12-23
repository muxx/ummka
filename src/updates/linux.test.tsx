import { invoke } from "@tauri-apps/api/core";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import {
  AppUpdates,
  EntryUpdateNotice,
  type SaveUpdateDrafts,
  UpdateNotice,
  UpdateSettings,
} from "./AppUpdates";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  Channel: class {
    constructor(public onmessage: (stage: string) => void) {}
  },
}));
vi.mock("../build-platform", () => ({
  targetPlatform: "linux",
  isAndroid: false,
  isMobile: false,
  usesMacOSOverlay: false,
  updatesFromGitHub: true,
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
function mount(save?: SaveUpdateDrafts, settings = false) {
  render(
    <AppUpdates language="ru">
      {settings ? (
        <UpdateSettings language="ru" saveDrafts={save} />
      ) : (
        <UpdateNotice saveDrafts={save} />
      )}
    </AppUpdates>,
  );
}
async function click(name: string) {
  fireEvent.click(await screen.findByRole("button", { name }));
}
const calls = (name: string) =>
  vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === name);
test("Linux keeps verified bytes across installer cancellation and guards drafts only at restart", async () => {
  let installed: string | null = null;
  let opens = 0;
  const version = "1.0.0";
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    switch (cmd) {
      case "installed_app_update":
        return installed;
      case "check_app_update":
        return { version, downloaded: false };
      case "download_app_update":
        return;
      case "install_app_update":
        if (++opens === 1) throw Error("no installer");
        return;
      case "restart_app_update":
        return;
      default:
        throw Error(cmd);
    }
  });
  const save = vi
    .fn<SaveUpdateDrafts>()
    .mockResolvedValueOnce("editing")
    .mockResolvedValue("ready");
  mount(save);
  await click("Скачать");
  await click("Установить");
  await click("Повторить");
  await waitFor(() => expect(opens).toBe(2));
  fireEvent.focus(window);
  await click("Установить");
  await waitFor(() => expect(opens).toBe(3));
  expect(calls("download_app_update")).toHaveLength(1);
  expect(save).not.toHaveBeenCalled();
  expect(screen.queryByText("Перезапустить")).toBeNull();
  installed = version;
  fireEvent.focus(window);
  await click("Перезапустить");
  await screen.findByText("Завершите правку сообщения");
  expect(calls("restart_app_update")).toHaveLength(0);
  await click("Повторить");
  await waitFor(() =>
    expect(calls("restart_app_update")).toEqual([
      ["restart_app_update", { version }],
    ]),
  );
});
test("a package installed externally can be restarted without network or a new download", async () => {
  vi.mocked(invoke).mockResolvedValue("1.2.0");
  mount(undefined, true);
  await screen.findByText("Ummka 1.2.0 установлена");
  await click("Проверить сейчас");
  await click("Перезапустить");
  await waitFor(() => expect(calls("restart_app_update")).toHaveLength(1));
  expect(calls("check_app_update")).toHaveLength(0);
  expect(calls("install_app_update")).toHaveLength(0);
});
test("Linux checks silently offline and allows a manual retry in settings", async () => {
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "installed_app_update") return null;
    throw Error("offline");
  });
  mount(undefined, true);
  await waitFor(() => expect(calls("check_app_update")).toHaveLength(1));
  expect(screen.queryByText("Не удалось проверить обновления")).toBeNull();
  await click("Проверить сейчас");
  await screen.findByText("Не удалось проверить обновления");
  expect(calls("check_app_update")).toHaveLength(2);
});

test("after cancellation Check now preserves a verified deb offline and finds newer releases", async () => {
  let version = "1.0.0";
  let downloaded = "";
  let offline = false;
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "installed_app_update") return null;
    if (cmd === "check_app_update") {
      if (offline) throw Error("offline");
      return { version, downloaded: downloaded === version };
    }
    if (cmd === "download_app_update") downloaded = version;
  });
  mount(undefined, true);
  await click("Скачать");
  await click("Установить");
  await waitFor(() => expect(calls("install_app_update")).toHaveLength(1));
  await click("Проверить сейчас");
  await screen.findByText("Ummka 1.0.0 загружена");
  expect(calls("check_app_update")).toHaveLength(2);
  offline = true;
  await click("Проверить сейчас");
  await screen.findByText(/Не удалось проверить обновления.*1.0.0 загружена/);
  await click("Установить");
  await waitFor(() => expect(calls("install_app_update")).toHaveLength(2));
  expect(calls("download_app_update")).toHaveLength(1);
  offline = false;
  version = "2.0.0";
  await click("Проверить сейчас");
  await screen.findByText("Доступна Ummka 2.0.0");
  expect(screen.queryByText("Установить")).toBeNull();
});

test("Check now joins an AppImage download without losing progress", async () => {
  let finish!: () => void;
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "check_app_update")
      return { version: "1.2.0", downloaded: false, appImage: true };
    if (cmd === "download_app_update")
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    return null;
  });
  render(
    <AppUpdates language="en">
      <UpdateSettings language="en" />
    </AppUpdates>,
  );
  const progress = "Downloading Ummka 1.2.0…";
  await screen.findByText(progress);
  const download = screen.getByRole("button", { name: "Download" });
  await click("Check now");
  expect(screen.getByRole("status").textContent).toBe(progress);
  expect(screen.getByRole("button", { name: "Download" })).toBe(download);
  expect(download.getAttribute("aria-disabled")).toBe("true");
  finish();
  await screen.findByRole("button", { name: "Restart" });
  expect(calls("check_app_update")).toHaveLength(1);
  expect(calls("download_app_update")).toHaveLength(1);
  expect(calls("install_app_update")).toHaveLength(1);
});

test.each(["Settings", "search"])(
  "the workspace announces AppImage installation after %s closes",
  async (cover) => {
    let finish!: () => void;
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "check_app_update")
        return { version: "1.2.0", downloaded: false, appImage: true };
      if (cmd === "install_app_update")
        return new Promise<void>((resolve) => {
          finish = resolve;
        });
      return null;
    });
    const app = (section?: "Appearance" | "Application" | "search") => (
      <AppUpdates language="en">
        <UpdateNotice
          searchLayout={section === "search" ? "screen" : undefined}
        />
        {section && section !== "search" && (
          <dialog open>
            {section === "Application" ? (
              <UpdateSettings language="en" />
            ) : (
              section
            )}
          </dialog>
        )}
      </AppUpdates>
    );
    const view = render(app(cover === "search" ? "search" : "Appearance"));
    const status = screen.getByRole("status", { hidden: true });
    await waitFor(() => expect(calls("install_app_update")).toHaveLength(1));
    await act(async () => finish());
    expect(status.textContent).toBe("");
    expect(screen.queryByRole("button", { name: "Restart" })).toBeNull();

    if (cover === "Settings") {
      view.rerender(app("Application"));
      expect(
        screen.getByText("Ummka 1.2.0 installed").closest("dialog"),
      ).toBeTruthy();
      view.rerender(app("Appearance"));
      expect(status.textContent).toBe("");
    }
    view.rerender(app());
    expect(status.textContent).toBe("");
    await screen.findByRole("button", { name: "Restart" });
    expect(status.textContent).toBe("Ummka 1.2.0 installed");
  },
);

test("closing Application during replacement hands Restart to the workspace", async () => {
  const version = "1.2.0";
  let available = false;
  let finish!: () => void;
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "check_app_update" && available)
      return { version, downloaded: false, appImage: true };
    if (cmd === "install_app_update")
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    return null;
  });
  const save = vi.fn<SaveUpdateDrafts>().mockResolvedValue("files");
  const app = (show: boolean) => (
    <AppUpdates language="en">
      <UpdateNotice saveDrafts={save} />
      {show && <UpdateSettings language="en" saveDrafts={save} />}
    </AppUpdates>
  );
  const view = render(app(true));
  await screen.findByText(/is up to date/);
  available = true;
  await click("Check now");
  await waitFor(() => expect(calls("install_app_update")).toHaveLength(1));
  view.rerender(app(false));
  finish();
  await screen.findByText("Ummka 1.2.0 installed");
  view.rerender(app(true));
  expect(screen.getAllByRole("button", { name: "Restart" })).toHaveLength(1);
  view.rerender(app(false));
  await click("Restart");
  await screen.findByText("Send or remove the attachments in your drafts");
  expect(save).toHaveBeenCalledOnce();
  expect(calls("restart_app_update")).toHaveLength(0);
  expect(calls("install_app_update")).toHaveLength(1);
});

test("the entry restart prompt carries into the workspace and checks drafts there", async () => {
  const version = "1.2.0";
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "check_app_update")
      return { version, downloaded: false, appImage: true };
    return null;
  });
  const save = vi.fn<SaveUpdateDrafts>().mockResolvedValue("files");
  const { rerender } = render(
    <AppUpdates language="en">
      <EntryUpdateNotice />
    </AppUpdates>,
  );
  await screen.findByRole("button", { name: "Restart" });
  rerender(
    <AppUpdates language="en">
      <UpdateNotice saveDrafts={save} />
    </AppUpdates>,
  );
  await click("Restart");
  await screen.findByText("Send or remove the attachments in your drafts");
  expect(save).toHaveBeenCalledOnce();
  expect(calls("check_app_update")).toHaveLength(1);
  expect(calls("restart_app_update")).toHaveLength(0);
});

test("retrying a rejected AppImage restart checks workspace drafts again", async () => {
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "check_app_update")
      return { version: "1.2.0", downloaded: false, appImage: true };
    if (cmd === "restart_app_update") throw Error("AppImage moved");
    return null;
  });
  const save = vi
    .fn<SaveUpdateDrafts>()
    .mockResolvedValueOnce("ready")
    .mockResolvedValue("editing");
  mount(save, true);
  await click("Перезапустить");
  await screen.findByText("Не удалось перезапустить Ummka");
  await click("Перезапустить ещё раз");
  await screen.findByText("Завершите правку сообщения");
  expect(save).toHaveBeenCalledTimes(2);
  expect(calls("restart_app_update")).toHaveLength(1);
  expect(calls("install_app_update")).toHaveLength(1);
});

test.each([false, true])(
  "AppImage retries verified replacement offline (failed manual check %s)",
  async (checkAgain) => {
    let downloaded = false;
    let attempts = 0;
    const version = "1.2.0";
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "installed_app_update") return attempts > 1 ? version : null;
      if (cmd === "check_app_update") {
        if (attempts) throw Error("offline");
        return { version, downloaded, appImage: true };
      }
      if (cmd === "download_app_update") downloaded = true;
      if (cmd === "install_app_update" && ++attempts === 1)
        throw Error("read only");
    });
    const save = vi.fn<SaveUpdateDrafts>().mockResolvedValue("ready");
    mount(save, true);
    await screen.findByText("Не удалось установить обновление");
    if (checkAgain) {
      await click("Проверить сейчас");
      await screen.findByText(
        "Не удалось проверить обновления. Ummka 1.2.0 загружена",
      );
    }
    await click("Повторить");
    await screen.findByText("Ummka 1.2.0 установлена");
    expect(calls("check_app_update")).toHaveLength(checkAgain ? 2 : 1);
    expect(calls("install_app_update")).toEqual([
      ["install_app_update", { version }],
      ["install_app_update", { version }],
    ]);
    expect(calls("download_app_update")).toHaveLength(1);
    expect(calls("restart_app_update")).toHaveLength(0);
    expect(save).not.toHaveBeenCalled();
    await click("Перезапустить");
    await waitFor(() => expect(calls("restart_app_update")).toHaveLength(1));
    expect(save).toHaveBeenCalledOnce();
  },
);

test.each(["retry", "offline check", "new offer"])(
  "AppImage recovers from an interrupted download with %s",
  async (action) => {
    let downloads = 0;
    let installed = false;
    const initial = "1.3.0";
    const version = action === "new offer" ? "1.4.0" : initial;
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "installed_app_update") return installed ? version : null;
      if (cmd === "check_app_update") {
        if (downloads && action !== "new offer")
          throw Error("manifest offline");
        return {
          version: downloads ? version : initial,
          downloaded: false,
          appImage: true,
        };
      }
      if (cmd === "download_app_update" && ++downloads === 1) {
        throw Error("interrupted");
      }
      if (cmd === "install_app_update") installed = true;
    });
    mount(undefined, true);
    await screen.findByText("Не удалось скачать обновление");
    expect(calls("install_app_update")).toHaveLength(0);
    if (action !== "retry") await click("Проверить сейчас");
    if (action === "offline check")
      await screen.findByText("Не удалось проверить обновления");
    if (action !== "new offer") await click("Повторить");
    await screen.findByText(`Ummka ${version} установлена`);
    expect(calls("check_app_update")).toHaveLength(action === "retry" ? 1 : 2);
    expect(calls("download_app_update")).toEqual([
      ["download_app_update", { version: initial }],
      ["download_app_update", { version }],
    ]);
    expect(calls("install_app_update")).toEqual([
      ["install_app_update", { version }],
    ]);
    expect(calls("restart_app_update")).toHaveLength(0);
  },
);

function guideFor(link: HTMLElement, language: "ru" | "en") {
  const id = link.getAttribute("href")?.slice(1) ?? "";
  const dialog = document.getElementById(id);
  const label = language === "ru" ? "Инструкции APT" : "APT instructions";
  expect(dialog?.lang).toBe(language);
  expect(
    dialog?.querySelector<HTMLElement>(`[aria-label="${label}"]`)?.tabIndex,
  ).toBe(0);
  return dialog;
}

function updateSurfaces(
  language: "en" | "ru",
  settings: boolean,
  saveDrafts?: SaveUpdateDrafts,
) {
  return (
    <AppUpdates language={language}>
      <UpdateNotice />
      {settings && (
        <UpdateSettings language={language} saveDrafts={saveDrafts} />
      )}
    </AppUpdates>
  );
}

const version = "1.2.3";
const apt = { source: "apt", id: "apt-1" };
const github = { source: "github", id: "github-1" };
const aptOffer = { version, downloaded: false, deb: apt };
const archive = { version, downloaded: true, deb: github };

test("current DEB hosts keep the original GitHub command arguments", async () => {
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "check_app_update") return { version, downloaded: false };
    return null;
  });
  mount();
  await click("Скачать");
  await click("Установить");
  expect(calls("download_app_update")).toEqual([
    ["download_app_update", { version }],
  ]);
  expect(calls("install_app_update")).toEqual([
    ["install_app_update", { version }],
  ]);
});

test.each(["ru", "en"] as const)(
  "APT shares one offer across both surfaces in %s",
  async (language) => {
    const ru = language === "ru";
    const update = ru ? "Обновить" : "Update";
    let installed: string | null = null;
    const next = { ...apt, id: "apt-2" };
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "installed_app_update") return installed;
      if (cmd === "check_app_update")
        return {
          version,
          downloaded: false,
          deb: calls(cmd).length === 1 ? apt : next,
        };
      if (cmd === "install_app_update") installed = version;
    });
    const { rerender } = render(updateSurfaces(language, false));
    const action = await screen.findByRole("button", { name: update });
    expect(screen.getByText(/1.2.3.* · APT/)).toBeTruthy();
    expect(fireEvent.keyDown(action, { key: "Enter", repeat: true })).toBe(
      false,
    );
    await click(
      ru ? "Скрыть до следующей проверки" : "Hide until the next check",
    );
    let done!: () => void;
    const save = () =>
      new Promise<"files">((resolve) => {
        done = () => resolve("files");
      });
    rerender(updateSurfaces(language, true, save));
    await click(ru ? "Проверить сейчас" : "Check now");
    await click(update);
    const restart = await screen.findByRole("button", {
      name: ru ? "Перезапустить" : "Restart",
    });
    restart.focus();
    fireEvent.click(restart);
    expect(document.activeElement).toBe(restart);
    await act(async () => done());
    expect(document.activeElement).toBe(
      await screen.findByText(ru ? "Повторить" : "Retry"),
    );
    expect(calls("restart_app_update")).toHaveLength(0);
    expect(calls("install_app_update")).toEqual([
      [
        "install_app_update",
        { version, deb: next, progress: expect.anything() },
      ],
    ]);
    expect(calls("download_app_update")).toHaveLength(0);
  },
);

test.each(["download", "install", "update"])(
  "a source change at %s requires a fresh click for the same version",
  async (step) => {
    let changed = false;
    const fromApt = step === "update";
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "installed_app_update") return null;
      if (cmd === "check_app_update")
        return {
          version,
          downloaded: !changed && step === "install",
          deb: changed === fromApt ? github : apt,
        };
      if (cmd === "install_app_update" || cmd === "download_app_update") {
        changed = true;
        throw "deb-changed";
      }
    });
    mount();
    await click(
      fromApt ? "Обновить" : step === "download" ? "Скачать" : "Установить",
    );
    await screen.findByRole("button", {
      name: fromApt ? "Скачать" : "Обновить",
    });
    expect(calls("check_app_update")).toHaveLength(2);
    const command =
      step === "download" ? "download_app_update" : "install_app_update";
    expect([
      ...calls("download_app_update"),
      ...calls("install_app_update"),
    ]).toEqual([
      [
        command,
        fromApt
          ? { version, deb: apt, progress: expect.anything() }
          : { version, deb: github },
      ],
    ]);
  },
);

test("a failed DEB recheck retires the previously downloaded offer", async () => {
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "installed_app_update") return null;
    if (cmd === "check_app_update" && calls(cmd).length === 1) return archive;
    throw "deb-permissions";
  });
  mount(undefined, true);
  await screen.findByText("Установить");
  await click("Проверить сейчас");
  await screen.findByRole("link", { name: "Инструкция по обновлению" });
  expect(screen.queryByText("Установить")).toBeNull();
  expect(screen.queryByText("Скачать")).toBeNull();
});

test.each([
  [true, true],
  [false, true],
  [true, false],
  [false, false],
] as const)(
  "retry confirms an APT install without running it again (Settings %s, inconclusive helper %s)",
  async (settings, inconclusive) => {
    let confirmed = false;
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "install_app_update" && inconclusive)
        throw "deb-confirm-install";
      if (cmd === "check_app_update") return aptOffer;
      if (cmd === "installed_app_update") {
        if (confirmed) return version;
        if (settings && calls("install_app_update").length) throw "offline";
      }
      return null;
    });
    mount(undefined, settings);
    const action = await screen.findByRole("button", { name: "Обновить" });
    action.focus();
    fireEvent.click(action);
    expect(document.activeElement).toBe(action);
    await click("Повторить");
    expect(screen.queryByText("Перезапустить")).toBeNull();
    if (settings) {
      await click("Проверить сейчас");
      await screen.findByText("Повторить");
    }
    confirmed = true;
    if (settings) fireEvent.focus(window);
    else await click("Повторить");
    await screen.findByText("Перезапустить");
    expect(calls("install_app_update")).toHaveLength(1);
    expect(calls("check_app_update")).toHaveLength(1);
    expect(calls("download_app_update")).toHaveLength(0);
  },
);

test("hiding the card survives a replacement during installation from Settings", async () => {
  let changed = false;
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "installed_app_update") return null;
    if (cmd === "check_app_update")
      return { version, downloaded: false, deb: changed ? github : apt };
    if (cmd === "install_app_update") {
      changed = true;
      throw "deb-changed";
    }
  });
  const { rerender } = render(updateSurfaces("ru", false));
  await click("Скрыть до следующей проверки");
  rerender(updateSurfaces("ru", true));
  await click("Обновить");
  await screen.findByText("Доступна Ummka 1.2.3 · GitHub");
  rerender(updateSurfaces("ru", false));
  expect(screen.queryByText("Скачать")).toBeNull();
  expect(calls("download_app_update")).toHaveLength(0);
});

test.each([true, false])(
  "Settings restores focus after changing the DEB source (APT first %s)",
  async (fromApt) => {
    let changed = false;
    let finish!: () => void;
    const wait = new Promise<void>((resolve) => {
      finish = resolve;
    });
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "installed_app_update") return null;
      if (cmd === "check_app_update") {
        if (changed) await wait;
        return {
          version,
          downloaded: false,
          deb: fromApt !== changed ? apt : github,
        };
      }
      changed = true;
      throw "deb-changed";
    });
    mount(undefined, true);
    const button = await screen.findByRole("button", {
      name: fromApt ? "Обновить" : "Скачать",
    });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(calls("check_app_update")).toHaveLength(2));
    const check = screen.getByRole("button", { name: "Проверить сейчас" });
    expect(document.activeElement).toBe(check);
    fireEvent.click(check);
    await act(async () => finish());
    await screen.findByRole("button", {
      name: fromApt ? "Скачать" : "Обновить",
    });
    expect(document.activeElement).toBe(check);
    expect(calls("check_app_update")).toHaveLength(2);
  },
);

test.each(["deb-unconfigured", "deb-permissions", "deb-held"])(
  "a replacement with %s retires the action on both surfaces",
  async (reason) => {
    const setup = reason === "deb-unconfigured";
    const label = setup ? "How to set up APT" : "Update instructions";
    let changed = false;
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "installed_app_update") return null;
      if (cmd === "check_app_update") {
        if (changed) throw reason;
        return aptOffer;
      }
      if (cmd === "install_app_update") {
        changed = true;
        throw "deb-changed";
      }
    });
    const { rerender } = render(updateSurfaces("en", false));
    await click("Update");
    for (const settings of [false, true]) {
      if (settings) rerender(updateSurfaces("en", true));
      const link = await screen.findByRole("link", { name: label });
      expect(link.parentElement?.textContent).toContain(
        setup
          ? "setup is incomplete"
          : reason === "deb-held"
            ? "on hold"
            : "check permissions",
      );
      expect(screen.queryByText("Update")).toBeNull();
      expect(screen.queryByText("Download")).toBeNull();
      expect(screen.queryAllByText("Check now")).toHaveLength(
        settings || reason === "deb-permissions" ? 1 : 0,
      );
      expect(guideFor(link, "en")?.textContent).toContain(
        setup ? "key fingerprint" : "leave the hold in place",
      );
    }
    expect(calls("download_app_update")).toHaveLength(0);
  },
);

test.each(["current", "offline"])(
  "Settings owns the DEB replacement result without an offer (%s)",
  async (result) => {
    let changed = false;
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "installed_app_update") return null;
      if (cmd === "check_app_update") {
        if (!changed) return aptOffer;
        if (result === "offline") throw "offline";
        return null;
      }
      if (cmd === "install_app_update") {
        changed = true;
        throw "deb-changed";
      }
    });
    const { rerender } = render(updateSurfaces("en", true));
    const button = await screen.findByRole("button", { name: "Update" });
    button.focus();
    fireEvent.click(button);
    const message =
      result === "offline" ? /Couldn’t check for updates/ : /is up to date/;
    await waitFor(() => expect(screen.getAllByText(message)).toHaveLength(1));
    expect(
      screen.queryByRole("button", { name: "Hide until the next check" }),
    ).toBeNull();
    const check = screen.getByRole("button", { name: "Check now" });
    expect(document.activeElement).toBe(check);
    expect(fireEvent.keyDown(check, { key: "Enter", repeat: true })).toBe(
      false,
    );
    rerender(updateSurfaces("en", false));
    await screen.findByText(message);
    expect(calls("check_app_update")).toHaveLength(2);
  },
);

test("holding Enter through the permissions check does not dismiss the pending card", async () => {
  let finish!: () => void;
  const wait = new Promise<void>((resolve) => {
    finish = resolve;
  });
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "installed_app_update") return null;
    if (cmd === "check_app_update" && calls(cmd).length === 1)
      throw "deb-permissions";
    await wait;
    return aptOffer;
  });
  mount();
  const button = await screen.findByRole("button", {
    name: "Проверить сейчас",
  });
  button.focus();
  fireEvent.click(button);
  await screen.findByText("Проверяем обновления…");
  const hide = screen.getByRole("button", {
    name: "Скрыть до следующей проверки",
  });
  expect(document.activeElement).toBe(hide);
  expect(fireEvent.keyDown(hide, { key: "Enter", repeat: true })).toBe(false);
  await act(async () => finish());
  await screen.findByText("Обновить");
});

test.each(["same", "changed", "unknown"])(
  "offline GitHub check uses only a confirmed archive (%s)",
  async (state) => {
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd !== "check_app_update") return null;
      if (calls(cmd).length === 1) return archive;
      if (state === "unknown") throw "offline";
      return {
        version,
        downloaded: true,
        cached: true,
        deb: state === "same" ? github : { ...github, id: "other" },
      };
    });
    mount(undefined, true);
    await screen.findByText("Установить");
    await click("Проверить сейчас");
    await screen.findByText(/Не удалось проверить обновления/);
    if (state === "same") {
      const install = screen.getByText("Установить");
      install.focus();
      await act(async () => {
        fireEvent.click(install);
      });
      expect(document.activeElement).toBe(install);
      expect(calls("install_app_update")).toEqual([
        ["install_app_update", { version, deb: github }],
      ]);
    } else expect(screen.queryByText("Установить")).toBeNull();
    expect(calls("download_app_update")).toHaveLength(0);
  },
);

test.each([
  [true, aptOffer, "Обновить"],
  [false, aptOffer, "Обновить"],
  [true, archive, "Установить"],
  [false, archive, "Установить"],
] as const)(
  "a hold retires the action (Settings %s, offer %j)",
  async (settings, offer, action) => {
    const fresh = { ...offer, deb: { ...offer.deb, id: "after-hold" } };
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "check_app_update")
        return calls(cmd).length === 1 ? offer : fresh;
      if (cmd === "install_app_update") throw "deb-held";
      return null;
    });
    mount(undefined, settings);
    await click(action);
    const link = await screen.findByRole("link", {
      name: "Инструкция по обновлению",
    });
    expect(guideFor(link, "ru")?.textContent).toContain("оставьте блокировку");
    expect(screen.queryByText(action)).toBeNull();
    expect(screen.queryByText("Повторить")).toBeNull();
    expect(calls("download_app_update")).toHaveLength(0);
    expect(calls("install_app_update")).toHaveLength(1);
    if (settings) {
      await click("Проверить сейчас");
      await screen.findByText(action);
      expect(calls("install_app_update")).toHaveLength(1);
      await click(action);
      expect(calls("install_app_update")[1]?.[1]).toMatchObject({
        version,
        deb: fresh.deb,
      });
    }
  },
);

test.each([false, true])(
  "daily checks preserve only the same DEB action (Settings %s)",
  async (settings) => {
    let offer = github;
    vi.mocked(invoke).mockImplementation(async (cmd) =>
      cmd === "check_app_update"
        ? { version, downloaded: false, deb: offer }
        : null,
    );
    mount(undefined, settings);
    const button = await screen.findByRole("button", { name: "Скачать" });
    button.focus();
    const clock = vi.spyOn(Date, "now");
    try {
      for (const next of [github, apt]) {
        offer = next;
        fireEvent.keyDown(button, { key: " " });
        clock.mockReturnValue(Date.now() + 86400001);
        await act(async () => {
          fireEvent(document, new Event("visibilitychange"));
        });
        expect(button.isConnected).toBe(next === github);
        if (next === github) expect(document.activeElement).toBe(button);
      }
      fireEvent.keyUp(button, { key: " " });
      expect(calls("install_app_update")).toHaveLength(0);
      await click("Обновить");
      expect(calls("install_app_update")).toHaveLength(1);
    } finally {
      clock.mockRestore();
    }
  },
);

test.each([true, false])(
  "a daily result removing the open guide returns to the workspace (opener present %s)",
  async (present) => {
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "check_app_update" && calls(cmd).length === 1)
        throw "deb-permissions";
      return null;
    });
    const view = (editor: boolean) => (
      <AppUpdates language="en">
        <section>
          <button type="button" data-window-focus-target>
            Profile
          </button>
          {editor && <input aria-label="Editor" />}
          <UpdateNotice />
        </section>
      </AppUpdates>
    );
    const { rerender } = render(view(true));
    const link = await screen.findByRole("link");
    screen.getByRole("textbox").focus();
    link.focus();
    const dialog = guideFor(link, "en") as HTMLDialogElement;
    dialog.open = true;
    dialog.close = () => {
      dialog.open = false;
    };
    dialog.querySelector("button")?.focus();
    expect(dialog.contains(document.activeElement)).toBe(true);
    if (!present) rerender(view(false));
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 86400001);
    try {
      await act(async () => {
        fireEvent(document, new Event("visibilitychange"));
      });
      expect(link.isConnected).toBe(false);
      expect(document.activeElement).toBe(
        present ? screen.getByRole("textbox") : screen.getByText("Profile"),
      );
    } finally {
      clock.mockRestore();
    }
  },
);

test("Space held on Check now cannot restart an external DEB upgrade", async () => {
  let installed: string | null = null;
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "check_app_update") throw "deb-permissions";
    if (cmd === "installed_app_update") return installed;
  });
  mount();
  const check = await screen.findByRole("button", { name: "Проверить сейчас" });
  check.focus();
  fireEvent.keyDown(check, { key: " " });
  installed = version;
  fireEvent.focus(window);
  const restart = await screen.findByText("Перезапустить");
  expect(check.isConnected).toBe(false);
  fireEvent.keyUp(document.activeElement ?? document.body, { key: " " });
  expect(calls("restart_app_update")).toHaveLength(0);
  fireEvent.click(restart);
  await waitFor(() =>
    expect(calls("restart_app_update")).toEqual([
      ["restart_app_update", { version }],
    ]),
  );
});

test("Check now can get a fresh offer after an unconfirmed install rolls back", async () => {
  const fresh = { ...aptOffer, version: "1.2.4", deb: { ...apt, id: "next" } };
  let rollback = false;
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "check_app_update") return rollback ? fresh : aptOffer;
    if (
      cmd === "installed_app_update" &&
      !rollback &&
      calls("install_app_update").length
    )
      throw "offline";
    return null;
  });
  mount(undefined, true);
  await click("Обновить");
  await screen.findByText("Повторить");
  rollback = true;
  await click("Повторить");
  expect(calls("check_app_update")).toHaveLength(1);
  await click("Проверить сейчас");
  await screen.findByText("Доступна Ummka 1.2.4 · APT");
  expect(calls("install_app_update")).toHaveLength(1);
  await click("Обновить");
  expect(calls("install_app_update")[1]?.[1]).toEqual({
    version: fresh.version,
    deb: fresh.deb,
    progress: expect.anything(),
  });
});

test("holding Space on confirmation Retry cannot start a new offer check", async () => {
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd !== "check_app_update") return null;
    if (calls(cmd).length === 1) return aptOffer;
    throw "offline";
  });
  mount();
  await click("Обновить");
  const retry = await screen.findByRole("button", { name: "Повторить" });
  retry.focus();
  fireEvent.keyDown(retry, { key: " " });
  const tomorrow = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 86400001);
  try {
    await act(async () => {
      fireEvent(document, new Event("visibilitychange"));
    });
  } finally {
    tomorrow.mockRestore();
  }
  expect(retry.isConnected).toBe(false);
  fireEvent.keyUp(document.activeElement ?? document.body, { key: " " });
  expect(calls("check_app_update")).toHaveLength(2);
  await click("Повторить");
  await waitFor(() => expect(calls("check_app_update")).toHaveLength(3));
});

test.each(["ru", "en"] as const)(
  "one APT operation follows the user between Settings and the card in %s",
  async (language) => {
    const ru = language === "ru";
    let finish!: () => void;
    let installed = false;
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "check_app_update") return aptOffer;
      if (cmd === "installed_app_update") return installed ? version : null;
      if (cmd === "install_app_update")
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
    });
    const { rerender } = render(updateSurfaces(language, true));
    const update = ru ? "Обновить" : "Update";
    await click(update);
    await screen.findByText(
      ru
        ? "Подтвердите обновление в системном окне"
        : "Confirm the update in the system dialog",
    );
    const { progress } = (calls("install_app_update")[0]?.[1] ?? {}) as {
      progress: { onmessage: (s: string) => void };
    };
    for (const [stage, rus, eng] of [
      ["checking", "Проверяем пакеты…", "Checking packages…"],
      ["downloading", "Загружаем Ummka 1.2.3…", "Downloading Ummka 1.2.3…"],
      ["installing", "Идёт установка…", "Installing update…"],
      ["verifying", "Проверяем установку…", "Verifying installation…"],
    ] as const) {
      act(() => progress.onmessage(stage));
      for (const settings of [false, true]) {
        rerender(updateSurfaces(language, settings));
        expect(await screen.findByText(ru ? rus : eng)).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: update }));
        if (settings)
          fireEvent.click(
            screen.getByRole("button", {
              name: ru ? "Проверить сейчас" : "Check now",
            }),
          );
      }
    }
    expect(calls("check_app_update")).toHaveLength(1);
    expect(calls("install_app_update")).toHaveLength(1);
    expect(calls("download_app_update")).toHaveLength(0);
    installed = true;
    await act(async () => finish());
    act(() => progress.onmessage("downloading"));
    expect(
      await screen.findByRole("button", {
        name: ru ? "Перезапустить" : "Restart",
      }),
    ).toBeTruthy();
  },
);

test("dismissing the authorization prompt waits for another click", async () => {
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "check_app_update") return aptOffer;
    if (cmd === "install_app_update") throw "deb-cancelled";
    return null;
  });
  mount();
  await click("Обновить");
  await screen.findByText("Обновление отменено");
  expect(calls("install_app_update")).toHaveLength(1);
  await click("Обновить");
  expect(calls("install_app_update")).toHaveLength(2);
  expect(calls("download_app_update")).toHaveLength(0);
});

test.each([true, false])(
  "only an automatic check of the same APT offer preserves cancellation (Settings %s)",
  async (settings) => {
    let next = aptOffer;
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "check_app_update") return next;
      if (cmd === "install_app_update") throw "deb-cancelled";
      return null;
    });
    mount(undefined, settings);
    await click("Обновить");
    await screen.findByText("Обновление отменено");
    const clock = vi.spyOn(Date, "now");
    async function tomorrow() {
      clock.mockReturnValue(Date.now() + 86400001);
      await act(async () => {
        fireEvent(document, new Event("visibilitychange"));
      });
    }
    try {
      await tomorrow();
      expect(calls("check_app_update")).toHaveLength(2);
      expect(screen.getByText("Обновление отменено")).toBeTruthy();
      if (settings) await click("Проверить сейчас");
      else {
        next = { ...aptOffer, deb: { ...apt, id: "new" } };
        await tomorrow();
      }
      await screen.findByText("Доступна Ummka 1.2.3 · APT");
      expect(calls("install_app_update")).toHaveLength(1);
    } finally {
      clock.mockRestore();
    }
  },
);

test.each([
  ["deb-invalid", "подпись"],
  ["deb-identity", "Источник или версия"],
  ["deb-unknown", "подтвердить установку"],
  ["deb-conflict", "возможные конфликты"],
  ["deb-interrupted", "Предыдущая установка"],
  ["deb-dependencies", "подобрать или скачать зависимости"],
  ["deb-missing", "Пакет не найден"],
  ["deb-apt", "Проверьте причину"],
] as const)(
  "after %s a new check must precede another installation",
  async (failure, message) => {
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "check_app_update") return aptOffer;
      if (cmd === "install_app_update") throw failure;
      return null;
    });
    mount();
    await click("Обновить");
    await screen.findByText(new RegExp(message));
    await screen.findByRole("link", { name: "Инструкция по обновлению" });
    expect(screen.queryByText(/GitHub|Перезапустить/)).toBeNull();
    await click(
      ["deb-invalid", "deb-identity", "deb-unknown"].includes(failure)
        ? "Проверить сейчас"
        : "Повторить",
    );
    await screen.findByText("Обновить");
    expect(calls("check_app_update")).toHaveLength(2);
    expect(calls("install_app_update")).toHaveLength(1);
  },
);

test.each(["deb-space", "deb-network", "deb-authorization"])(
  "retry after %s needs a user action",
  async (failure) => {
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "check_app_update") return aptOffer;
      if (cmd === "install_app_update") throw failure;
      return null;
    });
    for (const settings of [false, true]) {
      vi.mocked(invoke).mockClear();
      const view = render(updateSurfaces("en", settings));
      await click("Update");
      await screen.findByRole("link", { name: "Update instructions" });
      expect(screen.queryByText(/GitHub|Restart/)).toBeNull();
      expect(calls("install_app_update")).toHaveLength(1);
      await click("Retry");
      await screen.findByText("Retry");
      expect(calls("install_app_update").map(([, args]) => args)).toEqual([
        { version, deb: apt, progress: expect.anything() },
        { version, deb: apt, progress: expect.anything() },
      ]);
      expect(calls("check_app_update")).toHaveLength(1);
      view.unmount();
    }
  },
);

test.each([true, false, null])(
  "a busy package manager never retries by itself (lock %s)",
  async (locked) => {
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "check_app_update") return aptOffer;
      if (cmd === "install_app_update") throw "deb-busy";
      if (cmd === "deb_installer_busy") return locked;
      return null;
    });
    mount();
    await click("Обновить");
    await screen.findByText(
      locked === null
        ? /Менеджер пакетов занят/
        : locked
          ? /Другая программа/
          : /Теперь можно повторить/,
    );
    const retry = await screen.findByRole("button", { name: "Повторить" });
    expect(calls("install_app_update")).toHaveLength(1);
    fireEvent.click(retry);
    expect(calls("install_app_update")).toHaveLength(locked ? 1 : 2);
  },
);

test("late lock results cannot replace an external upgrade", async () => {
  let finish!: (value: boolean) => void;
  let installed = false;
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "check_app_update") return aptOffer;
    if (cmd === "installed_app_update" && installed) return version;
    if (cmd === "install_app_update") throw "deb-busy";
    if (cmd === "deb_installer_busy")
      return new Promise<boolean>((resolve) => {
        finish = resolve;
      });
    return null;
  });
  mount();
  await click("Обновить");
  await waitFor(() => expect(calls("deb_installer_busy")).toHaveLength(1));
  await screen.findByText(/Другая программа/);
  installed = true;
  fireEvent.focus(window);
  await screen.findByText("Перезапустить");
  await act(async () => finish(false));
  expect(screen.getByText("Перезапустить")).toBeTruthy();
  expect(calls("install_app_update")).toHaveLength(1);
});

test("daily check keeps recovery only for the same APT action", async () => {
  const clock = vi.spyOn(Date, "now");
  try {
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "check_app_update")
        return calls(cmd).length < 3
          ? aptOffer
          : { ...aptOffer, deb: { ...apt, id: "new" } };
      if (cmd === "install_app_update") throw "deb-space";
      return null;
    });
    mount();
    await click("Обновить");
    await screen.findByText(/Освободите место/);
    async function day() {
      clock.mockReturnValue(Date.now() + 86400000);
      await act(async () => {
        fireEvent(document, new Event("visibilitychange"));
      });
    }
    await day();
    expect(screen.getByText(/Освободите место/)).toBeTruthy();
    await day();
    await screen.findByText("Обновить");
    expect(calls("install_app_update")).toHaveLength(1);
  } finally {
    clock.mockRestore();
  }
});

test("Settings cannot replace a busy APT action by checking again", async () => {
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "check_app_update") return aptOffer;
    if (cmd === "install_app_update") throw "deb-busy";
    if (cmd === "deb_installer_busy") return true;
    return null;
  });
  mount(undefined, true);
  await click("Обновить");
  await screen.findByText(/Другая программа/);
  const check = screen.getByRole("button", { name: "Проверить сейчас" });
  await act(async () => {
    fireEvent.click(check);
  });
  expect(calls("check_app_update")).toHaveLength(1);
  expect(check.getAttribute("aria-disabled")).toBe("true");
  expect(screen.queryByText("Обновить")).toBeNull();
});

test.each(["en", "ru"] as const)(
  "recovery guide covers package configuration and authorization in %s",
  async (language) => {
    const settings = language === "en";
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "check_app_update") return aptOffer;
      if (cmd === "install_app_update")
        throw settings ? "deb-authorization" : "deb-interrupted";
      return null;
    });
    render(updateSurfaces(language, settings));
    await click(settings ? "Update" : "Обновить");
    const guide = guideFor(await screen.findByRole("link"), language);
    expect(guide?.textContent).toContain("dpkg --audit");
    expect(guide?.textContent).toMatch(
      /sudo apt update.*apt-cache policy ummka.*sudo apt install --only-upgrade --no-remove --no-install-recommends ummka:amd64/s,
    );
  },
);

test.each(["ru", "en"] as const)(
  "a policy conflict while checking does not imply package removal in %s",
  async (language) => {
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "check_app_update") throw "deb-conflict";
      return null;
    });
    render(updateSurfaces(language, language === "en"));
    await screen.findByText(
      language === "ru" ? /настройки APT/ : /APT configuration/,
    );
    expect(screen.queryByText(/удалить пакеты|would remove/)).toBeNull();
    expect(calls("install_app_update")).toHaveLength(0);
  },
);

test.each([true, false])(
  "a press on disabled Retry cannot authorize an update (Settings %s)",
  async (settings) => {
    let release!: (value: boolean) => void;
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "check_app_update") return aptOffer;
      if (cmd === "install_app_update") throw "deb-busy";
      if (cmd === "deb_installer_busy")
        return new Promise<boolean>((resolve) => {
          release = resolve;
        });
      return null;
    });
    mount(undefined, settings);
    await click("Обновить");
    const retry = await screen.findByRole("button", { name: "Повторить" });
    await waitFor(() => expect(calls("deb_installer_busy")).toHaveLength(1));
    retry.focus();
    fireEvent.pointerDown(retry);
    await act(async () => release(false));
    await screen.findByText(/Теперь можно/);
    expect(document.activeElement).toBe(retry);
    fireEvent.pointerUp(retry);
    fireEvent.click(retry, { detail: 1 });
    expect(calls("install_app_update")).toHaveLength(1);
    fireEvent.pointerDown(retry);
    fireEvent.pointerUp(retry);
    fireEvent.click(retry, { detail: 1 });
    expect(calls("install_app_update")).toHaveLength(2);
  },
);

test("manifest transport failures do not suggest APT recovery", async () => {
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "check_app_update") throw "deb-manifest";
    return null;
  });
  const view = render(updateSurfaces("ru", false));
  await waitFor(() => expect(calls("check_app_update")).toHaveLength(1));
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.queryByText("Не удалось проверить обновления")).toBeNull();
  view.rerender(updateSurfaces("ru", true));
  await click("Проверить сейчас");
  await screen.findByText("Не удалось проверить обновления");
  expect(screen.queryByRole("link")).toBeNull();
  expect(calls("install_app_update")).toHaveLength(0);
});

test.each(["startup", "manual", "install"])(
  "index errors at %s stop before downloading",
  async (stage) => {
    for (const settings of [false, true])
      for (const failure of [
        "deb-invalid",
        "deb-index-unavailable",
        "deb-space",
      ]) {
        vi.mocked(invoke)
          .mockClear()
          .mockImplementation(async (cmd) => {
            if (cmd === "check_app_update") {
              if (stage === "install") return aptOffer;
              if (stage === "manual" && calls(cmd).length === 1)
                throw "deb-permissions";
              throw failure;
            }
            if (cmd === "install_app_update") throw failure;
            return null;
          });
        const view = render(updateSurfaces(settings ? "en" : "ru", settings));
        const check = settings ? "Check now" : "Проверить сейчас";
        if (stage === "manual") {
          await waitFor(() =>
            expect(calls("check_app_update")).toHaveLength(1),
          );
          await click(check);
        }
        if (stage === "install") await click(settings ? "Update" : "Обновить");
        const signature = failure === "deb-invalid";
        const space = failure === "deb-space";
        await screen.findByText(
          space
            ? settings
              ? /Free up disk space/
              : /Освободите место/
            : signature
              ? settings
                ? /signature, file size, checksum and repository metadata validity/
                : /подпись, размер, контрольную сумму и срок действия/
              : settings
                ? /Can’t reach the APT repository/
                : /Сервер APT недоступен/,
        );
        if (failure !== "deb-index-unavailable")
          expect(screen.queryByText(/GitHub/)).toBeNull();
        const before = calls("check_app_update").length;
        await click(
          failure === "deb-index-unavailable"
            ? settings
              ? "Check GitHub"
              : "Проверить на GitHub"
            : signature
              ? check
              : settings
                ? "Retry"
                : "Повторить",
        );
        const reuse = space && stage === "install";
        await waitFor(() =>
          expect(calls("check_app_update")).toHaveLength(
            reuse ? before : before + 1,
          ),
        );
        expect(calls("download_app_update")).toHaveLength(0);
        expect(calls("install_app_update")).toHaveLength(
          reuse ? 2 : stage === "install" ? 1 : 0,
        );
        view.unmount();
      }
  },
);
for (const settings of [false, true]) {
  test.each(["ru", "en"] as const)(
    `GitHub lookup, consent and restart in %s (settings=${settings})`,
    async (language) => {
      const ru = language === "ru";
      let installed = false;
      vi.mocked(invoke).mockImplementation(async (cmd, args) => {
        if (cmd === "installed_app_update" && installed) return version;
        if (cmd === "check_app_update") {
          if (!args) throw "deb-index-unavailable";
          expect(args).toEqual({ github: true });
          return aptOffer;
        }
        if (cmd === "install_app_update") installed = true;
        return null;
      });
      render(updateSurfaces(language, settings));
      await click(ru ? "Проверить на GitHub" : "Check GitHub");
      await screen.findByText(
        ru
          ? "На GitHub доступна Ummka 1.2.3"
          : "Ummka 1.2.3 is available on GitHub",
      );
      expect(calls("check_app_update")).toHaveLength(2);
      expect(calls("install_app_update")).toHaveLength(0);
      await click(ru ? "Обновить с GitHub" : "Update from GitHub");
      await screen.findByText(ru ? "Перезапустить" : "Restart");
      expect(calls("install_app_update").map(([, args]) => args)).toEqual([
        { version, deb: apt, github: true, progress: expect.anything() },
      ]);
      expect(calls("download_app_update")).toHaveLength(0);
    },
  );

  test.each([
    ["deb-archive-offline", "deb-network"],
    ["deb-archive-offline", "deb-github-download"],
    ["deb-index-unavailable", "deb-github-download"],
  ] as const)(
    `GitHub transfer after %s fails with %s and checks APT again (settings=${settings})`,
    async (error, failure) => {
      vi.mocked(invoke).mockImplementation(async (cmd, args) => {
        if (cmd === "check_app_update") return aptOffer;
        if (cmd === "install_app_update")
          throw (args as { github?: boolean }).github ? failure : error;
        return null;
      });
      render(updateSurfaces("en", settings));
      await click("Update");
      if (error === "deb-index-unavailable") await click("Check GitHub");
      await click("Update from GitHub");
      if (failure === "deb-github-download") {
        await screen.findByText(/Couldn’t download Ummka from GitHub/);
        expect(screen.queryByText(/Refresh the APT package lists/)).toBeNull();
      }
      expect(calls("install_app_update").map(([, args]) => args)).toEqual([
        { version, deb: apt, progress: expect.anything() },
        { version, deb: apt, github: true, progress: expect.anything() },
      ]);
      await click("Retry");
      await screen.findByText("Update");
      expect(calls("check_app_update")).toHaveLength(
        error === "deb-index-unavailable" ? 3 : 2,
      );
      expect(calls("check_app_update").at(-1)?.[1]).toBeUndefined();
      expect(calls("install_app_update")).toHaveLength(2);
      expect(screen.queryByText(/GitHub|Restart/)).toBeNull();
    },
  );
}

test("a hidden card stays hidden until the GitHub installation starts", async () => {
  let finish = () => {};
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === "check_app_update") {
      if (!args) throw "deb-index-unavailable";
      return aptOffer;
    }
    if (cmd === "install_app_update")
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    return null;
  });
  const view = render(updateSurfaces("en", false));
  await screen.findByText("Check GitHub");
  await click("Hide until the next check");
  view.rerender(updateSurfaces("en", true));
  await click("Check GitHub");
  await screen.findByText("Update from GitHub");
  view.rerender(updateSurfaces("en", false));
  expect(screen.queryByText(/GitHub/)).toBeNull();
  view.rerender(updateSurfaces("en", true));
  await click("Update from GitHub");
  view.rerender(updateSurfaces("en", false));
  expect(
    screen
      .getByRole("button", { name: "Update" })
      .getAttribute("aria-disabled"),
  ).toBe("true");
  await act(async () => finish());
});

test.each(["deb-changed", "deb-cancelled", "deb-invalid"])(
  "GitHub installation ends on %s and never repeats automatically",
  async (reason) => {
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "check_app_update") return aptOffer;
      if (cmd === "install_app_update")
        throw calls(cmd).length === 1 ? "deb-archive-offline" : reason;
      return null;
    });
    mount();
    await click("Обновить");
    await click("Обновить с GitHub");
    if (reason !== "deb-changed")
      await click(
        reason === "deb-cancelled" ? "Повторить" : "Проверить сейчас",
      );
    await screen.findByText("Обновить");
    expect(calls("install_app_update")).toHaveLength(2);
    expect(calls("check_app_update")).toHaveLength(2);
    expect(screen.queryByText(/GitHub/)).toBeNull();
  },
);

test("a daily APT check retires GitHub but cannot interrupt a manual lookup", async () => {
  let finish = () => {};
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd !== "check_app_update") return null;
    if (args)
      return new Promise((resolve) => {
        finish = () => resolve(aptOffer);
      });
    if (calls(cmd).length === 1) throw "deb-index-unavailable";
    return aptOffer;
  });
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    mount();
    await screen.findByText("Проверить на GitHub");
    clock.mockReturnValue(now + 86399000);
    await click("Проверить на GitHub");
    await screen.findByText(/Проверяем обновления на GitHub/);
    clock.mockReturnValue(now + 86401000);
    await act(async () => {
      fireEvent(document, new Event("visibilitychange"));
      finish();
    });
    await screen.findByText("Обновить с GitHub");
    expect(calls("check_app_update")).toHaveLength(2);
    clock.mockReturnValue(now + 2 * 86400000);
    await act(async () => {
      fireEvent(document, new Event("visibilitychange"));
    });
    await screen.findByText("Обновить");
    expect(calls("check_app_update")).toHaveLength(3);
    expect(calls("check_app_update")[2]?.[1]).toBeUndefined();
    expect(calls("install_app_update")).toHaveLength(0);
  } finally {
    clock.mockRestore();
  }
});

test("if APT recovers during GitHub lookup, the user confirms a new APT offer", async () => {
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd !== "check_app_update") return null;
    if (calls(cmd).length === 1) throw "deb-index-unavailable";
    if (args) throw "deb-changed";
    return aptOffer;
  });
  mount();
  await click("Проверить на GitHub");
  await screen.findByText("Доступна Ummka 1.2.3 · APT");
  expect(calls("check_app_update").map(([, args]) => args)).toEqual([
    undefined,
    { github: true },
    undefined,
  ]);
  expect(calls("install_app_update")).toHaveLength(0);
  expect(screen.queryByText(/GitHub/)).toBeNull();
});

test.each([
  ["deb-network", true],
  ["deb-network", false],
  ["deb-manifest", true],
  ["deb-manifest", false],
] as const)(
  "a failed GitHub lookup (%s) retries APT (settings=%s)",
  async (failure, settings) => {
    vi.mocked(invoke).mockImplementation(async (cmd, args) => {
      if (cmd !== "check_app_update") return null;
      if (args) throw failure;
      if (calls(cmd).length === 1) throw "deb-index-unavailable";
      return aptOffer;
    });
    const ru = !settings;
    render(updateSurfaces(ru ? "ru" : "en", settings));
    await click(ru ? "Проверить на GitHub" : "Check GitHub");
    await screen.findByText(
      ru ? "Не удалось проверить обновления" : "Couldn’t check for updates",
    );
    await click(ru ? "Повторить" : "Retry");
    await screen.findByText(ru ? "Обновить" : "Update");
    expect(calls("check_app_update").map(([, args]) => args)).toEqual([
      undefined,
      { github: true },
      undefined,
    ]);
    expect(calls("download_app_update")).toHaveLength(0);
    expect(calls("install_app_update")).toHaveLength(0);
  },
);

test.each([true, false])(
  "GitHub authorization and transfer keep the focused action (settings=%s)",
  async (settings) => {
    let finish!: () => void;
    let installed = false;
    vi.mocked(invoke).mockImplementation(async (cmd, args) => {
      if (cmd === "check_app_update") {
        if (!args) throw "deb-index-unavailable";
        return aptOffer;
      }
      if (cmd === "installed_app_update" && installed) return version;
      if (cmd === "install_app_update")
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
      return null;
    });
    render(updateSurfaces("en", settings));
    await click("Check GitHub");
    const button = await screen.findByRole("button", {
      name: "Update from GitHub",
    });
    button.focus();
    fireEvent.click(button);
    await screen.findByText("Confirm the update in the system dialog");
    expect(document.activeElement).toBe(button);
    const { progress } = (calls("install_app_update")[0]?.[1] ?? {}) as {
      progress: { onmessage: (s: string) => void };
    };
    act(() => progress.onmessage("downloading"));
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button);
    expect(calls("install_app_update")).toHaveLength(1);
    installed = true;
    await act(async () => finish());
    await screen.findByText("Restart");
    expect(button.isConnected).toBe(false);
  },
);
