import { type ReactNode, useLayoutEffect, useRef } from "react";
import "./feedback-notice.css";

type VerticalSpan = { top: number; bottom: number };

function feedbackGap(
  notice: HTMLElement,
  controls: Set<Element>,
  briefSpace: number,
) {
  const document = notice.ownerDocument;
  const viewportBottom = document.documentElement.clientHeight;
  const occupied: VerticalSpan[] = [];
  for (const control of controls) {
    const rect = control.getBoundingClientRect();
    let top = Math.max(0, rect.top);
    let bottom = Math.min(viewportBottom, rect.bottom);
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
    if (top < bottom)
      occupied.push({ top: Math.max(8, top - 8), bottom: bottom + 8 });
  }
  occupied.sort((a, b) => b.bottom - a.bottom);

  const gaps: VerticalSpan[] = [];
  let bottom = Math.max(8, viewportBottom - 16);
  for (const span of occupied) {
    if (bottom > span.bottom) gaps.push({ top: span.bottom, bottom });
    bottom = Math.min(bottom, span.top);
  }
  gaps.push({ top: 8, bottom });

  // Prefer the lowest gap that fits. The notice can scroll in a shorter gap.
  const height = ({ top, bottom }: VerticalSpan) => bottom - top;
  const desired = Math.min(notice.scrollHeight, viewportBottom * 0.45);
  const largest = gaps.reduce((a, b) => (height(b) > height(a) ? b : a));
  const stack =
    gaps.find((gap) => height(gap) >= desired + briefSpace) ?? largest;
  const shared =
    !briefSpace || height(stack) >= Math.min(desired, 44) + briefSpace;
  const chosen = shared
    ? stack
    : (gaps.find((gap) => height(gap) >= desired) ?? largest);
  return { inset: viewportBottom - chosen.bottom, top: chosen.top, shared };
}

export function FeedbackNotice({
  children,
  label,
  actions,
  shown,
  role,
  reserveSpace = true,
  above,
}: {
  children: ReactNode;
  label?: string;
  actions?: ReactNode;
  shown?: boolean;
  role?: "status" | "alert";
  reserveSpace?: boolean;
  above?: string;
}) {
  if (label)
    return (
      <ActionableFeedback
        label={label}
        role={role}
        actions={actions}
        reserveSpace={reserveSpace}
        above={above}
      >
        {children}
      </ActionableFeedback>
    );
  return (
    <span
      className="workspace-feedback"
      data-shown={shown}
      aria-hidden={shown === false || undefined}
      role={role}
    >
      {children}
    </span>
  );
}

function ActionableFeedback({
  children,
  label,
  actions,
  role,
  reserveSpace,
  above,
}: {
  children: ReactNode;
  label: string;
  actions?: ReactNode;
  role?: "status" | "alert";
  reserveSpace: boolean;
  above?: string;
}) {
  const notice = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const element = notice.current;
    if (!element) return;
    const document = element.ownerDocument;
    const root = document.documentElement;
    let protectedElements = new Set<Element>();
    const update = () => {
      let separation = 12;
      let separateBrief = false;
      if (above) {
        const briefHeight = Math.max(
          0,
          ...Array.from(
            document.querySelectorAll(
              ".workspace-feedback:not([data-actionable]):not([data-shown='false'])",
            ),
            (brief) => brief.getBoundingClientRect().height,
          ),
        );
        if (briefHeight) separation = 4;
        const briefSpace = briefHeight ? briefHeight + separation : 0;
        const { inset, top, shared } = feedbackGap(
          element,
          protectedElements,
          briefSpace,
        );
        root.style.setProperty("--actionable-feedback-inset", `${inset}px`);
        root.style.setProperty("--actionable-feedback-top", `${top}px`);
        root.style.setProperty(
          "--actionable-feedback-brief-space",
          `${shared ? briefSpace : 0}px`,
        );
        separateBrief = !shared;
      }
      const bounds = element.getBoundingClientRect();
      if (separateBrief)
        root.setAttribute(
          "data-separated-feedback",
          bounds.top + bounds.bottom <= root.clientHeight ? "bottom" : "top",
        );
      else if (above) root.removeAttribute("data-separated-feedback");
      root.style.setProperty(
        "--actionable-feedback-offset",
        `${bounds.height + separation}px`,
      );
    };
    const observer = new ResizeObserver(update);
    observer.observe(element);
    if (reserveSpace) root.setAttribute("data-actionable-feedback", "");
    let watch: MutationObserver | undefined;
    if (above) {
      const watchElements = () => {
        const next = new Set(document.querySelectorAll(above));
        for (const control of protectedElements)
          if (!next.has(control)) observer.unobserve(control);
        for (const control of next)
          if (!protectedElements.has(control)) observer.observe(control);
        protectedElements = next;
        update();
      };
      watch = new MutationObserver(watchElements);
      watch.observe(document.body, {
        childList: true,
        characterData: true,
        attributes: true,
        subtree: true,
      });
      observer.observe(root);
      document.addEventListener("scroll", update, true);
      document.addEventListener("load", update, true);
      watchElements();
    } else update();
    return () => {
      observer.disconnect();
      watch?.disconnect();
      if (above) {
        document.removeEventListener("scroll", update, true);
        document.removeEventListener("load", update, true);
      }
      if (reserveSpace) root.removeAttribute("data-actionable-feedback");
      root.style.removeProperty("--actionable-feedback-offset");
      if (above) {
        root.style.removeProperty("--actionable-feedback-inset");
        root.style.removeProperty("--actionable-feedback-top");
        root.style.removeProperty("--actionable-feedback-brief-space");
        root.removeAttribute("data-separated-feedback");
      }
    };
  }, [above, reserveSpace]);
  return (
    <aside
      ref={notice}
      className="workspace-feedback"
      aria-label={label}
      data-actionable
      data-overlay={!reserveSpace || undefined}
    >
      <p role={role ?? "status"}>{children}</p>
      <div className="workspace-feedback__actions">{actions}</div>
    </aside>
  );
}
