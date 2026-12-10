import { createContext, useContext, useEffect, useState } from "react";
import { ResponseError } from "../../vendor/mattermost/index.js";
import type { EntryLanguage } from "../entry/language.ts";
import { releaseErrorBody } from "../mattermost/account-directory-error.ts";
import {
  type NameFormat,
  teammateName,
} from "../mattermost/channel-profiles.ts";
import type {
  IntegrationCard,
  LinkPreview,
} from "../mattermost/integration-cards.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { CustomStatusName } from "./CustomUserStatus.tsx";
import { useAccountHourCycle } from "./display-preferences.ts";
import { PostBodyDisclosure } from "./PostBodyDisclosure.tsx";
import {
  MediaPreferences,
  PostImageDisclosure,
} from "./PostImageDisclosure.tsx";
import { ProfileAvatar } from "./ProfileAvatar.tsx";
import {
  PublishedCardImage,
  type useVisibleCardImages,
} from "./PublishedCardImages.tsx";
import { PublishedCompactText } from "./PublishedCompactText.tsx";
import { PublishedMentionChannel } from "./PublishedMention.tsx";
import { PublishedPostBody } from "./PublishedPostBody.tsx";
import {
  PublishedLinkNavigation,
  PublishedPostLink,
} from "./PublishedPostLink.tsx";
import type { ProfileAvatarIdentity } from "./profile-avatar-store.ts";
import { ProfileCardSettings } from "./profile-card-settings.ts";
import { initials } from "./profile-initials.ts";
import { publishedLinkTarget } from "./published-link-target.ts";
import { publishedPostDocument } from "./published-post-document.ts";
import { publishedPostPreview } from "./published-post-summary.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import "./message-link-preview.css";

export const PermalinkAccount = createContext<{
  connection: Pick<
    WorkspaceConnection,
    | "readPermalinkPost"
    | "subscribeToChannelHistory"
    | "readSavedProfiles"
    | "readConversationRecipient"
  >;
  online: boolean;
  nameFormat: NameFormat;
  team: string;
  timeZone?: string;
} | null>(null);
type Reference = Extract<LinkPreview, { kind: "permalink" }>;
function Permalink({
  reference,
  language,
}: {
  reference: Reference;
  language: EntryLanguage;
}) {
  const hourCycle = useAccountHourCycle();
  const { statusProfiles } = useContext(ProfileCardSettings);
  const account = useContext(PermalinkAccount),
    navigation = useContext(PublishedLinkNavigation);
  const [quoted, setQuoted] = useState<{
    post: LocalPost;
    author: string;
    profile?: ProfileAvatarIdentity;
  }>();
  const { channelId, postId, channelType, team } = reference;
  useEffect(() => {
    setQuoted(undefined);
    if (!account) return;
    const { connection, online, nameFormat } = account;
    const owner = new AbortController();
    let revision = 0;
    let teamVisible = true;
    let signedRead: number | undefined;
    let sourceRoot: string | null | undefined;
    function getPost(remote: boolean) {
      return connection.readPermalinkPost(
        channelId,
        postId,
        remote,
        owner.signal,
        ["O", "P"].includes(channelType) ? team : undefined,
      );
    }
    async function project(
      post: LocalPost | null,
      remote: boolean,
      current: () => boolean,
    ) {
      if (!current()) return;
      if (!post) {
        setQuoted(undefined);
        return;
      }
      sourceRoot = post.rootId;
      const query = { ids: [post.userId], usernames: [] };
      const saved = await connection.readSavedProfiles(query);
      if (!current()) return;
      const author = saved.profiles[post.userId];
      setQuoted({
        post,
        profile: author,
        author: author ? teammateName(author, nameFormat) : "",
      });
      if (!remote || (author && !statusProfiles)) return;
      try {
        const found = await connection.readConversationRecipient(
          { kind: "user-id", id: post.userId },
          owner.signal,
        );
        if (!current()) return;
        if (!found) setQuoted({ post, author: "" });
        else if (!author)
          setQuoted({
            post,
            profile: found,
            author: teammateName(found, nameFormat),
          });
      } catch (error) {
        if (error instanceof ResponseError) await releaseErrorBody(error);
        if (!author) throw error;
      }
    }
    async function read(remote: boolean, warm = false) {
      if (!teamVisible || (!remote && signedRead === revision)) return;
      const version = ++revision;
      const current = () => version === revision && !owner.signal.aborted;
      if (remote) signedRead = version;
      let confirmed = false;
      try {
        const result = getPost(remote);
        if (warm && remote) {
          void getPost(false)
            .then((post) => project(post, false, () => current() && !confirmed))
            .catch(() => {});
        }
        const post = await result;
        confirmed = true;
        if (signedRead === version) signedRead = undefined;
        await project(post, remote, current);
      } catch {
        confirmed = true;
        if (current()) setQuoted(undefined);
      } finally {
        if (signedRead === version) signedRead = undefined;
      }
    }
    function invalidate() {
      revision++;
      setQuoted(undefined);
    }
    function removed(ids: string[]) {
      if (ids.includes(postId) || (sourceRoot && ids.includes(sourceRoot))) {
        invalidate();
        return true;
      }
      if (ids.length && sourceRoot === undefined) {
        invalidate();
        void read(online);
        return true;
      }
      return false;
    }
    const unsubscribe = connection.subscribeToChannelHistory(
      channelId,
      (source, changes, _order, _started, reaction, access) => {
        if (reaction && !changes?.length && !access?.length) return;
        if (
          removed(
            changes
              ?.filter((row) => row.kind === "remove")
              .map((row) => row.id) ?? [],
          )
        )
          return;
        if (
          access?.some((item) => "postId" in item && item.postId === postId)
        ) {
          revision++;
          setQuoted(undefined);
          return;
        }
        if (source === owner.signal) return;
        if (
          !changes ||
          changes.some((row) => row.id === postId) ||
          access?.some((item) => !("postId" in item) || item.postId === postId)
        )
          void read(false);
      },
      undefined,
      (change) => {
        if (change.kind === "roster") {
          if (channelType !== "O" && channelType !== "P") return;
          const previous = teamVisible;
          teamVisible = change.teams.has(team);
          if (!teamVisible) invalidate();
          else if (!previous) void read(online);
        } else if (change.kind === "deleted") {
          removed([change.postId]);
        } else if (change.kind === "left") {
          invalidate();
        } else if (
          change.kind === "joined" ||
          change.kind === "reconcile" ||
          (change.kind === "edited" && change.postId === postId)
        ) {
          void read(online);
        }
      },
    );
    void read(online, true);
    return () => {
      unsubscribe();
      owner.abort();
    };
  }, [account, channelId, postId, channelType, team, statusProfiles]);
  if (!quoted || !navigation) return null;
  const excerpt =
    quoted.post.cards?.length && !publishedPostDocument(quoted.post).length
      ? publishedPostPreview(quoted.post)
      : undefined;
  const href =
    navigation.serverUrl.replace(/\/$/, "") +
    "/" +
    encodeURIComponent(
      ["D", "G"].includes(reference.channelType)
        ? (account?.team ?? reference.team)
        : reference.team,
    ) +
    "/pl/" +
    reference.postId;
  return (
    <div className="message-link-card message-quote">
      <PublishedPostLink
        target={publishedLinkTarget(href)}
        label={quoted.author || href}
      >
        <span className="quote-author">
          <span className="quote-avatar" aria-hidden="true">
            <ProfileAvatar profile={quoted.profile}>
              {initials(quoted.author)}
            </ProfileAvatar>
          </span>
          <CustomStatusName person={quoted.profile} language={language}>
            {quoted.author}
          </CustomStatusName>{" "}
          <time dateTime={new Date(quoted.post.createAt).toISOString()}>
            {new Date(quoted.post.createAt).toLocaleString(language, {
              day: "numeric",
              month: "short",
              hour: "numeric",
              hourCycle,
              timeZone: account?.timeZone,
              minute: "2-digit",
            })}
          </time>
        </span>
      </PublishedPostLink>
      <PublishedMentionChannel channelId={reference.channelId}>
        <PostBodyDisclosure locale={language} maxHeight={110}>
          {excerpt ? (
            <div>
              <PublishedCompactText content={excerpt} resolveMentions={false} />
            </div>
          ) : (
            <PublishedPostBody
              source={quoted.post}
              message={quoted.post.message}
              locale={language}
              authorName={quoted.author}
            />
          )}
        </PostBodyDisclosure>
      </PublishedMentionChannel>
      {reference.channelName && (
        <small>
          {language === "ru" ? "Видно участникам" : "Visible to members of"} ~
          {reference.channelName}
        </small>
      )}
    </div>
  );
}

export function MessageLinkPreview({
  card,
  post,
  images,
  language,
}: {
  images: ReturnType<typeof useVisibleCardImages>;
  card: IntegrationCard;
  post: Pick<LocalPost, "id" | "channelId" | "updateAt">;
  language: EntryLanguage;
}) {
  const prefs = useContext(MediaPreferences);
  const embed = card.linkPreview;
  if (!embed) return null;
  if (embed.kind === "permalink")
    return (
      <Permalink
        key={JSON.stringify([prefs.scope, embed.channelId, embed.postId])}
        reference={embed}
        language={language}
      />
    );
  if (embed.kind === "opengraph" && !prefs.linkPreviews) return null;
  const label = card.title ?? (language === "ru" ? "Изображение" : "Image");
  const graphic = card.image && images && (
    <PublishedCardImage
      key={JSON.stringify([images.postKey, card.image.url])}
      images={images}
      card={0}
      role="image"
      hint={card.image.metadata}
      label={label}
      locale={language}
      site={embed.kind === "opengraph" ? embed.href : undefined}
    />
  );
  return (
    <div
      className={
        embed.kind === "opengraph" ? "message-link-card" : "message-image-link"
      }
    >
      {embed.kind === "opengraph" && (
        <>
          {card.authorName && <small>{card.authorName}</small>}
          <PublishedPostLink
            target={publishedLinkTarget(embed.href)}
            label={label}
          >
            <strong>{label}</strong>
          </PublishedPostLink>
          {card.text && <p>{card.text}</p>}
        </>
      )}
      {graphic && (
        <PostImageDisclosure
          key={graphic.key}
          retain={embed.kind === "opengraph"}
          language={language}
          postId={post.id}
          place="embed"
          label={label}
          eligible={
            embed.kind === "image" ||
            Boolean(
              card.image?.metadata &&
                card.image.metadata.width >= 150 &&
                card.image.metadata.width / card.image.metadata.height >= 4 / 3,
            )
          }
        >
          {graphic}
        </PostImageDisclosure>
      )}
    </div>
  );
}
