import { type RefObject, useId, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { guardButtonActivation } from "../controls/button-activation";
import { useFocusOnRemoval } from "../controls/use-focus-on-removal";
import { WindowDialog } from "../controls/WindowDialog";
import type { EntryLanguage } from "../entry/language";

export const debMessages = {
  "deb-permissions": {
    ru: "Попросите администратора проверить права доступа к файлам и папкам APT.",
    en: "Ask an administrator to check permissions on APT files and folders.",
  },
  "deb-unconfigured": {
    ru: "Настройка APT для Ummka не завершена.",
    en: "Ummka’s APT setup is incomplete.",
  },
  "deb-held": {
    ru: "Обновления Ummka заблокированы в APT.",
    en: "Ummka is on hold in APT.",
  },
};

export function isDebRefusal(
  value: unknown,
): value is keyof typeof debMessages {
  return (
    value === "deb-permissions" ||
    value === "deb-unconfigured" ||
    value === "deb-held"
  );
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
      <br />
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
                    ? "Если обновления Ummka заблокированы в APT, оставьте блокировку в силе. Обратитесь к администратору, который её установил."
                    : "If APT has put Ummka on hold, leave the hold in place. Contact the administrator who set it."}
                </p>
                <p>
                  {ru
                    ? "При ошибке доступа попросите администратора проверить владельца и права доступа к файлам APT и их родительским папкам."
                    : "For permission errors, ask an administrator to check ownership and permissions on the APT files and their parent directories."}
                </p>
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
