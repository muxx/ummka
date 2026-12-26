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
    let stop: (() => void) | undefined;
    const update: Parameters<typeof observer.watch>[1] = (issue) => {
      const badge = currentBadge(observer.get(userId), self);
      setResult(badge ? { userId, observer, badge } : undefined);
      if (issue === "session" || issue === "unauthorized")
        sessionIssue?.(issue);
    };
    // IntersectionObserver runs after layout. Paint a known badge before
    // the first frame without subscribing offscreen rows to polling.
    const stopCache = observer.observeCache(userId, update);
    update();
    const unobserve = observeAvatarVisibility(element, (visible) => {
      stopCache();
      if (visible && !stop && !observer.closed) {
        stop = observer.watch([userId], update);
        update();
      } else if (!visible || observer.closed) {
        stop?.();
        stop = undefined;
        setResult(undefined);
      }
    });
    return () => {
      unobserve();
      stopCache();
      stop?.();
      setResult(undefined);
    };
  }, [observer, self, sessionIssue, userId, scope]);

  const badge =
    userId && result?.userId === userId && result.observer === observer
      ? result.badge
      : undefined;
  return { badge, setTarget };
}
