import {
  type KeyboardEvent,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  type ComposerFormat,
  type ComposerSelection,
  formatComposerSelection,
} from "./composer-format.ts";

function readSelection(field: HTMLTextAreaElement): ComposerSelection {
  return [field.selectionStart, field.selectionEnd, field.selectionDirection];
}

export function useComposerTools({
  field,
  message,
  change,
  disabled,
  readyFiles,
  linkLabel,
  submit,
}: {
  field: RefObject<HTMLTextAreaElement | null>;
  message: string;
  change: (message: string) => void;
  disabled: boolean;
  readyFiles: boolean;
  linkLabel: string;
  submit: () => void;
}) {
  const [formatting, setFormatting] = useState(false);
  const [preview, setPreview] = useState(false);
  const [emoji, setEmoji] = useState<{
    anchor: HTMLButtonElement;
    keyboard: boolean;
  } | null>(null);
  const previewRef = useRef<HTMLElement>(null);
  const selection = useRef<{ text: string; range: ComposerSelection } | null>(
    null,
  );
  const focus = useRef<"field" | "preview" | HTMLButtonElement | null>(null);
  const canPreview = Boolean(message.trim()) || readyFiles;
  if (disabled && emoji) setEmoji(null);
  if (!canPreview && preview) setPreview(false);

  function remember() {
    const input = field.current;
    if (input)
      selection.current = { text: input.value, range: readSelection(input) };
  }
  function focusField() {
    const input = field.current;
    if (!input || input.hidden || !input.isConnected) return;
    input.focus({ preventScroll: true });
    restoreSelection(input);
  }
  function restoreSelection(input: HTMLTextAreaElement) {
    if (selection.current?.text === input.value)
      input.setSelectionRange(...selection.current.range);
  }
  useLayoutEffect(() => {
    if (focus.current === "preview")
      previewRef.current?.focus({ preventScroll: true });
    else if (focus.current === "field") focusField();
    else if (focus.current?.isConnected) {
      focus.current.focus({ preventScroll: true });
      const input = field.current;
      if (input?.isConnected) restoreSelection(input);
    }
    focus.current = null;
  });
  function toggleFormatting() {
    if (disabled || preview) return;
    remember();
    setFormatting((open) => !open);
    focusField();
  }
  function togglePreview() {
    if (!preview && (disabled || !canPreview)) return;
    if (!preview) remember();
    focus.current = preview ? "field" : "preview";
    setPreview(!preview);
  }
  function apply(next: { text: string; selection: ComposerSelection }) {
    selection.current = { text: next.text, range: next.selection };
    if (next.text === message) focusField();
    else {
      focus.current = "field";
      change(next.text);
    }
  }
  function format(action: ComposerFormat) {
    const input = field.current;
    if (disabled || preview || !input) return;
    apply(
      formatComposerSelection(
        action,
        input.value,
        readSelection(input),
        linkLabel,
      ),
    );
  }
  function openEmoji(anchor: HTMLButtonElement, keyboard: boolean) {
    if (disabled || preview) return;
    remember();
    setEmoji({ anchor, keyboard });
  }
  function closeEmoji(value?: string) {
    if (!emoji) return;
    setEmoji(null);
    if (disabled) return;
    if (value === undefined) {
      focus.current = emoji.anchor;
      return;
    }
    focus.current = "field";
    const input = field.current;
    const saved = selection.current;
    if (!input || saved?.text !== input.value) return;
    const [start, end] = saved.range;
    const caret = end + value.length;
    apply({
      text: input.value.slice(0, start) + value + input.value.slice(start),
      selection: [caret, caret, "none"],
    });
  }
  function keyDown(event: KeyboardEvent) {
    if (
      emoji ||
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229
    )
      return;
    const modifier = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (
      key === "p" &&
      ((event.metaKey && event.shiftKey) || (event.ctrlKey && event.altKey))
    ) {
      event.preventDefault();
      togglePreview();
    } else if (preview && key === "escape") {
      event.preventDefault();
      event.stopPropagation();
      togglePreview();
    } else if (preview && modifier && key === "enter") {
      event.preventDefault();
      if (!disabled) submit();
    } else if (
      event.target === field.current &&
      !disabled &&
      modifier &&
      !event.altKey &&
      !event.shiftKey &&
      (key === "b" || key === "i")
    ) {
      event.preventDefault();
      format(key === "b" ? "bold" : "italic");
    }
  }
  return {
    formatting: formatting && !preview,
    preview,
    previewRef,
    canPreview,
    emoji: disabled ? null : emoji,
    toggleFormatting,
    togglePreview,
    format,
    openEmoji,
    closeEmoji,
    keyDown,
  };
}
