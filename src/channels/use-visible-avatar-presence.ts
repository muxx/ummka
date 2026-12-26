import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { isMattermostId } from "../mattermost/model-fields.ts";
import { DisplayPreferences } from "./display-preferences.ts";
import { observeAvatarVisibility } from "./ProfileAvatar.tsx";
import type { ProfileAvatarIdentity } from "./profile-avatar-store.ts";
import { ProfileCardSettings } from "./profile-card-settings.ts";
import { currentBadge, type OwnPresence } from "./use-own-presence.ts";

export const AvatarPresenceScope = createContext<
  readonly HTMLElement[] | false
>([]);

export function useVisibleAvatarPresence(
  profile?: ProfileAvatarIdentity,
  ownerCandidate?: string,
) {
  const { presence } = useContext(ProfileCardSettings);
  const enabled = useContext(DisplayPreferences)?.showPostPresence !== false;
  const scope = useContext(AvatarPresenceScope);
  const target = useRef<HTMLElement>(null);
  const setTarget = useCallback((element: HTMLElement | null) => {
    target.current = element;
  }, []);
  const observer = presence?.connection.presence;
  // Only the signed-in author can be identified without a directory profile.
  const id = profile?.id ?? ownerCandidate;
  const self = presence?.userId === id;
  const sessionIssue = presence?.sessionIssue;
  const userId =
    enabled &&
    scope !== false &&
    presence &&
    !profile?.isBot &&
    !profile?.deleteAt &&
    (!ownerCandidate || (self && ownerCandidate === id)) &&
    isMattermostId(id)
      ? id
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
    const update: Parameters<typeof observer.watch>[1] = (issue) => {
      const badge = currentBadge(observer.get(userId), self);
      setResult((previous) => {
        if (!badge) return undefined;
        if (
          previous?.observer === observer &&
          previous.userId === userId &&
          previous.badge === badge
        )
          return previous;
        return { userId, observer, badge };
      });
      if (issue === "session" || issue === "unauthorized")
        sessionIssue?.(issue);
    };
    // Intersection callbacks can arrive after the first visible frame.
    // Keep the cache live even offscreen, but poll only while visible.
    let polling = false;
    let stop = observer.observeCache(userId, update);
    update();
    const unobserve = observeAvatarVisibility(element, (visible) => {
      if (observer.closed || visible === polling) return;
      stop();
      polling = visible;
      stop = visible
        ? observer.watch([userId], update)
        : observer.observeCache(userId, update);
    });
    return () => {
      unobserve();
      stop();
      setResult(undefined);
    };
  }, [observer, self, sessionIssue, userId, scope]);

  const badge =
    userId && result?.userId === userId && result.observer === observer
      ? result.badge
      : undefined;
  return { badge, setTarget };
}
