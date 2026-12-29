import { Channel, invoke } from "@tauri-apps/api/core";
import type { EntryLanguage } from "../entry/language.ts";
import type { loadInstallationProfile } from "./installation-profile.ts";
import { canonicalServerUrl } from "./server-url.ts";

type BrowserProvider = Awaited<
  ReturnType<typeof loadInstallationProfile>
>["ssoProviders"][number];

type BrowserProgress = { event: "started"; id: string } | { event: "returned" };

export async function signInWithBrowser(
  serverUrl: string,
  provider: BrowserProvider,
  onStarted: (requestId: string) => void,
  language: EntryLanguage,
  onReturned?: () => void,
): Promise<string> {
  const url = canonicalServerUrl(serverUrl);
  const channel = new Channel<BrowserProgress>();
  channel.onmessage = (progress) => {
    if (progress.event === "started") onStarted(progress.id);
    else onReturned?.();
  };
  return invoke<string>("sign_in_with_browser", {
    serverUrl: url,
    provider,
    language,
    onProgress: channel,
  });
}

export function cancelBrowserSignIn(requestId: string) {
  return invoke<boolean>("cancel_browser_sign_in", { requestId });
}
