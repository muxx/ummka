import { useEffect, useRef, useState } from "react";
import { isAndroid } from "../build-platform.ts";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import { MediaMark } from "./MediaViewer.tsx";
import { attachmentCopy } from "./post-attachment-cards.ts";

type VideoProps = {
  name: string;
  postId: string | null;
  fileId: string;
  mime: string;
  workspace?: number;
  online: boolean;
  open: TeamWorkspace["connection"]["openMessageVideo"];
  language: EntryLanguage;
  onPresent?: (failed?: boolean) => void;
  close: () => void;
  active: boolean;
  fullscreen: boolean;
  setFullscreen: (on: boolean) => void;
};

export function VideoPreview(props: VideoProps) {
  const [attempt, setAttempt] = useState(0);
  return (
    <VideoPlayer
      key={attempt}
      {...props}
      retry={() => setAttempt((n) => n + 1)}
    />
  );
}

function VideoPlayer({
  retry,
  name,
  postId,
  fileId,
  mime,
  workspace,
  online,
  open,
  language,
  onPresent,
  close,
  active,
  fullscreen,
  setFullscreen,
}: VideoProps & { retry: () => void }) {
  const [source, setSource] = useState<{
    url: string;
    localOpenedOnline?: boolean;
  }>();
  const [failed, setFailed] = useState(false);
  const [rate, setRate] = useState(1);
  const player = useRef<HTMLVideoElement>(null);
  const backdropPress = useRef<{ id: number; released: boolean } | null>(null);
  const text = attachmentCopy[language];
  // A local original keeps its lease and playhead through connectivity changes.
  const grantOnline = source?.localOpenedOnline ?? online;
  useEffect(() => {
    if (!active) return;
    const request = new AbortController();
    setSource(undefined);
    setFailed(false);
    setRate(1);
    void open(
      postId,
      fileId,
      mime,
      grantOnline,
      request.signal,
      workspace,
    ).then(
      ({ url, local }) => {
        if (!request.signal.aborted)
          setSource({
            url,
            localOpenedOnline: local ? grantOnline : undefined,
          });
      },
      () => {
        if (!request.signal.aborted) {
          setFullscreen(false);
          setFailed(true);
          onPresent?.(true);
        }
      },
    );
    return () => request.abort();
  }, [
    active,
    open,
    postId,
    fileId,
    mime,
    workspace,
    grantOnline,
    onPresent,
    setFullscreen,
  ]);

  useEffect(() => {
    const video = player.current;
    if (!source || !video) return;
    if (!active) video.pause();
    return () => video.pause();
  }, [source, active]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: The header provides the keyboard-accessible close action.
    <div
      className="media-stage media-video-stage"
      onPointerDown={(event) => {
        backdropPress.current =
          event.isPrimary &&
          event.button === 0 &&
          event.target === event.currentTarget
            ? { id: event.pointerId, released: false }
            : null;
      }}
      onPointerUp={(event) => {
        const press = backdropPress.current;
        if (press?.id === event.pointerId) {
          press.released =
            document.elementFromPoint(event.clientX, event.clientY) ===
            event.currentTarget;
        }
      }}
      onPointerCancel={() => {
        backdropPress.current = null;
      }}
      onClick={(event) => {
        const complete = backdropPress.current?.released;
        backdropPress.current = null;
        if (complete && event.target === event.currentTarget) close();
      }}
      role="presentation"
    >
      {failed ? (
        <div className="attachment-status" role="status">
          {language === "ru"
            ? "Не удалось воспроизвести видео."
            : "Couldn’t play the video."}
          <button type="button" onClick={retry}>
            {text.retry}
          </button>
        </div>
      ) : source ? (
        <div className="media-video-frame" inert={!active || undefined}>
          {/* biome-ignore lint/a11y/useMediaCaption: An uploaded video has no application-provided caption track. */}
          <video
            ref={player}
            src={source.url}
            controls={active}
            playsInline
            preload="metadata"
            controlsList={
              isAndroid
                ? "nodownload noplaybackrate nofullscreen"
                : "nodownload noplaybackrate"
            }
            disablePictureInPicture
            aria-label={name}
            onLoadedMetadata={() => {
              if (active) onPresent?.();
            }}
            onError={() => {
              if (!active) return;
              setFullscreen(false);
              setFailed(true);
              onPresent?.(true);
            }}
            onRateChange={(e) => setRate(e.currentTarget.playbackRate)}
          />
          <div className="media-video-actions">
            {isAndroid && (
              <button
                type="button"
                className="media-action"
                aria-label={
                  fullscreen
                    ? language === "ru"
                      ? "Выйти из полноэкранного режима"
                      : "Exit full screen"
                    : language === "ru"
                      ? "На весь экран"
                      : "Full screen"
                }
                onClick={() => setFullscreen(!fullscreen)}
              >
                <MediaMark icon={fullscreen ? "contract" : "expand"} />
              </button>
            )}
            <select
              className="media-video-rate"
              aria-label={
                language === "ru"
                  ? "Скорость воспроизведения"
                  : "Playback speed"
              }
              value={rate}
              onChange={(event) => {
                if (player.current)
                  player.current.playbackRate = Number(
                    event.currentTarget.value,
                  );
              }}
            >
              {[0.5, 1, 1.25, 1.5, 2].map((value) => (
                <option key={value} value={value}>
                  {value.toLocaleString(language)}×
                </option>
              ))}
            </select>
          </div>
        </div>
      ) : null}
    </div>
  );
}
