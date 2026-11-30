import { createContext, type PointerEvent, useContext } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import type { ChannelProfile } from "../mattermost/channel-profiles.ts";
import {
  type ProfileTriggerScope,
  useProfileTrigger,
} from "./ParticipantProfileDialog.tsx";
import {
  type PublishedMention as Mention,
  mentionDisplayName,
  publishedMentionTarget,
} from "./published-mentions.ts";
import type { PublishedGroupScope } from "./use-published-mention-groups.ts";

export type MentionProfiles = ProfileTriggerScope & {
  names: ReadonlySet<string>;
  unmatched: (name: string) => boolean;
  groupsRequested: ReadonlySet<string>;
  groupChannel: string | undefined;
  groupScope: (channelId: string) => PublishedGroupScope | null;
  person: (name: string) => ChannelProfile | undefined;
  group: (name: string) => { id: string; handle: string } | undefined;
};
export const PublishedMentionProfiles = createContext<MentionProfiles | null>(
  null,
);
export const PublishedMentionActions = createContext(true);

function resolveMention(node: Mention, scope: MentionProfiles | null) {
  if (!scope || scope.account.lifetime.aborted) return;
  const target = publishedMentionTarget(node, scope.person, scope.group);
  if (!target) return;
  const end = target.handle.length + 1;
  return {
    scope,
    target,
    literal: node.text.slice(0, end),
    punctuation: node.text.slice(end),
  };
}

export function publishedPersonMentionLabel(
  node: Mention,
  scope: MentionProfiles | null,
) {
  const mention = resolveMention(node, scope);
  if (mention?.target.kind !== "person") return undefined;
  return {
    name: mentionDisplayName(
      mention.target.profile,
      mention.scope.destination.format,
    ),
    punctuation: mention.punctuation,
  };
}

export function PublishedMentionText({ node }: { node: Mention }) {
  const scope = useContext(PublishedMentionProfiles);
  const label = publishedPersonMentionLabel(node, scope);
  if (!label) return node.text;
  return (
    <>
      <bdi>{label.name}</bdi>
      {label.punctuation}
    </>
  );
}

export function PublishedMention({
  node,
  locale,
}: {
  node: Mention;
  locale: EntryLanguage;
}) {
  const profiles = useContext(PublishedMentionProfiles);
  const interactive = useContext(PublishedMentionActions);
  const mention = resolveMention(node, profiles);
  if (!mention) return node.text;
  const { target, literal, punctuation, scope } = mention;
  return (
    <>
      {target.kind === "person" && interactive ? (
        <MentionButton
          key={JSON.stringify([scope.route, target.profile.id])}
          profile={target.profile}
          literal={literal}
          scope={scope}
          locale={locale}
        />
      ) : (
        <span
          className="published-mention"
          data-kind={target.kind}
          data-self={
            (target.kind === "person" && target.profile.id === scope.userId) ||
            undefined
          }
        >
          {target.kind === "person" ? (
            <bdi>
              {mentionDisplayName(target.profile, scope.destination.format)}
            </bdi>
          ) : (
            literal
          )}
        </span>
      )}
      {punctuation}
    </>
  );
}

function MentionButton({
  profile,
  literal,
  scope,
  locale,
}: {
  profile: ChannelProfile;
  literal: string;
  scope: MentionProfiles;
  locale: EntryLanguage;
}) {
  const { open, card } = useProfileTrigger(profile.id, scope, locale, true);
  const display = mentionDisplayName(profile, scope.destination.format);
  return (
    <>
      <button
        type="button"
        className="published-mention"
        data-mention-literal={literal}
        data-kind="person"
        data-self={profile.id === scope.userId || undefined}
        aria-haspopup="dialog"
        aria-description={literal !== display ? literal : undefined}
        data-tooltip={literal !== display ? literal : undefined}
        onPointerDown={updateMentionPress}
        onPointerUp={updateMentionPress}
        onPointerCancel={updateMentionPress}
        onLostPointerCapture={updateMentionPress}
        onClick={(event) => open?.(event.currentTarget)}
      >
        <bdi>{display}</bdi>
      </button>
      {card}
    </>
  );
}

function updateMentionPress(event: PointerEvent<HTMLButtonElement>) {
  if (event.pointerType === "touch" && event.isPrimary) {
    event.currentTarget.toggleAttribute(
      "data-touch-pressed",
      event.type === "pointerdown",
    );
  }
}
