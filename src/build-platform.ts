// Vite and Vitest both preserve the Tauri target as a string.
export const targetPlatform: string = import.meta.env.UMMKA_PLATFORM;

export const isDesktop = ["darwin", "windows", "linux"].includes(
  targetPlatform,
);
export function isIPad() {
  return (
    targetPlatform === "ios" &&
    "__UMMKA_IPAD__" in window &&
    window.__UMMKA_IPAD__ === true
  );
}
export const isAndroid = targetPlatform === "android";
export const isMobile = isAndroid || targetPlatform === "ios";
export const hasDocumentPicker =
  isAndroid || targetPlatform === "darwin" || targetPlatform === "linux";
export const hasComposerImagePaste =
  targetPlatform === "darwin" || targetPlatform === "linux";
export const hasComposerFileDrop =
  targetPlatform === "darwin" || targetPlatform === "linux";
export const usesCommandKey = targetPlatform === "darwin";
export function hasPrimaryShortcutModifier(
  event: Pick<KeyboardEvent, "ctrlKey" | "metaKey">,
) {
  return (
    event.ctrlKey !== event.metaKey &&
    (usesCommandKey ? event.metaKey : event.ctrlKey)
  );
}

export const usesMacOSOverlay = targetPlatform === "darwin";

export const updatesFromGitHub = import.meta.env.UMMKA_RELEASE_UPDATES === "1";
