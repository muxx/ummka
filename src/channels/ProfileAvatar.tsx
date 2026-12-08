import {
  type ComponentPropsWithoutRef,
  createContext,
  type ReactNode,
  type RefCallback,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { AvatarImage } from "./AvatarImage.tsx";
import {
  avatarsFor,
  type ProfileAvatarConnection,
  type ProfileAvatarIdentity,
} from "./profile-avatar-store.ts";
import type { OwnPresence } from "./use-own-presence.ts";
import "./profile-avatar.css";

export function AvatarPortrait({
  as: Element = "span",
  className,
  presence,
  clip,
  children,
  ...props
}: ComponentPropsWithoutRef<"span"> & {
  as?: "span" | "div";
  ref?: RefCallback<HTMLElement>;
  presence?: OwnPresence;
  clip?: boolean;
}) {
  return (
    <Element
      {...props}
      className={className ? `avatar-portrait ${className}` : "avatar-portrait"}
      data-presence={presence}
      data-clip-avatar={clip || undefined}
    >
      {clip ? (
        <span className="avatar-portrait__image">{children}</span>
      ) : (
        children
      )}
    </Element>
  );
}

const AvatarStore = createContext<ReturnType<typeof avatarsFor> | null>(null);

export function ProfileAvatars({
  account,
  online,
  children,
}: {
  account: ProfileAvatarConnection;
  online: boolean;
  children: ReactNode;
}) {
  const store = avatarsFor(account);
  useLayoutEffect(() => store.setOnline(online), [store, online]);
  return <AvatarStore value={store}>{children}</AvatarStore>;
}

const visibleTargets = new WeakMap<Element, (visible: boolean) => void>();
let imageVisibility: IntersectionObserver | undefined;

export function observeAvatarVisibility(
  element: HTMLElement,
  onVisibility: (visible: boolean) => void,
) {
  imageVisibility ??= new IntersectionObserver((entries) => {
    for (const entry of entries)
      visibleTargets.get(entry.target)?.(
        entry.isIntersecting ?? entry.intersectionRatio > 0,
      );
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
  const { id, lastPictureUpdate = null, nameObservation } = profile ?? {};
  const identity = useRef<ProfileAvatarIdentity | undefined>(undefined);
  // Changing the picture must not release the visible copies while their
  // shared replacement is being fetched.
  useLayoutEffect(() => {
    const current = id ? { id, lastPictureUpdate, nameObservation } : undefined;
    identity.current = current;
    if (current) store?.project(current);
  }, [id, lastPictureUpdate, nameObservation, store]);
  const displayed = useRef<string | undefined>(undefined);
  const subscribe = useCallback(
    (listener: () => void) => {
      const element = target.current;
      const current = identity.current;
      if (!store || !element || !current || current.id !== id)
        return unsubscribe;
      let inView = false;
      const update = () => {
        const profile = identity.current;
        const url = profile && store.snapshot(profile);
        if (inView || url !== displayed.current)
          displayed.current = inView ? url : undefined;
        listener();
      };
      return store.watch(current, update, (setVisible) =>
        observeAvatarVisibility(element, (visible) => {
          inView = visible;
          setVisible(visible);
          update();
        }),
      );
    },
    [id, store],
  );
  const snapshot = () => {
    const url =
      id && store?.snapshot({ id, lastPictureUpdate, nameObservation });
    return url === displayed.current ? url : undefined;
  };
  const url = useSyncExternalStore(subscribe, snapshot);
  if (!id || !store) return children;
  return (
    <span className="profile-avatar-content" ref={target} aria-hidden="true">
      {url ? (
        <AvatarImage
          key={url}
          src={url}
          onError={() => store.failedImage(id, url)}
        >
          {children}
        </AvatarImage>
      ) : (
        children
      )}
    </span>
  );
}
