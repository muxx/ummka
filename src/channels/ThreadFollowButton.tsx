import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import type { EntryLanguage } from "../entry/language.ts";
import type { openThreadFollowControl } from "./thread-follow-control.ts";
import { threadSubscriptionWrites } from "./thread-subscription-writes.ts";

const copy = {
  en: {
    follow: "Follow thread",
    checking: "Checking subscription…",
    starting: "Following…",
    stopping: "Unfollowing…",
    check: "Check subscription",
    on: "Follow this thread and receive notifications about replies",
    off: "You receive notifications about replies. Stop following",
    unknown: "The subscription status is unknown.",
    offline: "The subscription status is unknown: you’re offline.",
    lostOn: "It’s unclear whether you’re following this thread.",
    lostOff: "It’s unclear whether you stopped following this thread.",
    refusedOn: "The server refused to follow this thread.",
    refusedOff: "The server refused to unfollow this thread.",
  },
  ru: {
    follow: "Отслеживать обсуждение",
    checking: "Проверяем подписку…",
    starting: "Включаем…",
    stopping: "Выключаем…",
    check: "Проверить подписку",
    on: "Отслеживать обсуждение и получать уведомления об ответах",
    off: "Вы получаете уведомления об ответах. Нажмите, чтобы не отслеживать",
    unknown: "Статус подписки неизвестен.",
    offline: "Статус подписки неизвестен: нет связи.",
    lostOn: "Неизвестно, включилось ли отслеживание.",
    lostOff: "Неизвестно, выключилось ли отслеживание.",
    refusedOn: "Не включили отслеживание: сервер отказал.",
    refusedOff: "Не выключили отслеживание: сервер отказал.",
  },
} as const;

export function ThreadFollowButton({
  control,
  host,
  locale,
  online,
  lifetime,
  unfollow,
  rootId,
}: {
  control: ReturnType<typeof openThreadFollowControl>;
  host: HTMLDivElement;
  locale: EntryLanguage;
  online: boolean;
  lifetime: AbortSignal;
  unfollow?: () => Promise<void>;
  rootId: string;
}) {
  const state = useSyncExternalStore(control.subscribe, control.getSnapshot);
  const { value, phase, wanted } = state;
  const button = useRef<HTMLButtonElement>(null);
  const previous = useRef(state);
  useLayoutEffect(() => {
    const old = previous.current;
    previous.current = state;
    if (old.phase !== "saving" || phase !== "ready" || value === old.value)
      return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const motion = button.current?.animate?.(
      [
        { transform: "scale(1)" },
        { transform: "scale(1.05)" },
        { transform: "scale(1)" },
      ],
      { duration: 180, easing: "ease-out" },
    );
    return () => motion?.cancel();
  }, [state, phase, value]);

  const id = useId();
  const text = copy[locale];
  const writes = threadSubscriptionWrites(lifetime);
  const subscriptionWrite = useSyncExternalStore(writes.subscribe, () =>
    writes.state(rootId),
  );
  const check =
    subscriptionWrite === "check" ||
    phase === "unknown" ||
    (!online && value === undefined);
  const reading = phase === "checking" || (phase === "pending" && online);
  const busy = reading || phase === "saving" || subscriptionWrite === "pending";
  const hint =
    phase === "saving"
      ? wanted
        ? text.starting
        : text.stopping
      : busy
        ? text.checking
        : check
          ? text.check
          : value
            ? text.off
            : text.on;
  const detail = check
    ? !online
      ? text.offline
      : wanted === undefined
        ? text.unknown
        : wanted
          ? text.lostOn
          : text.lostOff
    : phase === "refused"
      ? wanted
        ? text.refusedOn
        : text.refusedOff
      : null;
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    if (!detail) {
      setDismissed(false);
      return;
    }
    function dismissOutside(event: Event) {
      if (
        event.target instanceof Node &&
        !button.current?.contains(event.target)
      )
        setDismissed(true);
    }
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("focusin", dismissOutside);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("focusin", dismissOutside);
    };
  }, [detail]);

  async function changeSubscription() {
    if (!online || busy) return;
    const retry = writes.retryUnfollow(rootId);
    if (retry) {
      await retry;
      return;
    }
    if (!check && value && unfollow) {
      await unfollow();
      return;
    }
    await writes.run(rootId, async (checkFirst) => {
      if (check || checkFirst) await control.check();
      else await control.toggle();
      if (control.getSnapshot().phase === "unknown") return "check";
    });
  }

  return createPortal(
    <>
      <button
        ref={button}
        type="button"
        className="channels-icon-action pane-header-action thread-follow-toggle"
        aria-label={check ? text.check : text.follow}
        aria-pressed={check ? undefined : value}
        aria-disabled={!online || busy}
        aria-busy={busy || undefined}
        aria-describedby={detail ? id : undefined}
        data-tooltip={detail && !dismissed ? undefined : hint}
        onFocus={() => setDismissed(false)}
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") setDismissed(false);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !detail || dismissed) return;
          setDismissed(true);
          event.stopPropagation();
          event.preventDefault();
        }}
        onClick={() => void changeSubscription()}
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          {check ? (
            <path d="M20 5v5h-5m4.6-.3A8 8 0 1 0 20 15" />
          ) : value ? (
            <path
              fill="currentColor"
              stroke="none"
              d="M12 2a3 3 0 0 1 3 3v.34A8 8 0 0 1 19 12v2.67a3 3 0 0 0 1.42 2.17 1 1 0 0 1-.42 1.98H4a1 1 0 0 1-.42-1.91A2.6 2.6 0 0 0 5 14.75V12a8 8 0 0 1 4-6.93V5a3 3 0 0 1 3-3ZM8.5 20h7a4 4 0 0 1-7 0Z"
            />
          ) : (
            <>
              <path d="M10 5a2 2 0 1 1 4 0a7 7 0 0 1 4 6v3a4 4 0 0 0 2 3h-16a4 4 0 0 0 2 -3v-3a7 7 0 0 1 4 -6" />
              <path d="M9 17v1a3 3 0 0 0 6 0v-1" />
            </>
          )}
        </svg>
      </button>
      <p
        id={id}
        role="status"
        className="thread-follow-status"
        data-dismissed={dismissed || undefined}
      >
        {detail}
      </p>
    </>,
    host,
  );
}
