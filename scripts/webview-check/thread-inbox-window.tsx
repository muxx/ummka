import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { App } from "../../src/App.tsx";
import { isAndroid } from "../../src/build-platform.ts";
import {
  connectInstallation,
  forgetInstallation,
  readInstallationSelection,
  selectInstallation,
} from "../../src/mattermost/installation-registry.ts";
import {
  openAccountRestConnection,
  openNativeRestConnection,
} from "../../src/mattermost/native-rest.ts";
import { openChannelNavigation } from "./account-team-window.tsx";
import { checkArchiveChannelWindow } from "./archive-channel-window.ts";
import { checkCreateChannelWindow } from "./create-channel-window.ts";
import { checkEditChannelWindow } from "./edit-channel-window.ts";
import { fixtureStep } from "./fixture-step.ts";

async function controlStep(
  url: string,
  name:
    | "inbox-hidden"
    | "inbox-back"
    | "inbox-verify"
    | "directory-create-tap"
    | "directory-create-ime-back"
    | "directory-create-list-back"
    | "directory-create-back"
    | "directory-create-release"
    | "directory-create-verify"
    | "channel-edit-menu-back"
    | "channel-edit-ime-back"
    | "channel-edit-form-back"
    | "channel-edit-show-keyboard"
    | "channel-edit-ime-diagnostics"
    | "channel-edit-tap-action"
    | "channel-edit-verify"
    | "channel-archive-back"
    | "channel-archive-release"
    | "channel-archive-verify",
  field?: HTMLElement,
) {
  const control = await openNativeRestConnection(url);
  try {
    const query = new URLSearchParams({ step: name });
    if (field) {
      const { left, top, width, height } = field.getBoundingClientRect();
      const x = Math.round((left + width / 2) * devicePixelRatio);
      const y = Math.round((top + height / 2) * devicePixelRatio);
      query.set("point", `${x},${y}`);
    }
    const result = await control.fetchApi(
      `${control.basePath}/api/v4/system/ping?${query}`,
    );
    if (result.status !== 204)
      throw Error(`The native fixture did not confirm ${name}`);
  } finally {
    await control.close();
  }
}

export async function checkThreadInboxWindow(url: string) {
  const original = await readInstallationSelection();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host),
    ui = within(host);
  const android = isAndroid;
  const present =
    import.meta.env.UMMKA_INBOX_FOCUS === true ? getCurrentWindow() : null;
  let shown = false;
  const click = (el: HTMLElement) => flushSync(() => fireEvent.click(el));

  async function checkInbox() {
    await connectInstallation(url);
    flushSync(() => root.render(<App language="en" />));
    await ui.findByText("Town fixture message", {}, { timeout: 15000 });
    const channelDraft = await ui.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Message #Town Square…",
    });
    flushSync(() =>
      fireEvent.input(channelDraft, {
        target: { value: "Town draft for later" },
      }),
    );
    openChannelNavigation(host, "Channels");
    click(await ui.findByRole("button", { name: /^Threads/ }));
    const followed = await ui.findByRole("tab", { name: "Followed threads" });
    await ui.findByRole("button", { name: /Release checklist/ });
    click(ui.getByRole("tab", { name: /Unread/ }));
    await ui.findByRole("button", { name: /Release checklist/ });
    click(followed);
    const opener = await ui.findByRole("button", { name: /Release checklist/ });
    opener.focus();
    click(opener);
    const pane = await ui.findByRole("complementary", { name: "Thread" }),
      thread = within(pane);
    const marker = await thread.findByRole(
      "separator",
      { name: "Unread replies" },
      { timeout: 10000 },
    );
    await thread.findByText("A new answer from a teammate");
    const field = await thread.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
    });
    flushSync(() =>
      fireEvent.input(field, { target: { value: "Design thread draft" } }),
    );
    if (!android) {
      if (document.hasFocus() || !opener.textContent?.includes("new reply"))
        throw Error("A hidden app window must leave this discussion unread");
      await controlStep(url, "inbox-hidden");
    }
    if (present) {
      await present.show();
      shown = true;
      await present.setFocus();
      await getCurrentWebview().setFocus();
    }
    if (android || present) {
      await waitFor(
        () => {
          if (document.visibilityState !== "visible" || !document.hasFocus())
            throw Error("The presented inbox window has no input focus");
          if (opener.textContent?.includes("new reply"))
            throw Error("Thread was not confirmed read");
        },
        { timeout: 5000 },
      );
    }
    if (
      !marker.isConnected ||
      !marker
        .closest(".thread-reply")
        ?.textContent?.includes("A new answer from a teammate")
    )
      throw Error("Read confirmation moved the original marker");
    const compact =
      (host.querySelector(".channels-frame")?.clientWidth ?? 0) <= 740;
    if (
      (opener.getClientRects().length === 0) !== compact ||
      (!compact && document.activeElement !== opener)
    )
      throw Error("Thread list focus or compact layout changed during opening");
    const toggle = await thread.findByRole("button", {
      name: "Follow thread",
      pressed: true,
    });
    toggle.focus();
    click(toggle);
    await thread.findByRole("button", {
      name: "Follow thread",
      pressed: false,
    });
    await waitFor(() => {
      if (
        opener.isConnected ||
        field.value !== "Design thread draft" ||
        document.activeElement !== toggle
      )
        throw Error(
          "Unfollowing did not remove the row or moved the draft or focus",
        );
      if (
        host.querySelector('[role="tab"][id$="-unread"]')?.textContent !==
        "Unread"
      )
        throw Error("Unfollowing did not refresh the unread count");
    });
    click(toggle);
    await thread.findByRole("button", { name: "Follow thread", pressed: true });
    const restoredRow = await waitFor(() => {
      const row = host.querySelector<HTMLButtonElement>(
        `[data-inbox-id="${"s".repeat(26)}"]`,
      );
      if (!row?.textContent?.includes("Release checklist"))
        throw Error("Re-following did not restore the signed server row");
      return row;
    });
    if (
      field.value !== "Design thread draft" ||
      !marker.isConnected ||
      document.activeElement !== toggle
    )
      throw Error("Re-following moved the draft, unread marker or focus");
    if (android) await controlStep(url, "inbox-back");
    else click(thread.getByRole("button", { name: "Close thread" }));
    await waitFor(() => {
      if (
        pane.isConnected ||
        document.activeElement !== restoredRow ||
        !restoredRow.getClientRects().length
      )
        throw Error("Back did not restore the followed thread row");
    });
    openChannelNavigation(host, "Channels");
    click(ui.getByRole("button", { name: "Town Square" }));
    const restored = await ui.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Message #Town Square…",
    });
    if (restored !== channelDraft || restored.value !== "Town draft for later")
      throw Error("Opening another channel’s thread lost the original draft");
    const account = await openAccountRestConnection(url, "f".repeat(26));
    try {
      await waitFor(async () => {
        const draft = await account.readDraft({
          channelId: "d".repeat(26),
          rootId: "s".repeat(26),
        });
        if (draft.message !== "Design thread draft")
          throw Error("The reply draft did not survive closing the thread");
      });
    } finally {
      await account.close();
    }
    await controlStep(url, "inbox-verify");
  }

  async function tapChannelControl(
    action: HTMLElement,
    step:
      | "directory-create-tap"
      | "channel-edit-tap-action" = "channel-edit-tap-action",
  ) {
    const { left, top, width, height } = action.getBoundingClientRect();
    if (
      !action.contains(
        document.elementFromPoint(left + width / 2, top + height / 2),
      )
    )
      throw Error(`Android cannot tap ${action.textContent}`);
    let received = false;
    action.addEventListener(
      "click",
      (event) => {
        received = event.isTrusted;
      },
      { once: true },
    );
    await controlStep(url, step, action);
    await waitFor(() => {
      if (!received) throw Error(`Android did not tap ${action.textContent}`);
    });
  }

  async function checkCreation() {
    await checkCreateChannelWindow(
      host,
      android
        ? {
            open: (trigger) =>
              tapChannelControl(trigger, "directory-create-tap"),
            dismissKeyboard: () =>
              controlStep(url, "directory-create-ime-back"),
            back: (layer) =>
              controlStep(
                url,
                layer === "list"
                  ? "directory-create-list-back"
                  : "directory-create-back",
              ),
          }
        : undefined,
      () => controlStep(url, "directory-create-release"),
    );
    await controlStep(url, "directory-create-verify");
  }

  async function checkEditing() {
    let keyboardDownHeight = 0;
    await checkEditChannelWindow(
      host,
      async (step, field) => {
        if (!android) {
          const target = document.activeElement;
          if (!(target instanceof HTMLElement))
            throw Error("No edit focus for Escape");
          flushSync(() => fireEvent.keyDown(target, { key: "Escape" }));
          return;
        }
        if (field) {
          const dialog = field.closest("dialog");
          await controlStep(url, "channel-edit-ime-back");
          if (!dialog?.open || document.activeElement !== field) {
            const focused = document.activeElement;
            throw Error(
              `The keyboard Back changed the edit form (dialog open=${dialog?.open}, field connected=${field.isConnected}, focus=${focused?.getAttribute("aria-label") ?? focused?.tagName})`,
            );
          }
        }
        await controlStep(url, step);
        if (step === "channel-edit-menu-back")
          keyboardDownHeight = window.visualViewport?.height ?? 0;
      },
      android
        ? async (name, action) => {
            const viewport = window.visualViewport;
            if (!viewport) throw Error("Missing Android visual viewport");
            let lastGeometry: string | undefined;
            try {
              await controlStep(url, "channel-edit-show-keyboard", name);
              await waitFor(
                () => {
                  const rect = action.getBoundingClientRect();
                  const x = rect.x + rect.width / 2,
                    y = rect.y + rect.height / 2;
                  const geometry = [
                    x,
                    y,
                    viewport.height,
                    viewport.offsetTop,
                  ].join(",");
                  const stable = lastGeometry === geometry;
                  lastGeometry = geometry;
                  if (
                    !stable ||
                    viewport.height >= keyboardDownHeight ||
                    y < viewport.offsetTop ||
                    y >= viewport.offsetTop + viewport.height ||
                    !action.contains(document.elementFromPoint(x, y))
                  )
                    throw Error(
                      `Cannot tap ${action.textContent} at ${x},${y} with keyboard, visual viewport ${viewport.offsetTop}+${viewport.height}, keyboard down ${keyboardDownHeight}`,
                    );
                },
                { timeout: 4000 },
              );
            } catch (error) {
              try {
                await controlStep(url, "channel-edit-ime-diagnostics");
              } catch (diagnosticError) {
                console.error(
                  "Android edit IME diagnostics failed",
                  diagnosticError,
                );
              }
              throw error;
            }
            await tapChannelControl(action);
          }
        : undefined,
      android
        ? async (trigger, composer) => {
            // Open the keyboard in the composer before testing its dismissal via the title.
            if (composer)
              await controlStep(url, "channel-edit-show-keyboard", composer);
            await tapChannelControl(trigger);
          }
        : undefined,
    );
    await controlStep(url, "channel-edit-verify");
  }

  async function checkArchiving() {
    await checkArchiveChannelWindow(
      host,
      async () => {
        if (android) await controlStep(url, "channel-archive-back");
        else {
          const target = document.activeElement;
          if (!(target instanceof HTMLElement))
            throw Error("Archive dialog has no focus");
          flushSync(() => fireEvent.keyDown(target, { key: "Escape" }));
        }
      },
      () => controlStep(url, "channel-archive-release"),
    );
    await controlStep(url, "channel-archive-verify");
  }

  try {
    // The channel checks reuse this signed window, each with its own deadline.
    await fixtureStep("thread-inbox-window", checkInbox);
    await fixtureStep("channel-create-window", checkCreation);
    await fixtureStep("channel-edit-window", checkEditing);
    await fixtureStep("channel-archive-window", checkArchiving);
  } finally {
    if (shown) await present?.hide();
    flushSync(() => root.unmount());
    host.remove();
    if (!original.installations.includes(url)) await forgetInstallation(url);
    if (original.selected && original.selected !== url)
      await selectInstallation(original.selected);
  }
}
