import type { ReactNode } from "react";
import { PaneActionIcon } from "./PaneActionIcon.tsx";
import { PaneSizeToggle } from "./PaneWidthControls.tsx";
import "./context-panel.css";
import "./collection-header.css";

export function CollectionHeader({
  progress,
  icon,
  children,
  caption,
  compact,
  closeLabel,
  close,
}: {
  progress: ReactNode;
  icon: ReactNode;
  children: ReactNode;
  caption: ReactNode;
  compact: boolean;
  closeLabel: string;
  close: () => void;
}) {
  const actions = (
    <div
      key="actions"
      className={compact ? "collection-header__back" : "pane-header-actions"}
    >
      {!compact && <PaneSizeToggle />}
      <button
        key="close"
        type="button"
        className="channels-icon-action pane-header-action collection-close"
        aria-label={closeLabel}
        data-tooltip={closeLabel}
        onClick={close}
      >
        <PaneActionIcon name={compact ? "back" : "close"} />
      </button>
    </div>
  );
  return (
    <header className="channels-pane-head collection-header">
      {compact && actions}
      <div className="collection-heading">
        <div>
          {icon}
          {children}
        </div>
        <p>{caption}</p>
      </div>
      {progress}
      {!compact && actions}
    </header>
  );
}
