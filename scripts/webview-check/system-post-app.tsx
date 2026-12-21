import { invoke } from "@tauri-apps/api/core";
import { waitFor, within } from "@testing-library/dom";
import { createRoot } from "react-dom/client";
import { App } from "../../src/App.tsx";
import { isAndroid, isMobile } from "../../src/build-platform.ts";
import {
  forgetInstallation,
  selectInstallation,
} from "../../src/mattermost/installation-registry.ts";
import {
  openAccountRestConnection,
  openNativeRestConnection,
} from "../../src/mattermost/native-rest.ts";
import {
  type SystemPostWindowMode,
  systemChannel,
  systemDirect,
  systemGroup,
  systemReply,
  systemRoot,
} from "./link-examples.ts";
import { openThreadFromMessageMenu } from "./published-post-actions.ts";

const originalChannel = { channelId: "d".repeat(26) };
const draft = "Draft in the original installation";
type LinkWindowObservation = {
  number: number;
  active: boolean;
  hidden: boolean;
  minimized: boolean;
  visible: boolean;
  onscreen: boolean;
  key: boolean;
};
const observeWindow = (prepare: boolean) =>
  invoke<LinkWindowObservation>("check_system_post_window", { prepare });

export async function preserveSourceDraft(source: string, seed: boolean) {
  const account = await openAccountRestConnection(
    source,
    "Abc01234567890123456789012",
  );
  try {
    if (seed) {
      const result = await account.saveDraft({
        ...originalChannel,
        expectedRevision: null,
        message: draft,
      });
      if (result.kind !== "saved")
        throw Error("Could not seed the original installation's draft");
    } else if ((await account.readDraft(originalChannel)).message !== draft) {
      throw Error(
        "Opening system permalinks changed the original installation's draft",
      );
    }
  } finally {
    await account.close();
  }
}
export async function checkSystemPostApp(
  server: string,
  source: string,
  restore: string,
  windowMode?: SystemPostWindowMode,
) {
  const host = document.createElement("div");
  host.id = "root";
  document.body.append(host);
  const root = createRoot(host);
  const sequence = windowMode
    ? [systemRoot, systemReply]
    : [
        ...(isAndroid ? [systemRoot] : []),
        systemGroup.id,
        systemDirect.id,
        systemChannel,
        systemRoot,
        systemChannel,
        systemReply,
      ];
  let shown = 0;
  function diagnostic() {
    const expected = sequence[shown];
    const post = host.querySelector<HTMLElement>(
      `[data-post-id="${expected}"]`,
    );
    const active = document.activeElement;
    const feed =
      expected === systemChannel ||
      expected === systemGroup.id ||
      expected === systemDirect.id
        ? host.querySelector<HTMLElement>(
            ".channels-conversation .timeline-scroll",
          )
        : post?.closest<HTMLElement>(".timeline-scroll");
    const notice = host.querySelector(".workspace-feedback[data-actionable] p");
    function bounds(element: Element | null | undefined) {
      if (!element) return "missing";
      const { x, y, width, height } = element.getBoundingClientRect();
      return [x, y, width, height].map(Math.round).join(",");
    }
    return Error(
      `system-post-flow expected=${expected} seen=${shown} focused=${active === post} active=${active?.tagName} workspace=${Boolean(host.querySelector(".workspace-window"))} pane=${host.querySelector<HTMLElement>(".channels-panes")?.dataset.page} notice=${JSON.stringify(notice?.textContent?.trim() || "none")} page=${document.visibilityState} windowFocus=${document.hasFocus()} row=${bounds(post)} feed=${bounds(feed)} channel=${feed?.dataset.channelId ?? "none"}`,
    );
  }
  function focusedTarget(id: string) {
    if (document.visibilityState !== "visible" || !document.hasFocus())
      return false;
    const row = document.activeElement;
    if (
      !(row instanceof HTMLElement) ||
      !host.contains(row) ||
      row.dataset.postId !== id ||
      Boolean(row.closest(".thread-feed")) !== (id === systemReply)
    )
      return false;
    const box = row.getBoundingClientRect(),
      feed = row.closest(".timeline-scroll")?.getBoundingClientRect();
    return (
      !!feed &&
      Math.min(feed.right, box.right, window.innerWidth) >
        Math.max(feed.left, box.left, 0) &&
      Math.min(feed.bottom, box.bottom, window.innerHeight) >
        Math.max(feed.top, box.top, 0)
    );
  }
  function visibleConversation(id: string) {
    if (document.visibilityState !== "visible" || !document.hasFocus())
      return false;
    const feed = host.querySelector<HTMLElement>(
      '.channels-panes[data-page="conversation"] .channels-conversation .timeline-scroll',
    );
    if (
      feed?.dataset.channelId !== id ||
      feed.closest("[inert], [hidden]") ||
      (id === systemDirect.id
        ? !within(feed).queryByText("Personal fixture message") ||
          !host.querySelector(".channels-conversation textarea:not(:disabled)")
        : feed.querySelector("[data-post-id]") ||
          !within(feed).queryByText(
            "There are no messages in this channel yet.",
          ))
    )
      return false;
    const box = feed.getBoundingClientRect();
    return (
      Math.min(box.right, window.innerWidth) > Math.max(box.left, 0) &&
      Math.min(box.bottom, window.innerHeight) > Math.max(box.top, 0)
    );
  }
  function inspect() {
    const next = sequence[shown];
    if (
      next &&
      (next === systemChannel ||
      next === systemGroup.id ||
      next === systemDirect.id
        ? visibleConversation(next)
        : focusedTarget(next))
    )
      shown++;
  }
  const content = new MutationObserver(inspect);
  content.observe(host, { subtree: true, childList: true, attributes: true });
  host.addEventListener("focusin", inspect);
  host.addEventListener("scroll", inspect, true);
  try {
    root.render(<App language="en" />);
    let initialWindow: LinkWindowObservation | undefined;
    if (windowMode) {
      await preserveSourceDraft(source, false);
      await waitFor(
        async () => {
          if (
            (await invoke("pending_channels_link")) ||
            !focusedTarget(systemRoot)
          )
            throw diagnostic();
        },
        { timeout: 40_000, interval: 25, onTimeout: diagnostic },
      );
      inspect();
      initialWindow = await observeWindow(true);
    }
    await waitFor(
      () => {
        inspect();
        if (shown !== sequence.length)
          throw Error(
            "The visible system-link destinations did not arrive in order",
          );
      },
      { timeout: 40_000, interval: 25, onTimeout: diagnostic },
    );
    if (!windowMode) {
      const account = await openAccountRestConnection(
        server,
        systemDirect.recipient,
      );
      let saved: { direct: number; group: number };
      try {
        saved = await waitFor(
          async () => {
            const { preferences } = await account.readWorkspaceSettings();
            const direct = preferences?.viewTimes[systemDirect.id];
            const group = preferences?.viewTimes[systemGroup.id];
            if (
              !preferences?.directShown[systemDirect.recipient] ||
              !preferences.groupShown[systemGroup.id] ||
              !direct ||
              !group
            )
              throw Error(
                "The signed conversation visibility has not reached the sidebar",
              );
            return { direct, group };
          },
          { timeout: 10_000 },
        );
      } finally {
        await account.close();
      }
      const visibilityControl = await openNativeRestConnection(server);
      try {
        const report = (direct: number) =>
          visibilityControl.fetchApi(
            `${visibilityControl.basePath}/api/v4/system/ping?${new URLSearchParams(
              {
                step: "system-personal-visibility-committed",
                direct: String(direct),
                group: String(saved.group),
              },
            )}`,
          );
        if ((await report(saved.direct + 1)).status !== 409)
          throw Error("An incorrect opening time satisfied the native fixture");
        if ((await report(saved.direct)).status !== 204)
          throw Error("Stored opening times did not match the signed writes");
      } finally {
        await visibilityControl.close();
      }
      const page = within(host);
      const getDialog = async (name: string) => {
        try {
          return within(
            await page.findByRole("dialog", { name }, { timeout: 10_000 }),
          );
        } catch (error) {
          const pending = await invoke<{ id: string } | null>(
            "pending_channels_link",
          );
          throw Error(
            `Waiting for ${name}, native link ${pending?.id ?? "none"}, ${diagnostic().message}`,
            { cause: error },
          );
        }
      };
      const classic = await getDialog("Join the private channel?");
      const action = classic.getByRole("button", { name: "Join and open" });
      await classic.findByText(/private channel “By invitation”/);
      const firstFocus = isMobile
        ? classic.getByRole("region", { name: "Join the private channel?" })
        : action;
      await waitFor(() => {
        if (document.activeElement !== firstFocus)
          throw Error("Consent did not put focus on its initial control");
      });
      if (
        action.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            repeat: true,
            cancelable: true,
            bubbles: true,
          }),
        )
      )
        throw Error("Consent did not suppress held Enter");
      const classicHead = await invoke<{ id: string } | null>(
        "pending_channels_link",
      );
      if (classicHead?.id !== String(sequence.length + 1))
        throw Error("Classic private link was acknowledged before consent");
      if (isAndroid) {
        const control = await openNativeRestConnection(server);
        try {
          const reply = await control.fetchApi(
            `${control.basePath}/api/v4/system/ping?step=system-classic-back`,
          );
          if (reply.status !== 204)
            throw Error("Physical consent Back did not reach the driver");
        } finally {
          await control.close();
        }
      } else classic.getByRole("button", { name: "Close" }).click();
      const requestNode = await page.findByRole("dialog", {
        name: "By request",
      });
      const request = within(requestNode);
      async function checkHeldRequest(method: "POST" | "DELETE") {
        const cancellation = new Promise<void>((resolve) => {
          requestNode.addEventListener("cancel", () => resolve(), {
            once: true,
          });
        });
        const control = await openNativeRestConnection(server);
        async function step(action: "back" | "resume") {
          const response = await control.fetchApi(
            `${control.basePath}/api/v4/system/ping?step=system-request-${method}-${action}`,
          );
          if (response.status !== 204)
            throw Error("Missing signed request test checkpoint");
        }
        try {
          await step("back");
          if (!isAndroid)
            window.dispatchEvent(
              new KeyboardEvent("keydown", { key: "Escape", cancelable: true }),
            );
          await cancellation;
          if (!requestNode.isConnected || !requestNode.hasAttribute("open"))
            throw Error(`Dismissed an unresolved ${method} request`);
          const head = await invoke<{ id: string } | null>(
            "pending_channels_link",
          );
          if (head?.id !== requestHead?.id)
            throw Error("Acknowledged a request while it was still writing");
          await step("resume");
        } finally {
          await control.close();
        }
      }
      const requestHead = await invoke<{ id: string } | null>(
        "pending_channels_link",
      );
      if (requestHead?.id !== String(sequence.length + 2))
        throw Error("Private request was acknowledged before dismissal");
      const field = await request.findByRole<HTMLTextAreaElement>("textbox", {
        name: "Message (optional)",
      });
      const setter = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set;
      setter?.call(field, "Need access 🚀");
      field.dispatchEvent(new Event("input", { bubbles: true }));
      await request.findByText("13 / 500 characters");
      request.getByRole("button", { name: "Request access" }).click();
      await request.findByText("Sending request…");
      await checkHeldRequest("POST");
      await request.findByText(/Request submitted on/);
      request.getByText("Need access 🚀");
      request.getByRole("button", { name: "Withdraw request" }).click();
      await request.findByText("Withdrawing request…");
      await checkHeldRequest("DELETE");
      await request.findByText("You withdrew the request.");
      const footer = request
        .getByRole("button", { name: "Request again" })
        .closest("footer");
      if (!footer) throw Error("Request status has no action footer");
      within(footer).getByRole("button", { name: "Close" }).click();
    }
    if (isAndroid) {
      const dialog = within(
        await within(host).findByRole(
          "dialog",
          { name: "Open message" },
          { timeout: 10_000 },
        ),
      );
      await dialog.findByRole("button", {
        name: "Close",
        description: /access|unavailable/,
      });
      const head = await invoke<{ id: string } | null>("pending_channels_link");
      if (head?.id !== String(sequence.length + 3))
        throw Error("Denied system link was acknowledged before dismissal");
      const control = await openNativeRestConnection(server);
      try {
        const response = await control.fetchApi(
          `${control.basePath}/api/v4/system/ping?step=system-dialog-back`,
        );
        if (response.status !== 204)
          throw Error("System dialog Back did not reach the driver");
      } finally {
        await control.close();
      }
    }
    await waitFor(async () => {
      if (await invoke("pending_channels_link"))
        throw Error("The reply is still pending in the native queue");
    });
    if (!windowMode) {
      try {
        await checkPublishedLinks(host, server);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw Error(`system-post-flow published links: ${detail}`, {
          cause: error,
        });
      }
    }
    await preserveSourceDraft(source, false);
    if (initialWindow) {
      const finalWindow = await observeWindow(false);
      if (
        !focusedTarget(systemReply) ||
        finalWindow.number !== initialWindow.number ||
        !finalWindow.active ||
        finalWindow.hidden ||
        finalWindow.minimized ||
        !finalWindow.visible ||
        !finalWindow.onscreen ||
        !finalWindow.key
      )
        throw Error(
          `reply or window changed after arrival, AppKit=${JSON.stringify(finalWindow)}`,
        );
    }
    await selectInstallation(restore);
    await forgetInstallation(server);
    location.replace("/ipc-result.html?system-posts-shown");
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (!windowMode)
      throw Error(
        detail.startsWith("system-post-flow ")
          ? detail
          : `system-post-flow ${detail}`,
        { cause: error },
      );
    const native = await observeWindow(false).catch((reason: unknown) =>
      String(reason),
    );
    throw Error(
      `system-post-flow ${windowMode} ${detail} AppKit=${JSON.stringify(native)}`,
      {
        cause: error,
      },
    );
  } finally {
    content.disconnect();
    root.unmount();
    host.removeEventListener("focusin", inspect);
    host.removeEventListener("scroll", inspect, true);
    host.remove();
  }
}

async function checkPublishedLinks(host: HTMLElement, server: string) {
  const page = within(host);
  const reply = host.querySelector<HTMLElement>(
    `[data-post-id="${systemReply}"]`,
  );
  const thread = reply?.closest(".thread-feed");
  if (!reply || !thread) throw Error("Missing the published source reply");
  const insideReply = within(reply);
  const threadOffset = thread.scrollTop;
  const opener = isAndroid
    ? insideReply.getByRole("button", { name: /^Open table:/ })
    : undefined;
  if (opener) {
    if (insideReply.queryByRole("link", { name: "Open published root" }))
      throw Error("The clipped table preview exposed a link");
    opener.click();
  } else {
    (
      await insideReply.findByRole("button", { name: "Show full message" })
    ).click();
    await insideReply.findByRole("button", { name: "Collapse message" });
  }
  let table = opener
    ? await page.findByRole("dialog", { name: "Table" })
    : reply;
  const body = within(table);
  async function nativeBack(screen: string) {
    const control = await openNativeRestConnection(server);
    try {
      const result = await control.fetchApi(
        `${control.basePath}/api/v4/system/ping?step=published-link-${screen}-back`,
      );
      if (result.status !== 204)
        throw Error(`Published link Back did not close the ${screen}`);
    } finally {
      await control.close();
    }
  }
  const refusal = body.getByRole("link", { name: "Unsupported conversation" });
  const scroll = isAndroid
    ? body.getByRole("region", { name: "Table" })
    : thread;
  function checkRestored(link: HTMLElement, offset: number) {
    if (
      !table.isConnected ||
      scroll.scrollTop !== offset ||
      document.activeElement !== link
    ) {
      const viewport = scroll.getBoundingClientRect();
      const bounds = link.getBoundingClientRect();
      const active = document.activeElement;
      throw Error(
        `${link.textContent} was not restored: source=${table.isConnected} scroll=${scroll.scrollTop}/${offset} focus=${active === link} active=${active?.tagName}.${active?.className} linkY=${bounds.top}:${bounds.bottom} feedY=${viewport.top}:${viewport.bottom} inert=${Boolean(link.closest("[inert]"))}`,
      );
    }
  }
  refusal.scrollIntoView({ block: "center" });
  refusal.focus({ preventScroll: true });
  if (scroll.scrollTop <= 0)
    throw Error("The refusal link was not below the fold");
  const offset = scroll.scrollTop;
  const workspaceBottoms = () =>
    Array.from(
      host.querySelectorAll(
        ".channels-frame, .channels-sidebar, .channels-conversation .draft-box, .thread-feed",
      ),
      (element) => element.getBoundingClientRect().bottom,
    );
  const before = workspaceBottoms();
  refusal.click();
  const reason = await page.findByText(
    "This type of link is not supported yet.",
  );
  if (opener) {
    const dialog = page.getByRole("dialog", { name: "Message link" });
    const description = dialog.getAttribute("aria-describedby");
    const alert = within(dialog).getByRole("alert");
    if (!description || alert.id !== description)
      throw Error("The link error dialog did not describe the failure");
    await nativeBack("notice");
  } else {
    if (workspaceBottoms().join() !== before.join())
      throw Error("The link error shifted the workspace");
    const dismiss = page.getByRole("button", { name: "Don’t open this link" });
    const notice = reason.closest(".workspace-feedback");
    const compact =
      matchMedia("(pointer: fine)").matches &&
      matchMedia("(hover: hover)").matches &&
      !matchMedia("(any-pointer: coarse)").matches;
    const actionHeight = dismiss.getBoundingClientRect().height;
    if (!notice || actionHeight !== (compact ? 32 : 44))
      throw Error("The link error did not use the expected action height");
    if (
      compact &&
      notice.getBoundingClientRect().height >
        Math.max(reason.getBoundingClientRect().height, actionHeight)
    )
      throw Error("The workspace link error is taller than its contents");
    dismiss.click();
  }
  await waitFor(() => checkRestored(refusal, offset), {
    onTimeout: (error) => error,
  });

  const denied = body.getByRole("link", { name: "Denied published message" });
  denied.scrollIntoView({ block: "center" });
  denied.focus({ preventScroll: true });
  const deniedOffset = scroll.scrollTop;
  denied.click();
  const acknowledge = await page.findByRole("button", { name: "OK" });
  if (opener) await nativeBack("denied");
  else acknowledge.click();
  await waitFor(() => checkRestored(denied, deniedOffset), {
    onTimeout: (error) => error,
  });
  if (opener) {
    await nativeBack("table");
    await waitFor(() => {
      if (
        table.isConnected ||
        !thread.isConnected ||
        thread.scrollTop !== threadOffset ||
        document.activeElement !== opener
      )
        throw Error("Back after a link refusal lost the original thread");
    });
    opener.click();
    table = await page.findByRole("dialog", { name: "Table" });
  }
  const rootLink = within(table).getByRole("link", {
    name: "Open published root",
  });
  rootLink.scrollIntoView({ block: "center" });
  rootLink.click();
  const channelRoot = () =>
    host.querySelector<HTMLElement>(
      `.channels-conversation [data-post-id="${systemRoot}"]`,
    );
  function shown(row: Element | null) {
    if (!row || document.activeElement !== row || !document.hasFocus())
      return false;
    const viewport = row.closest(".timeline-scroll")?.getBoundingClientRect();
    const box = row.getBoundingClientRect();
    return (
      document.visibilityState === "visible" &&
      viewport?.width &&
      viewport.height &&
      box.width &&
      box.height &&
      viewport.right > box.left &&
      box.right > viewport.left &&
      viewport.bottom > box.top &&
      box.bottom > viewport.top
    );
  }
  await waitFor(
    () => {
      if (!shown(channelRoot()))
        throw Error(
          "The published table link did not focus its signed destination",
        );
      if (opener && table.isConnected)
        throw Error(
          "The table remained open after the linked destination was shown",
        );
    },
    {
      timeout: 10_000,
      onTimeout: (error) => {
        const active = document.activeElement;
        return Error(
          `${error.message} pane=${host.querySelector<HTMLElement>(".channels-panes")?.dataset.page} active=${active?.tagName}.${active?.className} row=${Boolean(channelRoot())} tabIndex=${channelRoot()?.tabIndex} table=${opener ? table.isConnected : "inline"} source=${rootLink.isConnected} status=${host.querySelector(".workspace-feedback[data-actionable] p")?.textContent}`,
        );
      },
    },
  );
  const destination = channelRoot();
  if (!destination)
    throw Error("The linked root was removed before activation");
  const feedLink = within(destination).getByRole("link", {
    name: "Open published reply",
  });
  feedLink.click();
  await waitFor(
    () => {
      const returned = host.querySelector(`[data-post-id="${systemReply}"]`);
      if (!shown(returned) || !returned?.closest(".thread-feed"))
        throw Error("The published feed link did not reopen the signed reply");
    },
    { timeout: 10_000 },
  );
  if (isAndroid) {
    const destinationReply = host.querySelector<HTMLElement>(
      `.thread-feed [data-post-id="${systemReply}"]`,
    );
    if (!destinationReply) throw Error("The native Back test lost its reply");
    await page.findByRole("button", { name: /^Back to link/ });
    within(destinationReply)
      .getByRole("button", { name: /^Open table:/ })
      .click();
    const readingTable = await page.findByRole("dialog", { name: "Table" });
    const unsupported = within(readingTable).getByRole("link", {
      name: "Unsupported conversation",
    });
    unsupported.scrollIntoView({ block: "center" });
    unsupported.click();
    const notice = await page.findByRole("dialog", { name: "Message link" });
    await nativeBack("reading-notice");
    await waitFor(() => {
      if (notice.isConnected || document.activeElement !== unsupported)
        throw Error("Android Back skipped a refusal nested inside the table");
    });
    await nativeBack("reading-table");
    await waitFor(() => {
      if (readingTable.isConnected || !destinationReply.isConnected)
        throw Error("Android Back skipped the table in the destination thread");
      page.getByRole("button", { name: /^Back to link/ });
    });
    await nativeBack("reading-return");
    const returned = await waitFor(() => {
      const currentRoot = channelRoot();
      if (!currentRoot || host.querySelector(".thread-feed"))
        throw Error("Android Back did not return from the thread to the feed");
      const link = within(currentRoot).getByRole("link", {
        name: "Open published reply",
      });
      if (document.activeElement !== link)
        throw Error("Android Back did not focus the original published link");
      return currentRoot;
    });
    openThreadFromMessageMenu(
      within(returned).getByRole("button", { name: /^Message actions/ }),
    );
    await waitFor(() => {
      if (!host.querySelector(".thread-feed"))
        throw Error("The plain thread did not open");
    });
    await nativeBack("reading-close-thread");
    await waitFor(() => {
      if (host.querySelector(".thread-feed") || !channelRoot())
        throw Error(
          "Android Back did not close the thread after the last step",
        );
    });
  } else {
    const back = await waitFor(() => {
      // The focused reply can precede the acknowledgement that records its source.
      const button = page.getByRole<HTMLButtonElement>("button", {
        name: /^Back to link/,
      });
      const box = button.getBoundingClientRect();
      const hit = document.elementFromPoint(
        box.left + box.width / 2,
        box.top + box.height / 2,
      );
      if (
        !document.hasFocus() ||
        document.visibilityState !== "visible" ||
        !box.width ||
        !box.height ||
        !button.contains(hit) ||
        button.disabled ||
        button.getAttribute("aria-disabled") === "true"
      )
        throw Error("Back to link was not available in the foreground window");
      return button;
    });
    back.click();
    await waitFor(() => {
      const currentRoot = channelRoot();
      if (!currentRoot || host.querySelector(".thread-feed"))
        throw Error("Back to link did not return from the thread to the feed");
      const link = within(currentRoot).getByRole("link", {
        name: "Open published reply",
      });
      if (!shown(link))
        throw Error("Back to link did not focus the visible source link");
    });
  }
  page.getByRole("button", { name: "Channel info" }).click();
  (await page.findByRole("button", { name: "Channel bookmarks" })).click();
  (await page.findByRole("button", { name: "Opening discussion" })).click();
  const bookmarkMenu = within(
    await within(document.body).findByRole("dialog", {
      name: "Opening discussion",
    }),
  );
  bookmarkMenu.getByRole("button", { name: "Open link" }).click();
  await waitFor(
    () => {
      const row = host.querySelector(
        `.thread-feed [data-post-id="${systemReply}"]`,
      );
      if (!shown(row))
        throw Error("Channel bookmark did not focus its signed thread reply");
    },
    { timeout: 10_000 },
  );
  const bookmarkReply = host.querySelector<HTMLElement>(
    `.thread-feed [data-post-id="${systemReply}"]`,
  );
  if (!bookmarkReply) throw Error("The focused reply is missing");
  const inlineRefusal = within(bookmarkReply).getByRole("link", {
    name: "Unsupported inline link",
  });
  inlineRefusal.scrollIntoView({ block: "center" });
  inlineRefusal.focus({ preventScroll: true });
  const workspaceBeforeInlineNotice = workspaceBottoms();
  inlineRefusal.click();
  const inlineDismiss = await page.findByRole("button", {
    name: "Don’t open this link",
  });
  const editor = page.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
  });
  const composer = editor.closest<HTMLElement>(".draft-wrap");
  const inlineNotice = inlineDismiss.closest(".workspace-feedback");
  if (!composer || !inlineNotice) throw Error("Missing inline notice layout");
  const formatting = within(composer).getByRole("button", {
    name: "Formatting",
  });
  function reachable(element: Element) {
    const { left, top, width, height } = element.getBoundingClientRect();
    return element.contains(
      document.elementFromPoint(left + width / 2, top + height / 2),
    );
  }
  await waitFor(() => {
    const noticeBottom = inlineNotice.getBoundingClientRect().bottom;
    const composerTop = composer.getBoundingClientRect().top;
    const before = workspaceBeforeInlineNotice;
    const after = workspaceBottoms();
    // At fractional Android scale factors, equivalent layouts can round differently.
    const sameWorkspace =
      before.length === after.length &&
      before.every((bottom, index) => Math.abs(bottom - after[index]) < 0.5);
    const editorReachable = reachable(editor);
    const formattingReachable = reachable(formatting);
    const dismissReachable = reachable(inlineDismiss);
    const coarse = matchMedia("(any-pointer: coarse)").matches;
    const dismissHeight = inlineDismiss.getBoundingClientRect().height;
    if (
      noticeBottom > composerTop ||
      !sameWorkspace ||
      !editorReachable ||
      !formattingReachable ||
      !dismissReachable ||
      (coarse && dismissHeight < 44)
    )
      throw Error(
        `Inline link error: notice bottom ${noticeBottom}, composer top ${composerTop}, workspace ${before} → ${after}, reachable editor=${editorReachable} formatting=${formattingReachable} dismiss=${dismissReachable}, dismiss height=${dismissHeight} coarse=${coarse}`,
      );
  });
  const setValue = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value",
  )?.set;
  function type(value: string) {
    setValue?.call(editor, value);
    editor.setSelectionRange(value.length, value.length);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  }
  editor.focus({ preventScroll: true });
  type("@fixture");
  const option = await page.findByRole("option", { name: /fixture-peer/i });
  await waitFor(() => {
    if (!reachable(option) || !reachable(inlineDismiss))
      throw Error(
        "The link error blocked a mention suggestion or its own action",
      );
  });
  option.click();
  await waitFor(() => {
    if (editor.value !== "@fixture-peer ")
      throw Error("The mention suggestion was not inserted into the reply");
  });
  type("");
  inlineDismiss.click();
  await waitFor(() => {
    if (document.activeElement !== inlineRefusal)
      throw Error("Dismissing the inline link error lost its source");
  });
  const linkedChannel = within(bookmarkReply).getByRole("link", {
    name: "~Design",
  });
  linkedChannel.scrollIntoView({ block: "center" });
  linkedChannel.click();
  await waitFor(() => {
    const feed = host.querySelector<HTMLElement>(
      '.channels-panes[data-page="conversation"] .channels-conversation .timeline-scroll',
    );
    if (
      feed?.dataset.channelId !== systemChannel ||
      !within(feed).queryByText("There are no messages in this channel yet.") ||
      host.querySelector(".thread-feed, .workspace-feedback[data-actionable]")
    )
      throw Error("The published channel mention did not open its channel");
  });
  if (await invoke("pending_channels_link"))
    throw Error("A published link entered the operating-system queue");
}
