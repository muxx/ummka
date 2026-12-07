import type { SignInMethod } from "../mattermost/own-account-security.ts";

const providers: Record<
  Exclude<SignInMethod, "email" | "magic_link">,
  string
> = {
  gitlab: "GitLab",
  google: "Google",
  office365: "Entra ID",
  openid: "OpenID Connect",
  ldap: "AD/LDAP",
  saml: "SAML",
};

export function signInProvider(method: SignInMethod | null) {
  return method && method !== "email" && method !== "magic_link"
    ? providers[method]
    : null;
}

export const accountSecurityCopy = {
  en: {
    signIn: "Sign-in",
    integrations: "Integrations",
    account: "Account",
    openWeb: "Open web app",
    changeOn: (host: string) =>
      `Change them in the ${host} web app: Profile → Security.`,
    password: "Password",
    emailPassword: "For signing in with email and password",
    changed: (date: string) => `Changed ${date}`,
    providerPassword: (name: string) =>
      `You sign in with ${name}. Change your password there.`,
    externalPassword:
      "You sign in with an external provider. Change your password there.",
    magicLink: "You sign in with a link from an email. There’s no password.",
    mfa: "Two-factor authentication",
    mfaOn: "On: a code from your app when you sign in",
    mfaOff: "Off",
    mfaRequired: "Required on this server",
    setUp: "Set up",
    method: "Sign-in method",
    currentEmail: "Now: email and password",
    current: (name: string) => `Now: ${name}`,
    currentMagicLink: "Now: a link from an email",
    currentExternal: "Now: an external provider",
    history: "Access history",
    historyHelp: "When and where your account was accessed",
    sessions: "Active sessions",
    sessionsHelp: "Where you’re signed in. You can sign out there.",
    tokens: "Personal access tokens",
    tokensHelp: "For scripts and bots",
    oauth: "OAuth apps",
    oauthHelp: "Third-party apps with access to your account",
    deactivate: "Deactivate account",
    deactivateHelp: "Only an administrator can reactivate it",
    delete: "Delete account",
    deleteHelp: (host: string) => `On your administrator’s page at ${host}`,
    go: "Go",
    inBrowser: "Opens in your browser",
    loading: "Loading sign-in details…",
    failed: "Couldn’t load sign-in details",
    retry: "Retry",
    offline: "You’re offline. Sign-in details will load when you reconnect.",
    offlineActions:
      "You’re offline. You can open these pages when you reconnect.",
  },
  ru: {
    signIn: "Вход",
    integrations: "Интеграции",
    account: "Аккаунт",
    openWeb: "Открыть веб-версию",
    changeOn: (host: string) =>
      `Изменить их можно в веб-версии ${host}: «Профиль» → «Безопасность».`,
    password: "Пароль",
    emailPassword: "Для входа по почте и паролю",
    changed: (date: string) => `Изменён ${date}`,
    providerPassword: (name: string) =>
      `Вход через ${name} — пароль меняется там`,
    externalPassword: "Вход через внешний сервис — пароль меняется там",
    magicLink: "Вход по ссылке из письма, пароля нет",
    mfa: "Двухэтапная проверка",
    mfaOn: "Включена: код из приложения при входе",
    mfaOff: "Выключена",
    mfaRequired: "Обязательна на этом сервере",
    setUp: "Настроить",
    method: "Способ входа",
    currentEmail: "Сейчас — почта и пароль",
    current: (name: string) => `Сейчас — ${name}`,
    currentMagicLink: "Сейчас — ссылка из письма",
    currentExternal: "Сейчас — внешний сервис",
    history: "История входов",
    historyHelp: "Когда и откуда входили в аккаунт",
    sessions: "Активные сеансы",
    sessionsHelp: "Где выполнен вход. Там же можно завершить сеанс",
    tokens: "Личные токены доступа",
    tokensHelp: "Для скриптов и ботов",
    oauth: "Приложения OAuth",
    oauthHelp: "Сторонние приложения с доступом к аккаунту",
    deactivate: "Деактивировать аккаунт",
    deactivateHelp: "Войти снова сможет только администратор",
    delete: "Удалить аккаунт",
    deleteHelp: (host: string) => `На странице администратора ${host}`,
    go: "Перейти",
    inBrowser: "Откроется в браузере",
    loading: "Загружаем сведения о входе…",
    failed: "Не удалось загрузить сведения о входе",
    retry: "Повторить",
    offline: "Нет связи. Сведения о входе загрузятся, когда она вернётся.",
    offlineActions:
      "Нет связи. Открыть эти страницы можно, когда она вернётся.",
  },
} as const;
