import { type ReactNode, useLayoutEffect, useRef } from "react";
import "./feedback-notice.css";

export function FeedbackNotice({
  children,
  label,
  actions,
  shown,
  role,
}: {
  children: ReactNode;
  label?: string;
  actions?: ReactNode;
  shown?: boolean;
  role?: "status" | "alert";
}) {
  if (label)
    return (
      <ActionableFeedback label={label} role={role} actions={actions}>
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
}: {
  children: ReactNode;
  label: string;
  actions?: ReactNode;
  role?: "status" | "alert";
}) {
  const notice = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const element = notice.current;
    if (!element) return;
    const document = element.ownerDocument;
    const style = document.documentElement.style;
    const clearanceSelector = "[data-feedback-clearance]";
    let anchors = new Set<Element>();
    let scheduledFrame: number | undefined;
    const update = () => {
      const current = new Set(document.querySelectorAll(clearanceSelector));
      for (const anchor of anchors)
        if (!current.has(anchor)) observer.unobserve(anchor);
      let clearance = 0;
      for (const anchor of current) {
        if (!anchors.has(anchor)) observer.observe(anchor);
        if (
          !anchor.getClientRects().length ||
          anchor.closest("[inert], [hidden]")
        )
          continue;
        const bounds = anchor.getBoundingClientRect();
        if (bounds.top >= 0 && bounds.bottom > 0 && bounds.height > 0)
          clearance = Math.max(clearance, window.innerHeight - bounds.top + 12);
      }
      anchors = current;
      style.setProperty("--feedback-bottom-clearance", `${clearance}px`);
      style.setProperty(
        "--actionable-feedback-offset",
        `${element.getBoundingClientRect().height + 12}px`,
      );
    };
    const observer = new ResizeObserver(update);
    observer.observe(element);
    const mutations = new MutationObserver(() => {
      if (scheduledFrame !== undefined) return;
      scheduledFrame = requestAnimationFrame(() => {
        scheduledFrame = undefined;
        update();
      });
    });
    mutations.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden", "inert", "data-page"],
    });
    window.addEventListener("resize", update);
    update();
    return () => {
      if (scheduledFrame !== undefined) cancelAnimationFrame(scheduledFrame);
      mutations.disconnect();
      observer.disconnect();
      window.removeEventListener("resize", update);
      style.removeProperty("--feedback-bottom-clearance");
      style.removeProperty("--actionable-feedback-offset");
    };
  }, []);
  return (
    <aside
      ref={notice}
      className="workspace-feedback"
      aria-label={label}
      data-actionable
    >
      <p role={role ?? "status"}>{children}</p>
      <div className="workspace-feedback__actions">{actions}</div>
    </aside>
  );
}
