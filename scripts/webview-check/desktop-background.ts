import { getCurrentWindow } from "@tauri-apps/api/window";
import { fireEvent, waitFor, within } from "@testing-library/dom";

export async function checkDesktopBackground(
  host: HTMLElement,
  draft: HTMLTextAreaElement,
  control: (step: string) => Promise<void>,
) {
  const options = { container: host, timeout: 8000, interval: 25 };
  const room = within(host);
  const root = (
    await room.findByText(
      /Original root seen in the signed window/,
      {},
      options,
    )
  ).closest("article");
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
  for (const pane of [timeline, replies]) {
    pane.scrollTop = pane.scrollHeight;
    fireEvent.scroll(pane);
  }
  fireEvent.input(draft, { target: { value: "Keep the channel draft" } });
  fireEvent.input(replyDraft, { target: { value: "Keep the reply draft" } });
  const offset = () =>
    previous.getBoundingClientRect().top - replies.getBoundingClientRect().top;
  const before = offset();
  if (
    before >= replies.clientHeight ||
    previous.getBoundingClientRect().bottom <=
      replies.getBoundingClientRect().top
  )
    throw Error("The original reply is outside the viewport");
  await control("background-baseline");
  const native = getCurrentWindow();
  const onlineDescriptor = Object.getOwnPropertyDescriptor(navigator, "onLine");
  function online(value: boolean) {
    Object.defineProperty(navigator, "onLine", { configurable: true, value });
    window.dispatchEvent(new Event(value ? "online" : "offline"));
  }
  async function checkVisibility(hidden: boolean) {
    await waitFor(async () => {
      if (
        (await native.isMinimized()) !== hidden ||
        (document.visibilityState === "hidden") !== hidden ||
        (hidden && document.hasFocus())
      )
        throw Error(
          `The native workspace did not become ${hidden ? "minimized" : "visible"}`,
        );
    }, options);
  }
  function checkReading() {
    if (!replies.contains(previous) || Math.abs(offset() - before) > 1)
      throw Error(`The visible reply moved ${offset() - before}px`);
    if (
      draft.value !== "Keep the channel draft" ||
      replyDraft.value !== "Keep the reply draft"
    )
      throw Error("Background events replaced a working draft");
  }
  let newReply: HTMLElement;
  let divider: HTMLElement;
  await native.minimize();
  try {
    await checkVisibility(true);
    await control("background-root");
    await within(timeline).findByText(
      /^Mention received while minimized/,
      {},
      options,
    );
    await control("background-reply");
    newReply = await thread.findByText(
      /^Reply received while minimized/,
      {},
      options,
    );
    divider = thread.getByRole("separator", { name: "Unread replies" });
    if (
      divider.closest("[data-live-unread]")?.nextElementSibling !==
      newReply.closest("article")
    )
      throw Error("The hidden reply did not keep its unread boundary");
    await checkVisibility(true);
    checkReading();
    await control("background-hidden-applied");
    online(false);
    await control("background-checkpoint");
    online(true);
    await within(timeline).findByText(
      /^Offline edit received after restoring network/,
      {},
      options,
    );
    await checkVisibility(true);
  } finally {
    if (onlineDescriptor)
      Object.defineProperty(navigator, "onLine", onlineDescriptor);
    else Reflect.deleteProperty(navigator, "onLine");
    await native.unminimize();
    await native.setFocus();
  }
  await checkVisibility(false);
  checkReading();
  if (
    thread.getByRole("separator", { name: "Unread replies" }) !== divider ||
    thread.getAllByText(/^Reply received while minimized/).length !== 1 ||
    !replies.contains(newReply)
  )
    throw Error(
      "Restoring the same thread lost or duplicated its signed unread reply",
    );
}
