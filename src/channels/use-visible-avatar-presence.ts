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

export function useVisibleAvatarPresence(profile?: ProfileAvatarIdentity) {
  const { workspace } = useContext(ProfileCardSettings);
  const enabled = useContext(DisplayPreferences)?.showPostPresence !== false;
  const scope = useContext(AvatarPresenceScope);
  const target = useRef<HTMLElement>(null);
  const setTarget = useCallback((element: HTMLElement | null) => {
    target.current = element;
  }, []);
  const observer = workspace?.connection.presence;
  const self = workspace?.userId === profile?.id;
  const sessionIssue = workspace?.sessionIssue;
  const userId =
    enabled &&
    scope !== false &&
    workspace?.online &&
    workspace.policy.server.value?.userStatusesEnabled &&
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
      const badge = currentBadge(observer.get(userId));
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
  return { badge, setTarget };
}
