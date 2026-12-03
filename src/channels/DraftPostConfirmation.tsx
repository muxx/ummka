import { useId, useLayoutEffect, useRef } from "react";
import { type EntryLanguage, formatList } from "../entry/language.ts";
import type { mentionConfirmation } from "./mention-confirmation.ts";

export type MentionConfirmation = NonNullable<
  ReturnType<typeof mentionConfirmation>["confirmation"]
>;

type Props = {
  language: EntryLanguage;
  confirmation: MentionConfirmation;
  conversation: { name: string; direct: boolean };
  confirm: () => void;
  cancel: () => void;
};

function describe({
  language,
  confirmation,
  conversation,
}: Pick<Props, "language" | "confirmation" | "conversation">) {
  const { kind, members, timezones, mentions } = confirmation;
  const group = kind === "groups";
  const many = mentions.length > 1;
  const list = formatList(language, mentions);
  if (language === "ru") {
    const verb = many ? "уведомят" : "уведомит";
    const title = group
      ? many
        ? "группы"
        : "группу"
      : kind === "here"
        ? "всех в сети"
        : conversation.direct
          ? "всю беседу"
          : "весь канал";
    const location = conversation.direct ? "Беседа" : "Канал";
    const people = new Intl.PluralRules("ru").select(members);
    const crowd =
      kind === "channel"
        ? people === "few"
          ? "человека"
          : "человек"
        : people === "one"
          ? "человека"
          : "человек";
    const zones =
      timezones > 1
        ? ` в ${timezones} ${new Intl.PluralRules("ru").select(timezones) === "one" ? "часовом поясе" : "часовых поясах"}`
        : "";
    const bound = group ? "не меньше " : kind === "here" ? "до " : "";
    const description = `${location} «${conversation.name}» · ${bound}${members} ${crowd}${zones}`;
    return {
      title: `${list} ${verb} ${title}`,
      description,
      confirm: "Отправить",
      cancel: "Отмена",
    };
  }
  const place = `${conversation.direct ? "Conversation" : "Channel"} “${conversation.name}”`;
  const title = group
    ? many
      ? "the groups"
      : "the group"
    : kind === "here"
      ? "everyone online"
      : conversation.direct
        ? "the whole conversation"
        : "the whole channel";
  const count = `${members} ${members === 1 ? "person" : "people"}`;
  const zones = timezones > 1 ? ` across ${timezones} time zones` : "";
  const bound = group ? "at least " : kind === "here" ? "up to " : "";
  const description = `${place} · ${bound}${count}${zones}`;
  return {
    title: `${list} will notify ${title}`,
    description,
    confirm: "Send",
    cancel: "Cancel",
  };
}

export function DraftPostConfirmation(props: Props) {
  const id = useId();
  const send = useRef<HTMLButtonElement>(null);
  const text = describe(props);
  useLayoutEffect(() => {
    send.current?.focus({ preventScroll: true });
  }, []);
  return (
    <fieldset
      className="draft-mention"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.repeat) {
          event.preventDefault();
          return;
        }
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        props.cancel();
      }}
    >
      <div className="draft-mention-summary">
        <strong id={`${id}-title`}>{text.title}</strong>
        <p id={`${id}-description`}>{text.description}</p>
      </div>
      <div className="draft-mention-actions">
        <button type="button" onClick={props.cancel}>
          <span>{text.cancel}</span>
        </button>
        <button
          type="button"
          ref={send}
          onClick={props.confirm}
          aria-describedby={`${id}-description`}
        >
          <span>{text.confirm}</span>
        </button>
      </div>
    </fieldset>
  );
}
