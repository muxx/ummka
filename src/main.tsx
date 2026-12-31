import { isTauri } from "@tauri-apps/api/core";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import {
  observeAndroidNavigationInsets,
  syncAndroidSystemBars,
} from "./appearance/android-system-bars";
import { observeIosViewport } from "./appearance/ios-viewport";
import { observeKeyboardNavigation } from "./appearance/keyboard-navigation";
import { windowAppearance } from "./appearance/window";
import {
  isAndroid,
  isDesktop,
  isMobile,
  targetPlatform,
} from "./build-platform";
import { copyPublishedSelection } from "./channels/published-selection-copy";
import { observeIosEdgeBack } from "./controls/ios-edge-back";
import { observeOverlayScrollbars } from "./controls/overlay-scrollbars";
import { observeTextTooltips } from "./controls/text-tooltip";
import { startZoom } from "./desktop/zoom";
import { installAbortSignalMethods } from "./device/abort-signal";
import { installToggleAttribute } from "./device/toggle-attribute";
import { entryLanguage } from "./entry/language";
import "./appearance/base.css";
import "./controls/text-tooltip.css";

installAbortSignalMethods();
installToggleAttribute();
const container = document.getElementById("root");
if (!container) throw new Error("React mount element is missing");

const language = entryLanguage(window.navigator.languages);
document.documentElement.lang = language;
document.documentElement.toggleAttribute("data-mobile-ui", isMobile);
const stopKeyboardNavigation = observeKeyboardNavigation(window);
const stopScrollbars =
  targetPlatform === "linux" ? observeOverlayScrollbars() : undefined;
const stopTooltips = observeTextTooltips(window);
const stopSystemBars = isAndroid
  ? windowAppearance.subscribe(syncAndroidSystemBars)
  : undefined;
const navigation = new AbortController();
if (targetPlatform === "ios") {
  observeIosViewport(window, navigation.signal);
  observeIosEdgeBack(window, navigation.signal);
}
document.addEventListener("copy", copyPublishedSelection);
import.meta.hot?.dispose(() => {
  navigation.abort();
  stopKeyboardNavigation();
  stopTooltips();
  stopScrollbars?.();
  stopSystemBars?.();
  document.removeEventListener("copy", copyPublishedSelection);
});

const root = createRoot(container);
function render() {
  if (!navigation.signal.aborted) root.render(<App language={language} />);
}
// Measure before the first menu can open, so it has its final position on the
// first frame. Further measurements follow Android's inset changes.
if (isAndroid && isTauri()) {
  void observeAndroidNavigationInsets(navigation.signal).then(render);
} else if (isDesktop && isTauri()) {
  void startZoom(navigation.signal).then(render);
} else {
  render();
}
