import { Fragment, useContext, useId, useMemo } from "react";
import type { FileInfo } from "../../vendor/mattermost/index.js";
import type { EntryLanguage } from "../entry/language.ts";
import type { ReceivedResultPost } from "../mattermost/received-result-post.ts";
import { ProfileAvatar } from "./ProfileAvatar.tsx";
import {
  AttachmentWindow,
  ChannelFilePreview,
} from "./PublishedAttachments.tsx";
import { PublishedCompactText } from "./PublishedCompactText.tsx";
import {
  type MentionProfiles,
  PublishedMentionProfiles,
  publishedPersonMentionLabel,
} from "./PublishedMention.tsx";
import type { ProfileAvatarIdentity } from "./profile-avatar-store.ts";
import { firstGrapheme } from "./profile-initials.ts";
import {
  type CompactPostText,
  compactTextRange,
} from "./published-post-excerpt.ts";
import type { SearchAccount } from "./SearchDialog.tsx";
import { searchCopy } from "./search-copy.ts";
import { markedText, searchPostFragment } from "./search-result-text.ts";

const shortDate = {
  en: new Intl.DateTimeFormat("en", { day: "numeric", month: "short" }),
  ru: new Intl.DateTimeFormat("ru", { day: "numeric", month: "short" }),
};

function resultDate(timestamp: number | undefined) {
  const date = new Date(timestamp ?? 0);
  return timestamp && Number.isFinite(date.getTime()) ? date : null;
}

function searchPartLabel(
  part: ReturnType<typeof markedText>[number],
  content: CompactPostText | undefined,
  profiles: MentionProfiles | null,
) {
  if (!profiles || !content || part.ellipsis) return part.text;
  let label = "";
  for (const run of compactTextRange(
    content,
    part.start,
    part.start + part.text.length,
  )) {
    const person =
      run.token?.kind === "mention"
        ? publishedPersonMentionLabel(run.token, profiles)
        : undefined;
    label += person ? person.name + person.punctuation : run.text;
  }
  return label;
}

function Highlight({
  parts,
  content,
}: {
  parts: ReturnType<typeof markedText>;
  content?: CompactPostText;
}) {
  return parts.map(({ start, text, match, ellipsis }) => {
    const child =
      content && !ellipsis ? (
        <PublishedCompactText
          key={start}
          content={content}
          resolveMentions
          start={start}
          end={start + text.length}
        />
      ) : (
        text
      );
    return match ? (
      <mark key={start}>{child}</mark>
    ) : (
      <Fragment key={start}>{child}</Fragment>
    );
  });
}

const glyphs = {
  member:
    "M8 7a4 4 0 1 0 8 0a4 4 0 1 0-8 0 M6 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2",
  file: "M14 3v4a1 1 0 0 0 1 1h4 M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2 M9 9h1 M9 13h6 M9 17h6",
  image:
    "M15 8h.01 M3 6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3z M3 16l5-5a3 5 0 0 1 4 0l5 5 M14 14l1-1a3 5 0 0 1 4 0l2 2",
  jump: "M7 17 17 7 M7 7h10v10",
};
function ResultIcon({ name }: { name: keyof typeof glyphs }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={glyphs[name]} />
    </svg>
  );
}

type ResultContext = {
  profile?: ProfileAvatarIdentity;
  author?: string;
  channel?: string;
  language: EntryLanguage;
};
type Open = (button: HTMLButtonElement) => void;

export function SearchPostResult({
  row,
  author,
  profile,
  channel,
  language,
  pattern,
  matches,
  online,
  restored,
  open,
}: ResultContext & {
  row: ReceivedResultPost & { id: string };
  pattern: (matches: readonly string[] | undefined) => RegExp | null;
  matches?: readonly string[];
  online: boolean;
  restored: boolean;
  open: Open;
}) {
  const id = useId();
  const text = searchCopy[language];
  const profiles = useContext(PublishedMentionProfiles);
  const { content, parts } = useMemo(
    () => searchPostFragment(row, pattern(matches), language),
    [row, pattern, matches, language],
  );
  const label =
    parts.map((part) => searchPartLabel(part, content, profiles)).join("") ||
    text.attachment;
  const date = resultDate(row.createAt);
  const where = [channel, row.rootId && text.threadReply]
    .filter(Boolean)
    .join(" · ");
  return (
    <li className="search-result-row">
      <button
        type="button"
        className="search-result-card search-open-result"
        data-search-result={row.id}
        aria-current={restored || undefined}
        aria-disabled={!online}
        aria-label={label}
        aria-describedby={id}
        onClick={(event) => {
          if (online) open(event.currentTarget);
        }}
      >
        <span
          className="search-result-avatar"
          data-known={author ? "" : undefined}
          aria-hidden="true"
        >
          <ProfileAvatar profile={author ? profile : undefined}>
            {author ? (
              firstGrapheme(author.trim()).toLocaleUpperCase()
            ) : (
              <ResultIcon name="member" />
            )}
          </ProfileAvatar>
        </span>
        <span className="search-result-main">
          <span className="search-result-byline" id={id}>
            <strong>
              <bdi>{author || text.member}</bdi>
            </strong>
            {date && (
              <time dateTime={date.toISOString()}>
                {shortDate[language].format(date)}
              </time>
            )}
            {where && (
              <small>
                <bdi>{where}</bdi>
              </small>
            )}
          </span>
          <span className="search-result-excerpt" dir="auto">
            {parts.length ? (
              <Highlight parts={parts} content={content} />
            ) : (
              text.attachment
            )}
          </span>
        </span>
      </button>
    </li>
  );
}

export function SearchFileResult({
  row,
  author,
  channel,
  language,
  pattern,
  online,
  restored,
  open,
  cancelOpening,
  readFile,
}: ResultContext & {
  cancelOpening: () => void;
  readFile: SearchAccount["readChannelFile"];
  row: Omit<FileInfo, "postId"> & { id: string; postId: string | null };
  pattern: RegExp | null;
  online: boolean;
  restored: boolean;
  open: Open;
}) {
  const id = useId();
  const viewer = useContext(AttachmentWindow);
  const text = searchCopy[language];
  const name =
    typeof row.name === "string" && row.name.trim() ? row.name : text.unnamed;
  const where = [author, channel].filter(Boolean).join(" · ");
  const date = resultDate(row.createAt);
  return (
    <li
      className="search-result-row search-file-result"
      aria-current={restored || undefined}
    >
      <button
        type="button"
        className="search-result-card search-file-open"
        data-search-place={row.id + ":name"}
        aria-label={name}
        aria-describedby={
          [where && id, date && id + "-date"].filter(Boolean).join(" ") ||
          undefined
        }
        onClick={(event) => {
          if (!viewer) return;
          cancelOpening();
          viewer.open(id, row.id, event.currentTarget);
        }}
      >
        <ResultIcon
          name={
            typeof row.mimeType === "string" &&
            row.mimeType.startsWith("image/")
              ? "image"
              : "file"
          }
        />
        <span className="search-result-main">
          <strong data-tooltip={name} data-tooltip-overflow="">
            <bdi>
              <Highlight parts={markedText(name, pattern)} />
            </bdi>
          </strong>
          {where && (
            <small id={id}>
              <bdi>{where}</bdi>
            </small>
          )}
        </span>
        {date && (
          <time id={`${id}-date`} dateTime={date.toISOString()}>
            {shortDate[language].format(date)}
          </time>
        )}
      </button>
      {row.postId && (
        <button
          type="button"
          className="search-file-jump"
          data-search-result={row.id}
          aria-label={text.filePost(name)}
          aria-describedby={
            [where && id, date && `${id}-date`].filter(Boolean).join(" ") ||
            undefined
          }
          data-tooltip={text.filePost(name)}
          aria-disabled={!online}
          onClick={(event) => {
            if (!online) return;
            viewer?.backOwner?.close();
            open(event.currentTarget);
          }}
        >
          <ResultIcon name="jump" />
        </button>
      )}
      {viewer && (
        <ChannelFilePreview
          previewContext={where}
          row={id}
          file={{ id: row.id, name, hasPreviewImage: row.hasPreviewImage }}
          language={language}
          read={(signal) => readFile(row.channelId ?? null, row.id, signal)}
        />
      )}
    </li>
  );
}
