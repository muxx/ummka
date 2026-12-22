import { type RefCallback, useState } from "react";
import { guardButtonActivation } from "../controls/button-activation";
import type { EntryLanguage } from "../entry/language";
import { openExternalPostLink } from "../mattermost/external-post-link";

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
  actionRef,
}: {
  language: EntryLanguage;
  state: DebGuide;
  actionRef: RefCallback<HTMLElement>;
}) {
  const [failed, setFailed] = useState(false);
  const ru = language === "ru";
  const guide =
    "https://github.com/muxx/ummka/blob/master/docs/linux.md#" +
    (state === "connect" ? "set-up-apt" : "troubleshoot-apt");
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
        href={guide}
        ref={actionRef}
        className="update-guide"
        onKeyDown={(event) => guardButtonActivation(event)}
        onClick={(event) => {
          event.preventDefault();
          setFailed(false);
          void openExternalPostLink(guide).catch(() => setFailed(true));
        }}
      >
        {label}
      </a>
      {failed && (
        <span role="alert">
          <br />
          {ru
            ? "Не удалось открыть браузер. Попробуйте ещё раз."
            : "Couldn’t open the browser. Try again."}
        </span>
      )}
    </>
  );
}
