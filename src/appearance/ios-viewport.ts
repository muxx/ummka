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
    // Leave room for a docked keyboard, a two-row search bar and a
    // formatted draft even in a small resizable iPad window.
    root.toggleAttribute("data-ios-low", layout < 600);
    const inset = layout - height;
    if (scale !== 1 || height <= 0 || inset < 1) {
      reset();
      return;
    }
    // WKWebView can report the new viewport offset before moving the
    // fixed layer, or keep the old offset on resume. Correct only the
    // displacement actually visible at the top of the workspace.
    root.style.setProperty("--ios-visible-height", `${height}px`);
    root.toggleAttribute("data-ios-keyboard", true);
    const previous =
      parseFloat(root.style.getPropertyValue("--ios-fixed-top")) || 0;
    const rect = view.document
      .querySelector(".channels-frame")
      ?.getBoundingClientRect();
    const pan = rect?.height ? previous - rect.top : viewport.offsetTop;
    const fixedTop = Math.min(inset, Math.max(0, pan));
    root.style.setProperty("--ios-fixed-top", `${fixedTop}px`);
  };
  // UIKit may finish the keyboard or foreground animation without
  // sending another resize. Stop sampling once the transition is over.
  let frame: number | undefined;
  const resume = () => {
    if (frame !== undefined) view.cancelAnimationFrame(frame);
    update();
    if (view.document.hidden) return;
    const until = view.performance.now() + 500;
    const follow = (now: number) => {
      if (view.document.hidden || signal.aborted) return;
      update();
      if (now < until) frame = view.requestAnimationFrame(follow);
    };
    frame = view.requestAnimationFrame(follow);
  };
  view.document.addEventListener("visibilitychange", resume, { signal });
  view.addEventListener("pageshow", resume, { signal });
  view.addEventListener("focus", resume, { signal });
  viewport.addEventListener("resize", resume, { signal });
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
