import { fireEvent, waitFor } from "@testing-library/dom";
import { type ComponentProps, useRef, useState } from "react";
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
  const threadRoot = {
    ...post,
    id: rootId,
    cards: [],
    message: "Thread report",
  };
  const replies = {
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
  };
  return (
    <CardImageConnection value={{ connection: account, modal: setViewer }}>
      {thread ? (
        <div style={{ height: "100%", display: "flex" }}>
          <ThreadPane
            connection={replies}
            userId={cardFramePeer}
            post={threadRoot}
            collapsedThreads={false}
            teamId={"t".repeat(26)}
            controlsHost={null}
            confirmFollowing={() => {}}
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
  function samples(canvas: HTMLCanvasElement) {
    const context = canvas.getContext("2d");
    if (!context) throw Error("No pixel context");
    return [...context.getImageData(0, 0, 1, 1).data];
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
    const main = '[data-card-role="image"][data-state="ready"]';
    const first = await visible<HTMLButtonElement>(`${active} ${main} button`);
    const inline = first.querySelector("canvas");
    if (!inline || JSON.stringify(samples(inline)) !== "[255,0,0,255]")
      throw Error("Channel selected the wrong signed pixels");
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
    const trigger = await visible<HTMLButtonElement>(
      `.thread-feed ${main} button`,
    );
    trigger.scrollIntoView({ block: "center" });
    flushSync(() => fireEvent.click(trigger));
    const dialog = await visible<HTMLDialogElement>(
      ".published-card-viewer[open]",
    );
    const canvas = dialog.querySelector("canvas");
    if (!canvas || JSON.stringify(samples(canvas)) !== "[255,0,0,255]")
      throw Error("The thread viewer lost the selected image");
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
