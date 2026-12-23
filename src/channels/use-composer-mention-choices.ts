import {
  type Dispatch,
  type SetStateAction,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
} from "react";
import type { EntryLanguage } from "../entry/language.ts";
import type { ChannelPermission } from "../mattermost/channel-permissions.ts";
import { directPartnerId } from "../mattermost/channel-profiles.ts";
import {
  composerMentionChoices,
  mergeRefinedMembers,
} from "./composer-mention-choices.ts";
import {
  readSuggestedMentionGroups,
  type SuggestedMentionGroup,
} from "./group-mention-audience.ts";
import {
  ThreadMentionAuthors,
  useThreadPeople,
} from "./thread-mention-authors.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

type GroupAccount = Parameters<typeof readSuggestedMentionGroups>[0];
type Place = { id: string; groupConstrained?: boolean };
type People = Awaited<ReturnType<WorkspaceConnection["readMentionPeople"]>>;

/** Everything the @ list may read for one channel or thread. */
export type ComposerMentionSource = {
  teamId: string;
  account: GroupAccount &
    Pick<WorkspaceConnection, "readMentionPeople"> &
    Partial<
      Pick<
        WorkspaceConnection,
        "lifetime" | "readThreadMemberIds" | "readVisibleProfiles"
      >
    >;
  userId?: string;
  channel: Place;
  team: Place | null;
  /** Server group settings. Unknown settings offer no groups. */
  groups: { ldapGroups: boolean; customGroups: boolean } | undefined;
  channelPermission: ChannelPermission;
  groupPermission: ChannelPermission;
  channels?: import("./use-composer-channel-choices.ts").ComposerChannelSource;
  presence?: Pick<WorkspaceConnection["presence"], "get">;
};

type Scope = {
  recipientQuery: string | null;
  teamId: string;
  channel: Place;
  team: Place | null;
  policy: {
    canMentionGroups: boolean;
    ldapGroups: boolean;
    customGroups: boolean;
  };
};
type Reading<T> = {
  account: ComposerMentionSource["account"];
  scope: Scope;
  attempt: number;
  failed: boolean;
  denied?: boolean;
  term: string;
  rows: T;
};

const delay = 150;

function useMentionScope(
  source: ComposerMentionSource | undefined,
  recipientQuery: string | null,
  threadId?: string,
) {
  const teamId = source?.teamId;
  const channelId = source?.channel.id;
  const channelConstraint = source?.channel.groupConstrained;
  const parentId = source?.team?.id;
  const teamConstraint = source?.team?.groupConstrained;
  const ldapGroups = source?.groups?.ldapGroups ?? false;
  const customGroups = source?.groups?.customGroups ?? false;
  const canMentionGroups =
    recipientQuery === null &&
    source?.groupPermission === "allowed" &&
    (ldapGroups || customGroups);
  return useMemo<Scope | null>(() => {
    if (!teamId || !channelId) return null;
    return {
      recipientQuery,
      threadId,
      teamId,
      channel: { id: channelId, groupConstrained: channelConstraint },
      team: parentId
        ? { id: parentId, groupConstrained: teamConstraint }
        : null,
      policy: { canMentionGroups, ldapGroups, customGroups },
    };
  }, [
    threadId,
    recipientQuery,
    teamId,
    channelId,
    channelConstraint,
    parentId,
    teamConstraint,
    canMentionGroups,
    ldapGroups,
    customGroups,
  ]);
}

/**
 * Reads people and groups for the term at the caret. A reading belongs to one
 * account, channel scope and policy. Any change drops it before it can render.
 */
export function useComposerMentionChoices({
  source,
  term,
  online,
  edited,
  peopleOnly,
  language,
  sessionIssue,
}: {
  source: ComposerMentionSource | undefined;
  term: string | null;
  online: boolean;
  edited: boolean;
  peopleOnly: boolean;
  language: EntryLanguage;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const account = source?.account;
  const context = useContext(ThreadMentionAuthors);
  const thread =
    !peopleOnly && context?.channelId === source?.channel.id ? context : null;
  const scope = useMentionScope(source, peopleOnly ? term : null, thread?.id);
  const joined = source?.channels?.joined,
    userId = source?.userId;
  const active = online && term !== null && !peopleOnly;
  const viewed = useMemo(() => {
    if (!active || !joined || !userId) return;
    const times = new Map<string, number>();
    for (const c of joined) {
      if (c.kind !== "D" || c.deleteAt || !c.lastViewedAt) continue;
      const peer = directPartnerId(c.name, userId);
      if (peer) times.set(peer, c.lastViewedAt);
    }
    return times;
  }, [active, joined, userId]);
  const [attempt, setAttempt] = useState(0);
  const retry = () => setAttempt((n) => n + 1);
  const [people, setPeople] = useState<Reading<People> | null>(null);
  const [groups, setGroups] = useState<Reading<SuggestedMentionGroup[]> | null>(
    null,
  );
  const issue = useEffectEvent((error: unknown) => {
    const problem = workspaceFailure(error, "network");
    if (problem === "session" || problem === "unauthorized")
      sessionIssue(problem);
    return problem === "network" || problem === "storage";
  });

  useEffect(() => {
    if (!account || scope === null || term === null || !online) {
      setPeople(null);
      setGroups(null);
      return;
    }
    const prefix = term;
    const { teamId, channel, team, policy } = scope;
    const controller = new AbortController();
    const { signal } = controller;
    const owner = { account, scope, term: prefix, attempt };
    async function read<T>(
      request: () => Promise<T>,
      publish: Dispatch<SetStateAction<Reading<T> | null>>,
      empty: T,
      merge?: (current: T, previous: T, term: string) => T,
    ) {
      let rows: T;
      try {
        rows = await request();
      } catch (error) {
        if (signal.aborted) return;
        const failed = issue(error);
        publish((previous) => ({
          ...owner,
          failed,
          denied: !failed,
          rows:
            failed && previous?.account === account && previous?.scope === scope
              ? previous.rows
              : empty,
        }));
        return;
      }
      if (!signal.aborted)
        publish((previous) => ({
          ...owner,
          failed: false,
          rows:
            merge &&
            previous?.account === account &&
            previous?.scope === scope &&
            prefix.startsWith(previous.term)
              ? merge(rows, previous.rows, prefix)
              : rows,
        }));
    }
    const timer = window.setTimeout(
      () => {
        void read(
          () => account.readMentionPeople(teamId, channel.id, prefix, signal),
          setPeople,
          { users: [], outOfChannel: [] },
          scope.recipientQuery === null ? mergeRefinedMembers : undefined,
        );
        void read(
          () =>
            policy.canMentionGroups
              ? readSuggestedMentionGroups(
                  account,
                  channel,
                  team,
                  prefix,
                  policy,
                  signal,
                )
              : Promise.resolve([]),
          setGroups,
          [],
        );
      },
      scope.recipientQuery === null ? delay : 0,
    );
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [account, scope, term, online, attempt]);

  function scoped<T>(reading: Reading<T> | null) {
    return online && reading?.account === account && reading?.scope === scope
      ? reading
      : null;
  }
  const currentPeople = scoped(people);
  const currentGroups = scoped(groups);
  const ranked = useThreadPeople(
    account,
    active && !currentPeople?.denied ? thread : null,
    scope,
    currentPeople?.rows,
    sessionIssue,
  );
  if (!source || term === null)
    return { choices: [], pending: false, failed: false, retry };
  const choices = composerMentionChoices({
    term,
    ...ranked,
    viewed,
    serverMatchedPeople: peopleOnly,
    groups: currentGroups?.rows,
    channelMentions: !peopleOnly && source.channelPermission === "allowed",
    edited,
    language,
  });
  const sections = [currentPeople, currentGroups];
  const settled = sections.filter(
    (row) => row?.term === term && row.attempt === attempt,
  );
  return {
    choices,
    pending: online && settled.length !== sections.length,
    failed: settled.some((row) => row?.failed),
    retry,
  };
}
