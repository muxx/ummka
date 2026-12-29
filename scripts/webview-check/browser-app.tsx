import { fireEvent, waitFor, within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { App } from "../../src/App.tsx";
import { isAndroid, usesMacOSOverlay } from "../../src/build-platform.ts";
import { tooltipText } from "../../src/controls/tooltip-text.test-utils.ts";
import {
  forgetInstallation,
  rememberInstallation,
} from "../../src/mattermost/installation-registry.ts";
import {
  getCurrentAccountId,
  openAccountRestConnection,
  openNativeRestConnection,
} from "../../src/mattermost/native-rest.ts";
import {
  mediaFilesTimeout,
  mediaWorkspaceTimeout,
} from "../native-http/android-media-timing.ts";
import {
  checkFirstTeamChoice,
  openChannelNavigation,
} from "./account-team-window.tsx";
import { checkAvailableDirectoryWindow } from "./available-directory-window.ts";
import { checkChannelFavorite } from "./channel-favorite.ts";
import {
  checkChannelFilePicker,
  checkThreadFilePicker,
} from "./composer-file-picker.ts";
import {
  checkAndroidMentionSelection,
  checkComposerMentionPicker,
} from "./composer-tools.ts";
import { fixtureStep } from "./fixture-step.ts";
import { systemReply, systemRoot } from "./link-examples.ts";
import { checkModalScroll } from "./modal-scroll.ts";
import { checkOwnPresenceMenu } from "./own-presence-menu.ts";
import {
  checkAccountNotifications,
  checkBrowserAccountLanguage,
  checkCustomStatusEditor,
  checkEmoticonDisplay,
  checkOwnProfileEditor,
  checkPostPresenceSetting,
  setAvatarPresence,
} from "./own-profile-editor.ts";
import { checkOwnPublishedReply } from "./own-published-post.ts";
import {
  checkPendingCommandActions,
  checkThreadNoticeGutter,
} from "./pending-command-actions.ts";
import { verifySearchAttachment } from "./published-attachments.ts";
import {
  checkRowPermalink,
  checkRowText,
  openThreadFromMessageMenu,
} from "./published-post-actions.ts";
import { checkSidebarCategory } from "./sidebar-category.ts";
import {
  findThreadDraft,
  inspectChannelTable,
  inspectReplyTable,
  verifyWorkspaceBack,
} from "./workspace-back.tsx";

const refusedDesignDraft = "Earlier Design attempt";

export async function waitForAppForeground() {
  await waitFor(
    () => {
      if (document.visibilityState !== "visible" || !document.hasFocus())
        throw Error(
          "The application WebView did not regain visibility and focus",
        );
    },
    { timeout: 5000 },
  );
}

async function workspaceFixtureStep(
  controlPort: string,
  step:
    | "thread-reply-ime"
    | "search-result-back"
    | "arm-search-step"
    | "search-step-pending-back"
    | "allow-design-posts"
    | "reconnect-design-roles"
    | "table-back"
    | "attachment-search-input"
    | "attachment-search-submit"
    | "attachment-search-results"
    | "paste-published-message"
    | "copy-true"
    | "copy-false"
    | "copy-unset",
  target?: HTMLElement,
) {
  const query = new URLSearchParams({ step });
  if (target) {
    const rect = target.getBoundingClientRect();
    const x = Math.round((rect.left + rect.width / 2) * devicePixelRatio);
    const y = Math.round((rect.top + rect.height / 2) * devicePixelRatio);
    query.set("case", `${x},${y}`);
  }
  const control = await openNativeRestConnection(
    `https://127.0.0.1:${controlPort}`,
  );
  try {
    const response = await control.fetchApi(
      `${control.basePath}/api/v4/system/ping?${query}`,
    );
    if (response.status !== 204)
      throw Error("The workspace fixture did not accept " + step);
  } finally {
    await control.close();
  }
}

async function checkTableReturn(
  host: HTMLElement,
  row: HTMLElement,
  inspect: (table: ReturnType<typeof within>) => void,
  origin: string,
  nativeBack?: () => Promise<void>,
) {
  const opener = within(row).getByRole("button", { name: /^Open table:/ });
  const feed = row.closest<HTMLElement>(".timeline-scroll");
  if (!feed) throw Error("The table has no origin feed");
  opener.scrollIntoView({ block: "nearest" });
  const offset = feed.scrollTop;
  flushSync(() => fireEvent.click(opener));
  const dialog = within(host).getByRole("dialog", { name: "Table" });
  const modal = within(dialog);
  modal.getByText(origin);
  const button = modal.getByRole("button", { name: "Back" });
  const region = modal.getByRole("region", { name: "Table" });
  const grid = modal.getByRole("table");
  if (document.activeElement !== region)
    throw Error("The full table did not focus its scrolling area");
  if (region.clientWidth > grid.getBoundingClientRect().width + 1)
    throw Error("The full table is narrower than its scrolling area");
  inspect(within(grid));
  if (nativeBack) {
    try {
      await nativeBack();
    } catch (error) {
      const focused = document.activeElement;
      throw Error(
        `Table Back failed (focus=${focused?.tagName}.${focused?.className}, tableFocused=${focused === region}, viewportHeight=${window.innerHeight}): ${error}`,
      );
    }
  } else flushSync(() => fireEvent.click(button));
  await waitFor(() => {
    if (
      dialog.isConnected ||
      document.activeElement !== opener ||
      !feed.isConnected ||
      Math.abs(feed.scrollTop - offset) > 1
    )
      throw Error(
        "Closing the full table lost the origin post or its position",
      );
  });
}

function checkMobileComposerGap(field: HTMLTextAreaElement) {
  const wrap = field.closest(".draft-wrap");
  const pane = wrap?.closest(".channels-conversation, .channels-thread");
  if (!pane || !wrap?.querySelector(".draft-attach"))
    throw Error("The composer gap check requires the attachment button");
  const restore: (() => void)[] = [];
  function setBottomInset(rules: CSSRuleList) {
    for (const rule of rules) {
      if (rule instanceof CSSGroupingRule) setBottomInset(rule.cssRules);
      if (!(rule instanceof CSSStyleRule)) continue;
      const { style } = rule;
      const name = "padding-block-end";
      const original = style.getPropertyValue(name);
      const inset = original.replaceAll("env(safe-area-inset-bottom)", "48px");
      if (original === inset) continue;
      const priority = style.getPropertyPriority(name);
      style.setProperty(name, inset, priority);
      restore.push(() => style.setProperty(name, original, priority));
    }
  }
  // The Android test image's WebView reports zero even with three-button navigation.
  try {
    for (const sheet of document.styleSheets) setBottomInset(sheet.cssRules);
    const paneInset = getComputedStyle(pane).paddingBlockEnd;
    const composerGap = getComputedStyle(wrap).paddingBlockEnd;
    if (paneInset !== "48px" || composerGap !== "6px")
      throw Error(
        `Expected 48px on the pane and 6px on the editor '${field.getAttribute("aria-label")}', got ${paneInset} and ${composerGap}`,
      );
  } finally {
    for (const reset of restore) reset();
  }
}

async function checkThreadReply(
  host: HTMLElement,
  opener: HTMLElement,
  townDraft: HTMLTextAreaElement,
  server: string,
  controlPort: string,
) {
  const ui = within(host);
  function checkReadingType(element: HTMLElement) {
    const style = getComputedStyle(element);
    if (style.fontSize !== "16px" || style.lineHeight !== "24px")
      throw Error("Android messages and composers must use 16/24 type");
  }
  if (isAndroid) checkReadingType(townDraft);
  openThreadFromMessageMenu(opener);
  const { pane, thread, field } = await findThreadDraft(host);
  if (document.activeElement === field || field.value)
    throw Error("Opening the compact thread focused or populated its editor");
  await thread.findByRole("button", { name: "Follow thread", pressed: false });
  const message = "Posted from the thread window";
  const keyboardClosedHeight = isAndroid ? window.innerHeight : undefined;
  if (keyboardClosedHeight !== undefined) {
    checkMobileComposerGap(field);
    await workspaceFixtureStep(controlPort, "thread-reply-ime", field);
    await waitFor(
      () => {
        const feed = pane.querySelector(".thread-feed");
        const height = feed?.getBoundingClientRect().height;
        const frame = feed?.parentElement?.getBoundingClientRect().height;
        if (
          !height ||
          !frame ||
          Math.abs(height - frame) >= 1 ||
          window.innerHeight >= keyboardClosedHeight ||
          document.activeElement !== field
        )
          throw Error(
            "The Android keyboard did not resize the thread viewport",
          );
      },
      { timeout: 5000 },
    );
    checkMobileComposerGap(field);
  } else field.focus();
  flushSync(() => fireEvent.input(field, { target: { value: message } }));
  flushSync(() =>
    fireEvent.click(thread.getByRole("button", { name: "Send message" })),
  );
  await waitFor(
    () => {
      const row = thread.getByText(message).closest("article");
      if (isAndroid) {
        checkReadingType(thread.getByText(message));
        checkReadingType(field);
      }
      const rect = row?.getBoundingClientRect();
      const feed = row?.closest(".thread-feed")?.getBoundingClientRect();
      if (
        !rect?.height ||
        !feed ||
        (keyboardClosedHeight !== undefined &&
          window.innerHeight >= keyboardClosedHeight) ||
        rect.bottom <= feed.top ||
        rect.top >= feed.bottom ||
        (row?.dataset.outgoing !== undefined &&
          row.dataset.outgoing !== "delivered") ||
        field.value ||
        townDraft.value !== "Draft from the channel window"
      )
        throw Error(
          "The phone did not show one confirmed reply and preserve the channel draft",
        );
    },
    { timeout: 10_000 },
  );
  await thread.findByRole(
    "button",
    { name: "Follow thread", pressed: true },
    { timeout: 10_000 },
  );
  await checkThreadNoticeGutter(pane, field);
  if (isAndroid) await checkAndroidMentionSelection(field);
  await fixtureStep(
    "thread-file-picker",
    () => checkThreadFilePicker(field, server, controlPort),
    isAndroid ? mediaFilesTimeout : undefined,
  );
  await fixtureStep("own-published-reply", () =>
    checkOwnPublishedReply(pane, field, server),
  );
  flushSync(() =>
    fireEvent.click(thread.getByRole("button", { name: "Close thread" })),
  );
  await waitFor(() => {
    if (
      pane.isConnected ||
      ui.queryByText(message) ||
      ui.getByRole("textbox", { name: "Message #Town Square…" }) !==
        townDraft ||
      townDraft.value !== "Draft from the channel window"
    )
      throw Error(
        "Closing the thread showed the reply in the collapsed channel or changed its draft",
      );
  });
}

async function checkBrowserEntry(
  host: HTMLElement,
  server: string,
  otherServer: string,
  controlPort: string,
) {
  const ui = within(host);
  const address = await ui.findByRole<HTMLInputElement>("textbox", {
    name: "Server address",
  });
  flushSync(() => fireEvent.input(address, { target: { value: server } }));
  ui.getByRole("button", { name: "Continue" }).click();
  const provider = await ui.findByRole(
    "button",
    { name: "GitLab" },
    { timeout: 15_000 },
  );
  ui.getByRole("button", { name: "Google" });
  await rememberInstallation(otherServer);
  await firstTeamControl(controlPort, "first-team-empty");
  flushSync(() => fireEvent.click(provider));
  if (
    !ui.getByRole("heading", { name: "Continue in your browser" }) ||
    !ui.queryByText(tooltipText(server))
  )
    throw Error("browser wait lost the chosen installation");
  await waitForAppForeground();
  await fixtureStep("first-team-picker-back", async () => {
    const other = await ui.findByRole("button", { name: "Another server" });
    flushSync(() => fireEvent.click(other));
    ui.getByRole("heading", { name: "Servers on this device" });
    ui.getByText(tooltipText(otherServer));
    await firstTeamControl(controlPort, "first-team-back");
    await waitFor(() => {
      const restored = ui.getByRole("button", { name: "Another server" });
      if (document.activeElement !== restored || ui.queryByRole("textbox"))
        throw Error(
          "Native Back did not restore the signed empty form and its focus",
        );
    });
    await firstTeamControl(controlPort, "first-team-invite");
    flushSync(() =>
      fireEvent.click(ui.getByRole("button", { name: "Check again" })),
    );
  });
  await checkFirstTeamChoice(host, server, "Browser fixture");
}

async function checkBrowserWorkspace(
  host: HTMLElement,
  server: string,
  controlPort: string,
) {
  const ui = within(host);
  await ui.findByText("fixture-author");
  const fixture = await openAccountRestConnection(server, "f".repeat(26));
  try {
    const place = { channelId: "d".repeat(26) };
    const saved = await fixture.saveDraft({
      ...place,
      expectedRevision: null,
      message: refusedDesignDraft,
    });
    if (saved.kind !== "saved" || !saved.draft.revision)
      throw Error("Could not save the Design fixture");
    const staged = await fixture.stagePost({
      ...place,
      revision: saved.draft.revision,
    });
    if (staged.kind !== "created")
      throw Error("Could not stage the Design fixture");
    if (
      (await fixture.recordPostRefusal(staged.post, {
        status: 403,
        code: "api.context.permissions.app_error",
        message: "Permission denied",
      })) !== "delivery"
    )
      throw Error("Could not save the confirmed refusal");
  } finally {
    await fixture.close();
  }
  if (ui.queryByText(refusedDesignDraft))
    throw Error("Town exposed another room’s outgoing text");
  const townDraft = await ui.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Town Square…",
  });
  if (isAndroid) checkMobileComposerGap(townDraft);
  await fixtureStep("browser-account-display-language", () =>
    checkBrowserAccountLanguage(host, townDraft, controlPort),
  );
  await fixtureStep("browser-emoticon-display", () =>
    checkEmoticonDisplay(host, townDraft),
  );
  await fixtureStep("channel-mention-picker", () =>
    checkComposerMentionPicker(host, townDraft),
  );
  const sentText = "Posted from the channel window";
  flushSync(() => fireEvent.input(townDraft, { target: { value: sentText } }));
  const sendButton = ui.getByRole<HTMLButtonElement>("button", {
    name: "Send message",
  });
  if (sendButton.disabled)
    throw Error("The online composer did not enable sending");
  flushSync(() => fireEvent.click(sendButton));
  await ui.findByText(sentText, {}, { timeout: 10_000 });
  const delivery = await openAccountRestConnection(server, "f".repeat(26));
  try {
    await waitFor(
      async () => {
        const rows = await delivery.readPendingPosts({
          channelId: "c".repeat(26),
          limit: 10,
        });
        if (
          townDraft.value ||
          !rows.some(
            (row) =>
              row.message === sentText &&
              row.confirmedPostId === "windowpost".padEnd(26, "0"),
          )
        )
          throw Error(
            "The window did not hand off the exact draft and receive server confirmation",
          );
      },
      { timeout: 10_000 },
    );
    await checkPendingCommandActions(host, townDraft, delivery);
  } finally {
    await delivery.close();
  }
  await fixtureStep(
    "channel-file-picker",
    () => checkChannelFilePicker(townDraft, server, controlPort),
    isAndroid ? mediaFilesTimeout : undefined,
  );
  flushSync(() =>
    fireEvent.input(townDraft, {
      target: { value: "Draft from the channel window" },
    }),
  );
  await fixtureStep("browser-set-own-presence", () =>
    checkOwnPresenceMenu(host, townDraft, controlPort),
  );
  await fixtureStep("browser-own-profile-editor", () =>
    checkOwnProfileEditor(host, townDraft, controlPort),
  );
  await fixtureStep("browser-account-notifications", () =>
    checkAccountNotifications(host, townDraft, controlPort),
  );
  await fixtureStep("browser-post-presence-setting", () =>
    checkPostPresenceSetting(host),
  );
  const town = ui.getByText("Town fixture message").closest("article");
  if (!town) throw Error("Town post is outside its timeline row");
  inspectChannelTable(within(within(town).getByRole("table")));
  within(town).getByText("Workspace release status");
  within(town).getByText("Current build passed");
  if (isAndroid)
    await checkTableReturn(
      host,
      town,
      (full) => {
        full.getByRole("cell", { name: "Aurora" });
      },
      "fixture-author · # Town Square",
    );
  const townActions = await within(town).findByRole("button", {
    name: /^Message actions(?: · .+)?$/,
  });
  flushSync(() => fireEvent.click(townActions));
  const actions = within(
    within(document.body).getByRole("dialog", { name: "Message actions" }),
  );
  const copy = actions.getByRole("button", { name: "Copy text" });
  copy.focus();
  await workspaceFixtureStep(controlPort, "copy-true");
  await waitFor(() => {
    if (
      actions.queryByRole("button", { name: "Copy link" }) ||
      actions.queryByRole("button", { name: "Copy text" }) ||
      document.activeElement !==
        actions.getByRole("button", { name: "Reply in thread" }) ||
      !townActions.isConnected ||
      townDraft.value !== "Draft from the channel window"
    )
      throw Error("Android device policy changed the thread action or draft");
  });
  await workspaceFixtureStep(controlPort, "copy-false");
  await actions.findByRole("button", { name: "Copy link" });
  await actions.findByRole("button", { name: "Copy text" });
  flushSync(() =>
    fireEvent.click(actions.getByRole("button", { name: "Close" })),
  );
  await checkRowPermalink(town, `${server}/browser/pl/${systemRoot}`);
  await fixtureStep("copy-published-message-text", () =>
    checkRowText(
      town,
      "Town fixture message\n\n| Name | Score |\n| :- | -: |\n| Aurora | 17 |",
      (field) =>
        workspaceFixtureStep(controlPort, "paste-published-message", field),
    ),
  );
  if (
    town.querySelector(".timeline-thread-count") ||
    within(town).queryByRole("button", { name: "Open thread" })
  )
    throw Error(
      "A compact conversation with no replies must open its thread from the message menu",
    );
  await fixtureStep("channel-favorite", () =>
    checkChannelFavorite(host, townDraft, true),
  );
  await fixtureStep("sidebar-custom-category", () =>
    checkSidebarCategory(host, townDraft, "android"),
  );
  openThreadFromMessageMenu(townActions);
  const thread = await ui.findByRole("complementary", { name: "Thread" });
  const reply = await within(thread).findByText(
    "Reply visible only inside Town’s thread",
    {},
    { timeout: 10_000 },
  );
  const replyRow = reply.closest("article");
  if (!replyRow) throw Error("Missing published reply");
  within(replyRow).getByText("Thread release status");
  within(replyRow).getByText("Reply build passed");
  if (isAndroid)
    await checkTableReturn(
      host,
      replyRow,
      inspectReplyTable,
      "fixture-author · thread in # Town Square",
      () => workspaceFixtureStep(controlPort, "table-back"),
    );
  else inspectReplyTable(within(within(replyRow).getByRole("table")));
  await checkRowPermalink(
    replyRow,
    `${server}/browser/pl/${systemReply}`,
    true,
  );
  await workspaceFixtureStep(controlPort, "copy-unset");
  if (town.getClientRects().length || document.activeElement === townDraft)
    throw Error("The compact thread did not take over the conversation");
  return { townActions, townDraft };
}

async function checkBrowserSearch(
  host: HTMLElement,
  controlPort: string,
  townDraft: HTMLTextAreaElement,
) {
  const ui = within(host);
  const searchTrigger = ui.getByRole("button", { name: "Search" });
  searchTrigger.focus();
  flushSync(() => fireEvent.click(searchTrigger));
  const dialog = within(await ui.findByRole("dialog"));
  const terms = dialog.getByRole<HTMLInputElement>("combobox");
  if (document.activeElement !== terms)
    throw Error("The online search dialog did not focus the query");
  checkModalScroll(terms);
  if (isAndroid)
    await fixtureStep("attachment-search-real-input", () =>
      workspaceFixtureStep(controlPort, "attachment-search-input", terms),
    );
  flushSync(() =>
    fireEvent.input(terms, { target: { value: "window fixture" } }),
  );
  const submit = dialog.getByRole("button", { name: "Search" });
  if (isAndroid) {
    submit.scrollIntoView({ block: "nearest", behavior: "instant" });
    await fixtureStep("attachment-search-real-submit", () =>
      workspaceFixtureStep(controlPort, "attachment-search-submit", submit),
    );
  } else flushSync(() => fireEvent.click(submit));
  let results = within(
    await ui.findByRole(
      "complementary",
      { name: "Search results" },
      { timeout: 10_000 },
    ),
  );
  await results.findByRole("button", {
    name: "Search found this fixture post",
  });
  if (isAndroid)
    await workspaceFixtureStep(controlPort, "attachment-search-results");
  results = await verifySearchAttachment(host, controlPort, townDraft);
  flushSync(() =>
    fireEvent.click(results.getByRole("button", { name: /Messages/ })),
  );
  const replyAction = { name: "Search found this reply" };
  const foundReply = await results.findByRole("button", replyAction);
  flushSync(() => fireEvent.click(foundReply));
  const addressedThread = await ui.findByRole(
    "complementary",
    { name: "Thread" },
    { timeout: 10_000 },
  );
  await waitFor(
    () => {
      if (addressedThread.querySelector("[data-thread-edge]"))
        throw Error(
          "Both sides of the addressed reply have not finished loading",
        );
      within(addressedThread).getByText("Town fixture message");
      const row = within(addressedThread)
        .getByText("Reply visible only inside Town’s thread")
        .closest("article");
      const bounds = row?.getBoundingClientRect();
      const feed = row?.closest(".thread-feed")?.getBoundingClientRect();
      if (
        !row ||
        row.dataset.postId !== "w".repeat(26) ||
        !bounds?.height ||
        !feed ||
        bounds.bottom <= feed.top ||
        bounds.top >= feed.bottom ||
        document.activeElement !== row
      )
        throw Error(
          "The search result did not focus the visible addressed reply",
        );
    },
    { timeout: 10_000 },
  );
  const traversal = await ui.findByRole("group", { name: "«window fixture»" });
  if (isAndroid) {
    const clear = ui.getByRole("button", { name: "Clear query" });
    const opener = ui.getByRole("button", { name: "Search" });
    const frame = clear.closest<HTMLElement>(".channels-frame");
    const toolbar = clear.closest<HTMLElement>(".channels-bar");
    if (!frame || !toolbar)
      throw Error("Missing toolbar around the search targets");
    const html = document.documentElement;
    const font = html.style.fontSize,
      width = frame.style.width,
      padding = toolbar.style.paddingInline;
    const baseFont = Number.parseFloat(getComputedStyle(html).fontSize);
    const checkTargets = () => {
      for (const button of [opener, clear]) {
        const rect = button.getBoundingClientRect();
        const hitHeight = Number.parseFloat(
          getComputedStyle(button, "::before").height,
        );
        if (Math.round(rect.width) < 44 || hitHeight < 44)
          throw Error(
            "Search and Clear query need separate 44 × 44 touch targets",
          );
        for (const dx of [-21, 21])
          for (const dy of [-21, 21]) {
            const hit = document.elementFromPoint(
              rect.left + rect.width / 2 + dx,
              rect.top + rect.height / 2 + dy,
            );
            if (!button.contains(hit))
              throw Error(
                `The ${button.ariaLabel} touch target misses offset ${dx}, ${dy}`,
              );
          }
      }
      const rect = clear.getBoundingClientRect();
      if (
        !opener.contains(
          document.elementFromPoint(rect.left - 1, rect.top + rect.height / 2),
        )
      )
        throw Error("The query opener lost its edge beside Clear query");
      const label = opener.querySelector("span");
      if (
        !label ||
        label.clientWidth + 1 <
          Math.min(
            label.scrollWidth,
            4 * Number.parseFloat(getComputedStyle(label).fontSize),
          )
      )
        throw Error("The toolbar cannot display the active query");
    };
    try {
      await waitFor(checkTargets);
      for (const [width, inset] of [
        [320, 0],
        [320, 24],
        [355, 24],
        [390, 0],
      ]) {
        frame.style.width = width + "px";
        toolbar.style.paddingInline = inset ? inset + "px" : padding;
        for (const scale of [1, 2]) {
          html.style.fontSize = baseFont * scale + "px";
          await waitFor(checkTargets);
        }
      }
    } finally {
      html.style.fontSize = font;
      frame.style.width = width;
      toolbar.style.paddingInline = padding;
    }
  }
  const controls = within(traversal);
  const compact =
    (host.querySelector(".channels-frame")?.clientWidth ?? 0) <= 740;
  if (
    controls.getByRole("status").textContent !== "1 of 2+" ||
    controls
      .getByRole<HTMLButtonElement>("button", {
        name: "Previous result",
      })
      .getAttribute("aria-disabled") !== "true" ||
    compact !== Boolean(traversal.closest(".channels-thread"))
  )
    throw Error("The search reply has the wrong traversal position or host");
  const shortcut = new KeyboardEvent("keydown", {
    key: "G",
    code: "KeyG",
    shiftKey: true,
    ctrlKey: !usesMacOSOverlay,
    metaKey: usesMacOSOverlay,
    bubbles: true,
    cancelable: true,
  });
  flushSync(() => document.activeElement?.dispatchEvent(shortcut));
  if (
    !shortcut.defaultPrevented ||
    !controls.queryByText("This is the first result.", {
      selector: "[role=status]",
    }) ||
    !addressedThread.isConnected
  )
    throw Error(
      "The first search boundary must leave the addressed reply open",
    );
  if (isAndroid) {
    await workspaceFixtureStep(controlPort, "arm-search-step");
    const next = controls.getByRole("button", { name: "Next result" });
    flushSync(() => fireEvent.click(next));
    await controls.findByText("Opening 2 of 2+…");
    await workspaceFixtureStep(controlPort, "search-step-pending-back");
    await waitFor(() => {
      if (
        controls.getByRole("status").textContent !== "1 of 2+" ||
        next.hasAttribute("aria-busy") ||
        !addressedThread.isConnected
      )
        throw Error("Cancelling a pending step lost the confirmed reply");
    });
  }
  await workspaceFixtureStep(controlPort, "search-result-back");
  results = within(
    await ui.findByRole(
      "complementary",
      { name: "Search results" },
      { timeout: 10_000 },
    ),
  );
  await waitFor(
    () => {
      if (
        document.activeElement !== results.getByRole("button", replyAction) ||
        townDraft.value !== "Draft from the channel window"
      )
        throw Error(
          "Returning from the reply lost the selected result or the channel draft",
        );
    },
    { timeout: 10_000 },
  );
  flushSync(() =>
    fireEvent.click(results.getByRole("button", { name: "Close search" })),
  );
  if (
    document.activeElement !== searchTrigger ||
    townDraft.value !== "Draft from the channel window"
  )
    throw Error("Leaving native search lost the header or draft");
  flushSync(() =>
    fireEvent.input(townDraft, {
      target: { value: "/SeArCh window fixture" },
    }),
  );
  flushSync(() =>
    fireEvent.click(ui.getByRole("button", { name: "Run command" })),
  );
  const commandResults = within(
    await ui.findByRole(
      "complementary",
      { name: "Search results" },
      { timeout: 10_000 },
    ),
  );
  await commandResults.findByRole("button", {
    name: "Search found this fixture post",
  });
  await waitFor(
    () => {
      if (townDraft.value !== "")
        throw Error("The local search command is still in the channel draft");
    },
    { container: host, timeout: 10_000 },
  );
  flushSync(() =>
    fireEvent.click(
      commandResults.getByRole("button", { name: "Close search" }),
    ),
  );
  flushSync(() => fireEvent.input(townDraft, { target: { value: "/search" } }));
  flushSync(() =>
    fireEvent.click(ui.getByRole("button", { name: "Run command" })),
  );
  const emptySearch = within(await ui.findByRole("dialog"));
  const emptyQuery = emptySearch.getByRole<HTMLInputElement>("combobox");
  if (emptyQuery.value || document.activeElement !== emptyQuery)
    throw Error(
      "A search command without arguments did not open the empty input",
    );
  await waitFor(
    () => {
      if (townDraft.value !== "")
        throw Error("The bare command was not cleared");
    },
    { container: host, timeout: 10_000 },
  );
  flushSync(() =>
    fireEvent.click(emptySearch.getByRole("button", { name: "Close search" })),
  );
  flushSync(() =>
    fireEvent.input(townDraft, {
      target: { value: "Draft from the channel window" },
    }),
  );
}

async function checkBrowserChannels(
  host: HTMLElement,
  server: string,
  controlPort: string,
  townDraft: HTMLTextAreaElement,
) {
  const ui = within(host);
  openChannelNavigation(host, "Channels");
  const sidebar = within(
    ui.getByRole("region", { name: "Channel categories" }),
  );
  const town = sidebar.getByRole("button", {
    name: "Town Square",
    current: "page",
  });
  const design = sidebar.getByRole("button", { name: "Design" });
  if (design.getAttribute("aria-description") !== "Private channel")
    throw Error("Design lost its private channel description in the sidebar");
  flushSync(() => fireEvent.click(design));
  await ui.findByText("Design fixture message", {}, { timeout: 10_000 });
  const refused = (await ui.findByText(refusedDesignDraft)).closest("article");
  if (
    !refused?.textContent?.includes("Not sent") ||
    !refused.textContent.includes("permission")
  )
    throw Error(
      "Design did not restore its own refusal in the normal timeline",
    );
  await ui.findByText("This channel is read-only.", {}, { timeout: 10_000 });
  if (ui.queryByRole("textbox"))
    throw Error("read-only room exposed a different channel’s draft");
  if (ui.queryByText("Town fixture message"))
    throw Error("room switch retained a different timeline");
  await workspaceFixtureStep(controlPort, "allow-design-posts");
  openChannelNavigation(host, "Channels");
  if (
    sidebar.getByRole("button", {
      name: "Design",
      current: "page",
    }) !== design ||
    town.hasAttribute("aria-current") ||
    getComputedStyle(design).getPropertyValue("--keyboard-focus").trim() !==
      getComputedStyle(design).getPropertyValue("--on-selected").trim()
  )
    throw Error("The selected conversation lost its sidebar row or focus role");
  const switchTeam = ui.getByRole("button", {
    name: "Team menu, Browser team",
  });
  flushSync(() => fireEvent.click(switchTeam));
  flushSync(() =>
    fireEvent.click(ui.getByRole("button", { name: "Teams and servers" })),
  );
  const current = await ui.findByRole("button", {
    name: "Browser team",
    current: true,
  });
  if (document.activeElement !== current)
    throw Error("first browser sign-in lost the current team focus");
  flushSync(() => fireEvent.click(current));
  if (document.activeElement !== switchTeam)
    throw Error("Closing the unchanged team lost the team button focus");
  flushSync(() =>
    fireEvent.click(
      ui.getByRole("button", { name: "Design", current: "page" }),
    ),
  );
  // Reload permissions through the regular reconnect path. Dismissing the
  // team list no longer remounts or refreshes the focused workspace.
  const sidebarNavigation = host.querySelector<HTMLElement>(
    "nav.channels-sidebar",
  );
  if (!sidebarNavigation) throw Error("Missing the workspace navigation");
  const previousOnline = Object.getOwnPropertyDescriptor(navigator, "onLine");
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    value: false,
  });
  try {
    flushSync(() => window.dispatchEvent(new Event("offline")));
    // Reconnect only after the sidebar has published its offline snapshot.
    // Otherwise the old ready state can start a role read before the fresh sidebar arrives.
    await within(sidebarNavigation).findByText(
      "Offline · Saved on this device",
    );
    await workspaceFixtureStep(controlPort, "reconnect-design-roles");
  } finally {
    if (previousOnline)
      Object.defineProperty(navigator, "onLine", previousOnline);
    else Reflect.deleteProperty(navigator, "onLine");
    flushSync(() => window.dispatchEvent(new Event("online")));
  }
  await ui.findByText("Design fixture message", {}, { timeout: 10_000 });
  await ui.findByRole("heading", { name: "Design" });
  const designDraft = await ui.findByRole<HTMLTextAreaElement>(
    "textbox",
    { name: "Message #Design…" },
    { timeout: 10_000 },
  );
  if (designDraft.value !== "")
    throw Error("channel switch exposed the Town draft");
  const neighbor = await openAccountRestConnection(server, "f".repeat(26));
  try {
    await waitFor(async () => {
      const town = await neighbor.readDraft({ channelId: "c".repeat(26) });
      if (town.message !== "Draft from the channel window")
        throw Error("changing channel lost the draft");
    });
  } finally {
    await neighbor.close();
  }
  const savedDesignPost = (
    await ui.findByText("Design fixture message")
  ).closest("article");
  if (!savedDesignPost)
    throw Error("The saved Design post is outside its timeline row");
  await within(savedDesignPost).findByText("fixture-author");
  openChannelNavigation(host, "Channels");
  const channelNavigation = within(
    ui.getByRole("navigation", { name: "Channels" }),
  );
  if (channelNavigation.queryByRole("button", { name: "fixture-author" }))
    throw Error("The hidden personal conversation is already in the sidebar");
  flushSync(() =>
    fireEvent.click(ui.getByRole("button", { name: "Find a channel" })),
  );
  const finder = within(
    await ui.findByRole("dialog", { name: "Find a channel" }),
  );
  const filter = finder.getByRole("combobox");
  flushSync(() =>
    fireEvent.input(filter, { target: { value: "@fixture-author" } }),
  );
  const personal = await finder.findByRole("option", {
    name: "fixture-author",
  });
  flushSync(() => fireEvent.click(personal));
  await ui.findByText("Personal fixture message", {}, { timeout: 10000 });
  openChannelNavigation(host, "Channels");
  flushSync(() => fireEvent.click(ui.getByRole("button", { name: "Design" })));
  await ui.findByRole("heading", { name: "Design" });
  openChannelNavigation(host, "Channels");
  const personalRow = await channelNavigation.findByRole(
    "button",
    { name: "fixture-author" },
    { timeout: 10000 },
  );
  const directAvatar = personalRow.querySelector(
    ".sidebar-conversation-row__initial",
  );
  if (!directAvatar) throw Error("Missing direct conversation avatar");
  const accountPresence = () =>
    host
      .querySelector(".channels-account-glyph")
      ?.getAttribute("data-presence");
  directAvatar.scrollIntoView({ block: "nearest" });
  await setAvatarPresence(host, true);
  const shown = await waitFor(() => {
    const status = accountPresence();
    const { width, height } = directAvatar.getBoundingClientRect();
    if (!status || directAvatar.getAttribute("data-presence") !== status)
      throw Error("Waiting for the signed direct conversation badge");
    if (!width || !height) throw Error("Missing sidebar avatar bounds");
    return { status, width, height };
  });
  await setAvatarPresence(host, false);
  // Closing full-screen Settings gives the sidebar a fresh intersection result.
  // An absent badge before that result could still be caused by the overlay.
  let visible = false;
  const visibility = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting ?? entry.intersectionRatio > 0;
  });
  visibility.observe(directAvatar);
  try {
    await waitFor(() => {
      if (!visible) throw Error("Waiting for the direct avatar after Settings");
    });
  } finally {
    visibility.disconnect();
  }
  await new Promise<void>((ready) =>
    requestAnimationFrame(() => requestAnimationFrame(() => ready())),
  );
  await waitFor(() => {
    if (accountPresence() !== shown.status)
      throw Error(
        "Hiding direct conversation presence changed the account badge",
      );
    if (directAvatar.hasAttribute("data-presence"))
      throw Error(
        "The direct conversation kept its badge after disabling avatar presence",
      );
    const { width, height } = directAvatar.getBoundingClientRect();
    if (width !== shown.width || height !== shown.height)
      throw Error("The sidebar avatar changed size with its presence badge");
  });
  flushSync(() =>
    fireEvent.click(ui.getByRole("button", { name: "Find a channel" })),
  );
  const pasted = within(
    await ui.findByRole("dialog", { name: "Find a channel" }),
  );
  const postId = "v".repeat(26);
  flushSync(() =>
    fireEvent.input(pasted.getByRole("combobox"), {
      target: { value: server + "/_redirect/pl/" + postId },
    }),
  );
  flushSync(() =>
    fireEvent.click(pasted.getByRole("option", { name: "Go to message" })),
  );
  await waitFor(
    () => {
      const row = ui
        .getByText("Town fixture message")
        .closest<HTMLElement>("article");
      const feed = row?.closest(".timeline-scroll")?.getBoundingClientRect();
      const box = row?.getBoundingClientRect();
      if (
        !row ||
        row.dataset.navigationTarget === undefined ||
        row.dataset.postId !== postId ||
        !box?.height ||
        !feed ||
        box.bottom <= feed.top ||
        box.top >= feed.bottom ||
        document.activeElement !== row ||
        ui.queryByRole("dialog") ||
        ui.queryByRole("button", { name: /^Back to results/ })
      ) {
        throw Error(
          "The pasted address did not focus the confirmed post in the app",
        );
      }
    },
    { timeout: 10_000 },
  );
  if (
    townDraft.value !== "Draft from the channel window" ||
    (
      await ui.findByRole<HTMLTextAreaElement>("textbox", {
        name: "Message #Town Square…",
      })
    ).value !== townDraft.value
  )
    throw Error("Opening the pasted post lost the Town draft");
  if ((await getCurrentAccountId(server)) !== "f".repeat(26))
    throw Error("entry did not retain the signed-in account");
}

async function checkBrowserSignOut(host: HTMLElement, server: string) {
  const ui = within(host);
  const avatar = ui.getByRole("button", { name: "Account" });
  function openSignOut() {
    flushSync(() => fireEvent.click(avatar));
    flushSync(() =>
      fireEvent.click(ui.getByRole("button", { name: "Sign out" })),
    );
    const confirmation = within(
      ui.getByRole("dialog", { name: "Sign out of this account?" }),
    );
    const cancel = confirmation.getByRole("button", { name: "Cancel" });
    if (document.activeElement !== cancel)
      throw Error("Sign-out confirmation did not focus Cancel");
    return confirmation;
  }
  function checkDismissed() {
    if (ui.queryByRole("dialog") || document.activeElement !== avatar)
      throw Error("Dismissed sign-out did not return focus to the avatar");
  }
  const approval = openSignOut();
  flushSync(() =>
    fireEvent.click(approval.getByRole("button", { name: "Cancel" })),
  );
  checkDismissed();
  const keyboard = openSignOut();
  flushSync(() =>
    fireEvent.keyDown(keyboard.getByRole("button", { name: "Cancel" }), {
      key: "Escape",
    }),
  );
  checkDismissed();
  openSignOut().getByRole("button", { name: "Sign out" }).click();
  const stay = await ui.findByRole(
    "button",
    { name: "Stay signed in" },
    { timeout: 10_000 },
  );
  if ((await getCurrentAccountId(server)) !== "f".repeat(26))
    throw Error("unconfirmed sign-out removed the account");
  if (document.activeElement !== stay)
    throw Error("An unconfirmed sign-out did not focus Stay signed in");
  flushSync(() => fireEvent.click(stay));
  checkDismissed();
  openSignOut().getByRole("button", { name: "Sign out" }).click();
  const local = await ui.findByRole(
    "button",
    { name: "Sign out only on this device" },
    { timeout: 10_000 },
  );
  local.click();
  await ui.findByRole(
    "heading",
    { name: "Sign in again" },
    { timeout: 15_000 },
  );
}

export async function checkBrowserApp(server: string, controlPort: string) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const otherServer = `${server}/other`;
  try {
    await fixtureStep("browser-entry", () => {
      flushSync(() => root.render(<App language="en" />));
      return checkBrowserEntry(host, server, otherServer, controlPort);
    });
    await fixtureStep("browser-own-presence", async () => {
      const account = await within(host).findByRole("button", {
        name: "Account",
        description: "Out of office",
      });
      const badge = account.querySelector('[data-presence="ooo"]');
      if (
        !badge ||
        getComputedStyle(badge, "::after").borderTopLeftRadius !== "2px" ||
        getComputedStyle(badge, "::after").transform === "none" ||
        getComputedStyle(badge, "::after").width !== "7px"
      )
        throw Error(
          "The signed Channels header did not show the confirmed status",
        );
    });
    const { townActions, townDraft } = await fixtureStep(
      "browser-workspace",
      () => checkBrowserWorkspace(host, server, controlPort),
      // Android opens system media activities before the remaining workspace checks.
      isAndroid ? mediaWorkspaceTimeout : undefined,
    );
    // This journey drives the native Back button across a sequence of screens.
    await fixtureStep(
      "browser-workspace-back",
      () => verifyWorkspaceBack(host, controlPort, townActions, townDraft),
      90_000,
    );
    // Exercise the composer's cold catalog before the status picker shares it.
    await fixtureStep("browser-custom-status-editor", () =>
      checkCustomStatusEditor(host, controlPort),
    );
    await fixtureStep(
      "browser-thread-reply",
      () => checkThreadReply(host, townActions, townDraft, server, controlPort),
      isAndroid ? mediaWorkspaceTimeout : undefined,
    );
    await fixtureStep("browser-search", () =>
      checkBrowserSearch(host, controlPort, townDraft),
    );
    await fixtureStep("browser-channels", () =>
      checkBrowserChannels(host, server, controlPort, townDraft),
    );
    await fixtureStep("browser-directory", () =>
      checkAvailableDirectoryWindow(host, controlPort, server),
    );
    await fixtureStep("browser-sign-out", () =>
      checkBrowserSignOut(host, server),
    );
  } finally {
    root.unmount();
    host.remove();
    await fixtureStep("remove-browser-window-installation", () =>
      forgetInstallation(otherServer),
    );
  }
}

async function firstTeamControl(
  port: string,
  step: "first-team-empty" | "first-team-back" | "first-team-invite",
) {
  const control = await openNativeRestConnection(`https://127.0.0.1:${port}`);
  try {
    const result = await control.fetchApi(
      `${control.basePath}/api/v4/system/ping?step=${step}`,
    );
    if (result.status !== 204)
      throw Error(`First team fixture did not complete ${step}`);
  } finally {
    await control.close();
  }
}
