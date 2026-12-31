// WKWebView can pan the visual viewport as well as shorten it for a docked
// keyboard. Let WebKit handle pinch zoom without moving the layout under it.
export function observeIosViewport(view: Window, signal: AbortSignal) {
  const viewport = view.visualViewport;
  if (!viewport || signal.aborted) return;
  const root = view.document.documentElement;
  const reset = () => {
    root.removeAttribute("data-ios-keyboard");
    root.style.removeProperty("--ios-visible-height");
    root.style.removeProperty("--ios-fixed-top");
  };
  const update = () => {
    if (view.document.hidden) return;
    const { height, scale } = viewport;
    // WebKit can shrink innerHeight together with the visual viewport
    // while the document still has the full layout height.
    const layout = Math.max(root.clientHeight, view.innerHeight);
    // Only the window chooses the heading. The keyboard shortens the feed.
    root.toggleAttribute("data-ios-low", layout <= 480);
    const inset = layout - height;
    if (scale !== 1 || height <= 0 || inset < 1) {
      reset();
      return;
    }
    // Document panning (pageTop) already moves past fixed elements.
    const fixedTop = Math.min(inset, Math.max(0, viewport.offsetTop));
    root.style.setProperty("--ios-fixed-top", `${fixedTop}px`);
    root.style.setProperty("--ios-visible-height", `${height}px`);
    root.toggleAttribute("data-ios-keyboard", true);
  };
  // On app switch WebKit can restore geometry after the foreground event
  // without dispatching a matching visual viewport resize.
  let frame: number | undefined;
  const resume = () => {
    if (frame !== undefined) view.cancelAnimationFrame(frame);
    update();
    if (!view.document.hidden) frame = view.requestAnimationFrame(update);
  };
  view.document.addEventListener("visibilitychange", resume, { signal });
  view.addEventListener("pageshow", resume, { signal });
  view.addEventListener("focus", resume, { signal });
  viewport.addEventListener("resize", update, { signal });
  viewport.addEventListener("scroll", update, { signal });
  view.addEventListener("resize", update, { signal });
  view.addEventListener("scroll", update, { signal });
  signal.addEventListener(
    "abort",
    () => {
      if (frame !== undefined) view.cancelAnimationFrame(frame);
      root.removeAttribute("data-ios-low");
      reset();
    },
    { once: true },
  );
  update();
}
