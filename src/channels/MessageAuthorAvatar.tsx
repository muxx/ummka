import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { EntryLanguage } from "../entry/language.ts";
import { isMattermostId } from "../mattermost/model-fields.ts";
import { DisplayPreferences } from "./display-preferences.ts";
import { AvatarPortrait, observeAvatarVisibility } from "./ProfileAvatar.tsx";
import type { ProfileAvatarIdentity } from "./profile-avatar-store.ts";
import { ProfileCardSettings } from "./profile-card-settings.ts";
import { currentBadge, type OwnPresence } from "./use-own-presence.ts";
import { workspaceCopy } from "./workspace-copy.ts";

export const MessagePresenceScope = createContext<
  readonly HTMLElement[] | false
>([]);

type MessageAuthor = {
  type?: string;
  fromWebhook?: boolean;
  props?: { from_webhook?: unknown };
};

export function MessageAuthorAvatar({
  as,
  post,
  profile,
  language,
  className,
  known,
  empty,
  children,
}: {
  as?: "div";
  post?: MessageAuthor;
  profile?: ProfileAvatarIdentity;
  language: EntryLanguage;
  className: string;
  known?: boolean;
  empty?: boolean;
  children: ReactNode;
}) {
  const { workspace } = useContext(ProfileCardSettings);
  const preference = useContext(DisplayPreferences)?.showPostPresence;
  const scope = useContext(MessagePresenceScope);
  const target = useRef<HTMLElement>(null);
  const setTarget = useCallback((element: HTMLElement | null) => {
    target.current = element;
  }, []);
  const observer = workspace?.connection.presence;
  const self = workspace?.userId === profile?.id;
  const sessionIssue = workspace?.sessionIssue;
  const userId =
    scope !== false &&
    preference !== false &&
    workspace?.online &&
    workspace.policy.server.value?.userStatusesEnabled &&
    post &&
    !post.type?.startsWith("system_") &&
    !post.fromWebhook &&
    post.props?.from_webhook !== "true" &&
    !profile?.isBot &&
    !profile?.deleteAt &&
    isMattermostId(profile?.id)
      ? profile.id
      : undefined;
  const [result, setResult] = useState<{
    userId: string;
    observer: typeof observer;
    badge?: OwnPresence;
  }>();
  useLayoutEffect(() => {
    const element = target.current;
    if (
      !element ||
      !observer ||
      observer.closed ||
      !userId ||
      scope === false ||
      scope.some((area) => area.contains(element))
    )
      return;
    let stop: (() => void) | undefined;
    const update: Parameters<typeof observer.watch>[1] = (issue) => {
      const badge = issue ? undefined : currentBadge(observer.get(userId));
      setResult({
        userId,
        observer,
        badge: !self && badge === "invisible" ? "offline" : badge,
      });
      if (issue === "session" || issue === "unauthorized")
        sessionIssue?.(issue);
    };
    const unobserve = observeAvatarVisibility(element, (visible) => {
      if (visible && !stop && !observer.closed) {
        stop = observer.watch([userId], update);
        update();
      } else if (!visible && stop) {
        stop();
        stop = undefined;
        setResult(undefined);
      }
    });
    return () => {
      unobserve();
      stop?.();
      setResult(undefined);
    };
  }, [observer, self, sessionIssue, userId, scope]);

  const badge =
    userId && result?.userId === userId && result.observer === observer
      ? result.badge
      : undefined;
  return (
    <AvatarPortrait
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
    </AvatarPortrait>
  );
}
