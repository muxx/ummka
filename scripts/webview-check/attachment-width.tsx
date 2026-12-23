import { fireEvent, waitFor, within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { AttachmentWindow } from "../../src/channels/attachment-window.ts";
import { ChannelTimeline } from "../../src/channels/ChannelTimeline.tsx";
import { MessageLinkPreview } from "../../src/channels/MessageLinkPreview.tsx";
import {
  PublishedAttachments,
  useAttachmentWindow,
} from "../../src/channels/PublishedAttachments.tsx";
import { pictureFormats } from "../../src/mattermost/picture-formats.ts";
import { withVisibleTestWindow } from "./visible-window.ts";

const channelId = "c".repeat(26),
  fileId = "f".repeat(26);
const plainId = "l".repeat(26);
const patchId = "d".repeat(26);
const patchText = `--- a/x\n+++ b/x\n@@ -1 +1 @@\n-<old>\n+\t${"x".repeat(256)}\n`;
const checks = "Check passed for this build\n".repeat(60);
const plainText = `# Build\n\n  **draft**\t<test> ${"x".repeat(256)}\n${checks}Reading position\n${checks}`;
const name = "longfilename".repeat(32) + ".md";
const context = "UnbrokenChannelName".repeat(32);
const connection = {
  canReadImagePreviews: true,
  draftImageFormats: pictureFormats,
  canInferPublishedImagePreview: true,
  canReadPdf: true,
  async readMessageDocument(_post: string | null, file: string) {
    if (file === plainId) return plainText;
    if (file === patchId) return patchText;
    return file === fileId
      ? "---\nstate: ready\n---\n# Sample document\n\n1. Parent\n\n   - Child\n\n2. Next"
      : "Name,State\nOne,Ready";
  },
  async readPostFiles() {
    throw Error("Already known metadata");
  },
  observeOriginal() {
    throw Error("The text attachment does not need a PDF observer");
  },
  async openCachedPdf() {
    throw Error("The text attachment must not open a PDF");
  },
};

function Fixture() {
  const attachment = useAttachmentWindow(
    {
      connection,
      online: false,
      sessionIssue() {
        throw Error("Unexpected test session change");
      },
    },
    channelId,
    context,
  );
  return (
    <AttachmentWindow value={attachment}>
      <ChannelTimeline
        channelId={channelId}
        locale="en"
        timeZone="UTC"
        offline
        author={() => ({ name: "Ada Example" })}
        page={{
          posts: [
            {
              id: "p".repeat(26),
              channelId,
              userId: "u".repeat(26),
              rootId: null,
              createAt: 1,
              updateAt: 1,
              editAt: 0,
              isPinned: false,
              type: "",
              message: "",
              messageSource: null,
              hashtags: "",
              attachments: {
                fileIds: [
                  fileId,
                  "i".repeat(26),
                  "t".repeat(26),
                  plainId,
                  patchId,
                ],
                files: [
                  { id: fileId, name, size: 0 },
                  {
                    id: "i".repeat(26),
                    name: "Screenshot.png",
                    hasPreviewImage: true,
                  },
                  { id: "t".repeat(26), name: "Metrics.csv" },
                  { id: plainId, name: "Build.log" },
                  { id: patchId, name: "Update.patch" },
                ],
              },
            },
          ],
          older: { kind: "end" },
          newer: { kind: "end" },
          firstInaccessiblePostTime: 0,
        }}
      />
    </AttachmentWindow>
  );
}

const portrait = { width: 1122, height: 1402 };

function SavedPhoto({
  account,
}: {
  account: Parameters<typeof useAttachmentWindow>[0]["connection"];
}) {
  const attachment = useAttachmentWindow(
    {
      connection: account,
      online: true,
      sessionIssue() {
        throw Error("Lost fixture session");
      },
    },
    channelId,
    context,
  );
  return (
    <AttachmentWindow value={attachment}>
      <PublishedAttachments
        post={{
          id: "p".repeat(26),
          userId: "u".repeat(26),
          rootId: null,
          channelId,
          createAt: 1,
          updateAt: 1,
          editAt: 0,
          type: "",
          message: "",
          messageSource: null,
          hashtags: "",
          isPinned: false,
          attachments: {
            fileIds: [fileId],
            files: [
              {
                id: fileId,
                name: "Portrait.png",
                ...portrait,
                hasPreviewImage: true,
              },
            ],
          },
        }}
        authorName="Ada"
        language="en"
      />
      <p>Next message</p>
    </AttachmentWindow>
  );
}

// The timeline must reserve the slot from SQLite metadata before image bytes arrive.
async function checkSavedPhotoLayout() {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;top:0;left:0;width:320px";
  document.body.append(host);
  const root = createRoot(host);
  const controller = new AbortController();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const canvas = document.createElement("canvas");
  canvas.width = 8;
  canvas.height = 10;
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve),
  );
  if (!blob) throw Error("Could not encode the fixture photo");
  const url = URL.createObjectURL(blob);
  const account = {
    ...connection,
    lifetime: controller.signal,
    imageSources: {
      peek: () => undefined,
      async acquire() {
        await gate;
        return { url, result: async () => null };
      },
    },
  };
  try {
    flushSync(() => root.render(<SavedPhoto account={account} />));
    const box = host.querySelector<HTMLElement>(".media-photo");
    if (!box || box.querySelector("img"))
      throw Error("Expected an unpainted photo slot");
    const next = within(host).getByText("Next message");
    const top = next.getBoundingClientRect().top;
    const rect = box.getBoundingClientRect();
    if (
      rect.height < 100 ||
      Math.abs(rect.width / rect.height - portrait.width / portrait.height) >
        0.02
    )
      throw Error("Saved photo dimensions did not reserve the portrait");
    release();
    const image = await waitFor(
      () => {
        const element = box.querySelector("img");
        if (!element)
          throw Error("The visible photo did not request its image");
        return element;
      },
      { container: host, timeout: 5000 },
    );
    await image.decode();
    if (image.naturalWidth !== 8 || image.naturalHeight !== 10)
      throw Error("The decoded dimensions did not match the fixture photo");
    if (Math.abs(next.getBoundingClientRect().top - top) > 1)
      throw Error("Decoding a photo moved the next message");

    if (getComputedStyle(box).cursor !== "pointer")
      throw Error("Attachment lost its pointer");
    const id = "l".repeat(26);
    root.render(
      <MessageLinkPreview
        language="en"
        post={{ id, channelId, updateAt: 1 }}
        card={{
          fields: [],
          linkPreview: { kind: "image" },
          image: { url, metadata: portrait },
        }}
        images={{
          postId: id,
          postKey: id,
          scope: controller.signal,
          near: true,
          read: async () => ({
            url,
            image,
            originalDigest: "portrait",
            format: "image/png",
            sourceWidth: portrait.width,
            sourceHeight: portrait.height,
          }),
        }}
      />,
    );
    const open = await within(host).findByRole("button", {
      name: /Open image/,
    });
    const direct = open.getBoundingClientRect();
    if (
      Math.abs(direct.width - rect.width) > 0.5 ||
      Math.abs(direct.height - rect.height) > 0.5 ||
      getComputedStyle(open).cursor !== "pointer"
    )
      throw Error("Direct image lost the photo hit area or pointer");
  } finally {
    release();
    controller.abort();
    root.unmount();
    URL.revokeObjectURL(url);
    host.remove();
  }
}
export function checkAttachmentWidth() {
  return withVisibleTestWindow(checkAttachmentLayout);
}

async function checkAttachmentLayout() {
  await checkSavedPhotoLayout();
  const host = document.createElement("div");
  host.style.width = "320px";
  host.style.height = "260px";
  document.body.append(host);
  const root = createRoot(host);
  try {
    flushSync(() => root.render(<Fixture />));
    const pane = host.querySelector<HTMLElement>(".timeline-scroll");
    const file = within(host).getByRole("button", {
      name: `Open attachment ${name}, 0 B`,
    });
    if (
      !pane ||
      !file.getClientRects().length ||
      pane.scrollWidth > pane.clientWidth + 1 ||
      file.getBoundingClientRect().right >
        pane.getBoundingClientRect().right + 1
    )
      throw Error("Long file name overflowed the 320px timeline");
    const photo = within(host).getByRole("button", {
      name: /Open attachment Screenshot.png/,
    });
    const thumb = photo
      .querySelector(".file-image-thumbnail")
      ?.getBoundingClientRect();
    const label = photo
      .querySelector(".post-file-label")
      ?.getBoundingClientRect();
    if (
      !thumb ||
      !label ||
      thumb.width !== thumb.height ||
      thumb.width < 32 ||
      label.left <= thumb.right ||
      label.top >= thumb.bottom
    )
      throw Error(
        "The mixed attachment card must keep a square thumbnail beside the filename",
      );
    flushSync(() => fireEvent.click(file));
    const dialog = await within(document.body).findByRole("dialog", { name });
    await within(dialog).findByRole("heading", { name: "Sample document" });
    if (
      dialog.querySelector(".media-front-matter .yaml-key")?.textContent !==
      "state"
    )
      throw Error(
        "The document viewer did not recognize the opening YAML block",
      );
    const children = dialog.querySelector(
      ".media-paper .post-loose-list > li > ul",
    );
    const next = children?.parentElement?.nextElementSibling;
    if (!children || !next)
      throw Error("Missing loose list in Markdown attachment");
    for (const [node, margin, em] of [
      [children, "marginBlockStart", 0.48],
      [children, "marginBlockEnd", 0.8],
      [next, "marginBlockStart", 0.48],
    ] as const) {
      const style = getComputedStyle(node);
      if (
        !(
          Math.abs(
            Number.parseFloat(style[margin]) -
              em * Number.parseFloat(style.fontSize),
          ) < 0.1
        )
      )
        throw Error("Markdown attachment lost its document list spacing");
    }
    if (dialog.scrollWidth > dialog.clientWidth + 1)
      throw Error("Long file name overflowed the document viewer");
    const typography = (node: Element) => {
      const style = getComputedStyle(node);
      return [
        style.fontFamily,
        style.fontSize,
        style.lineHeight,
        style.color,
      ].join(" ");
    };
    const markdownStyle = typography(next);
    flushSync(() =>
      fireEvent.click(within(dialog).getByRole("button", { name: "Close" })),
    );
    const log = within(host).getByRole("button", {
      name: /Open attachment Build.log/,
    });
    flushSync(() => fireEvent.click(log));
    const reader = await within(document.body).findByRole("dialog", {
      name: "Build.log",
    });
    const text = await within(reader).findByText(plainText, {
      normalizer: (value) => value,
    });
    const paper = text.closest(".media-paper");
    if (
      !paper ||
      paper.scrollWidth > paper.clientWidth + 1 ||
      typography(text) !== markdownStyle ||
      getComputedStyle(text).whiteSpace !== "pre-wrap" ||
      getComputedStyle(text).tabSize !== "4" ||
      !["anywhere", "break-word"].includes(
        getComputedStyle(text).overflowWrap,
      ) ||
      text.childElementCount ||
      reader.querySelector(".media-modes")
    )
      throw Error(
        "Plain text must wrap literally using Markdown body typography",
      );
    const body = within(reader).getByRole("region", { name: "File contents" });
    const title = within(reader).getByRole("heading", { name: "Build.log" });
    const line = document.createRange();
    // Measure inside the word. WebKit 26 includes the preceding newline
    // in the bounding box of its first letter.
    const offset = plainText.indexOf("Reading position") + 1;
    line.setStart(text.firstChild as Text, offset);
    line.setEnd(text.firstChild as Text, offset + 1);
    const lineTop = () =>
      line.getBoundingClientRect().top - body.getBoundingClientRect().top;
    const reflow = async () => {
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    };
    await reflow();
    body.focus({ preventScroll: true });
    body.scrollTop += lineTop() - 3;
    await reflow();
    for (const [width, fontSize] of [
      ["10ch", ""],
      ["10ch", "125%"],
      ["", ""],
    ]) {
      text.style.maxWidth = width;
      text.style.fontSize = fontSize;
      await reflow();
      if (Math.abs(lineTop() - 3) > 3 || document.activeElement !== body)
        throw Error(
          `Reflow to ${width || "full width"} at ${fontSize || "normal size"} moved the focused log line to ${lineTop()}px (scroll ${body.scrollTop}, focus ${document.activeElement === body})`,
        );
    }
    const top = title.getBoundingClientRect().top;
    body.scrollTop = body.scrollHeight;
    if (
      body.scrollTop <= 0 ||
      top < 0 ||
      title.getBoundingClientRect().top !== top ||
      reader.getBoundingClientRect().bottom > window.innerHeight + 1 ||
      text.getBoundingClientRect().bottom >
        body.getBoundingClientRect().bottom + 1
    )
      throw Error("Long logs must scroll to the end under a fixed header");
    for (const follow of [false, true]) {
      body.scrollTop = body.scrollHeight;
      if (!follow) {
        const end = body.scrollTop;
        body.scrollTop -= 1 / window.devicePixelRatio;
        if (body.scrollTop === end) body.scrollTop -= 1;
      }
      await reflow();
      text.style.maxWidth = "10ch";
      await reflow();
      const distance = body.scrollHeight - body.clientHeight - body.scrollTop;
      if (follow ? distance > 1 : distance < 20)
        throw Error(
          `Reflow left ${distance}px below the log (follow ${follow})`,
        );
      text.style.maxWidth = "";
      await reflow();
    }
    flushSync(() =>
      fireEvent.click(within(reader).getByRole("button", { name: "Close" })),
    );
    flushSync(() =>
      fireEvent.click(
        within(host).getByRole("button", {
          name: /Open attachment Update.patch/,
        }),
      ),
    );
    const patch = await within(document.body).findByRole("dialog", {
      name: "Update.patch",
    });
    const removed = await within(patch).findByText("-<old>", {
      selector: ".syntax-value",
    });
    const added = patch.querySelector(".syntax-string");
    const diff = removed.closest(".post-literal");
    if (
      !diff ||
      !added ||
      diff.textContent !== patchText ||
      getComputedStyle(added).color === getComputedStyle(removed).color ||
      !getComputedStyle(diff).fontFamily.includes("monospace") ||
      diff.scrollWidth > diff.clientWidth + 1 ||
      patch.querySelector(".media-modes")
    )
      throw Error(
        "The patch must keep its text, wrap long lines and distinguish changes",
      );
    flushSync(() =>
      fireEvent.click(within(patch).getByRole("button", { name: "Close" })),
    );
    flushSync(() =>
      fireEvent.click(
        within(host).getByRole("button", {
          name: /Open attachment Metrics.csv/,
        }),
      ),
    );
    const csv = await within(document.body).findByRole("dialog", {
      name: "Metrics.csv",
    });
    const table = await within(csv).findByRole("table");
    const sheet = table.closest(".media-paper");
    const corner = table.querySelector("th");
    if (!sheet || !corner?.nextElementSibling)
      throw Error("CSV fixture is missing its sheet or header cells");
    // A one-CSS-pixel stroke snaps to physical pixels at fractional device scales.
    const outer = Number.parseFloat(getComputedStyle(sheet).borderTopWidth);
    const divider = getComputedStyle(
      corner.nextElementSibling,
    ).borderInlineStartWidth;
    const edge = getComputedStyle(corner);
    if (
      !(outer > 0 && outer <= 1) ||
      outer !== Number.parseFloat(divider) ||
      edge.borderTopWidth !== "0px" ||
      edge.borderInlineStartWidth !== "0px"
    )
      throw Error(
        `CSV perimeter: outer ${outer}, divider ${divider}, corner ${edge.borderTopWidth} / ${edge.borderInlineStartWidth}`,
      );
    const width = csv.clientWidth;
    if (table.getBoundingClientRect().width < width - 70)
      throw Error("CSV did not use the available width");
    flushSync(() =>
      fireEvent.click(within(csv).getByRole("button", { name: "Close" })),
    );
  } finally {
    root.unmount();
    host.remove();
  }
}
