import { type ReactNode, useCallback, useSyncExternalStore } from "react";
import "./feedback-notice.css";

type VerticalSpan = { top: number; bottom: number };
const clearOf =
  ".entry-bar, .entry-card :is(button, input:not([type=hidden]), select, textarea, a[href], label), .channels-panes .draft-wrap, .channels-panes .own-post-editor, .channels-panes .draft-command-popup";
const deferredAttribute = "data-feedback-obscured";
const actionDeferredAttribute = "data-feedback-action-deferred";

function watchFeedbackDeferral(update: () => void) {
  const observer = new MutationObserver(update);
  observer.observe(document.documentElement, {
    attributeFilter: [deferredAttribute],
  });
  return () => observer.disconnect();
}

export function useFeedbackDeferral() {
  return useSyncExternalStore(watchFeedbackDeferral, () =>
    document.documentElement.hasAttribute(deferredAttribute),
  );
}

function feedbackGap(
  controls: Set<Element>,
  safeArea: VerticalSpan,
  viewportHeight: number,
  actionHeight: number,
  actionTarget: number,
  briefHeight: number,
) {
  const occupied: VerticalSpan[] = [];
  for (const control of controls) {
    const rect = control.getBoundingClientRect();
    let top = Math.max(0, rect.top);
    let bottom = Math.min(viewportHeight, rect.bottom);
    for (
      let ancestor = control.parentElement;
      ancestor && top < bottom;
      ancestor = ancestor.parentElement
    ) {
      const { overflowY } = getComputedStyle(ancestor);
      if (!["auto", "scroll", "overlay", "hidden", "clip"].includes(overflowY))
        continue;
      const edge = ancestor.getBoundingClientRect();
      top = Math.max(top, edge.top);
      bottom = Math.min(bottom, edge.bottom);
    }
    if (
      top < bottom &&
      top - 8 < safeArea.bottom &&
      bottom + 8 > safeArea.top
    ) {
      occupied.push({
        top: Math.max(safeArea.top, top - 8),
        bottom: Math.min(safeArea.bottom, bottom + 8),
      });
    }
  }
  occupied.sort((a, b) => b.bottom - a.bottom);

  const gaps: VerticalSpan[] = [];
  let bottom = safeArea.bottom;
  for (const span of occupied) {
    if (bottom > span.bottom) gaps.push({ top: span.bottom, bottom });
    bottom = Math.min(bottom, span.top);
  }
  gaps.push({ top: safeArea.top, bottom });

  const height = ({ top, bottom }: VerticalSpan) => bottom - top;
  const largest = gaps.reduce((a, b) => (height(b) > height(a) ? b : a));
  const actionDeferred = actionTarget > height(largest);
  const briefDeferred = briefHeight > height(largest);
  const showAction = Boolean(actionHeight && !actionDeferred);
  const showBrief = Boolean(briefHeight && !briefDeferred);
  // Give the full message room when possible. A short gap still shows a full button.
  const action = showAction
    ? Math.max(actionTarget, Math.min(actionHeight, viewportHeight * 0.45))
    : 0;
  const briefSpace = showBrief ? briefHeight + (showAction ? 4 : 0) : 0;
  const gap = gaps.find((gap) => height(gap) >= action + briefSpace) ?? largest;
  const paired =
    showAction &&
    showBrief &&
    height(gap) < Math.max(44, actionTarget) + briefSpace;
  return { gap, paired, briefSpace, briefDeferred, actionDeferred };
}

const layouts = new WeakMap<Document, ReturnType<typeof windowFeedback>>();

function windowFeedback(document: Document) {
  const root = document.documentElement;
  const safeArea = document.createElement("span");
  safeArea.className = "feedback-safe-area";
  document.body.append(safeArea);
  const notices = new Set<HTMLElement>();
  const retired = new WeakSet<HTMLElement>();
  let controls = new Set<Element>();
  function update() {
    let action: HTMLElement | undefined;
    let error: HTMLElement | undefined;
    let latest: HTMLElement | undefined;
    for (const notice of notices) {
      if (notice.hasAttribute("data-actionable")) action = notice;
      else if (notice.dataset.shown !== "false" && !retired.has(notice)) {
        latest = notice;
        if (notice.hasAttribute("data-feedback-error")) error = notice;
      }
    }
    const brief = error ?? latest;
    root.toggleAttribute("data-feedback-coexisting", Boolean(action && brief));
    if (!action && !brief) {
      root.removeAttribute(deferredAttribute);
      root.removeAttribute(actionDeferredAttribute);
      return;
    }
    for (const notice of notices) {
      const hidden =
        notice !== action &&
        notice !== brief &&
        notice.dataset.shown !== "false";
      // Keep the latest result waiting while an error is still on screen.
      if (hidden && notice !== latest) retired.add(notice);
      if (notice.hasAttribute("data-feedback-covered") !== hidden) {
        if (hidden) notice.setAttribute("data-feedback-covered", "");
        else notice.removeAttribute("data-feedback-covered");
      }
    }
    const viewport = root.clientHeight;
    const safeBounds = safeArea.getBoundingClientRect();
    // The pinned entry bar stays reachable even when the form fills the rest of the window.
    const entryBar = document
      .querySelector(".entry-bar")
      ?.getBoundingClientRect();
    const entryTop = entryBar?.height ? entryBar.bottom : 0;
    root.style.setProperty("--feedback-entry-top", `${entryTop}px`);
    const briefHeight = brief?.getBoundingClientRect().height ?? 0;
    const target = Math.max(
      0,
      ...Array.from(
        action?.querySelectorAll("button") ?? [],
        (button) => button.offsetHeight,
      ),
    );
    const { gap, paired, briefSpace, briefDeferred, actionDeferred } =
      feedbackGap(
        controls,
        { top: Math.max(safeBounds.top, entryTop), bottom: safeBounds.bottom },
        viewport,
        action?.scrollHeight ?? 0,
        target,
        briefHeight,
      );
    root.style.setProperty(
      "--feedback-brief-height",
      `${briefDeferred ? 0 : briefHeight}px`,
    );
    root.style.setProperty("--feedback-inset", `${viewport - gap.bottom}px`);
    root.style.setProperty("--feedback-top", `${gap.top}px`);
    root.toggleAttribute(deferredAttribute, briefDeferred);
    root.toggleAttribute(actionDeferredAttribute, actionDeferred);
    if (paired) root.setAttribute("data-paired-feedback", "");
    else root.removeAttribute("data-paired-feedback");
    if (action && !actionDeferred) {
      root.style.setProperty("--feedback-action-target", `${target}px`);
      root.style.setProperty(
        "--actionable-feedback-brief-space",
        `${paired ? 0 : briefSpace}px`,
      );
      root.style.setProperty(
        "--actionable-feedback-offset",
        `${action.getBoundingClientRect().height + 4}px`,
      );
    } else {
      root.style.removeProperty("--feedback-action-target");
      root.style.removeProperty("--actionable-feedback-offset");
      root.style.removeProperty("--actionable-feedback-brief-space");
    }
  }
  const sizes = new ResizeObserver(update);
  function watchControls() {
    if (
      Array.from(notices).every(
        (notice) => notice.dataset.shown === "false" || retired.has(notice),
      )
    )
      return;
    const next = new Set(document.querySelectorAll(clearOf));
    for (const control of controls)
      if (!next.has(control)) sizes.unobserve(control);
    for (const control of next)
      if (!controls.has(control)) sizes.observe(control);
    controls = next;
    update();
  }
  const layout = new MutationObserver((changes) => {
    for (const change of changes) {
      if (change.type === "attributes" && change.attributeName !== "data-shown")
        continue;
      const element =
        change.target instanceof Element
          ? change.target
          : change.target.parentElement;
      const brief = element?.closest<HTMLElement>(
        ".workspace-feedback:not([data-actionable])",
      );
      if (brief && notices.has(brief) && brief.dataset.shown !== "false") {
        retired.delete(brief);
        notices.delete(brief);
        notices.add(brief);
      }
    }
    watchControls();
  });
  layout.observe(document.body, {
    childList: true,
    characterData: true,
    attributes: true,
    subtree: true,
  });
  sizes.observe(root);
  sizes.observe(safeArea);
  document.addEventListener("scroll", update, true);
  document.addEventListener("load", update, true);
  return (notice: HTMLElement) => {
    notices.add(notice);
    sizes.observe(notice);
    watchControls();
    return () => {
      notices.delete(notice);
      sizes.unobserve(notice);
      if (notices.size) {
        update();
        return;
      }
      layout.disconnect();
      sizes.disconnect();
      safeArea.remove();
      document.removeEventListener("scroll", update, true);
      document.removeEventListener("load", update, true);
      root.style.removeProperty("--actionable-feedback-offset");
      root.style.removeProperty("--feedback-action-target");
      root.style.removeProperty("--feedback-brief-height");
      root.style.removeProperty("--feedback-entry-top");
      root.style.removeProperty("--feedback-inset");
      root.style.removeProperty("--feedback-top");
      root.style.removeProperty("--actionable-feedback-brief-space");
      root.removeAttribute("data-paired-feedback");
      root.removeAttribute("data-feedback-coexisting");
      root.removeAttribute(deferredAttribute);
      root.removeAttribute(actionDeferredAttribute);
      layouts.delete(document);
    };
  };
}

export function FeedbackNotice({
  children,
  label,
  actions,
  shown,
  role,
  tone,
}: {
  children: ReactNode;
  label?: string;
  actions?: ReactNode;
  shown?: boolean;
  role?: "status" | "alert";
  tone?: "error" | "success" | "info";
}) {
  const ref = useCallback((element: HTMLElement | null) => {
    if (!element) return;
    const document = element.ownerDocument;
    let place = layouts.get(document);
    if (!place) {
      place = windowFeedback(document);
      layouts.set(document, place);
    }
    return place(element);
  }, []);
  if (label)
    return (
      <aside
        ref={ref}
        className="workspace-feedback"
        aria-label={label}
        data-actionable
      >
        <p role={role ?? "status"}>{children}</p>
        <div className="workspace-feedback__actions">{actions}</div>
      </aside>
    );
  return (
    <span
      ref={ref}
      className="workspace-feedback"
      data-shown={shown}
      data-feedback-error={tone === "error" || undefined}
      aria-hidden={shown === false || undefined}
      role={role}
    >
      {children}
    </span>
  );
}
