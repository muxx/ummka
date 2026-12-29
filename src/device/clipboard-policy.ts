import { isAndroid } from "../build-platform.ts";
import {
  observeAndroidClipboardAllowed,
  readAndroidClipboardAllowed,
  writeAndroidClipboardText,
} from "./android-clipboard-policy.ts";

export function writeClipboardText(text: string): Promise<void> {
  if (isAndroid && typeof navigator.clipboard?.writeText !== "function")
    return writeAndroidClipboardText(text);
  return navigator.clipboard.writeText(text);
}

export function readClipboardAllowed(): Promise<boolean> {
  return isAndroid ? readAndroidClipboardAllowed() : Promise.resolve(true);
}

export function observeClipboardAllowed(report: (allowed: boolean) => void) {
  if (isAndroid) return observeAndroidClipboardAllowed(report);
  report(true);
  return () => {};
}
