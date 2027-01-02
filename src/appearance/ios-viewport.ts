// WKWebView can shrink innerHeight together with the visual viewport
// while the document still has the full layout height.
export function iosLayoutHeight(view: Window) {
  return Math.max(view.document.documentElement.clientHeight, view.innerHeight);
}

// WKWebView can pan the visual viewport as well as shorten it for a docked
// keyboard. Let WebKit handle pinch zoom without moving the layout under it.
export function observeIosViewport(view: Window, signal: AbortSignal) {
  const viewport = view.visualViewport;
  if (!viewport || signal.aborted) return;
  const root = view.document.documentElement;
  observeDraftTaps(view, signal);
  const transitionMs = 500;
  let restoringUntil = 0;
  const reset = () => {
    root.removeAttribute("data-ios-keyboard");
    root.style.removeProperty("--ios-visible-height");
    root.style.removeProperty("--ios-fixed-top");
  };
  const update = () => {
    if (view.document.hidden) return;
    const { height, scale } = viewport;
    const layout = iosLayoutHeight(view);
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
    // On foregrounding, undo WebKit's document scroll before it moves
    // the editor under the keyboard accessory. The feed scrolls independently.
    if (
      view.performance.now() < restoringUntil &&
      view.scrollY > 0 &&
      view.document.activeElement?.closest(".draft-box")
    )
      view.scrollTo(0, 0);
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
  let awaitingForegroundFrame = false;
  const resume = (event: Event) => {
    let until = view.performance.now() + transitionMs;
    if (event.type === "visibilitychange") {
      awaitingForegroundFrame = !view.document.hidden;
      restoringUntil = awaitingForegroundFrame ? until : 0;
    }
    if (frame !== undefined) view.cancelAnimationFrame(frame);
    update();
    if (view.document.hidden) return;
    const follow = (now: number) => {
      if (view.document.hidden || signal.aborted) return;
      // The WebView can resume JS before it starts drawing. A focus or
      // resize event may replace this callback before that first paint.
      if (awaitingForegroundFrame) {
        awaitingForegroundFrame = false;
        until = view.performance.now() + transitionMs;
        restoringUntil = until;
      }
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

function observeDraftTaps(view: Window, signal: AbortSignal) {
  // A tap would make WebKit pan the entire view to reveal the field.
  // The docked editor already moves with the keyboard. Focus it before
  // the synthetic mouse events, leaving caret placement to the tap.
  let tap: PointerEvent | undefined;
  const cancel = () => {
    tap = undefined;
  };
  const moved = (event: PointerEvent) =>
    !tap ||
    event.pointerId !== tap.pointerId ||
    Math.hypot(event.clientX - tap.clientX, event.clientY - tap.clientY) > 8;
  view.document.addEventListener(
    "pointerdown",
    (event) => {
      const field = event.target;
      tap =
        event.pointerType === "touch" &&
        event.isPrimary &&
        !event.defaultPrevented &&
        field instanceof HTMLTextAreaElement &&
        field.closest(".draft-box") &&
        field !== view.document.activeElement
          ? event
          : undefined;
    },
    { signal },
  );
  view.document.addEventListener(
    "pointermove",
    (event) => {
      if (tap && moved(event)) cancel();
    },
    { signal },
  );
  view.document.addEventListener("pointercancel", cancel, { signal });
  view.document.addEventListener(
    "pointerup",
    (event) => {
      const field = event.target;
      const focus =
        tap && tap.target === field && !moved(event) && !event.defaultPrevented;
      cancel();
      if (focus && field instanceof HTMLTextAreaElement) {
        field.focus({ preventScroll: true });
      }
    },
    { signal },
  );
}
