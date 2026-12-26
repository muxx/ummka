import type { ReactNode, RefObject } from "react";
import { PaneActionIcon } from "./PaneActionIcon.tsx";
import "./context-panel.css";

type Action = { label: string; run: () => void; disabled?: boolean };

export function ContextPanelHeader({
  id,
  heading,
  title,
  subtitle,
  subtitleId,
  status,
  progress,
  icon,
  back,
  close,
  actions,
  dialog,
}: {
  id: string;
  heading?: RefObject<HTMLHeadingElement | null>;
  title: string;
  subtitle?: string;
  subtitleId?: string;
  status?: ReactNode;
  progress?: ReactNode;
  icon?: ReactNode;
  back?: Action & { compactOnly?: boolean };
  close?: Action & { compact?: boolean };
  actions?: ReactNode;
  dialog?: boolean;
}) {
  return (
    <header
      data-list-progress={progress ? "" : undefined}
      className={
        dialog
          ? "context-panel-header context-panel-header--dialog"
          : "context-panel-header"
      }
    >
      {back && (
        <button
          className="channels-icon-action context-panel-header__back"
          data-compact-only={back.compactOnly || undefined}
          type="button"
          aria-label={back.label}
          data-tooltip={back.label}
          disabled={back.disabled}
          onClick={back.run}
        >
          <PaneActionIcon name="back" />
        </button>
      )}
      <div className="context-panel-header__labels">
        <h2
          id={id}
          ref={heading}
          tabIndex={heading ? -1 : undefined}
          aria-describedby={subtitle || status ? subtitleId : undefined}
          data-tooltip={title}
          data-tooltip-overflow="span"
        >
          {icon}
          <span>{title}</span>
        </h2>
        {status ? (
          <div className="context-panel-header__status" id={subtitleId}>
            {status}
          </div>
        ) : (
          subtitle && (
            <p
              className="context-panel-header__subtitle"
              id={subtitleId}
              data-tooltip={subtitle}
              data-tooltip-overflow=""
            >
              {subtitle}
            </p>
          )
        )}
      </div>
      {progress}
      {(actions || close) && (
        <div
          className="pane-header-actions context-panel-header__actions"
          data-compact-close={close?.compact || undefined}
        >
          {actions}
          {close && (
            <button
              className="channels-icon-action context-panel-header__close"
              type="button"
              aria-label={close.label}
              data-tooltip={close.label}
              disabled={close.disabled}
              onClick={close.run}
            >
              <PaneActionIcon name="close" />
            </button>
          )}
        </div>
      )}
    </header>
  );
}
