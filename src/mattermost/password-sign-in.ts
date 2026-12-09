import { Channel, invoke } from "@tauri-apps/api/core";
import type { Appearance } from "../appearance/device";
import type { EntryLanguage } from "../entry/language.ts";
import type { inspectInstallation } from "./inspect-installation";

type Presentation = {
  initialLogin?: string;
  initialMessage?: string;
  serverUrl: string;
  siteName: string;
  loginLabel: string;
  passwordIdentifiers: Awaited<
    ReturnType<typeof inspectInstallation>
  >["passwordIdentifiers"];
  appearance: Appearance;
  highContrast: boolean;
  keyboardNavigation: boolean;
  language: EntryLanguage;
};

type Outcome = (
  | { status: "back" | "cancelled" }
  | {
      status: "reset_required";
      prompt: import("./history-reset").ResetPrompt;
      login: string;
    }
  | { status: "signed_in"; user_id: string }
) & { keyboard_navigation: boolean };

export function presentPasswordSignIn(
  presentation: Presentation,
  onStarted: (requestId: string) => void,
) {
  const channel = new Channel<string>();
  channel.onmessage = onStarted;
  return invoke<Outcome>("present_password_sign_in", {
    presentation,
    onStarted: channel,
  });
}

export function dismissPasswordSignIn(requestId: string) {
  return invoke<boolean>("dismiss_password_sign_in", { requestId });
}
