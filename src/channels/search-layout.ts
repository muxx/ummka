import { isMobile } from "../build-platform.ts";

export function fullScreenSearch() {
  const { innerWidth, innerHeight } = window;
  return innerWidth <= 740 || (isMobile && innerHeight <= 740);
}
