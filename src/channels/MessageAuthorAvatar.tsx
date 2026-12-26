import { memo, type ReactNode } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import { webhookOrigin } from "../mattermost/channel-post-records.ts";
import { AvatarPortrait } from "./ProfileAvatar.tsx";
import type { ProfileAvatarIdentity } from "./profile-avatar-store.ts";
import { useVisibleAvatarPresence } from "./use-visible-avatar-presence.ts";
import { workspaceCopy } from "./workspace-copy.ts";

const AuthorPortrait = memo(AvatarPortrait);

type MessageAuthor = {
  userId?: string | null;
  type?: string;
  props?: unknown;
};

export function MessageAuthorAvatar({
  as,
  post,
  outgoingUserId,
  profile,
  language,
  className,
  known,
  empty,
  children,
}: {
  as?: "div";
  post?: MessageAuthor;
  outgoingUserId?: string;
  profile?: ProfileAvatarIdentity;
  language: EntryLanguage;
  className: string;
  known?: boolean;
  empty?: boolean;
  children: ReactNode;
}) {
  const humanPost =
    post &&
    !post.type?.startsWith("system_") &&
    webhookOrigin(post.props) === false;
  const { badge, setTarget } = useVisibleAvatarPresence(
    outgoingUserId || humanPost ? profile : undefined,
    outgoingUserId ??
      (humanPost && !profile ? (post.userId ?? undefined) : undefined),
  );
  return (
    <AuthorPortrait
      as={as}
      className={`${className} message-author-avatar`}
      clip
      ref={setTarget}
      presence={badge}
      role="img"
      data-known={known || undefined}
      data-empty={empty || undefined}
      aria-label={badge ? workspaceCopy[language].presence[badge] : undefined}
      aria-hidden={badge ? undefined : true}
    >
      {children}
    </AuthorPortrait>
  );
}
