import {
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
} from "react";
import { createPortal } from "react-dom";
import { guardButtonActivation } from "../controls/button-activation";
import { useFocusOnRemoval } from "../controls/use-focus-on-removal";
import { WindowDialog } from "../controls/WindowDialog";
import type { EntryLanguage } from "../entry/language";

import { debInstallerBusy } from "./client";

export const debMessages = {
  "deb-invalid": {
    ru: "Обновление остановлено. Проверьте подпись, размер, контрольную сумму и срок действия данных репозитория.",
    en: "Update stopped. Check the signature, file size, checksum and repository metadata validity.",
  },
  "deb-identity": {
    ru: "Источник или версия пакета не совпадают. Обновление остановлено.",
    en: "Package source or version mismatch. Update stopped.",
  },
  "deb-permissions": {
    ru: "Попросите администратора проверить права доступа к файлам и папкам APT.",
    en: "Ask an administrator to check permissions on APT files and folders.",
  },
  "deb-unknown": {
    ru: "Не удалось подтвердить установку. Проверьте версию в системе.",
    en: "Couldn’t confirm installation. Check the installed version.",
  },
  "deb-authorization": {
    ru: "Не удалось получить права. Обновите Ummka через терминал или повторите попытку.",
    en: "Couldn’t get permission. Update Ummka in a terminal or try again.",
  },
  "deb-dependencies": {
    ru: "Не удалось подобрать или скачать зависимости. Проверьте источники пакетов или повторите позже.",
    en: "Couldn’t resolve or download dependencies. Check the package sources or try again later.",
  },
  "deb-space": {
    ru: "Освободите место на диске и повторите попытку.",
    en: "Free up disk space and try again.",
  },
  "deb-index-unavailable": {
    ru: "Сервер APT недоступен.",
    en: "Can’t reach the APT repository.",
  },
  "deb-archive-offline": {
    ru: "APT не смог скачать Ummka {version}.",
    en: "APT couldn’t download Ummka {version}.",
  },
  "deb-network": {
    ru: "Не удалось скачать пакеты. Проверьте подключение или повторите позже.",
    en: "Couldn’t download packages. Check your connection or try again later.",
  },
  "deb-github-download": {
    ru: "Не удалось скачать Ummka с GitHub. Повторите проверку через APT.",
    en: "Couldn’t download Ummka from GitHub. Check again through APT.",
  },
  "deb-missing": {
    ru: "Пакет не найден. Обновите списки пакетов в APT.",
    en: "Package not found. Refresh the APT package lists.",
  },
  "deb-interrupted": {
    ru: "Предыдущая установка прервалась. Завершите настройку пакетов.",
    en: "A previous installation was interrupted. Finish configuring packages.",
  },
  "deb-conflict": {
    ru: "Обновление остановлено. Проверьте настройки APT и возможные конфликты пакетов.",
    en: "Update stopped. Check the APT configuration and possible package conflicts.",
  },
  "deb-wait": {
    ru: "Менеджер пакетов занят. Повторите попытку позже.",
    en: "The package manager is busy. Try again later.",
  },
  "deb-apt": {
    ru: "APT не смог обновить Ummka. Проверьте причину в терминале.",
    en: "APT couldn’t update Ummka. Check the error in a terminal.",
  },
  "deb-held": {
    ru: "Обновления Ummka заблокированы в APT.",
    en: "Ummka is on hold in APT.",
  },
  "deb-unconfigured": {
    ru: "Настройка APT для Ummka не завершена.",
    en: "Ummka’s APT setup is incomplete.",
  },
  "deb-busy": {
    ru: "Другая программа обновляет пакеты. Дождитесь её завершения.",
    en: "Another app is updating packages. Wait for it to finish.",
  },
  "deb-free": {
    ru: "Теперь можно повторить обновление.",
    en: "You can retry the update now.",
  },
};

const refusals = Object.keys(debMessages);
export function isDebRefusal(
  value: unknown,
): value is keyof typeof debMessages {
  return typeof value === "string" && refusals.includes(value);
}

// Only poll after APT reports a lock. A successful check enables Retry;
// it never starts another privileged operation.
export function usePackageLock(
  waiting: boolean,
  resume: (phase: "deb-free" | "deb-wait") => void,
) {
  useEffect(() => {
    if (!waiting) return;
    let stopped = false;
    let checking = false;
    let timer: number | undefined;
    async function check() {
      window.clearTimeout(timer);
      if (checking || document.hidden) return;
      checking = true;
      const busy = await debInstallerBusy().catch(() => null);
      checking = false;
      if (stopped) return;
      if (busy) timer = window.setTimeout(check, 2500);
      else resume(busy === false ? "deb-free" : "deb-wait");
    }
    void check();
    document.addEventListener("visibilitychange", check);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [waiting, resume]);
}

export type DebGuide = "connect" | "recover";

export function InstallationGuide({
  language,
  state,
  fallback,
}: {
  language: EntryLanguage;
  state: DebGuide;
  fallback: RefObject<HTMLButtonElement | null>;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const actionRef = useFocusOnRemoval(fallback);
  const content = useRef<HTMLElement>(null);
  const close = () => dialog.current?.close();
  useLayoutEffect(() => {
    const node = dialog.current;
    return () => {
      if (!node?.open) return;
      const focused = node.contains(document.activeElement);
      node.close();
      if (focused) fallback.current?.focus({ preventScroll: true });
    };
  }, [fallback]);
  const ru = language === "ru";
  const label =
    state === "connect"
      ? ru
        ? "Как подключить APT"
        : "How to set up APT"
      : ru
        ? "Инструкция по обновлению"
        : "Update instructions";
  return (
    <>
      <a
        href={`#${id}`}
        aria-haspopup="dialog"
        ref={actionRef}
        className="update-guide"
        onKeyDown={(event) => guardButtonActivation(event)}
        onClick={(event) => {
          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
          dialog.current?.showModal();
          if (content.current) content.current.scrollTop = 0;
        }}
      >
        {label}
      </a>
      {createPortal(
        <WindowDialog
          presentation="task"
          onBackdropDismiss={close}
          ref={dialog}
          id={id}
          lang={language}
          aria-label={label}
          className="update-help"
        >
          <h2>{label}</h2>
          <section
            className="update-help-body"
            ref={content}
            aria-label={ru ? "Инструкции APT" : "APT instructions"}
            // biome-ignore lint/a11y/noNoninteractiveTabindex: Page and arrow keys scroll the instructions independently of the dialog.
            tabIndex={0}
          >
            {state === "connect" ? (
              <>
                <p>
                  {ru
                    ? "Устанавливать Ummka заново не нужно. Если для вашей версии ещё нет официальной инструкции, используйте обычную сборку с обновлениями через GitHub."
                    : "Keep your existing installation. If your release has no official setup instructions yet, use the standard build with GitHub updates."}
                </p>
                <p>
                  {ru
                    ? "Сверьте отпечаток ключа с инструкцией к выпуску. Попросите администратора проверить настройки источника, ключ и приоритет пакета."
                    : "Verify the key fingerprint against the release instructions. Ask an administrator to check the source, signing key and package priority."}
                </p>
              </>
            ) : (
              <>
                <p>
                  {ru
                    ? "Проверьте подключение и свободное место. Закройте другие менеджеры пакетов после завершения их работы."
                    : "Check your connection and free disk space. Let other package managers finish before closing them."}
                </p>
                <p>
                  {ru
                    ? "Если пакет не найден, обновите списки пакетов командой sudo apt update и повторите попытку. При ошибке подписи проверьте источник и ключ. Если данные устарели или срок их действия ещё не наступил, проверьте дату и время. Если размер или контрольная сумма не совпадают, повторите проверку после синхронизации репозитория. Если ошибка повторится, обратитесь к администратору репозитория."
                    : "If the package is missing, run sudo apt update and retry. For a signature error, check the source and key. If metadata has expired or is not yet valid, check your clock. For a size or checksum mismatch, retry after the repository finishes syncing. If the error persists, contact the repository administrator."}
                </p>
                <p>
                  {ru
                    ? "При конфликте попросите администратора проверить настройки источников и базы пакетов. Не подтверждайте удаление пакетов или понижение их версий."
                    : "For a conflict, ask an administrator to check the sources and package database settings. Do not approve package removals or downgrades."}
                </p>
                <p>
                  {ru
                    ? "Если установка прервалась, проверьте список незавершённых пакетов командой dpkg --audit. Попросите администратора завершить их настройку перед повторной попыткой."
                    : "If installation was interrupted, run dpkg --audit and ask an administrator to finish configuring the listed packages before retrying."}
                </p>
                <p>
                  {ru
                    ? "Если обновления Ummka заблокированы в APT, оставьте блокировку в силе. Обратитесь к администратору, который её установил."
                    : "If APT has put Ummka on hold, leave the hold in place. Contact the administrator who set it."}
                </p>
                <p>
                  {ru
                    ? "При ошибке доступа попросите администратора проверить владельца и права доступа к файлам APT и их родительским папкам."
                    : "For permission errors, ask an administrator to check ownership and permissions on the APT files and their parent directories."}
                </p>
                <p>
                  {ru
                    ? "На MX Linux 25.3 Xfce проверьте источник, обновите систему через APT и перезапустите Ummka."
                    : "On MX Linux 25.3 Xfce, verify the source, update the system through APT and restart Ummka."}
                </p>
                <p>
                  {ru
                    ? "Если репозиторий подключён, но окно подтверждения не появляется, откройте терминал."
                    : "If the repository is configured but no authorization dialog appears, open a terminal."}
                </p>
                <ol>
                  <li>
                    {ru
                      ? "Обновите списки пакетов командой "
                      : "Refresh the package lists with "}
                    <code>sudo apt update</code>.
                  </li>
                  <li>
                    {ru
                      ? "Проверьте версию и адрес источника командой "
                      : "Check the candidate version and source with "}
                    <code>apt-cache policy ummka</code>.
                  </li>
                  <li>
                    {ru
                      ? "Если всё верно, выполните "
                      : "If both are correct, run "}
                    <code>
                      sudo apt install --only-upgrade --no-remove
                      --no-install-recommends ummka:amd64
                    </code>
                    {ru
                      ? ". Проверьте список изменений перед подтверждением."
                      : ". Review the changes before confirming."}
                  </li>
                </ol>
              </>
            )}
            <p>
              {ru
                ? "После исправления выберите «Настройки → Приложение → Проверить сейчас»."
                : "After the repair, choose Settings → Application → Check now."}
            </p>
          </section>
          <button
            type="button"
            className="secondary-action"
            onKeyDown={(event) => guardButtonActivation(event)}
            onClick={close}
          >
            {ru ? "Закрыть" : "Close"}
          </button>
        </WindowDialog>,
        document.body,
      )}
    </>
  );
}
