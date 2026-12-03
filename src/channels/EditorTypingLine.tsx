import { useMemo, useSyncExternalStore } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import type { TimelineAuthor } from "./TimelinePost.tsx";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

function TypingGroup({
  people,
  bots,
  language,
}: {
  people: ReturnType<TimelineAuthor>[];
  bots: boolean;
  language: EntryLanguage;
}) {
  if (!people.length) return null;
  const ru = language === "ru";
  const one = people.length === 1;
  const verb = bots
    ? ru
      ? ["работает", "работают"]
      : ["is working", "are working"]
    : ru
      ? ["печатает", "печатают"]
      : ["is typing", "are typing"];
  const names = people.map(
    (person) => person?.name || (ru ? "Кто-то" : "Someone"),
  );
  function list(limit: number) {
    const visible = names.slice(0, limit);
    const extra = names.length - visible.length;
    const label = new Intl.ListFormat(language).format(visible);
    const suffix = ru
      ? `и ещё ${extra}`
      : `and ${extra} ${extra === 1 ? "other" : "others"}`;
    return (
      <>
        <span className="typing-name-list">{label}</span>
        {extra > 0 && <span className="typing-count">{suffix}</span>}
      </>
    );
  }
  return (
    <span className="typing-group">
      <span className="typing-names">{list(3)}</span>
      <span className="typing-names typing-compact">{list(1)}</span>
      <span>{verb[one ? 0 : 1]}</span>
    </span>
  );
}

export function EditorTypingLine({
  read,
  channelId,
  rootId,
  author,
  language,
}: {
  read: WorkspaceConnection["incomingTyping"];
  channelId: string;
  rootId?: string;
  author: TimelineAuthor;
  language: EntryLanguage;
}) {
  const view = useMemo(
    () => read({ channelId, rootId }),
    [read, channelId, rootId],
  );
  const ids = useSyncExternalStore(view.subscribe, view.snapshot);
  const people = ids.map(author);
  return (
    <div role="status" aria-atomic="true" className="composer-typing">
      <TypingGroup
        people={people.filter((person) => !person?.isBot)}
        language={language}
        bots={false}
      />
      <TypingGroup
        people={people.filter((person) => person?.isBot)}
        language={language}
        bots
      />
    </div>
  );
}
