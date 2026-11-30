import {
  type KeyboardEvent,
  type MouseEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import "./window-select.css";

type Option<Value extends string> = {
  value: Value;
  label: string;
  disabledReason?: string;
};

function placePanel(
  panel: HTMLDialogElement,
  trigger: HTMLButtonElement,
  list: HTMLDivElement,
) {
  const viewport = window.visualViewport;
  const left = viewport?.offsetLeft ?? 0;
  const top = viewport?.offsetTop ?? 0;
  const width = viewport?.width ?? window.innerWidth;
  const height = viewport?.height ?? window.innerHeight;
  const bottom = top + height;
  const sheet = window.matchMedia("(max-width: 740px)").matches;
  panel.toggleAttribute("data-sheet", sheet);

  if (sheet) {
    panel.style.width = `${width}px`;
    panel.style.maxHeight = `${height / 2}px`;
    panel.style.left = `${left}px`;
    panel.style.top = `${bottom - panel.offsetHeight}px`;
    return;
  }

  const margin = 8;
  const gap = 4;
  const field = trigger.getBoundingClientRect();
  const panelWidth = Math.min(width - 2 * margin, Math.max(field.width, 160));
  panel.style.width = `${panelWidth}px`;
  const below = bottom - field.bottom - margin - gap;
  const above = field.top - top - margin - gap;
  const desiredHeight = Math.min(268, list.scrollHeight + 10);
  const up = below < desiredHeight && above > below;
  panel.style.maxHeight = `${Math.max(0, Math.min(268, up ? above : below))}px`;
  panel.style.left = `${Math.max(left + margin, Math.min(field.left, left + width - panelWidth - margin))}px`;
  panel.style.top = `${up ? field.top - gap - panel.offsetHeight : field.bottom + gap}px`;
}

function onBackdrop(event: MouseEvent<HTMLDialogElement>) {
  if (event.target !== event.currentTarget) return false;
  const { top, right, bottom, left } =
    event.currentTarget.getBoundingClientRect();
  return (
    event.clientX < left ||
    event.clientX > right ||
    event.clientY < top ||
    event.clientY > bottom
  );
}

function reveal(list: HTMLDivElement, option: Element | null | undefined) {
  if (!option) return;
  const row = option.getBoundingClientRect();
  const bounds = list.getBoundingClientRect();
  if (row.top < bounds.top) list.scrollTop += row.top - bounds.top;
  else if (row.bottom > bounds.bottom)
    list.scrollTop += row.bottom - bounds.bottom;
}

export function WindowSelect<Value extends string>({
  label,
  value,
  options,
  disabled = false,
  disabledReason,
  describedBy,
  onChange,
}: {
  label: string;
  value: Value;
  options: readonly Option<Value>[];
  disabled?: boolean;
  disabledReason?: string;
  describedBy?: string;
  onChange: (value: Value) => void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const outside = useRef(false);
  const drag = useRef<{ id: number; y: number } | null>(null);
  const typed = useRef({ text: "", time: 0 });
  const [showing, setShowing] = useState(false);
  const [active, setActive] = useState<Value>(value);
  const selected = options.findIndex((option) => option.value === value);
  const activeOption = options.findIndex((option) => option.value === active);
  const activeIndex = activeOption === -1 ? selected : activeOption;
  const blocked = disabled || Boolean(disabledReason) || selected === -1;
  const open = showing && !blocked;
  const listId = `${id}-options`;
  const selectedLabel = options[selected]?.label;
  const choices = JSON.stringify(
    options.map(({ value, label, disabledReason }) => [
      value,
      label,
      disabledReason,
    ]),
  );
  const description = [describedBy, disabledReason && `${id}-reason`]
    .filter(Boolean)
    .join(" ");

  const previousChoices = useRef(choices);
  useLayoutEffect(() => {
    if (blocked || choices !== previousChoices.current) setShowing(false);
    previousChoices.current = choices;
  }, [blocked, choices]);
  useLayoutEffect(() => {
    const modal = panel.current;
    const control = trigger.current;
    const results = list.current;
    if (!open || !modal || !control || !results) return;
    const viewport = window.visualViewport;
    const place = () => placePanel(modal, control, results);
    outside.current = false;
    drag.current = null;
    results.setAttribute("autofocus", "");
    control.focus({ preventScroll: true });
    modal.showModal();
    place();
    results.focus({ preventScroll: true });
    reveal(results, results.querySelector("[aria-selected='true']"));
    window.addEventListener("resize", place);
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    return () => {
      window.removeEventListener("resize", place);
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
      results.removeAttribute("autofocus");
      modal.close();
      if (control.isConnected && !control.closest("dialog:not([open])"))
        control.focus({ preventScroll: true });
    };
  }, [open]);

  function show() {
    if (blocked || open) return;
    typed.current = { text: "", time: 0 };
    setActive(value);
    setShowing(true);
  }
  function close() {
    setShowing(false);
  }
  function highlight(index: number, scroll: boolean) {
    const option = options[index];
    if (!option) return;
    setActive(option.value);
    if (scroll && list.current)
      reveal(list.current, list.current.children[index]);
  }
  function choose(index: number) {
    const option = options[index];
    if (!open || !option || option.disabledReason) return;
    if (option.value !== value) onChange(option.value);
    close();
  }
  function move(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)
      return;
    switch (event.key) {
      case "Tab":
        close();
        break;
      case "Enter":
      case " ":
        choose(activeIndex);
        break;
      case "Home":
        highlight(0, true);
        break;
      case "End":
        highlight(options.length - 1, true);
        break;
      case "ArrowDown":
        highlight(Math.min(activeIndex + 1, options.length - 1), true);
        break;
      case "ArrowUp":
        highlight(Math.max(activeIndex - 1, 0), true);
        break;
      default: {
        if (
          event.key.length !== 1 ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey
        )
          return;
        const now = performance.now();
        const prefix =
          (now - typed.current.time < 700 ? typed.current.text : "") +
          event.key.toLocaleLowerCase();
        typed.current = { text: prefix, time: now };
        const index = options.findIndex((option) =>
          option.label.toLocaleLowerCase().startsWith(prefix),
        );
        if (index !== -1) highlight(index, true);
      }
    }
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <div className="window-select">
      <span className="window-select__label" id={`${id}-label`}>
        {label}
      </span>
      <button
        className="window-select__trigger"
        type="button"
        ref={trigger}
        tabIndex={0}
        aria-labelledby={`${id}-label ${id}-value`}
        data-tooltip={selectedLabel}
        data-tooltip-overflow=".window-select__value"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-disabled={blocked || undefined}
        aria-describedby={description || undefined}
        onClick={show}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          show();
        }}
      >
        <span className="window-select__value" id={`${id}-value`}>
          {selectedLabel}
        </span>
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="m4 6 4 4 4-4" />
        </svg>
      </button>
      {disabledReason && (
        <p className="window-select__reason" id={`${id}-reason`}>
          {disabledReason}
        </p>
      )}
      {createPortal(
        <dialog
          className="window-select__panel modal-layout"
          aria-label={label}
          ref={panel}
          onCancel={(event) => {
            event.preventDefault();
            event.stopPropagation();
            close();
          }}
          onKeyDown={(event) => {
            if (
              event.key !== "Escape" ||
              event.nativeEvent.isComposing ||
              event.nativeEvent.keyCode === 229
            )
              return;
            event.preventDefault();
            event.stopPropagation();
            close();
          }}
          onPointerDown={(event) => {
            outside.current = onBackdrop(event);
          }}
          onPointerCancel={() => {
            outside.current = false;
          }}
          onClick={(event) => {
            const dismiss = outside.current && onBackdrop(event);
            outside.current = false;
            if (dismiss) close();
          }}
        >
          <h3
            className="window-select__heading"
            onPointerDown={(event) => {
              if (!event.isPrimary || event.button !== 0) return;
              drag.current = { id: event.pointerId, y: event.clientY };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerUp={(event) => {
              const start = drag.current;
              if (start?.id !== event.pointerId) return;
              drag.current = null;
              if (event.clientY - start.y > 40) close();
            }}
            onPointerCancel={() => {
              drag.current = null;
            }}
          >
            {label}
          </h3>
          <div
            className="window-select__list"
            role="listbox"
            id={listId}
            ref={list}
            tabIndex={-1}
            aria-label={label}
            aria-activedescendant={
              open && activeIndex >= 0
                ? `${id}-option-${activeIndex}`
                : undefined
            }
            onKeyDown={move}
          >
            {options.map((option, index) => {
              const optionId = `${id}-option-${index}`;
              return (
                // biome-ignore lint/a11y/useFocusableInteractive: The listbox owns focus and exposes this row with aria-activedescendant.
                // biome-ignore lint/a11y/useKeyWithClickEvents: The listbox handles keyboard selection for its active row.
                <div
                  key={option.value}
                  className="window-select__option"
                  id={optionId}
                  role="option"
                  aria-labelledby={`${optionId}-label`}
                  aria-selected={index === selected}
                  aria-disabled={Boolean(option.disabledReason) || undefined}
                  aria-describedby={
                    option.disabledReason ? `${optionId}-reason` : undefined
                  }
                  data-active={index === activeIndex ? "" : undefined}
                  onPointerMove={(event) => {
                    if (event.pointerType === "mouse") highlight(index, false);
                  }}
                  onClick={() => choose(index)}
                >
                  <svg viewBox="0 0 16 16" aria-hidden="true">
                    <path d="m3 8 3 3 7-7" />
                  </svg>
                  <span id={`${optionId}-label`}>{option.label}</span>
                  {option.disabledReason && (
                    <small id={`${optionId}-reason`}>
                      {option.disabledReason}
                    </small>
                  )}
                </div>
              );
            })}
          </div>
        </dialog>,
        document.body,
      )}
    </div>
  );
}
