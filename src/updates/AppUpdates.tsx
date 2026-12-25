import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { version } from "../../package.json";
import {
  isAndroid,
  targetPlatform,
  updatesFromGitHub,
  usesMacOSOverlay,
} from "../build-platform";
import { guardButtonActivation } from "../controls/button-activation";
import { openDialog, watchDialogs } from "../controls/open-dialog";
import {
  returnWindowFocus,
  useFocusOnRemoval,
} from "../controls/use-focus-on-removal";
import type { EntryLanguage } from "../entry/language";
import {
  type AptStage,
  checkUpdate,
  type DebOffer,
  downloadUpdate,
  installedUpdate,
  installUpdate,
  nativeUpdateMenu,
  openInstallSettings,
  restartUpdate,
} from "./client";
import {
  type DebGuide,
  debMessages,
  InstallationGuide,
  isDebRefusal,
  usePackageLock,
} from "./deb";
import {
  setUpdateStatistics,
  sharesUpdateStatistics,
  statisticsConfigured,
} from "./telemetry";
import "./updates.css";

const words = {
  ru: {
    menu: "Проверить сейчас",
    area: "Обновления Ummka",
    current: `Установлена Ummka ${version}`,
    checking: "Проверяем обновления…",
    offer: (v: string) => `Доступна Ummka ${v}`,
    download: "Скачать",
    update: "Обновить",
    checkingPackages: "Проверяем пакеты…",
    installingPackage: "Идёт установка…",
    verifying: "Проверяем установку…",
    cancelled: "Обновление отменено",
    confirm: "Подтвердите обновление в системном окне",
    downloading: (v: string) => `Загружаем Ummka ${v}…`,
    ready: (v: string) => `Ummka ${v} загружена`,
    installed: (v: string) => `Ummka ${v} установлена`,
    restart: "Перезапустить",
    install: "Установить",
    applying: "Идёт установка…",
    restarting: "Запуск…",
    failedRestart: "Не удалось перезапустить Ummka",
    retryRestart: "Перезапустить ещё раз",
    moveApp:
      "Закройте Ummka, перенесите её в «Программы» через Finder и откройте снова",
    files: "Отправьте или удалите вложения из черновиков",
    editing: "Завершите правку сообщения",
    failedDraft: "Не удалось сохранить черновик",
    failedCheck: "Не удалось проверить обновления",
    failedDownload: "Не удалось скачать обновление",
    confirmInstall: "Не удалось проверить установленную версию Ummka",
    failedInstall: "Не удалось установить обновление",
    missingDownload: "Скачайте обновление ещё раз",
    retry: "Повторить",
    permission: "Разрешите установку из Ummka",
    settings: "Открыть настройки",
    hide: "Скрыть до следующей проверки",
  },
  en: {
    menu: "Check now",
    area: "Ummka updates",
    current: `Ummka ${version} is up to date`,
    checking: "Checking for updates…",
    offer: (v: string) => `Ummka ${v} is available`,
    download: "Download",
    update: "Update",
    checkingPackages: "Checking packages…",
    installingPackage: "Installing update…",
    verifying: "Verifying installation…",
    cancelled: "Update cancelled",
    confirm: "Confirm the update in the system dialog",
    downloading: (v: string) => `Downloading Ummka ${v}…`,
    ready: (v: string) => `Ummka ${v} downloaded`,
    installed: (v: string) => `Ummka ${v} installed`,
    restart: "Restart",
    install: "Install",
    applying: "Installing update…",
    restarting: "Restarting Ummka…",
    failedRestart: "Couldn’t restart Ummka",
    retryRestart: "Retry restart",
    moveApp: "Quit Ummka, move it to Applications in Finder, then reopen it",
    files: "Send or remove the attachments in your drafts",
    editing: "Finish editing the message",
    failedDraft: "Couldn’t save the draft",
    failedCheck: "Couldn’t check for updates",
    failedDownload: "Couldn’t download the update",
    confirmInstall: "Couldn’t verify the installed version of Ummka",
    failedInstall: "Couldn’t install the update",
    missingDownload: "Download the update again",
    retry: "Retry",
    permission: "Allow installs from Ummka",
    settings: "Open settings",
    hide: "Hide until the next check",
  },
};
type Phase =
  | keyof typeof debMessages
  | "githubOffer"
  | "githubCheck"
  | "githubCancelled"
  | "checking"
  | "current"
  | "offer"
  | "moveApp"
  | "downloading"
  | "ready"
  | "installed"
  | "cancelled"
  | "opening"
  | "githubOpening"
  | "applying"
  | "files"
  | "editing"
  | "failedDraft"
  | "failedCheck"
  | "failedDownload"
  | "missingDownload"
  | "confirmInstall"
  | "failedInstall"
  | "failedRestart"
  | "permission";
export type SaveUpdateDrafts = () => Promise<"editing" | "files" | "ready">;
type CheckSource = "card" | "settings" | "automatic";
type Notice = {
  guide?: DebGuide;
  text: string;
  action?: string;
  run?: (saveDrafts?: SaveUpdateDrafts) => void;
};
type StatisticsSetting = {
  enabled: boolean;
  status: "idle" | "saving" | "failed";
};
const Updates = createContext<{
  statistics: StatisticsSetting;
  saveStatistics: (enabled: boolean) => Promise<void>;
  check: (source: CheckSource) => void;
  runInSettings: (
    action: NonNullable<Notice["run"]>,
    saveDrafts?: SaveUpdateDrafts,
  ) => void;
  dismiss: () => void;
  notice: Notice | null;
  settingsNotice: Notice | null;
  settingsRef: (section: HTMLElement | null) => void;
  deb: boolean;
  actionKey: string;
  checkingDisabled: boolean;
  appImageInstalled: boolean;
  refreshing: boolean;
  installing: boolean;
  foreground: boolean;
  offeredVersion?: string;
  language: EntryLanguage;
} | null>(null);

function guardDebAction(event: React.KeyboardEvent<HTMLButtonElement>) {
  guardButtonActivation(
    event,
    event.currentTarget.getAttribute("aria-disabled") === "true",
  );
}

// Keep focus when a DEB action becomes available. A pointer press that
// started while disabled cannot activate it on release. Keyboard and
// assistive clicks have no pointer click count.
const disabledPresses = new WeakSet<HTMLButtonElement>();
function rememberPress(event: React.PointerEvent<HTMLButtonElement>) {
  const button = event.currentTarget;
  if (button.getAttribute("aria-disabled") === "true")
    disabledPresses.add(button);
  else disabledPresses.delete(button);
}

function startedDisabled(event: React.MouseEvent<HTMLButtonElement>) {
  return event.detail > 0 && disabledPresses.has(event.currentTarget);
}

export function UpdateSettings({
  language,
  saveDrafts,
}: {
  language: EntryLanguage;
  saveDrafts?: SaveUpdateDrafts;
}) {
  const update = useContext(Updates);
  const ru = language === "ru";
  const analyticsHelp = useId();
  const analyticsTitle = ru
    ? "Отправлять аналитику использования приложения"
    : "Share app usage analytics";
  const notice = update?.settingsNotice;
  const checkButton = useRef<HTMLButtonElement>(null);
  const actionRef = useFocusOnRemoval(checkButton);
  return (
    <section
      ref={update?.settingsRef}
      className="settings-group settings-updates"
    >
      <h4>{ru ? "Версия и обновления" : "Version and updates"}</h4>
      <p>
        {targetPlatform === "linux"
          ? ru
            ? "Запущенная версия"
            : "Running version"
          : ru
            ? "Установленная версия"
            : "Installed version"}{" "}
        · Ummka {version}
      </p>
      {update && (
        <>
          <p>
            {ru
              ? "Ummka проверяет обновления при запуске и раз в сутки."
              : "Ummka checks at startup and once a day."}
          </p>
          <p role="status">
            {notice?.text}
            {notice?.guide && (
              <InstallationGuide
                key={notice.guide}
                language={language}
                state={notice.guide}
                fallback={checkButton}
              />
            )}
          </p>
          <button
            type="button"
            className="form-action"
            ref={checkButton}
            disabled={update.installing}
            aria-disabled={update.checkingDisabled || undefined}
            onKeyDown={update.deb ? guardDebAction : undefined}
            onPointerDown={update.deb ? rememberPress : undefined}
            onClick={(event) => {
              if (!startedDisabled(event) && !update.checkingDisabled)
                update.check("settings");
            }}
          >
            {words[language].menu}
          </button>
          {notice?.action && (
            <button
              type="button"
              className="form-action"
              key={update.actionKey}
              ref={actionRef}
              aria-disabled={update.refreshing || !notice.run || undefined}
              onKeyDown={update.deb ? guardDebAction : undefined}
              onPointerDown={update.deb ? rememberPress : undefined}
              onClick={(event) => {
                if (!startedDisabled(event) && !update.refreshing && notice.run)
                  update.runInSettings(notice.run, saveDrafts);
              }}
            >
              {notice.action}
            </button>
          )}
          {statisticsConfigured && (
            <>
              <label
                className="settings-check"
                data-disabled={
                  update.statistics.status === "saving" || undefined
                }
              >
                <input
                  type="checkbox"
                  aria-label={analyticsTitle}
                  aria-describedby={analyticsHelp}
                  checked={update.statistics.enabled}
                  aria-disabled={
                    update.statistics.status === "saving" || undefined
                  }
                  onChange={(event) => {
                    if (update.statistics.status !== "saving")
                      void update.saveStatistics(event.currentTarget.checked);
                  }}
                />
                <span>
                  <span>{analyticsTitle}</span>
                  <small id={analyticsHelp}>
                    {ru
                      ? "Статистика по версиям приложения и операционным системам. Данные аккаунта и переписка не отправляются."
                      : "Usage statistics by app version and operating system. Account details and conversations are never sent."}
                  </small>
                </span>
              </label>
              {update.statistics.status === "failed" && (
                <p role="alert">
                  {ru
                    ? "Не удалось сохранить настройку."
                    : "Could not save this setting."}
                </p>
              )}
            </>
          )}
        </>
      )}
    </section>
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
export function EntryUpdateNotice() {
  return targetPlatform === "linux" ? <UpdateNotice entry /> : null;
}

const ignoreDialogs = () => () => {};

export function UpdateNotice({
  entry = false,
  searchLayout,
  saveDrafts,
  anchor,
}: {
  entry?: boolean;
  searchLayout?: "screen" | "anchored";
  saveDrafts?: SaveUpdateDrafts;
  anchor?: string;
}) {
  const update = useContext(Updates);
  const check = entry ? undefined : update?.check;
  const language = update?.language;
  useEffect(() => {
    if (usesMacOSOverlay && check)
      return nativeUpdateMenu(language === "ru", () => void check("card"));
  }, [language, check]);
  const surface = useRef<HTMLElement>(null);
  const foreground = update?.foreground === true;
  const followDialogs = foreground || (!entry && update?.appImageInstalled);
  const dialog = useSyncExternalStore(
    followDialogs ? watchDialogs : ignoreDialogs,
    () => (followDialogs ? openDialog() : null),
  );
  const menuDialog = foreground ? dialog : null;
  const [overlapsDrawer, setOverlapsDrawer] = useState(false);
  const foregroundOverlay = Boolean(menuDialog || (foreground && searchLayout));
  const covered =
    !foregroundOverlay &&
    (searchLayout === "screen" ||
      (searchLayout === "anchored" && Boolean(anchor) && overlapsDrawer));
  // Expose an empty live region for a paint after a dialog or search
  // stops covering the workspace, then publish the retained result.
  const deferred = Boolean(
    (dialog && !foreground) || (covered && update?.appImageInstalled),
  );
  const result = entry && !update?.appImageInstalled ? null : update?.notice;
  const [regionReady, setRegionReady] = useState(!result);
  useEffect(() => {
    if (deferred) {
      setRegionReady(false);
      return;
    }
    if (regionReady) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setRegionReady(true));
    });
    return () => cancelAnimationFrame(frame);
  }, [deferred, regionReady]);
  // Keep the hidden card measurable so resizing an anchored drawer can
  // reveal it without closing search. Keep its text out of the live region.
  const measuring = deferred && covered && searchLayout === "anchored";
  const notice = (regionReady && !deferred) || measuring ? result : null;
  const showing = Boolean(notice);
  useLayoutEffect(() => {
    const card = surface.current;
    const frame = card?.closest<HTMLElement>(".channels-frame");
    if (!card || !frame || !showing || foregroundOverlay) return;
    const panes = frame.querySelector<HTMLElement>(".channels-panes");
    if (!panes) return;
    const drawer =
      searchLayout === "anchored" && anchor
        ? frame.querySelector<HTMLElement>(".search-drawer-layer")
        : null;
    let content: HTMLElement | null = null;
    const measure = () => {
      if (content) {
        card.style.setProperty(
          "--update-room",
          `${Math.max(0, content.clientWidth - (anchor ? 16 : 18))}px`,
        );
        if (!anchor) return;
        const rect = content.getBoundingClientRect();
        const outer = frame.getBoundingClientRect();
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
          "--update-anchor",
          `${rect.top - outer.top + 8}px`,
        );
        card.style.setProperty("--update-height", `${card.offsetHeight}px`);
        card.setAttribute("data-positioned", "");
        if (drawer) {
          const offer = card.getBoundingClientRect();
          const results = drawer.getBoundingClientRect();
          setOverlapsDrawer(
            offer.left < results.right &&
              results.left < offer.right &&
              offer.top < results.bottom &&
              results.top < offer.bottom,
          );
        }
      }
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
      content = panes.querySelector<HTMLElement>(
        anchor ?? ".channels-sidebar > .channels-pane-body",
      );
      if (content) size.observe(content);
      if (anchor) {
        size.observe(frame);
        card.style.removeProperty("--update-anchor");
        card.removeAttribute("data-positioned");
        // Details panes can mount lazily or replace a retained, hidden panel.
        layout.observe(panes, { childList: true });
        // The drawer can move when the sidebar or thread is resized.
        if (drawer)
          layout.observe(drawer, {
            attributes: true,
            attributeFilter: ["style"],
          });
        for (const pane of panes.children) {
          layout.observe(pane, {
            childList: true,
            attributes: true,
            attributeFilter: ["hidden"],
          });
        }
        const bar = frame.querySelector(".channels-bar");
        if (bar) size.observe(bar);
      }
      measure();
    };
    bind();
    return () => {
      cancelAnimationFrame(pendingFrame);
      layout.disconnect();
      size.disconnect();
      card.style.removeProperty("--update-anchor");
      card.removeAttribute("data-positioned");
    };
  }, [showing, anchor, searchLayout, foregroundOverlay]);
  const previousFocus = useRef<HTMLElement | null>(null);
  const controlsRef = useCallback((controls: HTMLSpanElement | null) => {
    const strip = controls?.closest("section");
    if (!strip) return;
    return () => {
      const previous = previousFocus.current;
      previousFocus.current = null;
      const frame = strip.parentElement;
      const active = document.activeElement;
      if (strip.contains(active)) return returnWindowFocus(previous, frame);
      // React can remove Hide before the portaled guide closes. The modal
      // still makes the workspace inert until its cleanup runs.
      const guide = active?.closest("dialog.update-help");
      if (
        guide &&
        strip.querySelector(".update-guide")?.getAttribute("href") ===
          `#${guide.id}`
      ) {
        queueMicrotask(() => {
          if (document.activeElement === document.body && frame?.isConnected)
            returnWindowFocus(previous, frame);
        });
      }
    };
  }, []);
  const close = useRef<HTMLButtonElement>(null);
  const actionRef = useFocusOnRemoval(close);
  if (!update) return null;
  const w = words[update.language];
  const card = (
    <section
      ref={surface}
      inert={covered || undefined}
      aria-hidden={covered || undefined}
      style={covered ? { visibility: "hidden" } : undefined}
      onFocusCapture={(event) => {
        const from = event.relatedTarget;
        // The help dialog is a portal. Focus returning from it still belongs to this card.
        if (from instanceof Element && from.closest(".update-help")) return;
        if (
          from instanceof HTMLElement &&
          from !== document.body &&
          !event.currentTarget.contains(from)
        ) {
          previousFocus.current = from;
        }
      }}
      className={notice ? "app-update-card" : "app-update-idle"}
      data-deb={update.deb || undefined}
      data-foreground-overlay={foregroundOverlay || undefined}
      data-reading-overlay={
        (!foregroundOverlay && Boolean(anchor)) || undefined
      }
      aria-label={notice ? w.area : undefined}
    >
      <div
        className="update-card-body"
        data-action={Boolean(notice?.action || notice?.guide) || undefined}
      >
        {measuring && <p aria-hidden="true">{notice?.text}</p>}
        <p role="status" hidden={measuring}>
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
            !measuring && notice?.text
          )}
          {!measuring && notice?.guide && (
            <InstallationGuide
              key={notice.guide}
              language={update.language}
              state={notice.guide}
              fallback={close}
            />
          )}
        </p>
        {notice && (
          <span className="update-card-actions" ref={controlsRef}>
            {notice.action && (
              <button
                type="button"
                key={update.actionKey}
                ref={actionRef}
                aria-disabled={!notice.run || undefined}
                onKeyDown={update.deb ? guardDebAction : undefined}
                onPointerDown={update.deb ? rememberPress : undefined}
                onClick={(event) => {
                  if (!startedDisabled(event)) notice.run?.(saveDrafts);
                }}
              >
                <span>{notice.action}</span>
              </button>
            )}
            <button
              ref={close}
              className="update-dismiss"
              aria-disabled={update.installing || undefined}
              onKeyDown={update.deb ? guardDebAction : undefined}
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
  return menuDialog ? createPortal(card, menuDialog) : card;
}
export function AppUpdates({
  language,
  children,
}: {
  language: EntryLanguage;
  children: ReactNode;
}) {
  if (
    !updatesFromGitHub ||
    !(usesMacOSOverlay || isAndroid || targetPlatform === "linux")
  )
    return children;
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
  const linux = !isAndroid && !usesMacOSOverlay;
  const [statistics, setStatistics] = useState<StatisticsSetting>(() => ({
    enabled: sharesUpdateStatistics(),
    status: "idle",
  }));
  async function saveStatistics(enabled: boolean) {
    setStatistics((previous) => ({ ...previous, status: "saving" }));
    try {
      await setUpdateStatistics(enabled);
      setStatistics({ enabled, status: "idle" });
    } catch {
      setStatistics((previous) => ({ ...previous, status: "failed" }));
    }
  }
  const [versionOffered, setVersionOffered] = useState("");
  const [phase, setPhase] = useState<Phase | null>("checking");
  const [cardSource, setCardSource] = useState<CheckSource | null>(null);
  const [settingsSection, setSettingsSection] = useState<HTMLElement | null>(
    null,
  );
  const [refreshing, setRefreshing] = useState(false);
  const busy = useRef(false);
  // The host supports DEB offers for the whole session. Retiring an offer
  // must not drop the keyboard guards or move status out of Settings.
  const [debMode, setDebMode] = useState(false);
  const [replacement, setReplacement] = useState(0);
  const [deb, setDeb] = useState<DebOffer>();
  const [stage, setStage] = useState<AptStage>();
  const apt = deb?.source === "apt";
  const revision = useRef(0);
  const downloaded = useRef(false);
  const appImage = useRef(false);
  const pendingCheck = useRef<CheckSource | null>(null);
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
  const [restartVersion, setRestartVersion] = useState("");
  const refreshInstalled = useCallback(async () => {
    if (!linux || busy.current || document.hidden) return;
    const read = ++revision.current;
    const installed = await installedUpdate().catch(() => undefined);
    if (
      busy.current ||
      read !== revision.current ||
      installed === undefined ||
      restartVersion === (installed ?? "")
    )
      return;
    setRestartVersion(installed ?? "");
    if (!installed) {
      // The package was rolled back outside the app.
      setPhase(downloaded.current ? "ready" : null);
      last.current = 0;
      return;
    }
    setPhase("installed");
    if (!dismissed.current) setCardSource("automatic");
  }, [linux, restartVersion]);
  const retireOffer = useCallback(
    (
      reason:
        | "githubCancelled"
        | keyof typeof debMessages
        | "failedCheck"
        | "confirmInstall",
    ) => {
      downloaded.current = false;
      setVersionOffered("");
      setDeb(undefined);
      setPhase(reason);
    },
    [],
  );
  const installLinux = useCallback(
    async (version: string, offer?: DebOffer, github = false) => {
      if (offer?.source === "apt")
        await installUpdate(version, offer, setStage, github);
      else if (offer) await installUpdate(version, offer);
      else await installUpdate(version);
      if (offer?.source === "apt") {
        setStage("verifying");
        const installed = await installedUpdate().catch(() => null);
        if (!installed) return retireOffer("confirmInstall");
        setRestartVersion(installed);
        setPhase("installed");
        return;
      }
      if (appImage.current) {
        setRestartVersion(version);
        setPhase("installed");
      } else {
        setPhase("ready");
      }
    },
    [retireOffer],
  );
  const downloadOffer = useCallback(
    async (version: string, offer?: DebOffer) => {
      setPhase("downloading");
      try {
        if (!downloaded.current) {
          if (offer) await downloadUpdate(version, offer);
          else await downloadUpdate(version);
        }
        downloaded.current = true;
        if (appImage.current) await installLinux(version);
        else setPhase("ready");
      } catch (error) {
        if (offer && error === "deb-changed") return true;
        if (offer && isDebRefusal(error)) {
          retireOffer(error);
          return;
        }
        setPhase(downloaded.current ? "failedInstall" : "failedDownload");
      }
    },
    [installLinux, retireOffer],
  );
  const resume = useCallback((next: "deb-free" | "deb-wait") => {
    setPhase((current) => (current === "deb-busy" ? next : current));
  }, []);
  const waitingForLock = phase === "deb-busy";
  usePackageLock(waitingForLock, resume);
  const githubInstall =
    apt && (phase === "githubOffer" || phase === "deb-archive-offline");
  const githubAction = githubInstall || phase === "deb-index-unavailable";
  const recovering =
    apt && !githubInstall && (phase === "cancelled" || isDebRefusal(phase));
  const confirming = phase === "confirmInstall";
  const check = useCallback(
    async (source: CheckSource, reason?: "replacement" | "github") => {
      let github = reason === "github";
      const replacement = reason === "replacement";
      if (waitingForLock) return;
      const manual = source !== "automatic";
      function showResult(origin: CheckSource | null) {
        setCardSource(dismissed.current ? null : origin);
      }
      if (manual) {
        if (pendingCheck.current) {
          pendingCheck.current = source;
          setPhase((current) =>
            current === "downloading" ? current : "checking",
          );
        }
        if (!reason) dismissed.current = false;
        showResult(source);
      }
      if (busy.current) return;
      if (!manual) dismissed.current = false;
      last.current = Date.now();
      if (restartVersion) {
        setPhase("installed");
        showResult(source);
        return;
      }
      if (downloaded.current && !linux) {
        showResult(source);
        return;
      }
      busy.current = true;
      revision.current++;
      pendingCheck.current = source;
      if (manual || githubAction) setPhase(github ? "githubCheck" : "checking");
      setRefreshing(true);
      let awaitingRead = confirming;
      try {
        if (linux) {
          const installed = await installedUpdate();
          awaitingRead = false;
          if (installed) {
            setRestartVersion(installed);
            setPhase("installed");
            showResult(pendingCheck.current);
            return;
          }
        }
        const result = github
          ? await checkUpdate("manual", true).catch((error) => {
              if (error !== "deb-changed") throw error;
              github = false;
              setPhase("checking");
              return checkUpdate("manual");
            })
          : await checkUpdate(manual ? "manual" : "automatic");
        const nextDeb = linux && !result?.appImage ? result?.deb : undefined;
        if (nextDeb) setDebMode(true);
        if (nextDeb && result?.cached) {
          const retained =
            !replacement &&
            downloaded.current &&
            result.downloaded &&
            nextDeb.source === "github" &&
            deb?.source === "github" &&
            nextDeb.id === deb.id &&
            result.version === versionOffered;
          if (!retained) retireOffer("failedCheck");
          else
            setPhase(
              pendingCheck.current === "automatic" ? "ready" : "failedCheck",
            );
          showResult(pendingCheck.current);
          return;
        }
        setDeb(nextDeb);
        downloaded.current = nextDeb?.source !== "apt" && !!result?.downloaded;
        setVersionOffered(result?.version ?? "");
        appImage.current = linux && !!result?.appImage;
        if (appImage.current && result) {
          await downloadOffer(result.version);
          showResult(pendingCheck.current);
          return;
        }
        if (github && nextDeb?.source === "apt") setPhase("githubOffer");
        else if (result?.readOnlyVolume) setPhase("moveApp");
        else if (
          !(
            recovering &&
            pendingCheck.current === "automatic" &&
            nextDeb?.source === "apt" &&
            deb?.source === "apt" &&
            nextDeb.id === deb.id &&
            result?.version === versionOffered
          )
        )
          setPhase(
            result ? (downloaded.current ? "ready" : "offer") : "current",
          );
        showResult(
          result || pendingCheck.current !== "automatic"
            ? pendingCheck.current
            : null,
        );
      } catch (error) {
        if (awaitingRead) {
          setPhase("confirmInstall");
          showResult(pendingCheck.current);
          return;
        }
        const refusal =
          linux && !appImage.current && isDebRefusal(error) ? error : null;
        if (refusal) setDebMode(true);
        if (debMode || refusal) {
          // A failed check cannot vouch for a previous source, even offline.
          retireOffer(
            github &&
              (refusal === "deb-index-unavailable" || refusal === "deb-network")
              ? "failedCheck"
              : (refusal ?? "failedCheck"),
          );
          showResult(pendingCheck.current);
        } else if (pendingCheck.current !== "automatic") {
          setPhase("failedCheck");
          showResult(pendingCheck.current);
        } else {
          setPhase((previous) =>
            previous === "current" || previous === "checking" ? null : previous,
          );
        }
      } finally {
        pendingCheck.current = null;
        busy.current = false;
        setRefreshing(false);
      }
    },
    [
      waitingForLock,
      recovering,
      githubAction,
      confirming,
      debMode,
      deb,
      versionOffered,
      retireOffer,
      downloadOffer,
      linux,
      restartVersion,
    ],
  );
  useEffect(() => {
    if (!linux) return;
    const refresh = () => void refreshInstalled();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    const timer = window.setInterval(refresh, phase === "ready" ? 5000 : 60000);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [linux, phase, refreshInstalled]);
  // A visibility event can arrive after a cancellation renders but before
  // React replaces the previous timer. Read the current offer and phase.
  const scheduledCheck = useEffectEvent(() => check("automatic"));
  useEffect(() => {
    const due = () => !document.hidden && Date.now() - last.current >= day;
    if (due()) void check("automatic");
    const tick = () => {
      if (due()) void scheduledCheck();
    };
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
    setCardSource(null);
  };
  function replaceOffer() {
    // Even an immediate response can replace a focused action in one render.
    setReplacement((previous) => previous + 1);
    // Even the same version from a different source needs a new click.
    downloaded.current = false;
    setVersionOffered("");
    void check("card", "replacement");
  }
  const download = async () => {
    if (!versionOffered || busy.current) return;
    busy.current = true;
    revision.current++;
    let changed = false;
    try {
      changed = !!(await downloadOffer(versionOffered, deb));
    } finally {
      busy.current = false;
    }
    if (changed) replaceOffer();
  };
  const install = async (saveDrafts?: SaveUpdateDrafts) => {
    if ((!versionOffered && !restartVersion) || busy.current) return;
    busy.current = true;
    if (linux && !restartVersion) {
      revision.current++;
      setStage(undefined);
      setPhase(githubInstall ? "githubOpening" : "opening");
      let changed = false;
      try {
        await installLinux(versionOffered, deb, githubInstall);
      } catch (error) {
        if (deb && error === "deb-changed") changed = true;
        else if (githubInstall) {
          retireOffer(
            error === "deb-cancelled"
              ? "githubCancelled"
              : isDebRefusal(error) &&
                  error !== "deb-index-unavailable" &&
                  error !== "deb-archive-offline"
                ? error
                : "failedCheck",
          );
        } else if (apt && error === "deb-archive-offline") setPhase(error);
        else if (
          apt &&
          (error === "deb-network" ||
            error === "deb-authorization" ||
            error === "deb-space" ||
            error === "deb-busy")
        )
          setPhase(error);
        else if (deb && isDebRefusal(error)) retireOffer(error);
        else if (apt && error === "deb-cancelled") setPhase("cancelled");
        else setPhase("failedInstall");
      } finally {
        busy.current = false;
        if (!changed && !appImage.current && !apt) void refreshInstalled();
      }
      if (changed) replaceOffer();
      return;
    }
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
        if (linux) {
          await restartUpdate(restartVersion);
          return;
        }
        const status = await installUpdate(versionOffered);
        if (status === "missingDownload") downloaded.current = false;
        if (status === "installer") setPhase("ready");
        else if (status !== "restarting") setPhase(status);
      }
    } catch {
      setPhase(linux ? "failedRestart" : "failedInstall");
    } finally {
      busy.current = false;
    }
  };
  const w = words[language];
  const sourceLabel = deb ? (apt ? " · APT" : " · GitHub") : "";
  function notice(surface: "card" | "settings"): Notice | null {
    if (githubInstall) {
      return {
        text:
          phase === "githubOffer"
            ? language === "ru"
              ? `На GitHub доступна Ummka ${versionOffered}`
              : `Ummka ${versionOffered} is available on GitHub`
            : debMessages["deb-archive-offline"][language].replace(
                "{version}",
                versionOffered,
              ),
        action: language === "ru" ? "Обновить с GitHub" : "Update from GitHub",
        run: install,
      };
    }
    if (isDebRefusal(phase)) {
      const guide = phase === "deb-unconfigured" ? "connect" : "recover";
      const text = debMessages[phase][language];
      switch (phase) {
        case "deb-github-download":
          return { text, action: w.retry, run: () => void check(surface) };
        case "deb-index-unavailable":
          return {
            text,
            action: language === "ru" ? "Проверить на GitHub" : "Check GitHub",
            run: () => void check(surface, "github"),
          };
        case "deb-unconfigured":
        case "deb-held":
          return { text, guide };
        case "deb-permissions":
        case "deb-invalid":
        case "deb-identity":
        case "deb-unknown":
          return surface === "card"
            ? { text, guide, action: w.menu, run: () => void check(surface) }
            : { text, guide };
        case "deb-busy":
          return { text, action: w.retry };
        case "deb-free":
          if (apt) return { text, action: w.retry, run: install };
          break;
      }
      // Only a transient install error retains a live APT action.
      return {
        text,
        guide,
        action: w.retry,
        run: apt ? install : () => void check(surface),
      };
    }
    switch (phase) {
      case null:
        return null;
      case "githubCheck":
        return {
          text:
            language === "ru"
              ? "Проверяем обновления на GitHub…"
              : "Checking GitHub for updates…",
        };
      case "githubCancelled":
        return {
          text: w.cancelled,
          action: w.retry,
          run: () => void check(surface),
        };
      case "githubOffer":
        return null;
      case "offer":
        return {
          text: w.offer(versionOffered) + sourceLabel,
          action: apt ? w.update : w.download,
          run: apt ? install : download,
        };
      case "downloading":
        return { text: w.downloading(versionOffered), action: w.download };
      case "applying":
        return {
          text: linux ? w.restarting : w.applying,
          action: isAndroid ? w.install : w.restart,
        };
      case "editing":
      case "files":
        return { text: w[phase], action: w.retry, run: install };
      case "failedDraft":
        return { text: w.failedDraft, action: w.retry, run: install };
      case "installed":
        return {
          text: w.installed(restartVersion),
          action: w.restart,
          run: install,
        };
      case "cancelled":
        return { text: w.cancelled, action: w.update, run: install };
      case "githubOpening":
      case "opening":
      case "ready":
        if (apt) {
          const message = {
            checking: w.checkingPackages,
            downloading: w.downloading(versionOffered),
            installing: w.installingPackage,
            verifying: w.verifying,
          };
          return { text: stage ? message[stage] : w.confirm, action: w.update };
        }
        return {
          text: w.ready(versionOffered) + sourceLabel,
          action: isAndroid || linux ? w.install : w.restart,
          run: phase === "opening" ? undefined : install,
        };
      case "permission":
        return { text: w.permission, action: w.settings, run: install };
      case "failedCheck":
        if (linux && downloaded.current) {
          return {
            text: `${w.failedCheck}. ${w.ready(versionOffered)}${sourceLabel}`,
            action: appImage.current ? w.retry : w.install,
            run: install,
          };
        }
        return {
          text: w.failedCheck,
          action: w.retry,
          run:
            appImage.current && versionOffered
              ? download
              : () => void check(surface),
        };
      case "failedDownload":
        return {
          text: w.failedDownload,
          action: w.retry,
          run: download,
        };
      case "missingDownload":
        return {
          text: w.missingDownload,
          action: w.download,
          run: download,
        };
      case "failedRestart":
        return { text: w.failedRestart, action: w.retryRestart, run: install };
      case "confirmInstall":
        return { text: w[phase], action: w.retry, run: refreshInstalled };
      case "failedInstall":
        return {
          text: w.failedInstall,
          action: w.retry,
          run: install,
        };
      default:
        return { text: w[phase] };
    }
  }
  // Pending work and retries belong to the same command, even when its label changes.
  function command() {
    if (restartVersion) return "restart";
    if (githubInstall || phase === "githubOpening") return "githubInstall";
    if (phase === "deb-index-unavailable") return "githubCheck";
    if (confirming) return "confirm";
    if (!deb) return "check";
    return apt || downloaded.current ? "install" : "download";
  }
  const settingsNotice = notice("settings");
  const appImageInstalled = appImage.current && Boolean(restartVersion);
  // An installed AppImage needs a Restart action even if Application closed
  // while the download or replacement was in progress.
  const showCard = appImageInstalled
    ? !settingsSection
    : cardSource !== "settings" && !(debMode && settingsSection);
  const currentNotice = cardSource && showCard ? notice("card") : null;
  if (currentNotice && refreshing) currentNotice.run = undefined;
  return (
    <Updates.Provider
      value={{
        statistics,
        saveStatistics,
        check,
        runInSettings(action, saveDrafts) {
          if (githubInstall) dismissed.current = false;
          else if (!debMode || restartVersion) dismissed.current = true;
          setCardSource(dismissed.current ? "settings" : "automatic");
          action(saveDrafts);
        },
        dismiss,
        installing,
        notice: currentNotice,
        settingsNotice,
        settingsRef: setSettingsSection,
        deb: debMode,
        actionKey: debMode
          ? JSON.stringify([
              replacement,
              command(),
              deb?.source,
              deb?.id,
              versionOffered,
              restartVersion,
            ])
          : "",
        checkingDisabled:
          waitingForLock ||
          installing ||
          (debMode &&
            (refreshing ||
              phase === "downloading" ||
              phase === "opening" ||
              phase === "githubOpening")),
        appImageInstalled,
        refreshing,
        foreground: cardSource === "card" && !debMode,
        offeredVersion:
          currentNotice && !deb && phase === "offer"
            ? versionOffered
            : undefined,
        language,
      }}
    >
      {children}
    </Updates.Provider>
  );
}
