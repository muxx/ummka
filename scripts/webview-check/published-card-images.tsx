import { fireEvent, waitFor } from "@testing-library/dom";
import { type ComponentProps, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ChannelTimeline } from "../../src/channels/ChannelTimeline.tsx";
import { CardImageConnection } from "../../src/channels/PublishedCardImages.tsx";
import { ThreadPane } from "../../src/channels/ThreadPane.tsx";
import { useWorkspaceBack } from "../../src/channels/use-workspace-back.ts";
import { receivedIntegrationCards } from "../../src/mattermost/integration-cards.ts";
import type { LocalPost } from "../../src/mattermost/local-history.ts";
import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";
import { PostFromJSON } from "../../vendor/mattermost/index.js";
import {
  cardFramePeer,
  cardFrameRetiringTarget,
} from "./card-image-fixture.ts";

const { channelId, postId } = cardFrameRetiringTarget;
const author = () => ({ name: "Release fixture" });
const rootId = "j".repeat(26);
const confirmFollowing = () => {};

function Fixture({
  account,
  post,
  raw,
}: {
  account: Awaited<ReturnType<typeof openAccountRestConnection>>;
  post: LocalPost;
  raw: ReturnType<typeof PostFromJSON>;
}) {
  const [thread, openThread] = useState(false);
  const [viewer, setViewer] = useState<HTMLDialogElement | null>(null);
  const eventReader =
    useRef<ComponentProps<typeof ThreadPane>["eventReader"]["current"]>(null);
  const close = thread ? () => openThread(false) : null;
  useWorkspaceBack(viewer !== null, close);
  const threadRoot = useMemo(
    () => ({
      ...post,
      id: rootId,
      cards: [],
      message: "Thread report",
    }),
    [post],
  );
  const replies = useMemo(
    () => ({
      ...account,
      async readThreadPage() {
        return {
          kind: "page" as const,
          root: {
            ...raw,
            id: rootId,
            rootId: "",
            createAt: threadRoot.createAt,
            replyCount: 1,
            message: threadRoot.message,
          },
          replies: [
            {
              ...raw,
              id: post.id,
              createAt: post.createAt,
              cards: post.cards,
              rootId,
              cardRevision: { updateAt: post.updateAt, dispatch: 1 },
            },
          ],
          next: null,
        };
      },
    }),
    [account, post, raw, threadRoot],
  );
  return (
    <CardImageConnection value={{ connection: account, modal: setViewer }}>
      {thread ? (
        <div style={{ height: "100%" }}>
          <ThreadPane
            connection={replies}
            userId={cardFramePeer}
            post={threadRoot}
            collapsedThreads={false}
            teamId={"t".repeat(26)}
            controlsHost={null}
            confirmFollowing={confirmFollowing}
            locale="en"
            online
            author={author}
            nameFormat="full_name"
            sessionIssue={() => {
              throw Error("Fixture account unexpectedly retired");
            }}
            eventReader={eventReader}
            renderComposer={() => null}
          />
        </div>
      ) : (
        <ChannelTimeline
          channelId={channelId}
          locale="en"
          offline={false}
          collapsedThreads
          author={author}
          page={{
            posts: [
              {
                ...post,
                threadSummary: {
                  replyCount: 1,
                  lastReplyAt: post.createAt + 1,
                  participantIds: [cardFramePeer],
                },
              },
            ],
            older: { kind: "end" },
            newer: { kind: "end" },
            firstInaccessiblePostTime: 0,
          }}
          onOpenThread={() => openThread(true)}
        />
      )}
    </CardImageConnection>
  );
}

const firstImage =
  '[data-published-card="0"] [data-card-role="image"][data-state="ready"]';

function expectRed(canvas: HTMLCanvasElement | null, surface: string) {
  const context = canvas?.getContext("2d");
  if (!canvas || !context) throw Error(`Missing ${surface} pixel context`);
  const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
  if (
    canvas.width !== 4 ||
    canvas.height !== 2 ||
    r !== 255 ||
    g !== 0 ||
    b !== 0 ||
    a !== 255
  )
    throw Error(
      `${surface} selected ${canvas.width}×${canvas.height}, rgba(${r},${g},${b},${a})`,
    );
}

export async function checkPublishedCardImages(port: string) {
  const base = `https://127.0.0.1:${port}/card-frames-peer`;
  const account = await openAccountRestConnection(base, cardFramePeer);
  const host = document.createElement("div");
  host.style.height = "min(820px, 100dvh)";
  document.body.append(host);
  const view = createRoot(host);
  async function visible<T extends HTMLElement>(selector: string) {
    return waitFor(
      () => {
        const node = document.querySelector<T>(selector);
        if (!node?.getClientRects().length) throw Error(`Missing ${selector}`);
        return node;
      },
      { timeout: 10_000 },
    );
  }
  async function nativeBack() {
    const response = await account.fetchApi(
      `${base}/api/v4/system/ping?action=viewer-back`,
    );
    if (response.status !== 204) throw Error("Physical Back was not driven");
  }
  try {
    const response = await account.fetchApi(`${base}/api/v4/posts/${postId}`);
    const raw = PostFromJSON(await response.json());
    const post: LocalPost = {
      channelId,
      id: postId,
      rootId: null,
      userId: cardFramePeer,
      createAt: 41,
      updateAt: 41,
      editAt: 0,
      type: "",
      message: "Release image report",
      messageSource: null,
      hashtags: "",
      isPinned: false,
      cards: receivedIntegrationCards(raw, "complete"),
    };
    flushSync(() =>
      view.render(<Fixture account={account} post={post} raw={raw} />),
    );
    const active = ".channel-timeline";
    const first = await visible<HTMLButtonElement>(
      `${active} ${firstImage} button`,
    );
    expectRed(first.querySelector("canvas"), "Channel card 0");
    for (const role of ["thumbnail", "authorIcon", "footerIcon"]) {
      const icon = await visible(
        `${active} [data-card-role="${role}"][data-ready]`,
      );
      if (
        icon.tabIndex >= 0 ||
        icon.clientWidth !== (role === "thumbnail" ? 56 : 16)
      )
        throw Error("Wrong decorative slot geometry");
    }
    const opener = await visible<HTMLButtonElement>(
      `${active} .timeline-thread-count`,
    );
    flushSync(() => fireEvent.click(opener));
    const feed = await visible<HTMLElement>(".thread-feed");
    if (!feed.clientWidth || !feed.clientHeight)
      throw Error(
        `The test thread has no viewport (${feed.clientWidth}×${feed.clientHeight})`,
      );
    const trigger = await visible<HTMLButtonElement>(
      `.thread-feed ${firstImage} button`,
    );
    trigger.scrollIntoView({ block: "center" });
    flushSync(() => fireEvent.click(trigger));
    const dialog = await visible<HTMLDialogElement>(
      ".published-card-viewer[open]",
    );
    expectRed(dialog.querySelector("canvas"), "Thread card 0 viewer");
    if (dialog.querySelector("footer")?.textContent !== "image/png · Preview")
      throw Error("Viewer did not show the format of its decoded PNG");
    if (navigator.userAgent.includes("Android")) await nativeBack();
    else flushSync(() => fireEvent.keyDown(dialog, { key: "Escape" }));
    await waitFor(() => {
      if (dialog.open || document.activeElement !== trigger)
        throw Error("Closing the signed viewer did not return to its image");
    });
  } finally {
    view.unmount();
    host.remove();
    await account.close();
  }
}
