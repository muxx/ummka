import { createRoot } from "react-dom/client";
import { App } from "./App";
import { syncAndroidSystemBars } from "./appearance/android-system-bars";
import { observeKeyboardNavigation } from "./appearance/keyboard-navigation";
import { windowAppearance } from "./appearance/window";
import { isAndroid } from "./build-platform";
import { copyPublishedMentions } from "./channels/published-mention-copy";
import { observeTextTooltips } from "./controls/text-tooltip";
import { installAbortSignalMethods } from "./device/abort-signal";
import { entryLanguage } from "./entry/language";
import "./appearance/base.css";
import "./controls/text-tooltip.css";

installAbortSignalMethods();
const container = document.getElementById("root");
if (!container) throw new Error("React mount element is missing");

const language = entryLanguage(window.navigator.languages);
document.documentElement.lang = language;
const stopKeyboardNavigation = observeKeyboardNavigation(window);
const stopTooltips = observeTextTooltips(window);
const stopSystemBars = isAndroid
  ? windowAppearance.subscribe(syncAndroidSystemBars)
  : undefined;
document.addEventListener("copy", copyPublishedMentions);
import.meta.hot?.dispose(() => {
  stopKeyboardNavigation();
  stopTooltips();
  stopSystemBars?.();
  document.removeEventListener("copy", copyPublishedMentions);
});
createRoot(container).render(<App language={language} />);
