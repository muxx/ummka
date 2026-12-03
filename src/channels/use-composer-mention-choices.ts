import { useEffect, useEffectEvent, useMemo, useState } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import type { ChannelPermission } from "../mattermost/channel-permissions.ts";
import {
  composerMentionChoices,
  type MentionChoice,
} from "./composer-mention-choices.ts";
import {
  readSuggestedMentionGroups,
  type SuggestedMentionGroup,
} from "./group-mention-audience.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

type GroupAccount = Parameters<typeof readSuggestedMentionGroups>[0];
type Place = { id: string; groupConstrained?: boolean };
type People = Awaited<ReturnType<WorkspaceConnection["readMentionPeople"]>>;

/** Everything the @ list may read for one channel or thread. */
export type ComposerMentionSource = {
  teamId: string;
  account: GroupAccount & Pick<WorkspaceConnection, "readMentionPeople">;
  channel: Place;
  team: Place | null;
  /** Server group settings. Unknown settings offer no groups. */
  groups: { ldapGroups: boolean; customGroups: boolean } | undefined;
  channelPermission: ChannelPermission;
  groupPermission: ChannelPermission;
  presence?: Pick<WorkspaceConnection["presence"], "get">;
};

type Scope = {
  teamId: string;
  channel: Place;
  team: Place | null;
  policy: {
    canMentionGroups: boolean;
    ldapGroups: boolean;
    customGroups: boolean;
  };
};
type Reading = {
  account: ComposerMentionSource["account"];
  scope: Scope;
  pending: boolean;
  term: string;
  people: People | null;
  groups: SuggestedMentionGroup[] | null;
};

const delay = 150;

function useMentionScope(source: ComposerMentionSource | undefined) {
  const teamId = source?.teamId;
  const channelId = source?.channel.id;
  const channelConstraint = source?.channel.groupConstrained;
  const parentId = source?.team?.id;
  const teamConstraint = source?.team?.groupConstrained;
  const ldapGroups = source?.groups?.ldapGroups ?? false;
  const customGroups = source?.groups?.customGroups ?? false;
  const canMentionGroups =
    source?.groupPermission === "allowed" && (ldapGroups || customGroups);
  return useMemo<Scope | null>(() => {
    if (!teamId || !channelId) return null;
    return {
      teamId,
      channel: { id: channelId, groupConstrained: channelConstraint },
      team: parentId
        ? { id: parentId, groupConstrained: teamConstraint }
        : null,
      policy: { canMentionGroups, ldapGroups, customGroups },
    };
  }, [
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
  language,
  sessionIssue,
}: {
  source: ComposerMentionSource | undefined;
  term: string | null;
  online: boolean;
  edited: boolean;
  language: EntryLanguage;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}): { choices: MentionChoice[]; pending: boolean } {
  const account = source?.account;
  const scope = useMentionScope(source);
  const [reading, setReading] = useState<Reading | null>(null);
  const issue = useEffectEvent((error: unknown) => {
    const problem = workspaceFailure(error, "network");
    if (problem === "session" || problem === "unauthorized")
      sessionIssue(problem);
  });

  useEffect(() => {
    if (!account || scope === null || term === null || !online) {
      setReading(null);
      return;
    }
    const prefix = term;
    const { teamId, channel, team, policy } = scope;
    const controller = new AbortController();
    const { signal } = controller;
    let people: People | null | undefined;
    let groups: SuggestedMentionGroup[] | null | undefined;
    const settle = () => {
      if (signal.aborted) return;
      setReading({
        account,
        scope,
        term: prefix,
        people: people ?? null,
        groups: groups ?? null,
        pending: people === undefined || groups === undefined,
      });
    };
    const failed = (error: unknown) => {
      if (signal.aborted) return false;
      issue(error);
      return true;
    };
    const timer = window.setTimeout(() => {
      // A closed account can refuse before it returns a promise.
      const readPeople = Promise.resolve().then(() =>
        account.readMentionPeople(teamId, channel.id, prefix, signal),
      );
      const readGroups = policy.canMentionGroups
        ? readSuggestedMentionGroups(
            account,
            channel,
            team,
            prefix,
            policy,
            signal,
          )
        : Promise.resolve<SuggestedMentionGroup[]>([]);
      void readPeople.then(
        (rows) => {
          people = rows;
          settle();
        },
        (error: unknown) => {
          // A refused or failed read must not keep people from another answer.
          if (!failed(error)) return;
          people = null;
          settle();
        },
      );
      void readGroups.then(
        (rows) => {
          groups = rows;
          settle();
        },
        (error: unknown) => {
          if (!failed(error)) return;
          groups = null;
          settle();
        },
      );
    }, delay);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [account, scope, term, online]);

  if (!source || term === null) return { choices: [], pending: false };
  const current =
    online && reading && reading.account === account && reading.scope === scope
      ? reading
      : null;
  const choices = composerMentionChoices({
    term,
    people: current?.people && { term: current.term, rows: current.people },
    groups: current?.groups && { term: current.term, rows: current.groups },
    channelMentions: source.channelPermission === "allowed",
    edited,
    language,
  });
  return {
    choices,
    pending: online && (current?.term !== term || current.pending),
  };
}
