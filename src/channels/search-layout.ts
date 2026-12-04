import { createContext } from "react";
import { isMobile } from "../build-platform.ts";

export const SearchDrawerScreen = createContext(false);

export function fullScreenSearch() {
  const { innerWidth, innerHeight } = window;
  return innerWidth <= 740 || (isMobile && innerHeight <= 740);
}

export function watchSearchLayout(changed: () => void) {
  window.addEventListener("resize", changed);
  return () => window.removeEventListener("resize", changed);
}
