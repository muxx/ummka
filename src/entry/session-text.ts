import { targetPlatform } from "../build-platform";

export function deviceStorageIssue(error: unknown) {
  return targetPlatform === "linux" &&
    error === "credential_storage_unavailable"
    ? "keyring"
    : "storage";
}

export const sessionText = {
  en: {
    opening: "Opening Ummka…",
    keyring:
      "Check that your desktop keyring is running and unlocked, then try again. On Debian or Ubuntu, GNOME Keyring is available in the gnome-keyring package.",
    storage: "Couldn’t read or save this device’s account data.",
    retry: "Try again",
    waiting: "Continue in your browser",
    cancel: "Cancel sign-in",
    cancelling: "Finishing sign-in…",
    unsupported: "This device has no browser that supports secure sign-in.",
    unavailable: "Couldn’t open the system browser. Try again.",
    busy: "Another sign-in is in progress.",
    exchange: "Couldn’t verify the sign-in with Mattermost. Try again.",
    notSaved:
      "Couldn’t save your sign-in on this device. The new server session was closed.",
    unconfirmed:
      "Couldn’t save your sign-in. Mattermost hasn’t confirmed that the new server session was closed.",
  },
  ru: {
    opening: "Открываем Ummka…",
    keyring:
      "Проверьте, что служба хранения паролей запущена и связка ключей разблокирована, затем повторите вход. В Debian и Ubuntu GNOME Keyring доступен в пакете gnome-keyring.",
    storage:
      "Не удалось прочитать или сохранить данные аккаунта на устройстве.",
    retry: "Повторить",
    waiting: "Продолжите вход в браузере",
    cancel: "Отменить вход",
    cancelling: "Завершаем вход…",
    unsupported: "На устройстве нет браузера с поддержкой защищённого входа.",
    unavailable: "Не удалось открыть системный браузер. Попробуйте ещё раз.",
    busy: "Другой вход уже выполняется.",
    exchange:
      "Не удалось подтвердить вход на сервере Mattermost. Попробуйте ещё раз.",
    notSaved:
      "Не удалось сохранить вход на устройстве. Новая сессия на сервере завершена.",
    unconfirmed:
      "Не удалось сохранить вход. Сервер не подтвердил завершение новой сессии.",
  },
} as const;
