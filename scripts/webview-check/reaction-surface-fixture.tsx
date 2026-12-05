import { type ComponentProps, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { observeKeyboardNavigation } from "../../src/appearance/keyboard-navigation.ts";
import { applyPalette, resolvePalette } from "../../src/appearance/palette.ts";
import { ChannelBookmarksPanel } from "../../src/channels/ChannelBookmarksPanel.tsx";
import { ChannelTimeline } from "../../src/channels/ChannelTimeline.tsx";
import { CollectionChannelMenu } from "../../src/channels/CollectionChannelMenu.tsx";
import { createChannelBookmarkWrites } from "../../src/channels/channel-bookmark-writes.ts";
import { DisplayPreferences } from "../../src/channels/display-preferences.ts";
import {
  PostActionScope,
  usePostActionScope,
} from "../../src/channels/post-action-scope.ts";
import {
  SidebarActionMenu,
  SidebarMenuItem,
} from "../../src/channels/SidebarActionMenu.tsx";
import { ThreadPane } from "../../src/channels/ThreadPane.tsx";
import {
  PublishedReactions,
  usePublishedReactions,
} from "../../src/channels/use-published-reactions.ts";
import type { WorkspaceConnection } from "../../src/channels/use-workspace-read.ts";
import type { LocalPost } from "../../src/mattermost/local-history.ts";
import { sidebarPreferences } from "../../src/mattermost/workspace-preferences.ts";
import "../../src/appearance/base.css";
import "../../src/channels/sidebar-custom-categories.css";

const params = new URLSearchParams(location.search);
const userId = "a".repeat(26);
const authorId = "b".repeat(26);
const channelId = "c".repeat(26);
const postId = "d".repeat(26);
const customId = "e".repeat(26);
const customImage =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="24"><rect width="48" height="24" fill="teal"/></svg>',
  );
const createAt = Date.UTC(2026, 10, 30, 12);
const title = "Release readiness and test assignments";
const post = {
  id: postId,
  channelId,
  userId: authorId,
  createAt,
  updateAt: createAt,
  editAt: 0,
  isPinned: false,
  type: "",
  hashtags: "",
  message: title,
  messageSource: null,
  rootId: null,
  fromWebhook: false,
  displayPriority: "standard",
  aiAttribution: { kind: "none" },
  reactions: [
    {
      channelId,
      postId,
      userId: authorId,
      emojiName: "tada",
      createAt,
      updateAt: createAt,
      deleteAt: 0,
      remoteId: null,
    },
    {
      channelId,
      postId,
      userId,
      emojiName: "eyes",
      createAt,
      updateAt: createAt,
      deleteAt: 0,
      remoteId: null,
    },
  ],
} satisfies LocalPost;
const continuation: LocalPost = {
  ...post,
  id: "f".repeat(26),
  createAt: createAt + 1_000,
  updateAt: createAt + 1_000,
  message: "Following up on the same release.",
  reactions: [],
};
const noChange = () => {};
// Only account data is synthetic. Opening the reply uses the production
// ChannelTimeline control and ThreadPane loading and rendering path.
const fixtureAccount: Partial<WorkspaceConnection> = {
  rid: 42,
  lifetime: new AbortController().signal,
  subscribeToChannelHistory: () => noChange,
  subscribeToPostActivity: () => noChange,
  readChannelBookmarks: async () => ({
    kind: "available",
    bookmarks: [
      {
        id: "bookmark",
        name: "Инструкция по выпуску и координации дежурства",
        destination: { kind: "link", href: "https://example.test/guide" },
      },
    ],
  }),
  readPendingPosts: async () => [],
  retireDeliveredPosts: async () => 0,
  readSavedProfiles: async () => ({ profiles: {}, usernames: {} }),
  refreshSavedProfiles: async () => [],
  readThreadPage: async () => ({
    kind: "page" as const,
    root: {
      ...post,
      rootId: "",
      deleteAt: 0,
      originalId: "",
      messageSource: undefined,
      props: {},
    },
    replies: [],
    next: null,
  }),
  readRecentEmoji: async () => [
    { kind: "standard", name: "eyes" },
    { kind: "custom", name: "aurora", id: customId },
    { kind: "standard", name: "wave" },
  ],
  imageSources: {
    peek: () => undefined,
    acquire: async () => ({ url: customImage, result: async () => null }),
  },
  getSavedPostPresentation: () => "unsaved",
  subscribeToSavedPostState: () => noChange,
};
const account = fixtureAccount as WorkspaceConnection;
const display = sidebarPreferences(userId, []).display;
const author = () => ({
  name: params.has("longAuthor")
    ? "Infrastructure Release Coordination and Incident Response"
    : "Fixture author",
});
const end = { kind: "end" as const };
const page = {
  posts: [continuation, post],
  older: end,
  newer: end,
  firstInaccessiblePostTime: 0,
};

function Fixture() {
  const [root, openThread] = useState<LocalPost>();
  const eventReader =
    useRef<ComponentProps<typeof ThreadPane>["eventReader"]["current"]>(null);
  const reactions = usePublishedReactions({
    account,
    userId,
    language: "en",
    route: channelId,
    threadRootId: root?.id,
    preferThread: Boolean(root),
    getAccess: () => ({
      online: true,
      archived: false,
      add: "allowed",
      remove: "allowed",
      uniqueLimit: 50,
    }),
    participant: () => undefined,
    profileDestination: {
      format: "username",
      directory: { status: "loading", value: null },
      refresh: noChange,
      choose: noChange,
    },
    sessionIssue: noChange,
  });
  const actions = usePostActionScope(
    channelId,
    "https://example.test",
    "fixture",
    userId,
    "en",
    true,
    account,
    true,
    noChange,
    noChange,
  );
  return (
    <DisplayPreferences value={display}>
      <PublishedReactions value={reactions}>
        <PostActionScope value={actions}>
          <main
            style={{
              display: "grid",
              gridTemplateColumns: "minmax(0, 3fr) minmax(0, 2fr)",
              height: "100vh",
            }}
          >
            <ChannelTimeline
              channelId={channelId}
              page={page}
              locale="en"
              offline={false}
              author={author}
              onOpenThread={openThread}
            />
            {root && (
              <ThreadPane
                connection={account}
                userId={userId}
                post={root}
                collapsedThreads={false}
                teamId=""
                controlsHost={null}
                confirmFollowing={noChange}
                locale="en"
                online
                author={author}
                nameFormat="username"
                sessionIssue={noChange}
                eventReader={eventReader}
                renderComposer={() => null}
              />
            )}
          </main>
        </PostActionScope>
      </PublishedReactions>
    </DisplayPreferences>
  );
}

function Menus({ menu }: { menu: string }) {
  const [sidebar, setSidebar] = useState(false);
  const [channel, setChannel] =
    useState<ComponentProps<typeof CollectionChannelMenu>["open"]>(null);
  const categoryTrigger = useRef<HTMLButtonElement>(null);
  const channelTitle = useRef<HTMLHeadingElement>(null);
  const channelTrigger = useRef<HTMLButtonElement>(null);
  const quickTrigger = useRef<HTMLButtonElement>(null);
  const [writes] = useState(createChannelBookmarkWrites);

  if (menu === "category")
    return (
      <>
        <button
          ref={categoryTrigger}
          id="category-menu-trigger"
          type="button"
          onClick={() => setSidebar(true)}
        >
          Личные сообщения
        </button>
        {sidebar && (
          <SidebarActionMenu
            id="dm-menu"
            title="Личные сообщения дежурной команды"
            subtitle="Сортировка по последней активности"
            icon="folder"
            language="ru"
            compact={false}
            anchor={() => categoryTrigger.current}
            dismiss={() => setSidebar(false)}
          >
            <SidebarMenuItem
              icon="recent"
              label="Сортировка"
              detail="По последней активности"
              onClick={noChange}
            />
            <SidebarMenuItem
              icon="teams"
              label="Показывать"
              detail="40"
              onClick={noChange}
            />
            <SidebarMenuItem
              icon="chat"
              label="Написать сообщение"
              onClick={noChange}
            />
          </SidebarActionMenu>
        )}
      </>
    );
  if (menu === "bookmark")
    return (
      <ChannelBookmarksPanel
        account={account}
        writes={writes}
        can={() => true}
        channelId={channelId}
        name="релизы"
        serverUrl="https://example.test"
        online
        language="ru"
        back={noChange}
        close={noChange}
        sessionIssue={noChange}
      />
    );
  return (
    <CollectionChannelMenu
      headingId="channel-name"
      headingRef={channelTitle}
      title="Инструкция по выпуску и координации дежурства"
      description="Канал"
      kind="O"
      archived={false}
      language="ru"
      compact={false}
      trigger={channelTrigger}
      quickTrigger={quickTrigger}
      open={channel}
      setOpen={setChannel}
      onInfo={noChange}
      onMembers={noChange}
      onPins={noChange}
      onFiles={noChange}
      onBookmarks={noChange}
      onEdit={noChange}
      onNotifications={noChange}
      onArchive={noChange}
    />
  );
}

const mode = params.get("theme") === "dark" ? "dark" : "light";
applyPalette(document.documentElement, mode, resolvePalette(mode));
observeKeyboardNavigation(window);
const mount = document.getElementById("root");
if (!mount) throw Error("Missing browser fixture mount");
const menu = params.get("menu");
createRoot(mount).render(menu ? <Menus menu={menu} /> : <Fixture />);
