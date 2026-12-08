export function measureFeedbackSafeArea(top = 8, bottom = 16) {
  const safeArea = document.querySelector<HTMLElement>(".feedback-safe-area");
  if (!safeArea) throw Error("Missing feedback safe area");
  Object.defineProperty(safeArea, "getBoundingClientRect", {
    value: () =>
      new DOMRect(
        0,
        top,
        390,
        document.documentElement.clientHeight - top - bottom,
      ),
  });
}
