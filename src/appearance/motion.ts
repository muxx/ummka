export function motionPreference(): MediaQueryList | undefined {
  return window.matchMedia?.("(prefers-reduced-motion: no-preference)");
}
