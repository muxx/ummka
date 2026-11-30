import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import {
  createProfileAvatarStore,
  type ProfileAvatarIdentity,
} from "./profile-avatar-store.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { authorsFor } from "./warm-author-profiles.ts";
import "./profile-avatar.css";

type AvatarConnection = Pick<
  WorkspaceConnection,
  "lifetime" | "readProfileImage" | "readSavedProfiles"
>;
type Store = ReturnType<typeof createProfileAvatarStore>;
const avatarStores = new WeakMap<AvatarConnection, Store>();
const AvatarStore = createContext<Store | null>(null);

function avatarsFor(account: AvatarConnection) {
  let store = avatarStores.get(account);
  if (!store) {
    const avatars = createProfileAvatarStore(account);
    store = avatars;
    avatarStores.set(account, store);
    authorsFor(account).observeConfirmedProfiles({
      changed(id, profile) {
        if (profile) avatars.observe(profile);
        else avatars.revoke(id);
      },
      close: avatars.close,
    });
  }
  return store;
}

export function ProfileAvatars({
  account,
  online,
  children,
}: {
  account: AvatarConnection;
  online: boolean;
  children: ReactNode;
}) {
  const store = avatarsFor(account);
  useLayoutEffect(() => store.setOnline(online), [store, online]);
  return <AvatarStore value={store}>{children}</AvatarStore>;
}

const visibleTargets = new WeakMap<Element, (visible: boolean) => void>();
let imageVisibility: IntersectionObserver | undefined;

function track(element: HTMLElement, onVisibility: (visible: boolean) => void) {
  imageVisibility ??= new IntersectionObserver((entries) => {
    for (const entry of entries)
      visibleTargets.get(entry.target)?.(entry.isIntersecting);
  });
  const observer = imageVisibility;
  visibleTargets.set(element, onVisibility);
  observer.observe(element);
  return () => {
    visibleTargets.delete(element);
    observer.unobserve(element);
  };
}

const unsubscribe = () => {};

export function ProfileAvatar({
  profile,
  children,
}: {
  profile?: ProfileAvatarIdentity;
  children?: ReactNode;
}) {
  const store = useContext(AvatarStore);
  const target = useRef<HTMLSpanElement>(null);
  const { id, lastPictureUpdate = null } = profile ?? {};
  const identity = useRef<ProfileAvatarIdentity | undefined>(undefined);
  // Changing the picture must not release the visible copies while their
  // shared replacement is being fetched.
  useLayoutEffect(() => {
    const current = id ? { id, lastPictureUpdate } : undefined;
    identity.current = current;
    if (current) store?.project(current);
  }, [id, lastPictureUpdate, store]);
  const subscribe = useCallback(
    (listener: () => void) => {
      const element = target.current;
      const current = identity.current;
      return store && element && current && current.id === id
        ? store.watch(current, listener, (visible) => track(element, visible))
        : unsubscribe;
    },
    [id, store],
  );
  const snapshot = () =>
    id && store ? store.snapshot({ id, lastPictureUpdate }) : undefined;
  const url = useSyncExternalStore(subscribe, snapshot);
  if (!id || !store) return children;
  return (
    <span className="profile-avatar-content" ref={target} aria-hidden="true">
      {url ? <img src={url} alt="" draggable={false} /> : children}
    </span>
  );
}
