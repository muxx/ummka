import { type Ref, type RefObject, useId } from "react";
import { guardButtonActivation } from "../controls/button-activation.ts";
import type { EntryLanguage } from "../entry/language.ts";
import { ListLoading } from "./ListLoading.tsx";
import { PanelRetry, PanelState } from "./PanelState.tsx";
import { useListHeaderFit } from "./use-list-header-fit.ts";
import "./channel-list-state.css";

export const channelListCopy = {
  en: {
    failed: "Couldn’t load the list",
    restart:
      "This part of the list is no longer available. Try loading it from the beginning.",
    offline: "No connection",
    reconnect: "The list will load when the connection returns",
    loadingMore: "Loading more…",
    failedMore: "Couldn’t load more items",
    retry: "Try again",
    retrying: "Trying again…",
    updating: "Updating the list…",
    updateFailed: "Couldn’t update the list",
    updateAnnouncement: "Couldn’t update the list. Showing previous results.",
  },
  ru: {
    failed: "Не удалось загрузить список",
    restart:
      "Эта часть списка больше недоступна. Попробуйте загрузить список с начала.",
    offline: "Нет связи",
    reconnect: "Список загрузится, когда связь вернётся",
    loadingMore: "Загружаем ещё…",
    failedMore: "Часть списка не загрузилась",
    retry: "Повторить",
    retrying: "Повторяем…",
    updating: "Обновляем список…",
    updateFailed: "Список не обновился",
    updateAnnouncement: "Список не обновился. Показаны прежние данные.",
  },
};

type Notice =
  | { variant: "loading"; message: string }
  | {
      variant: "pending" | "empty" | "error" | "offline" | "stale";
      title?: string;
      message?: string;
    };

// A busy ancestor would defer the first-read announcement until it disappears.
export function channelListAttributes(notice: Notice | null, loading: boolean) {
  return notice?.variant === "loading"
    ? { "data-list-loading": true }
    : { "aria-busy": loading || undefined };
}

export function ChannelListRetry({
  language,
  running,
  button,
  read,
  inline = false,
}: {
  language: EntryLanguage;
  running: boolean;
  button: RefObject<HTMLButtonElement | null>;
  read: () => void;
  inline?: boolean;
}) {
  const text = channelListCopy[language];
  const reason = useId();
  const feedback = useListHeaderFit<HTMLDivElement>(
    !inline && !running,
    language,
  );
  const content = (
    <>
      {(!running || inline) && (
        <span className="panel-text--secondary" id={reason}>
          {text.updateFailed}
        </span>
      )}
      <button
        ref={button}
        type="button"
        aria-describedby={!running || inline ? reason : undefined}
        aria-busy={running || undefined}
        aria-disabled={running || undefined}
        onKeyDown={(event) => guardButtonActivation(event, running)}
        onClick={read}
      >
        {running ? text.retrying : text.retry}
      </button>
    </>
  );
  if (inline) return content;
  return (
    <div
      ref={feedback}
      className="context-panel-header__status channel-list-retry"
    >
      {!running && (
        <span aria-hidden="true" data-tooltip={text.updateFailed}>
          !
        </span>
      )}
      {content}
    </div>
  );
}

export function ChannelListStatus({
  notice,
  language,
  edge,
  stateId,
  heading,
  retry,
  announcement,
}: {
  notice: Notice | null;
  language: EntryLanguage;
  edge?: boolean;
  stateId?: string;
  heading: Ref<HTMLHeadingElement>;
  announcement?: string;
  retry?: {
    running: boolean;
    button: Ref<HTMLButtonElement>;
    read: () => void;
  };
}) {
  const t = channelListCopy[language];
  const announcementId = useId();
  return (
    <>
      <span
        id={announcementId}
        className="channel-list-announcement"
        role="status"
      >
        {announcement ??
          (notice &&
          notice.variant !== "loading" &&
          notice.variant !== "pending" &&
          !retry?.running
            ? `${[notice.title, notice.message].filter(Boolean).join(". ")}.`
            : "")}
      </span>
      {notice && (
        <div
          className="channel-list-state"
          data-edge={edge || undefined}
          id={stateId}
        >
          {notice.variant === "loading" ? (
            <ListLoading message={notice.message} />
          ) : (
            <PanelState
              {...notice}
              titleRef={notice.title ? heading : undefined}
              action={
                retry && (
                  <PanelRetry
                    ref={retry.button}
                    aria-describedby={
                      retry.running ? undefined : announcementId
                    }
                    aria-busy={retry.running || undefined}
                    aria-disabled={retry.running || undefined}
                    onKeyDown={(event) =>
                      guardButtonActivation(event, retry.running)
                    }
                    onClick={() => {
                      if (!retry.running) retry.read();
                    }}
                  >
                    {retry.running ? t.retrying : t.retry}
                  </PanelRetry>
                )
              }
            />
          )}
        </div>
      )}
    </>
  );
}

export function channelListError(
  language: EntryLanguage,
  edge: boolean,
): Notice {
  const t = channelListCopy[language];
  return edge
    ? { variant: "stale", message: t.failedMore }
    : { variant: "error", title: t.failed };
}

export function channelListOffline(language: EntryLanguage): Notice {
  const t = channelListCopy[language];
  return { variant: "offline", title: t.offline, message: t.reconnect };
}
