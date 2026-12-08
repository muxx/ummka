import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { isAndroid } from "../build-platform.ts";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import type { VideoFailure } from "../mattermost/native-rest.ts";
import { MediaDownloads, MediaMark, MediaSave } from "./MediaViewer.tsx";
import { attachmentCopy } from "./post-attachment-cards.ts";

type VideoProps = {
  name: string;
  save?: (signal: AbortSignal) => Promise<unknown>;
  closeButton: React.RefObject<HTMLButtonElement | null>;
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
      focusOnRetry={attempt > 0}
      {...props}
      retry={() => setAttempt((n) => n + 1)}
    />
  );
}

function VideoPlayer({
  retry,
  focusOnRetry,
  name,
  save,
  closeButton,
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
}: VideoProps & { retry: () => void; focusOnRetry: boolean }) {
  const [source, setSource] = useState<{
    url: string;
    failure?: () => Promise<VideoFailure | null>;
    localOpenedOnline?: boolean;
  }>();
  const [failed, setFailed] = useState<VideoFailure>();
  const player = useRef<HTMLVideoElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const recovery = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef(focusOnRetry);
  const allowDownload = useContext(MediaDownloads);
  useLayoutEffect(() => {
    if (!active || !restoreFocus.current) return;
    const target = failed
      ? (recovery.current?.querySelector("button") ?? closeButton.current)
      : source && player.current;
    if (target) {
      target.focus({ preventScroll: true });
      restoreFocus.current = false;
    }
  }, [failed, source, active, closeButton]);
  const [rate, setRate] = useState(1);
  const backdropPress = useRef<{ id: number; released: boolean } | null>(null);
  const text = attachmentCopy[language];
  // A local original keeps its lease and playhead through connectivity changes.
  const grantOnline = source?.localOpenedOnline ?? online;
  useEffect(() => {
    if (!active) return;
    const request = new AbortController();
    setSource(undefined);
    setFailed(undefined);
    setRate(1);
    void open(
      postId,
      fileId,
      mime,
      grantOnline,
      request.signal,
      workspace,
    ).then(
      ({ url, local, failure }) => {
        if (!request.signal.aborted)
          setSource({
            url,
            failure,
            localOpenedOnline: local ? grantOnline : undefined,
          });
      },
      (error: unknown) => {
        if (!request.signal.aborted) {
          setFullscreen(false);
          const kind =
            error && typeof error === "object" && "video" in error
              ? error.video
              : null;
          setFailed(
            kind === "wholeFile" || kind === "network" ? kind : "unknown",
          );
          onPresent?.();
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
        <div className="media-video-failure" ref={recovery}>
          <MediaMark icon="alert" />
          <div role="alert">
            <h3>
              {failed === "wholeFile"
                ? language === "ru"
                  ? "Предпросмотр видео недоступен"
                  : "Video preview unavailable"
                : language === "ru"
                  ? "Не удалось загрузить видео"
                  : "Couldn’t load the video"}
            </h3>
            {failed === "wholeFile" && (!allowDownload || save) && (
              <p>
                {!allowDownload
                  ? language === "ru"
                    ? "Сервер отдаёт видео только целиком. Скачивание на этом устройстве отключено."
                    : "The server only sends the whole video. Downloads are disabled on this device."
                  : language === "ru"
                    ? "Скачайте файл и откройте его в видеоплеере."
                    : "Download the file and open it in a video player."}
              </p>
            )}
            {failed === "network" && (
              <p>
                {language === "ru"
                  ? "Проверьте подключение и попробуйте ещё раз."
                  : "Check your connection and try again."}
              </p>
            )}
          </div>
          {failed === "wholeFile" ? (
            save && (
              <MediaSave
                name={name}
                language={language}
                save={save}
                actionText={
                  language === "ru" ? "Скачать видео" : "Download video"
                }
              />
            )
          ) : (
            <button
              className="media-video-recovery"
              type="button"
              onClick={retry}
            >
              {text.retry}
            </button>
          )}
        </div>
      ) : source ? (
        <div
          ref={frame}
          className="media-video-frame"
          inert={!active || undefined}
        >
          {/* biome-ignore lint/a11y/useMediaCaption: An uploaded video has no application-provided caption track. */}
          <video
            ref={player}
            tabIndex={0}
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
            onError={async (event) => {
              const video = event.currentTarget;
              if (!active) return;
              const network = video.error?.code === 2;
              const reason = await source.failure?.().catch(() => null);
              if (player.current !== video || frame.current?.inert) return;
              restoreFocus.current =
                frame.current?.contains(document.activeElement) ?? false;
              setFullscreen(false);
              setFailed(reason ?? (network ? "network" : "unknown"));
              onPresent?.();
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
