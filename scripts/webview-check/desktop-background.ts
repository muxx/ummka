import { getCurrentWindow } from "@tauri-apps/api/window";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { fixtureStep } from "./fixture-step.ts";
import { waitForNativeMinimize } from "./visible-window.ts";

export async function checkDesktopBackground(
  host: HTMLElement,
  draft: HTMLTextAreaElement,
  control: (step: string) => Promise<void>,
) {
  const options = { container: host, timeout: 8000, interval: 25 };
  const room = within(host);
  const native = getCurrentWindow();
  async function minimized<T>(
    message: "root" | "reply",
    run: () => Promise<T>,
  ) {
    const stage = `background-${message}`;
    try {
      await fixtureStep(`${stage}-minimize`, async () => {
        await native.minimize();
        await waitForNativeMinimize(native, true);
      });
      return await fixtureStep(`${stage}-delivery`, run);
    } finally {
      await fixtureStep(`${stage}-restore`, async () => {
        await native.unminimize();
        // AppKit focus is a no-op until the window is ordered on screen.
        await native.show();
        await native.setFocus();
        await waitForNativeMinimize(native, false);
      });
    }
  }
  await room.findByText(
    "There are no messages in this channel yet.",
    {},
    options,
  );
  fireEvent.input(draft, { target: { value: "Keep the channel draft" } });
  const notice = /^Mention received while minimized/;
  const first = await minimized("root", async () => {
    await control("background-root");
    await room.findByText(notice, {}, options);
    await control("background-root-edited");
    const first = await room.findByText(
      /^Mention received while minimized and updated/,
      {},
      options,
    );
    await waitForNativeMinimize(native, true);
    return first;
  });
  if (room.getByText(notice) !== first)
    throw Error("Restoring the empty channel replaced its first signed post");
  const root = first.closest("article");
  if (!root) throw Error("Missing initial signed root");
  const timeline = root.closest<HTMLElement>(".timeline-scroll");
  if (!timeline) throw Error("Missing signed channel timeline");
  fireEvent.click(within(root).getByRole("button", { name: /Open thread/ }));
  const thread = within(
    await room.findByRole("complementary", { name: "Thread" }, options),
  );
  const replyDraft = await thread.findByRole<HTMLTextAreaElement>(
    "textbox",
    { name: "Reply in thread…" },
    options,
  );
  const previous = (
    await thread.findByText(/^Saved reply 18\./, {}, options)
  ).closest("article");
  if (!previous) throw Error("Missing original reading reply");
  const replies = thread.getByRole("region", { name: "Replies" });
  // The newest reply can render from a one-row local window while the
  // signed opening page is still loading. Its older rows change the offset.
  await waitFor(() => {
    const saved = within(replies).getAllByText(/^Saved reply [0-9]+\./);
    if (saved.length !== 18 || !replies.hasAttribute("data-reading-end"))
      throw Error(
        `The initial thread window has ${saved.length} saved replies`,
      );
  }, options);
  for (const pane of [timeline, replies]) {
    pane.scrollTop = pane.scrollHeight;
    fireEvent.scroll(pane);
  }
  flushSync(() =>
    fireEvent.input(replyDraft, { target: { value: "Keep the reply draft" } }),
  );
  const offset = () =>
    previous.getBoundingClientRect().top - replies.getBoundingClientRect().top;
  const frame = replies.closest<HTMLElement>(".timeline-frame");
  if (!frame) throw Error("Missing thread timeline frame");
  const before = await fixtureStep("background-reading-position", async () => {
    await waitFor(() => {
      // The reply pane tracks its resized frame after the composer edit.
      if (!frame.clientHeight || replies.clientHeight !== frame.clientHeight)
        throw Error("The reply pane did not fit its frame after editing");
    }, options);
    replies.scrollTop = replies.scrollHeight;
    fireEvent.scroll(replies);
    const top = offset();
    if (
      top >= replies.clientHeight ||
      previous.getBoundingClientRect().bottom <=
        replies.getBoundingClientRect().top
    )
      throw Error("The original reply is outside the viewport");
    return top;
  });
  await control("background-baseline");
  const onlineDescriptor = Object.getOwnPropertyDescriptor(navigator, "onLine");
  function online(value: boolean) {
    Object.defineProperty(navigator, "onLine", { configurable: true, value });
    window.dispatchEvent(new Event(value ? "online" : "offline"));
  }
  function checkDrafts() {
    if (
      draft.value !== "Keep the channel draft" ||
      replyDraft.value !== "Keep the reply draft"
    )
      throw Error("Background events replaced a working draft");
  }
  const { newReply, divider } = await minimized("reply", async () => {
    await control("background-reply");
    const newReply = await thread.findByText(
      /^Reply received while minimized/,
      {},
      options,
    );
    const divider = thread.getByRole("separator", { name: "Unread replies" });
    if (
      divider.closest("[data-live-unread]")?.nextElementSibling !==
      newReply.closest("article")
    )
      throw Error("The hidden reply did not keep its unread boundary");
    await waitForNativeMinimize(native, true);
    if (!replies.contains(previous) || Math.abs(offset() - before) > 1)
      throw Error("The reading line moved while minimized");
    checkDrafts();
    await control("background-hidden-applied");
    try {
      online(false);
      await control("background-checkpoint");
      online(true);
      await within(timeline).findByText(
        /^Offline edit received after restoring network/,
        {},
        options,
      );
      await waitForNativeMinimize(native, true);
    } finally {
      if (onlineDescriptor)
        Object.defineProperty(navigator, "onLine", onlineDescriptor);
      else Reflect.deleteProperty(navigator, "onLine");
    }
    return { newReply, divider };
  });
  await waitFor(() => {
    const gap = replies.scrollHeight - replies.clientHeight - replies.scrollTop;
    if (Math.abs(gap) > 1)
      throw Error(`The restored thread is ${gap}px above the newest reply`);
  }, options);
  checkDrafts();
  if (
    thread.getByRole("separator", { name: "Unread replies" }) !== divider ||
    thread.getAllByText(/^Reply received while minimized/).length !== 1 ||
    !replies.contains(newReply)
  )
    throw Error(
      "Restoring the same thread lost or duplicated its signed unread reply",
    );
}
