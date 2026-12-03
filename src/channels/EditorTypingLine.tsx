import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { EntryLanguage } from "../entry/language.ts";
import type { TimelineAuthor } from "./TimelinePost.tsx";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

type Participant = { id: string; name: string; bot: boolean };

function TypingGroup({
  people,
  language,
  limit,
}: {
  people: Participant[];
  language: EntryLanguage;
  limit: number;
}) {
  if (!people.length) return null;
  const ru = language === "ru";
  const single = people.length === 1;
  const bot = people[0].bot;
  const verb = ru
    ? bot
      ? ["работает", "работают"]
      : ["печатает", "печатают"]
    : bot
      ? ["is working", "are working"]
      : ["is typing", "are typing"];
  const visible = people.slice(0, limit);
  const extra = people.length - visible.length;
  const names = visible.map((person) => person.name);
  if (extra)
    names.push(
      ru ? `ещё ${extra}` : `${extra} ${extra === 1 ? "other" : "others"}`,
    );
  let index = 0;
  return (
    <>
      {new Intl.ListFormat(language).formatToParts(names).map((part) => {
        const id = visible[index]?.id ?? "count";
        if (part.type === "literal")
          return <span key={`before-${id}`}>{part.value}</span>;
        const count = index++ === visible.length;
        return (
          <span
            key={id}
            className={count ? "typing-count" : "typing-name-list"}
          >
            {part.value}
          </span>
        );
      })}
      <span> {verb[single ? 0 : 1]}</span>
    </>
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
  const row = useRef<HTMLDivElement>(null);
  const [limit, setLimit] = useState(1);
  useLayoutEffect(() => {
    const node = row.current;
    if (!node) return;
    const measure = () =>
      setLimit(
        node.clientWidth >
          29 * parseFloat(getComputedStyle(document.documentElement).fontSize)
          ? 3
          : 1,
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const people = ids.map((id) => {
    const person = author(id);
    return {
      id,
      name: person?.name || (language === "ru" ? "Кто-то" : "Someone"),
      bot: Boolean(person?.isBot),
    };
  });
  const humans = people.filter((person) => !person.bot);
  const bots = people.filter((person) => person.bot);
  return (
    <div ref={row} role="status" aria-atomic="true" className="composer-typing">
      <TypingGroup people={humans} language={language} limit={limit} />
      {humans.length > 0 && bots.length > 0 && <span>{" · "}</span>}
      <TypingGroup people={bots} language={language} limit={limit} />
    </div>
  );
}
