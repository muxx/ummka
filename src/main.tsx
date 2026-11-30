import { createRoot } from "react-dom/client";
import { App } from "./App";
import { observeKeyboardNavigation } from "./appearance/keyboard-navigation";
import "./appearance/window";
import { observeTextTooltips } from "./controls/text-tooltip";
import { entryLanguage } from "./entry/language";
import "./appearance/base.css";
import "./controls/text-tooltip.css";

const container = document.getElementById("root");
if (!container) throw new Error("React mount element is missing");

const language = entryLanguage(window.navigator.languages);
document.documentElement.lang = language;
const stopKeyboardNavigation = observeKeyboardNavigation(window);
const stopTooltips = observeTextTooltips(window);
import.meta.hot?.dispose(() => {
  stopKeyboardNavigation();
  stopTooltips();
});
createRoot(container).render(<App language={language} />);
