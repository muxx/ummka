import { useLayoutEffect, useRef, useState } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import type { StandardEmojiTone } from "../mattermost/standard-emoji-picker.ts";
import type { ToneAttempt } from "./composer-emoji-tone.ts";
import { EmojiPaletteDismiss } from "./EmojiPaletteDialog.tsx";

const tones = [
  ["default", "", "Default", "По умолчанию"],
  ["1F3FB", "🏻", "Light", "Светлый"],
  ["1F3FC", "🏼", "Medium-light", "Средне-светлый"],
  ["1F3FD", "🏽", "Medium", "Средний"],
  ["1F3FE", "🏾", "Medium-dark", "Средне-тёмный"],
  ["1F3FF", "🏿", "Dark", "Тёмный"],
] as const satisfies readonly (readonly [
  StandardEmojiTone,
  string,
  string,
  string,
])[];

const labels = {
  en: { title: "Skin tone", close: "Close skin tone choices" },
  ru: { title: "Тон кожи", close: "Закрыть выбор тона" },
};

export function EmojiToneControls({
  id,
  language,
  tone,
  requested,
  blocked,
  description,
  restoreFocus,
  expanded,
  open,
  dismiss,
  choose,
}: {
  id: string;
  language: EntryLanguage;
  tone: StandardEmojiTone | null | undefined;
  requested?: StandardEmojiTone;
  blocked: boolean;
  description?: string;
  restoreFocus: boolean;
  expanded: boolean;
  open: () => void;
  dismiss: () => void;
  choose: (value: StandardEmojiTone) => void;
}) {
  const text = labels[language];
  const labelIndex = language === "ru" ? 3 : 2;
  const trigger = useRef<HTMLButtonElement>(null);
  const options = useRef<Array<HTMLButtonElement | null>>([]);
  const wasExpanded = useRef(false);
  const current = tones.findIndex(([value]) => value === tone);
  const [cursor, setCursor] = useState(0);
  const shown = tones[Math.max(0, current)];
  const title =
    current < 0
      ? text.title
      : `${text.title}: ${shown[labelIndex].toLowerCase()}`;

  useLayoutEffect(() => {
    if (expanded === wasExpanded.current) return;
    wasExpanded.current = expanded;
    if (expanded) options.current[cursor]?.focus({ preventScroll: true });
    else if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  }, [expanded, cursor, restoreFocus]);

  if (!expanded)
    return (
      <button
        ref={trigger}
        type="button"
        className="composer-emoji-tone-toggle"
        aria-label={title}
        aria-controls={id}
        aria-describedby={description}
        aria-expanded={false}
        data-tooltip={title}
        onClick={() => {
          setCursor(Math.max(0, current));
          open();
        }}
      >
        {`👋${shown[1]}`}
      </button>
    );

  return (
    <div
      className="composer-emoji-tones"
      id={id}
      role="radiogroup"
      aria-label={text.title}
    >
      {tones.map(([value, modifier], index) => (
        // biome-ignore lint/a11y/useSemanticElements: Arrows move focus. Activation confirms the asynchronous choice.
        <button
          key={value}
          ref={(node) => {
            options.current[index] = node;
          }}
          type="button"
          className="composer-emoji-tone-toggle"
          role="radio"
          aria-label={tones[index][labelIndex]}
          data-tooltip={tones[index][labelIndex]}
          aria-checked={index === current}
          aria-disabled={blocked || undefined}
          data-tone={value}
          aria-busy={requested === value || undefined}
          tabIndex={index === cursor ? 0 : -1}
          onClick={(event) => {
            if (blocked) return;
            event.currentTarget.focus({ preventScroll: true });
            choose(value);
          }}
          onKeyDown={(event) => {
            const delta = {
              ArrowLeft: -1,
              ArrowUp: -1,
              ArrowRight: 1,
              ArrowDown: 1,
            }[event.key];
            if (delta === undefined) return;
            event.preventDefault();
            const next = (index + delta + tones.length) % tones.length;
            setCursor(next);
            options.current[next]?.focus({ preventScroll: true });
          }}
        >
          {`👋${modifier}`}
        </button>
      ))}
      <EmojiPaletteDismiss
        label={text.close}
        close={dismiss}
        unavailable={requested !== undefined}
      />
    </div>
  );
}

export const emojiToneMessages = {
  en: {
    slow: "Saving skin tone…",
    busy: "The skin tone is changing in another window.",
    forbidden: "Skin tone wasn’t saved: no permission.",
    refused: "The server rejected the skin tone change.",
    unauthorized: "Sign in required.",
    offline: "Skin tone wasn’t saved: no connection.",
    unknown: "It’s unclear whether the skin tone was saved.",
    checking: "Checking skin tone…",
    unreachable: "Couldn’t check: no connection.",
    previous: "The skin tone is unchanged.",
    different: "The requested skin tone wasn’t confirmed.",
    confirmed: "Skin tone saved.",
    verify: "Check",
  },
  ru: {
    slow: "Сохраняем тон…",
    busy: "Тон сейчас меняется в другом окне приложения",
    forbidden: "Тон не сохранился: нет права",
    refused: "Сервер отклонил изменение тона",
    unauthorized: "Требуется вход",
    offline: "Тон не сохранился: нет связи",
    unknown: "Неизвестно, сохранился ли тон",
    checking: "Проверяем тон…",
    unreachable: "Не проверили: нет связи",
    previous: "Тон прежний",
    different: "Выбранный тон не подтвердился",
    confirmed: "Тон сохранён",
    verify: "Проверить",
  },
} satisfies Record<
  EntryLanguage,
  Record<
    Exclude<ToneAttempt["kind"], "saving"> | "confirmed" | "verify",
    string
  >
>;
