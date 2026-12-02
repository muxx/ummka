import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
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
  installUpdate,
  nativeUpdateMenu,
  type Offer,
  openInstallSettings,
} from "./client";
import "./updates.css";

const words = {
  ru: {
    entry: "Проверить обновления",
    menu: "Обновления Ummka",
    badge: "Доступно обновление",
    checking: "Проверяем обновления…",
    current: "Установлена последняя версия",
    available: (v: string) => `Доступна Ummka ${v}`,
    later: "Позже",
    done: "Готово",
    close: "Закрыть",
    hide: "Скрыть",
    install: "Обновить и перезапустить",
    download: "Скачать обновление",
    loading: "Загружаем обновление…",
    failed: "Не удалось проверить обновления",
    failedInstall: "Не удалось установить обновление",
    network: "Проверьте подключение к интернету.",
    retry: "Повторить",
    permission: "Разрешите установку",
    explain:
      "В настройках Android разрешите установку приложений из источника Ummka. Затем вернитесь сюда.",
    settings: "Открыть настройки",
    installer: "Обновление загружено",
    confirm: "Подтвердите установку в системном окне Android.",
    proceed: "Установить",
  },
  en: {
    entry: "Check for updates",
    menu: "Ummka updates",
    badge: "Update available",
    checking: "Checking for updates…",
    current: "You’re up to date",
    available: (v: string) => `Ummka ${v} is available`,
    later: "Later",
    done: "Done",
    close: "Close",
    hide: "Hide",
    install: "Update and restart",
    download: "Download update",
    loading: "Downloading update…",
    failed: "Couldn’t check for updates",
    failedInstall: "Couldn’t install the update",
    network: "Check your internet connection.",
    retry: "Retry",
    permission: "Allow installation",
    explain:
      "In Android settings, allow Ummka to install apps from this source. Then return here.",
    settings: "Open settings",
    installer: "Update downloaded",
    confirm: "Confirm installation in the Android system window.",
    proceed: "Install",
  },
};
const Updates = createContext<{
  open: () => void;
  available: boolean;
  language: EntryLanguage;
} | null>(null);
export function useUpdateAvailable() {
  return useContext(Updates)?.available ?? false;
}
export function UpdateEntry({ account = false }: { account?: boolean }) {
  const updates = useContext(Updates);
  if (!updates) return null;
  const w = words[updates.language];
  return (
    <button
      type="button"
      className={account ? "entry-secondary" : "update-entry"}
      onClick={updates.open}
    >
      {updates.available ? w.badge : account ? w.menu : w.entry}
    </button>
  );
}
type Phase =
  | "checking"
  | "current"
  | "available"
  | "loading"
  | "failed"
  | "failedInstall"
  | "permission"
  | "installer";
const day = 24 * 60 * 60 * 1000;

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

function UpdateProvider({
  language,
  children,
}: {
  language: EntryLanguage;
  children: ReactNode;
}) {
  const [offer, setOffer] = useState<Offer | null>(null);
  const [phase, setPhase] = useState<Phase>("checking");
  const [visible, setVisible] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const busy = useRef(false);
  const last = useRef(0);
  const check = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    last.current = Date.now();
    setPhase("checking");
    try {
      const result = await checkUpdate();
      setOffer(result);
      setPhase(result ? "available" : "current");
    } catch {
      setPhase("failed");
    } finally {
      busy.current = false;
    }
  }, []);
  const open = useCallback(() => {
    setVisible(true);
    if (!offer) void check();
  }, [offer, check]);
  const manual = useCallback(() => {
    setVisible(true);
    void check();
  }, [check]);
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
      if (
        !document.hidden &&
        Date.now() - last.current >= day &&
        !dialog.current?.open
      )
        void check();
    };
    tick();
    const timer = window.setInterval(tick, 60000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [check]);
  useEffect(() => {
    const panel = dialog.current;
    if (visible && panel && !panel.open) panel.showModal();
  }, [visible]);
  const install = async () => {
    if (!offer || busy.current) return;
    busy.current = true;
    try {
      if (phase === "permission") {
        await openInstallSettings();
        setPhase("installer");
      } else {
        setPhase("loading");
        const result = await installUpdate(offer.version);
        if (result !== "restarting") setPhase(result);
      }
    } catch {
      setPhase("failedInstall");
    } finally {
      busy.current = false;
    }
  };
  const w = words[language];
  const title =
    phase === "available" && offer
      ? w.available(offer.version)
      : phase === "available"
        ? w.checking
        : w[phase];
  const body =
    phase === "current"
      ? `Ummka ${version}`
      : phase === "available"
        ? offer?.notes
        : phase === "failed"
          ? w.network
          : phase === "permission"
            ? w.explain
            : phase === "installer"
              ? w.confirm
              : phase === "loading" && offer
                ? `Ummka ${offer.version}`
                : "";
  const action =
    phase === "available"
      ? isAndroid
        ? w.download
        : w.install
      : phase === "failed" || phase === "failedInstall"
        ? w.retry
        : phase === "permission"
          ? w.settings
          : phase === "installer"
            ? w.proceed
            : null;
  const dismiss =
    phase === "current"
      ? w.done
      : phase === "loading"
        ? w.hide
        : offer
          ? w.later
          : w.close;
  return (
    <Updates.Provider value={{ open, available: !!offer, language }}>
      {children}
      {visible && (
        <dialog
          ref={dialog}
          className="update-panel"
          aria-labelledby="app-update-title"
          onCancel={(event) => {
            event.preventDefault();
            event.currentTarget.close();
          }}
          onClose={() => setVisible(false)}
        >
          <h2 id="app-update-title" aria-live="polite">
            {title}
          </h2>
          {body && <p>{body}</p>}
          <footer>
            <button type="button" onClick={() => dialog.current?.close()}>
              {dismiss}
            </button>
            {action && (
              <button
                type="button"
                data-primary=""
                onClick={() => void (phase === "failed" ? check() : install())}
              >
                {action}
              </button>
            )}
          </footer>
        </dialog>
      )}
    </Updates.Provider>
  );
}
