import {
  type KeyboardEvent,
  type RefObject,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { FormattingBarContext } from "../mattermost/account-formatting-bar.ts";
import type { RecentEmoji } from "../mattermost/account-recent-emoji.ts";
import type { ComposerEmojiHistoryAccount } from "./composer-emoji-history.ts";
import {
  type ComposerFormat,
  type ComposerSelection,
  formatComposerSelection,
} from "./composer-format.ts";
import {
  ComposerFormattingPreferences,
  formattingIsBusy,
  formattingNeedsRead,
  unknownFormatting,
} from "./composer-formatting-preferences.ts";

const noFormattingSubscription = () => () => {};

function readSelection(field: HTMLTextAreaElement): ComposerSelection {
  return [field.selectionStart, field.selectionEnd, field.selectionDirection];
}

export type EmojiInsertion = { text: string; reference: RecentEmoji };

export function useComposerTools({
  field,
  message,
  change,
  emojiAccount,
  formattingKey,
  online,
  disabled,
  readyFiles,
  linkLabel,
  submit,
}: {
  field: RefObject<HTMLTextAreaElement | null>;
  message: string;
  change: (message: string, expected?: string) => boolean;
  emojiAccount: ComposerEmojiHistoryAccount;
  formattingKey: FormattingBarContext;
  online: boolean;
  disabled: boolean;
  readyFiles: boolean;
  linkLabel: string;
  submit: () => void;
}) {
  const preferences = useContext(ComposerFormattingPreferences);
  const snapshot = useSyncExternalStore(
    preferences?.subscribe ?? noFormattingSubscription,
    () => preferences?.snapshot(formattingKey) ?? unknownFormatting,
  );
  const [source] = useState(() => Symbol());
  const formattingStatusId = useId();
  const formattingBusy = formattingIsBusy(snapshot.attempt);
  const formattingBlocked =
    snapshot.hidden === null ||
    formattingBusy ||
    formattingNeedsRead(snapshot.attempt);
  const [preview, setPreview] = useState(false);
  const [emoji, setEmoji] = useState<{
    anchor: HTMLButtonElement;
    keyboard: boolean;
    account: ComposerEmojiHistoryAccount;
    input: HTMLTextAreaElement;
    source: { text: string; range: ComposerSelection };
  } | null>(null);
  const previewRef = useRef<HTMLElement>(null);
  const selection = useRef<{ text: string; range: ComposerSelection } | null>(
    null,
  );
  const focus = useRef<"field" | "preview" | HTMLButtonElement | null>(null);
  const canPreview = Boolean(message.trim()) || readyFiles;
  const availableEmoji =
    !disabled && emoji?.account === emojiAccount ? emoji : null;
  if (emoji && !availableEmoji) setEmoji(null);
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
  function toggleFormatting(button: HTMLButtonElement) {
    if (disabled || preview || formattingBlocked) return;
    remember();
    button.focus({ preventScroll: true });
    void preferences?.toggle(formattingKey, source, online);
  }
  function verifyFormatting(button: HTMLButtonElement) {
    if (disabled || !formattingNeedsRead(snapshot.attempt)) return;
    const input = field.current;
    const shownPreview = previewRef.current;
    button.focus({ preventScroll: true });
    void preferences?.verify(formattingKey, source, online, () => {
      if (document.activeElement !== button || !button.isConnected) return;
      if (shownPreview?.isConnected) {
        shownPreview.focus({ preventScroll: true });
      } else if (
        input?.isConnected &&
        field.current === input &&
        !input.hidden
      ) {
        input.focus({ preventScroll: true });
      }
    });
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
    const input = field.current;
    if (
      disabled ||
      preview ||
      !input?.isConnected ||
      input.hidden ||
      input.disabled ||
      input.readOnly
    )
      return;
    const source = { text: input.value, range: readSelection(input) };
    selection.current = source;
    setEmoji({ anchor, keyboard, account: emojiAccount, input, source });
  }
  function closeEmoji(choice?: EmojiInsertion) {
    if (!availableEmoji) return false;
    setEmoji(null);
    if (!choice) {
      focus.current = availableEmoji.anchor;
      return false;
    }
    focus.current = "field";
    const input = field.current;
    const { source: saved } = availableEmoji;
    if (
      input !== availableEmoji.input ||
      !input.isConnected ||
      input.hidden ||
      input.disabled ||
      input.readOnly ||
      !input.getClientRects().length ||
      saved.text !== input.value ||
      saved.text !== message
    )
      return false;
    const [start, end] = saved.range;
    const updated =
      saved.text.slice(0, start) + choice.text + saved.text.slice(end);
    const changed = updated !== saved.text;
    if (changed && !change(updated, saved.text)) return false;
    const caret = start + choice.text.length;
    selection.current = { text: updated, range: [caret, caret, "none"] };
    return changed;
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
    formatting: snapshot.hidden === false && !preview,
    formattingUnknown: snapshot.hidden === null,
    formattingAttempt: snapshot.attempt,
    formattingStatusId,
    formattingResult:
      snapshot.announcement?.source === source ? snapshot.announcement : null,
    formattingAnnouncement: snapshot.attempt?.source === source,
    formattingBusy,
    formattingBlocked,
    verifyFormatting,
    preview,
    previewRef,
    canPreview,
    emoji: availableEmoji,
    toggleFormatting,
    togglePreview,
    format,
    openEmoji,
    closeEmoji,
    keyDown,
  };
}
