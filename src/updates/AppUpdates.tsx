import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { version } from "../../package.json";
import {
  isAndroid,
  updatesFromGitHub,
  usesMacOSOverlay,
} from "../build-platform";
import type { EntryLanguage } from "../entry/language";
import {
  checkUpdate,
  downloadUpdate,
  installUpdate,
  nativeUpdateMenu,
  openInstallSettings,
} from "./client";
import "./updates.css";

const words = {
  ru: {
    menu: "Обновления Ummka",
    area: "Обновления Ummka",
    current: `Установлена Ummka ${version}`,
    checking: "Проверяем обновления…",
    offer: (v: string) => `Доступна Ummka ${v}`,
    download: "Скачать",
    downloading: (v: string) => `Загружаем Ummka ${v}…`,
    ready: (v: string) => `Ummka ${v} загружена`,
    restart: "Перезапустить",
    install: "Установить",
    applying: "Устанавливаем обновление…",
    moveApp:
      "Закройте Ummka, перенесите её в «Программы» через Finder и откройте снова",
    files: "Отправьте или удалите вложения из черновиков",
    editing: "Завершите редактирование сообщения",
    failedDraft: "Не удалось сохранить черновик",
    failedCheck: "Не удалось проверить обновления",
    failedDownload: "Не удалось скачать обновление",
    failedInstall: "Не удалось установить обновление",
    missingDownload: "Скачайте обновление ещё раз",
    retry: "Повторить",
    permission: "Разрешите установку из Ummka",
    settings: "Открыть настройки",
    hide: "Скрыть до следующей проверки",
  },
  en: {
    menu: "Ummka updates",
    area: "Ummka updates",
    current: `Ummka ${version} is up to date`,
    checking: "Checking for updates…",
    offer: (v: string) => `Ummka ${v} is available`,
    download: "Download",
    downloading: (v: string) => `Downloading Ummka ${v}…`,
    ready: (v: string) => `Ummka ${v} downloaded`,
    restart: "Restart",
    install: "Install",
    applying: "Installing update…",
    moveApp: "Quit Ummka, move it to Applications in Finder, then reopen it",
    files: "Send or remove the attachments in your drafts",
    editing: "Finish editing the message",
    failedDraft: "Couldn’t save the draft",
    failedCheck: "Couldn’t check for updates",
    failedDownload: "Couldn’t download the update",
    failedInstall: "Couldn’t install the update",
    missingDownload: "Download the update again",
    retry: "Retry",
    permission: "Allow installs from Ummka",
    settings: "Open settings",
    hide: "Hide until the next check",
  },
};
type Phase =
  | "checking"
  | "current"
  | "offer"
  | "moveApp"
  | "downloading"
  | "ready"
  | "applying"
  | "files"
  | "editing"
  | "failedDraft"
  | "failedCheck"
  | "failedDownload"
  | "missingDownload"
  | "failedInstall"
  | "permission";
export type SaveUpdateDrafts = () => Promise<"editing" | "files" | "ready">;
type Notice = {
  text: string;
  action?: string;
  run?: (saveDrafts?: SaveUpdateDrafts) => void;
};
const Updates = createContext<{
  manual: () => void;
  dismiss: () => void;
  notice: Notice | null;
  installing: boolean;
  offeredVersion?: string;
  language: EntryLanguage;
} | null>(null);

export function UpdateEntry({ onSelect }: { onSelect?: () => void }) {
  const update = useContext(Updates);
  if (!update) return null;
  const w = words[update.language];
  return (
    <button
      type="button"
      className="entry-secondary"
      onClick={() => {
        onSelect?.();
        update.manual();
      }}
    >
      {w.menu}
    </button>
  );
}
export function useInstallingUpdate() {
  return useContext(Updates)?.installing ?? false;
}
function preventInteraction(event: {
  key?: string;
  preventDefault(): void;
  stopPropagation(): void;
}) {
  if (event.key === "Tab") return;
  event.preventDefault();
  event.stopPropagation();
}

export function useUpdateInteractionLock() {
  const installing = useInstallingUpdate();
  return installing
    ? {
        inert: true,
        onClickCapture: preventInteraction,
        onPointerDownCapture: preventInteraction,
        onContextMenuCapture: preventInteraction,
        onKeyDownCapture: preventInteraction,
      }
    : {};
}
export function UpdateNotice({
  saveDrafts,
  anchor,
}: {
  saveDrafts?: SaveUpdateDrafts;
  anchor?: string;
}) {
  const update = useContext(Updates);
  const surface = useRef<HTMLElement>(null);
  // Expose an empty live region for a paint before publishing a retained offer.
  const [regionReady, setRegionReady] = useState(!update?.notice);
  useEffect(() => {
    if (regionReady) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setRegionReady(true));
    });
    return () => cancelAnimationFrame(frame);
  }, [regionReady]);
  const notice = regionReady ? update?.notice : null;
  const showing = Boolean(notice);
  useLayoutEffect(() => {
    const card = surface.current;
    const frame = card?.closest<HTMLElement>(".channels-frame");
    if (!card || !frame || !showing) return;
    const panes = frame.querySelector<HTMLElement>(".channels-panes");
    if (!panes) return;
    let content: HTMLElement | null = null;
    const setReadingInset = (inset: string) => {
      if (
        !content ||
        content.style.getPropertyValue("--update-reading-inset") === inset
      )
        return;
      const feed = content.querySelector<HTMLElement>(".timeline-scroll");
      const distanceFromEnd =
        feed && feed.scrollHeight > feed.clientHeight
          ? feed.scrollHeight - feed.scrollTop
          : null;
      content.style.setProperty("--update-reading-inset", inset);
      if (feed && distanceFromEnd !== null) {
        feed.scrollTop = feed.scrollHeight - distanceFromEnd;
      }
    };
    // Native focus scrolling does not account for a floating card covering a row.
    const revealFocusedRow = () => {
      const row = document.activeElement;
      if (!(row instanceof HTMLElement)) return;
      const list = row.closest<HTMLElement>(
        ".channels-sidebar > .channels-pane-body, [data-update-content], .timeline-scroll",
      );
      if (!list || list === row || (anchor && !content)) return;
      const item = row.getBoundingClientRect();
      const overlay = card.getBoundingClientRect();
      if (
        item.right <= overlay.left ||
        item.left >= overlay.right ||
        item.bottom <= overlay.top ||
        item.top >= overlay.bottom
      )
        return;
      list.scrollTop += anchor
        ? item.top - overlay.bottom - 4
        : item.bottom - overlay.top + 4;
    };
    const measure = () => {
      card.toggleAttribute("data-narrow", card.clientWidth <= 207);
      if (content) {
        const rect = content.getBoundingClientRect();
        const outer = frame.getBoundingClientRect();
        card.style.setProperty(
          "--update-anchor",
          `${rect.top - outer.top + 8}px`,
        );
        // A pane can be sliding into view. Its layout position already points to its destination.
        let left = 8;
        let node: HTMLElement = content;
        while (node !== frame) {
          left += node.offsetLeft;
          const parent = node.offsetParent;
          if (!(parent instanceof HTMLElement)) break;
          left += parent.clientLeft;
          node = parent;
        }
        card.style.setProperty("--update-left", `${left}px`);
        card.style.setProperty(
          "--update-room",
          `${Math.max(0, rect.width - 16)}px`,
        );
        card.style.setProperty("--update-visibility", "visible");
      }
      frame.style.setProperty(
        "--update-clearance",
        `${card.offsetHeight + 18}px`,
      );
      setReadingInset(`${card.offsetHeight + 18}px`);
      revealFocusedRow();
    };
    let pendingFrame = 0;
    const size = new ResizeObserver(() => {
      cancelAnimationFrame(pendingFrame);
      pendingFrame = requestAnimationFrame(measure);
    });
    const layout = new MutationObserver(() => bind());
    const bind = () => {
      size.disconnect();
      layout.disconnect();
      size.observe(card);
      const next = anchor ? panes.querySelector<HTMLElement>(anchor) : null;
      if (content !== next) setReadingInset("");
      content = next;
      if (anchor) {
        card.style.removeProperty("--update-anchor");
        card.style.removeProperty("--update-visibility");
        // Details panes can mount lazily or replace a retained, hidden panel.
        layout.observe(panes, { childList: true });
        for (const pane of panes.children) {
          layout.observe(pane, {
            childList: true,
            attributes: true,
            attributeFilter: ["hidden"],
          });
        }
        if (content) size.observe(content);
        const bar = frame.querySelector(".channels-bar");
        if (bar) size.observe(bar);
      }
      measure();
    };
    bind();
    panes.addEventListener("focusin", revealFocusedRow);
    return () => {
      setReadingInset("");
      panes.removeEventListener("focusin", revealFocusedRow);
      cancelAnimationFrame(pendingFrame);
      layout.disconnect();
      size.disconnect();
      card.style.removeProperty("--update-anchor");
      card.style.removeProperty("--update-visibility");
      frame.style.removeProperty("--update-clearance");
    };
  }, [showing, anchor]);
  const previousFocus = useRef<HTMLElement | null>(null);
  const controlsRef = useCallback((controls: HTMLSpanElement | null) => {
    const strip = controls?.closest("section");
    if (!strip) return;
    return () => {
      const previous = previousFocus.current;
      previousFocus.current = null;
      if (!strip.contains(document.activeElement)) return;
      previous?.focus({ preventScroll: true });
      if (!previous || document.activeElement !== previous) {
        strip.parentElement
          ?.querySelector<HTMLElement>("[data-update-focus-target]")
          ?.focus({ preventScroll: true });
      }
    };
  }, []);
  const close = useRef<HTMLButtonElement>(null);
  const actionRef = useCallback((button: HTMLButtonElement | null) => {
    if (button)
      return () => {
        if (document.activeElement === button) close.current?.focus();
      };
  }, []);
  if (!update) return null;
  const w = words[update.language];
  return (
    <section
      ref={surface}
      onFocusCapture={(event) => {
        const from = event.relatedTarget;
        if (
          from instanceof HTMLElement &&
          from !== document.body &&
          !event.currentTarget.contains(from)
        ) {
          previousFocus.current = from;
        }
      }}
      className={notice ? "app-update-card" : "app-update-idle"}
      data-reading-overlay={Boolean(anchor) || undefined}
      data-android={isAndroid || undefined}
      aria-label={notice ? w.area : undefined}
    >
      <div className="update-card-body">
        <svg className="update-glyph" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 3.5v11m-4.5-4.5 4.5 4.5 4.5-4.5M5 16v3.5h14V16" />
        </svg>
        <p role="status">
          {notice && update.offeredVersion ? (
            <>
              {update.language === "ru" && (
                <span className="update-visually-hidden">Доступна </span>
              )}
              {`Ummka ${update.offeredVersion}`}
              {update.language === "en" && (
                <span className="update-visually-hidden"> is available</span>
              )}
            </>
          ) : (
            notice?.text
          )}
        </p>
        {notice && (
          <span className="update-card-actions" ref={controlsRef}>
            {notice.action && (
              <button
                type="button"
                ref={actionRef}
                aria-disabled={!notice.run || undefined}
                onClick={() => notice.run?.(saveDrafts)}
              >
                {notice.action}
              </button>
            )}
            <button
              ref={close}
              className="update-dismiss"
              aria-disabled={update.installing || undefined}
              type="button"
              aria-label={w.hide}
              data-tooltip={w.hide}
              onClick={update.dismiss}
            >
              ×
            </button>
          </span>
        )}
      </div>
    </section>
  );
}
export function AppUpdates({
  language,
  children,
}: {
  language: EntryLanguage;
  children: ReactNode;
}) {
  if (!updatesFromGitHub || !(usesMacOSOverlay || isAndroid)) return children;
  return <UpdateProvider language={language}>{children}</UpdateProvider>;
}
const day = 24 * 60 * 60 * 1000;
function UpdateProvider({
  language,
  children,
}: {
  language: EntryLanguage;
  children: ReactNode;
}) {
  const [versionOffered, setVersionOffered] = useState("");
  const [phase, setPhase] = useState<Phase | null>("checking");
  const [visible, setVisible] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const busy = useRef(false);
  const downloaded = useRef(false);
  const manualCheck = useRef(false);
  const dismissed = useRef(false);
  const last = useRef(0);
  const installing = phase === "applying";
  useLayoutEffect(() => {
    if (!installing) return;
    // The update card sits outside the inert workspace. Its keys must not navigate underneath it.
    function keepWorkspacePosition(event: KeyboardEvent) {
      if (event.key === "Tab") return;
      event.stopImmediatePropagation();
      if (event.key === "Escape") event.preventDefault();
    }
    window.addEventListener("keydown", keepWorkspacePosition, true);
    return () =>
      window.removeEventListener("keydown", keepWorkspacePosition, true);
  }, [installing]);
  const check = useCallback(async (manual: boolean) => {
    if (manual) {
      manualCheck.current = true;
      dismissed.current = false;
      setVisible(true);
    }
    if (busy.current) return;
    last.current = Date.now();
    if (downloaded.current) {
      dismissed.current = false;
      setVisible(true);
      return;
    }
    busy.current = true;
    manualCheck.current = manual;
    dismissed.current = false;
    if (manual) setPhase("checking");
    setRefreshing(true);
    try {
      const result = await checkUpdate();
      downloaded.current = result?.downloaded ?? false;
      setVersionOffered(result?.version ?? "");
      if (result?.readOnlyVolume) setPhase("moveApp");
      else
        setPhase(result ? (result.downloaded ? "ready" : "offer") : "current");
      setVisible(
        !dismissed.current && (result !== null || manualCheck.current),
      );
    } catch {
      if (manualCheck.current) {
        setPhase("failedCheck");
        setVisible(!dismissed.current);
      } else {
        setPhase((previous) => (previous === "current" ? null : previous));
      }
    } finally {
      busy.current = false;
      setRefreshing(false);
    }
  }, []);
  const manual = useCallback(() => void check(true), [check]);
  useEffect(() => {
    if (!usesMacOSOverlay) return;
    const subscription = nativeUpdateMenu(language === "ru", manual);
    void subscription.catch(console.error);
    return () => {
      void subscription.then(
        (remove) => remove(),
        () => {},
      );
    };
  }, [language, manual]);
  useEffect(() => {
    const tick = () => {
      if (!document.hidden && Date.now() - last.current >= day)
        void check(false);
    };
    tick();
    const timer = window.setInterval(tick, 60000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [check]);
  const dismiss = () => {
    if (phase === "applying") return;
    dismissed.current = true;
    setVisible(false);
  };
  const download = async () => {
    if (!versionOffered || busy.current) return;
    busy.current = true;
    setPhase("downloading");
    try {
      await downloadUpdate(versionOffered);
      downloaded.current = true;
      setPhase("ready");
    } catch {
      setPhase("failedDownload");
    } finally {
      busy.current = false;
    }
  };
  const install = async (saveDrafts?: SaveUpdateDrafts) => {
    if (!versionOffered || busy.current) return;
    busy.current = true;
    setPhase("applying");
    try {
      if (phase === "permission") {
        const { allowed } = await openInstallSettings();
        setPhase(allowed ? "ready" : "permission");
      } else {
        try {
          const drafts = await saveDrafts?.();
          if (drafts && drafts !== "ready") {
            setPhase(drafts);
            return;
          }
        } catch {
          setPhase("failedDraft");
          return;
        }
        const status = await installUpdate(versionOffered);
        if (status === "missingDownload") downloaded.current = false;
        if (status === "installer") setPhase("ready");
        else if (status !== "restarting") setPhase(status);
      }
    } catch {
      setPhase("failedInstall");
    } finally {
      busy.current = false;
    }
  };
  const w = words[language];
  function notice(): Notice | null {
    switch (phase) {
      case null:
        return null;
      case "offer":
        return {
          text: w.offer(versionOffered),
          action: w.download,
          run: download,
        };
      case "downloading":
        return { text: w.downloading(versionOffered), action: w.download };
      case "applying":
        return { text: w.applying, action: isAndroid ? w.install : w.restart };
      case "editing":
      case "files":
        return { text: w[phase], action: w.retry, run: install };
      case "failedDraft":
        return { text: w.failedDraft, action: w.retry, run: install };
      case "ready":
        return {
          text: w.ready(versionOffered),
          action: isAndroid ? w.install : w.restart,
          run: install,
        };
      case "permission":
        return { text: w.permission, action: w.settings, run: install };
      case "failedCheck":
        return { text: w.failedCheck, action: w.retry, run: manual };
      case "failedDownload":
        return { text: w.failedDownload, action: w.retry, run: download };
      case "missingDownload":
        return { text: w.missingDownload, action: w.download, run: download };
      case "failedInstall":
        return { text: w.failedInstall, action: w.retry, run: install };
      default:
        return { text: w[phase] };
    }
  }
  const currentNotice = visible ? notice() : null;
  if (currentNotice && refreshing) currentNotice.run = undefined;
  return (
    <Updates.Provider
      value={{
        manual,
        dismiss,
        installing,
        notice: currentNotice,
        offeredVersion:
          currentNotice && phase === "offer" ? versionOffered : undefined,
        language,
      }}
    >
      {children}
    </Updates.Provider>
  );
}
