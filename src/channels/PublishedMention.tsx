import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { EntryLanguage } from "../entry/language.ts";
import {
  type ChannelProfile,
  teammateName,
} from "../mattermost/channel-profiles.ts";
import {
  type PublishedMention as Mention,
  publishedMentionTarget,
} from "./published-mentions.ts";
import { ReactionParticipantProfile } from "./ReactionParticipantProfile.tsx";
import type { PublishedGroupScope } from "./use-published-mention-groups.ts";
import type { ReactionProfileDestination } from "./use-published-reactions.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

export type MentionProfiles = {
  account: WorkspaceConnection;
  route: string;
  userId: string;
  online: boolean;
  names: ReadonlySet<string>;
  unmatched: (name: string) => boolean;
  groupsRequested: ReadonlySet<string>;
  groupChannel: string | undefined;
  groupScope: (channelId: string) => PublishedGroupScope | null;
  person: (name: string) => ChannelProfile | undefined;
  group: (name: string) => { id: string; handle: string } | undefined;
  destination: ReactionProfileDestination;
  dialog: (element: HTMLDialogElement | null) => void;
};
export const PublishedMentionProfiles = createContext<MentionProfiles | null>(
  null,
);

export function PublishedMention({
  node,
  locale,
}: {
  node: Mention;
  locale: EntryLanguage;
}) {
  const scope = useContext(PublishedMentionProfiles);
  if (!scope || scope.account.lifetime.aborted) return node.text;
  const target = publishedMentionTarget(node, scope.person, scope.group);
  if (!target) return node.text;
  const literal = node.text.slice(0, target.handle.length + 1);
  const punctuation = node.text.slice(literal.length);
  return (
    <>
      {target.kind === "person" ? (
        <MentionButton
          key={JSON.stringify([scope.route, target.profile.id])}
          profile={target.profile}
          literal={literal}
          scope={scope}
          locale={locale}
        />
      ) : (
        <span className="published-mention" data-kind={target.kind}>
          {literal}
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
  const [opening, setOpening] = useState<{
    account: MentionProfiles["account"];
    origin: HTMLButtonElement;
  }>();
  const origin =
    opening?.account === scope.account ? opening.origin : undefined;
  useLayoutEffect(() => {
    if (opening && !origin) setOpening(undefined);
  }, [opening, origin]);
  const display = `@${teammateName(profile, scope.destination.format)}`;
  return (
    <>
      <button
        type="button"
        className="published-mention"
        data-kind="person"
        data-self={profile.id === scope.userId || undefined}
        aria-haspopup="dialog"
        aria-description={literal !== display ? literal : undefined}
        data-tooltip={literal !== display ? literal : undefined}
        onClick={(event) => {
          if (!scope.account.lifetime.aborted)
            setOpening({ account: scope.account, origin: event.currentTarget });
        }}
      >
        <bdi>{display}</bdi>
      </button>
      {origin && (
        <MentionProfileDialog
          origin={origin}
          id={profile.id}
          scope={scope}
          locale={locale}
          onClose={() => setOpening(undefined)}
        />
      )}
    </>
  );
}

const labels = {
  en: { profile: "Profile", close: "Close" },
  ru: { profile: "Профиль", close: "Закрыть" },
};

function MentionProfileDialog({
  origin,
  id,
  scope,
  locale,
  onClose,
}: {
  origin: HTMLButtonElement;
  id: string;
  scope: MentionProfiles;
  locale: EntryLanguage;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const restore = useRef(false);
  const register = scope.dialog;
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    register(element);
    closeButton.current?.focus({ preventScroll: true });
    return () => {
      element.close();
      register(null);
      if (restore.current && origin.isConnected)
        origin.focus({ preventScroll: true });
    };
  }, [origin, register]);

  function dismiss() {
    restore.current = true;
    onClose();
  }
  const text = labels[locale];
  return createPortal(
    <dialog
      ref={dialog}
      className="directory-join-dialog reaction-profile-dialog"
      aria-label={text.profile}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
    >
      <header>
        <h2>{text.profile}</h2>
        <button
          type="button"
          ref={closeButton}
          className="directory-join-close"
          aria-label={text.close}
          onClick={dismiss}
        >
          <span aria-hidden="true">×</span>
        </button>
      </header>
      <ReactionParticipantProfile
        account={scope.account}
        userId={scope.userId}
        language={locale}
        id={id}
        online={scope.online}
        destination={{
          ...scope.destination,
          choose: (room) => scope.destination.choose(room, origin),
        }}
        dismiss={onClose}
        revoke={onClose}
      />
    </dialog>,
    document.body,
  );
}
