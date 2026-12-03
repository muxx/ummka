import { useEffect, useEffectEvent, useState } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import type { ComposerMentionSource } from "./use-composer-mention-choices.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

type Channel = Pick<
  TeamSidebar["data"]["channels"][number],
  "id" | "kind" | "displayName" | "name" | "deleteAt"
>;
export type ComposerChannelSource = {
  joined: readonly Channel[];
  search: WorkspaceConnection["searchChannelDirectory"];
  canSearch: boolean;
  delayed: boolean;
  archives: boolean;
};

export const channelChoiceCopy = {
  en: {
    mine: "My channels",
    other: "Other channels",
    public: "Public channel",
    private: "Private channel",
    archived: "Archived channel",
    pending: "Searching for channels…",
    empty: "No channels found.",
    disconnected: "Connect to search for other channels.",
  },
  ru: {
    mine: "Мои каналы",
    other: "Другие каналы",
    public: "Открытый канал",
    private: "Закрытый канал",
    archived: "Архивный канал",
    pending: "Ищем каналы…",
    empty: "Каналы не найдены.",
    disconnected: "Для поиска других каналов нужна связь.",
  },
};

export type ChannelChoice = {
  id: string;
  section: "mine" | "other";
  kind: "public" | "private" | "archived";
  name: string;
  displayName: string;
};

function matches(row: Channel, term: string) {
  const words = [row.name, ...row.displayName.split(/\s+/u)].map((word) =>
    word.toLowerCase(),
  );
  return term
    .split(/\s+/u)
    .every((part) => words.some((word) => word.startsWith(part)));
}

export function useComposerChannelChoices(
  source: ComposerMentionSource | undefined,
  term: string | null,
  online: boolean,
  language: EntryLanguage,
  sessionIssue: (issue: "session" | "unauthorized") => void,
) {
  const team = source?.teamId;
  const account = source?.account;
  const channel = source?.channel.id;
  const settings = source?.channels;
  const search = settings?.canSearch && online ? settings.search : undefined;
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    team: string;
    account: typeof account;
    channel: typeof channel;
    term: string;
    attempt: number;
    rows: Channel[];
    failed: boolean;
  } | null>(null);
  const issue = useEffectEvent((error: unknown) => {
    const status = workspaceFailure(error, "network");
    if (status === "session" || status === "unauthorized") sessionIssue(status);
    return status === "network" || status === "storage";
  });
  useEffect(() => {
    if (!search || !team || term === null) {
      setResult(null);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const owner = { team, account, channel, term, attempt };
    const timer = window.setTimeout(async () => {
      try {
        const rows = await search(team, term, signal);
        if (!signal.aborted) setResult({ ...owner, rows, failed: false });
      } catch (error) {
        if (!signal.aborted)
          setResult({ ...owner, rows: [], failed: issue(error) });
      }
    }, 150);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [search, team, account, channel, term, attempt]);

  const choices: ChannelChoice[] = [];
  if (term === null || !settings)
    return { choices, pending: false, failed: false, retry };
  const settled =
    search &&
    result &&
    result.account === account &&
    result.channel === channel &&
    result.team === team &&
    result.term === term &&
    result.attempt === attempt
      ? result
      : null;
  const members = new Set(settings.joined.map((row) => row.id));
  const rows = new Map<string, Channel>();
  for (const row of settings.joined)
    if (matches(row, term)) rows.set(row.id, row);
  for (const row of settled?.rows ?? []) rows.set(row.id, row);
  for (const row of rows.values()) {
    const mine = members.has(row.id);
    if (
      (row.kind !== "P" && row.kind !== "O") ||
      (row.deleteAt && (!settings.archives || !mine))
    )
      continue;
    choices.push({
      id: row.id,
      name: row.name,
      displayName: row.displayName,
      section: mine ? "mine" : "other",
      kind: row.deleteAt ? "archived" : row.kind === "P" ? "private" : "public",
    });
  }
  choices.sort(
    (a, b) =>
      Number(a.section === "other") - Number(b.section === "other") ||
      Number(a.kind === "archived") - Number(b.kind === "archived") ||
      Number(b.name === term) - Number(a.name === term) ||
      a.displayName.localeCompare(b.displayName, language) ||
      a.name.localeCompare(b.name, language),
  );
  return {
    choices,
    pending: Boolean(search && !settled),
    failed: settled?.failed === true,
    retry,
  };
  function retry() {
    setAttempt((n) => n + 1);
  }
}
