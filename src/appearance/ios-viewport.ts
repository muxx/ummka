// WKWebView can pan the visual viewport as well as shorten it for a docked
// keyboard. Let WebKit handle pinch zoom without moving the layout under it.
export function observeIosViewport(view: Window, signal: AbortSignal) {
  const viewport = view.visualViewport;
  if (!viewport || signal.aborted) return;
  const root = view.document.documentElement;
  const reset = () => {
    root.removeAttribute("data-ios-keyboard");
    root.style.removeProperty("--ios-visible-height");
    root.style.removeProperty("--ios-visible-top");
    root.style.removeProperty("--ios-fixed-top");
  };
  // A tap on Send blurs the field before click. Keep the compact layout
  // until the keyboard closes or another text input takes over.
  const trackInput = () => {
    if (!root.hasAttribute("data-ios-keyboard")) return;
    const field = view.document.activeElement;
    if (field?.matches("textarea, input, [contenteditable=true]")) {
      root.dataset.iosKeyboard = field.matches(".draft-box textarea")
        ? "composer"
        : "";
    }
  };
  const update = () => {
    const { height, pageTop, scale } = viewport;
    const inset = view.innerHeight - height;
    if (scale !== 1 || height <= 0 || inset < 1) {
      reset();
      return;
    }
    const top = Math.min(inset, Math.max(0, pageTop));
    root.style.setProperty("--ios-visible-top", `${top}px`);
    // Fixed notices are relative to the layout viewport, not the document.
    const fixedTop = Math.min(inset, Math.max(0, viewport.offsetTop));
    root.style.setProperty("--ios-fixed-top", `${fixedTop}px`);
    root.style.setProperty("--ios-visible-height", `${height}px`);
    root.toggleAttribute("data-ios-keyboard", true);
    trackInput();
  };
  view.document.addEventListener("focusin", trackInput, { signal });
  viewport.addEventListener("resize", update, { signal });
  viewport.addEventListener("scroll", update, { signal });
  view.addEventListener("resize", update, { signal });
  view.addEventListener("scroll", update, { signal });
  signal.addEventListener("abort", reset, { once: true });
  update();
}
