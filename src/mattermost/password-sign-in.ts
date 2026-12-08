import { Channel, invoke } from "@tauri-apps/api/core";
import type { PaletteMode } from "../appearance/palette";
import type { EntryLanguage } from "../entry/language.ts";

type Presentation = {
  serverUrl: string;
  siteName: string;
  loginLabel: string;
  ldapOnly: boolean;
  appearance: PaletteMode;
  systemTheme: boolean;
  highContrast: boolean;
  language: EntryLanguage;
};

type Outcome =
  | { status: "back" | "cancelled" }
  | { status: "signed_in"; user_id: string };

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
