import { fireEvent, within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ChannelTimeline } from "../../src/channels/ChannelTimeline.tsx";
import {
  AttachmentWindow,
  useAttachmentWindow,
} from "../../src/channels/PublishedAttachments.tsx";

const channelId = "c".repeat(26),
  fileId = "f".repeat(26);
const name = "longfilename".repeat(32) + ".md";
const context = "UnbrokenChannelName".repeat(32);
const connection = {
  canDecodeImages: true,
  canReadPdf: true,
  async readMessageDocument(_post: string | null, file: string) {
    return file === fileId
      ? "---\nstate: ready\n---\n# Sample document"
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
                fileIds: [fileId, "i".repeat(26), "t".repeat(26)],
                files: [
                  { id: fileId, name, size: 0 },
                  {
                    id: "i".repeat(26),
                    name: "Screenshot.png",
                    hasPreviewImage: true,
                  },
                  { id: "t".repeat(26), name: "Metrics.csv" },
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
export async function checkAttachmentWidth() {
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
    if (dialog.scrollWidth > dialog.clientWidth + 1)
      throw Error("Long file name overflowed the document viewer");
    flushSync(() =>
      fireEvent.click(within(dialog).getByRole("button", { name: "Close" })),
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
