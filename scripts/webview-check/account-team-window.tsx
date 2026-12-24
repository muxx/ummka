import { fireEvent, waitFor, within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { App } from "../../src/App.tsx";
import { isMobile, usesMacOSOverlay } from "../../src/build-platform.ts";
import { workspaceCopy } from "../../src/channels/workspace-copy.ts";
import { channelPageSize } from "../../src/channels/workspace-data.ts";
import { tooltipText } from "../../src/controls/tooltip-text.test-utils.ts";
import {
  connectInstallation,
  forgetInstallation,
  readInstallationSelection,
  selectInstallation,
} from "../../src/mattermost/installation-registry.ts";
import {
  getCurrentAccountId,
  openAccountRestConnection,
} from "../../src/mattermost/native-rest.ts";
import { readRestoredOutgoing } from "./composer-drafts.ts";
import { fixtureDeadline, fixtureStep } from "./fixture-step.ts";
import { systemReply, systemRoot } from "./link-examples.ts";
import { omittedProfileSample } from "./profile-batch-sample.ts";
import { checkRowPermalink } from "./published-post-actions.ts";

export function openChannelNavigation(element: HTMLElement, label: string) {
  const ui = within(element);
  const control =
    ui.queryByRole("button", { name: label }) ??
    ui.queryByRole("button", {
      name: label === "Каналы" ? "Открыть каналы" : "Open channels",
    });
  if (control && control.getAttribute("aria-expanded") !== "true")
    flushSync(() => fireEvent.click(control));
  return control;
}

export async function checkFirstTeamChoice(
  host: HTMLElement,
  server: string,
  siteName?: string,
) {
  const ui = within(host);
  await fixtureStep("check-first-team-choice", async () => {
    const option = await ui.findByRole("button", { name: "Browser team" });
    const heading = ui.getByRole("heading", { name: "Choose a team" });
    const address = ui.getByText(tooltipText(server));
    const other = ui.getByRole("button", { name: "Release team" });
    if (
      document.activeElement !== (isMobile ? heading : option) ||
      Math.round(option.getBoundingClientRect().height) !== 64 ||
      Math.round(other.getBoundingClientRect().height) !== 64 ||
      address.textContent !== server.slice("https://".length) ||
      (siteName && !within(option).queryByText(siteName)) ||
      (!siteName && within(option).queryByText("Browser fixture")) ||
      !ui.queryByText("You’re signed in.")
    )
      throw Error(
        "The first team choice lost the account context, row height, or focus",
      );
    flushSync(() => fireEvent.click(option));
  });
  await fixtureStep("verify-saved-first-team", async () => {
    await ui.findByText("Town fixture message", {}, { timeout: 10000 });
    const account = await openAccountRestConnection(server, "f".repeat(26));
    try {
      if (
        (await account.readJoinedTeams())?.selectedTeam !==
        "Team0123456789012345678901"
      )
        throw Error(
          "Opening a team did not save its selection in account storage",
        );
    } finally {
      await account.close();
    }
  });
}

const townPosts = new Set([systemRoot, systemReply]);
const windowErrors = new Set([
  "history_storage_unavailable",
  "invalid_history_request",
  "session_unavailable",
  "unknown_connection",
  "cancelled",
]);
class OfflineRestoreTimeout extends Error {}

function fixtureStatus(
  element: Element | null | undefined,
  known: Record<string, string>,
) {
  if (!element) return "none";
  return (
    Object.entries(known).find(
      ([, text]) => text === element.textContent,
    )?.[0] ?? "other"
  );
}

async function readOfflineTownWindows(
  observer: Awaited<ReturnType<typeof openAccountRestConnection>>,
  channelId: string,
) {
  async function read(collapsedThreads: boolean) {
    return fixtureDeadline(
      "offline Town diagnostic",
      async () => {
        try {
          const page = await observer.readChannelWindow({
            channelId,
            kind: "latest",
            collapsedThreads,
            limit: channelPageSize,
          });
          if (!page) return { status: "missing" };
          return {
            status: "ready",
            rows: page.posts.length,
            townRows: page.posts.filter((post) => post.channelId === channelId)
              .length,
            fixture: page.posts.flatMap(({ id, channelId: room, rootId }) =>
              townPosts.has(id)
                ? [
                    {
                      id,
                      town: room === channelId,
                      reply: rootId === systemRoot,
                    },
                  ]
                : [],
            ),
            older: page.older.kind,
            newer: page.newer.kind,
            accessLimit: page.firstInaccessiblePostTime > 0,
          };
        } catch (error) {
          return {
            status: "rejected",
            code:
              typeof error === "string" && windowErrors.has(error)
                ? error
                : "unknown",
          };
        }
      },
      1_000,
    ).catch(() => ({ status: "unsettled" }));
  }
  const [crt, flat] = await Promise.all([read(true), read(false)]);
  return { crt, flat };
}

export async function checkSavedTeamWindow(
  serverUrl: string,
  userId: string,
  removeOutgoing: boolean,
) {
  const original = await readInstallationSelection();
  const observer = await openAccountRestConnection(serverUrl, userId);
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  // The macOS test host retains loopback while exercising the application's offline route.
  const previous = Object.getOwnPropertyDescriptor(navigator, "onLine");
  const macOS = usesMacOSOverlay;
  if (macOS)
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value: false,
    });
  try {
    if (navigator.onLine)
      throw Error("The offline system WebView reported an active network");
    await connectInstallation(serverUrl);
    if ((await getCurrentAccountId(serverUrl)) !== userId)
      throw Error("offline account changed");
    flushSync(() => root.render(<App language="ru" />));
    const ui = within(element);
    const nativeWait = { container: element, timeout: 7000 };
    const savedText = "Saved fixture room message";
    const timeline = () =>
      element.querySelector("main.channels-conversation .timeline-scroll");
    const uniqueRow = (feed: Element | null, selector: string) => {
      const rows = feed?.querySelectorAll<HTMLElement>(selector);
      return rows?.length === 1 ? rows[0] : null;
    };
    const savedRow = (feed: Element | null) => {
      const row = uniqueRow(feed, `article[data-post-id="${systemRoot}"]`);
      return row &&
        !row.hasAttribute("data-outgoing") &&
        row.querySelector(".published-post > p")?.textContent === savedText
        ? row
        : null;
    };
    const saved = () =>
      waitFor(() => {
        const row = savedRow(timeline());
        if (!row)
          throw Error("The saved Town post is missing from its timeline");
        return row;
      }, nativeWait);
    const originalDraft = "  Черновик канала\n🐻‍❄️ ";
    const restoredDraft = (expected: string) =>
      waitFor(() => {
        const field = ui.getByRole<HTMLTextAreaElement>("textbox", {
          name: "Написать в #Town Square…",
        });
        if (field.value !== expected)
          throw Error(
            "The restored channel draft does not contain the saved text",
          );
        return field;
      }, nativeWait);
    const stored = await readRestoredOutgoing(observer);
    // The native host prints the URL-encoded failure on one logcat line.
    // Report only known fixture markers and counts, never a dump of the window.
    let waiting: "workspace" | "timeline" | "saved" | "outgoing" = "workspace";
    const outgoingSelector = `article[data-post-id="${CSS.escape(stored.pendingId)}"]`;
    const restoreWait = {
      ...nativeWait,
      mutationObserverOptions: {
        subtree: true,
        childList: true,
        characterData: true,
      },
      onTimeout: () => {
        const page = ["conversation", "navigation", "thread", "details"].find(
          (name) =>
            element.querySelector(`.channels-panes[data-page="${name}"]`),
        );
        const main = element.querySelector("main.channels-conversation");
        const heading = main?.querySelector("h1");
        const sidebar = element.querySelector(".channels-sidebar");
        const sidebarNotices = Array.from(
          sidebar?.querySelectorAll(".workspace-notice > span") ?? [],
          (node) =>
            fixtureStatus(node, {
              listLoading: workspaceCopy.ru.loading,
              settingsLoading: workspaceCopy.ru.policy,
              settingsMissing: workspaceCopy.ru.noPolicy,
            }),
        );
        const sidebarTown = Array.from(
          sidebar?.querySelectorAll(".sidebar-conversation-row__label") ?? [],
        ).some((node) => node.textContent === "Town Square");
        const timeline = main?.querySelector(".timeline-scroll");
        const offline = main?.querySelector(
          ".channel-timeline > .timeline-status",
        );
        const empty = timeline?.querySelector(".timeline-empty");
        const historyAlert = main?.querySelector(
          ".workspace-conversation-route > .workspace-notice[role=alert] > span",
        );
        const posts = Array.from(
          timeline?.querySelectorAll<HTMLElement>("article[data-post-id]") ??
            [],
        );
        const row = posts.find(
          (post) => post.dataset.postId === stored.pendingId,
        );
        return new OfflineRestoreTimeout(
          [
            "Offline restore",
            `wait=${waiting}`,
            `launch=${removeOutgoing ? 2 : 1}`,
            `view=${page ?? (element.querySelector(".entry-window") ? "entry" : "unknown")}`,
            `town=${(heading?.getAttribute("aria-label") ?? heading?.textContent) === "Town Square"}`,
            `sidebarLoading=${sidebarNotices.includes("listLoading")}`,
            `sidebarTown=${sidebarTown}`,
            `sidebarSettings=${sidebarNotices.includes("settingsLoading") ? "pending" : sidebarNotices.includes("settingsMissing") ? "missing" : "none"}`,
            `timeline=${Boolean(timeline)}`,
            `latestMarker=${Boolean(timeline?.hasAttribute("data-latest"))}`,
            `offline=${Boolean(offline)}`,
            `banner=${fixtureStatus(offline, {
              offline: "Без сети",
              saved: workspaceCopy.ru.offline,
            })}`,
            `empty=${Boolean(empty)}`,
            `listStatus=${fixtureStatus(empty, {
              loading: workspaceCopy.ru.loadingHistory,
              uncached: "На устройстве ещё нет истории этого канала.",
              empty: "В этом канале пока нет сообщений.",
              partial: "В этом участке истории нет сообщений.",
            })}`,
            `historyAlert=${fixtureStatus(historyAlert, {
              storage: workspaceCopy.ru.storage,
              network: workspaceCopy.ru.network,
              forbidden: workspaceCopy.ru.forbidden,
              offline: workspaceCopy.ru.offlineEmpty,
              edge: workspaceCopy.ru.edge,
            })}`,
            `rows=${posts.length}`,
            `fixtureRows=${
              posts
                .flatMap((post) => {
                  const id = post.dataset.postId;
                  return id && townPosts.has(id) ? [id] : [];
                })
                .join(",") || "-"
            }`,
            `saved=${posts.some((post) => post.textContent?.includes(savedText))}`,
            `pendingText=${posts.some((post) => post.textContent?.includes(stored.message))}`,
            `pendingId=${Boolean(row)}`,
            `outgoing=${Boolean(row?.hasAttribute("data-outgoing"))}`,
            `storedOutgoing=${stored.previousLogin ? "previousLogin" : stored.refusal ? "refused" : "unconfirmed"}`,
            `readError=${Boolean(timeline?.querySelector(".workspace-notice[role=alert]"))}`,
            `morePending=${Boolean(timeline?.querySelector(".timeline-boundary"))}`,
            `older=${Boolean(timeline?.querySelector('[data-channel-edge="older"]'))}`,
            `newer=${Boolean(timeline?.querySelector('[data-channel-edge="newer"]'))}`,
          ].join(" "),
        );
      },
    };
    async function restoredConversation() {
      // Cold startup restores the account, opens its saved channel, then reads that
      // channel's history and outgoing queue. Give each observable stage its own wait.
      await waitFor(() => {
        if (!element.querySelector(".channels-panes"))
          throw Error("The saved workspace has not opened");
      }, restoreWait);
      waiting = "timeline";
      await waitFor(() => {
        if (!timeline()) throw Error("The saved channel has not opened");
      }, restoreWait);
      waiting = "saved";
      await waitFor(() => {
        if (!savedRow(timeline()))
          throw Error("The saved Town post is missing from its timeline");
      }, restoreWait);
      waiting = "outgoing";
      return waitFor(() => {
        const feed = timeline();
        const row = uniqueRow(feed, outgoingSelector);
        if (
          !savedRow(feed) ||
          !row?.hasAttribute("data-outgoing") ||
          row.querySelector(".timeline-attempt-text")?.textContent !==
            stored.message
        )
          throw Error(
            "The restored outgoing post and saved post must share the timeline",
          );
        return row;
      }, restoreWait);
    }
    const outgoing = await restoredConversation().catch(
      async (error: unknown) => {
        if (!(error instanceof OfflineRestoreTimeout)) throw error;
        const windows = await readOfflineTownWindows(
          observer,
          stored.channelId,
        );
        throw new Error(`${error.message} sqlite=${JSON.stringify(windows)}`, {
          cause: error,
        });
      },
    );
    await waitFor(() => {
      const post = savedRow(timeline());
      const labels = post?.querySelectorAll(
        ".published-mention[data-kind=person]",
      );
      if (
        labels?.length !== 1 ||
        labels[0].tagName !== "SPAN" ||
        !labels[0].querySelector('[data-mention-literal="@fixture"]') ||
        !post?.textContent?.includes(`@${omittedProfileSample.username}`)
      )
        throw Error(
          "Cold channel did not preserve the confirmed mention and show the displaced name literally",
        );
    }, nativeWait);
    if (!outgoing.textContent?.includes("Доставка не подтверждена"))
      throw Error(
        "Offline startup lost the saved outgoing row or suggested an active send",
      );
    const repeat = within(outgoing).getByRole("button", {
      name: "Отправить ещё раз",
    });
    fireEvent.click(repeat);
    if (
      repeat.getAttribute("aria-disabled") !== "true" ||
      within(outgoing).queryByText("Всё равно отправить")
    )
      throw Error("Offline outgoing retry opened its confirmation");
    const field = await restoredDraft(originalDraft);
    ui.getByText("Черновик · без сети");
    openChannelNavigation(element, "Каналы");
    const findChannel = ui.getByRole("button", { name: "Найти канал" });
    const checkWorkspaceViewport = (stage: string) => {
      const viewport = document.scrollingElement;
      if (
        viewport?.scrollTop !== 0 ||
        viewport.scrollHeight !== viewport.clientHeight
      )
        throw Error(
          `Quick switch ${stage}: workspace scroll ${viewport?.scrollTop}, height ${viewport?.scrollHeight}/${viewport?.clientHeight}`,
        );
    };
    checkWorkspaceViewport("before opening");
    flushSync(() => fireEvent.click(findChannel));
    const quick = within(
      await ui.findByRole("dialog", { name: "Найти канал" }),
    );
    const query = quick.getByRole("combobox");
    if (document.activeElement !== query)
      throw Error("Quick switch did not focus its input");
    flushSync(() => fireEvent.input(query, { target: { value: "#town" } }));
    const hit = await quick.findByRole("option", { name: /Town Square/ });
    if (query.getAttribute("aria-activedescendant") !== hit.id)
      throw Error("Offline quick switch did not select the saved channel");
    checkWorkspaceViewport("with short results");
    flushSync(() => fireEvent.keyDown(query, { key: "Enter" }));
    await waitFor(() => {
      const heading = ui.getByRole("heading", { name: "Town Square" });
      const pane = heading.closest(".channels-frame");
      if (!pane) throw Error("Quick-switch destination has no Channels window");
      const expected = pane.clientWidth > 740 ? field : heading;
      if (
        ui.queryByRole("dialog") ||
        document.activeElement !== expected ||
        !expected.getClientRects().length
      )
        throw Error(
          "Quick switch did not return focus to the visible conversation",
        );
    });
    openChannelNavigation(element, "Каналы");
    flushSync(() =>
      fireEvent.click(ui.getByRole("button", { name: "Найти канал" })),
    );
    const address = within(
      await ui.findByRole("dialog", { name: "Найти канал" }),
    );
    flushSync(() =>
      fireEvent.input(address.getByRole("combobox"), {
        target: { value: serverUrl + "/fixture/channels/town-square" },
      }),
    );
    flushSync(() =>
      fireEvent.click(
        address.getByRole("option", { name: "Перейти к беседе" }),
      ),
    );
    await waitFor(() => {
      const title = ui.getByRole("heading", { name: "Town Square" });
      if (
        ui.queryByRole("dialog") ||
        !title.getClientRects().length ||
        field.value !== "  Черновик канала\n🐻‍❄️ "
      ) {
        throw Error(
          "The saved channel address did not reopen its offline conversation",
        );
      }
    });
    checkWorkspaceViewport("after closing");
    const searchTrigger = ui.getByRole("button", { name: "Поиск" });
    searchTrigger.focus();
    flushSync(() => fireEvent.click(searchTrigger));
    const search = within(
      await ui.findByRole("dialog", { name: "Поиск сообщений" }, nativeWait),
    );
    const terms = search.getByRole<HTMLInputElement>("combobox");
    if (document.activeElement !== terms || search.queryByText("Файлы"))
      throw Error(
        "Restored search lost focus or ignored the saved file policy",
      );
    const savedTerm = "from:fixture Привет";
    const recent = await search.findByRole(
      "button",
      { name: savedTerm },
      nativeWait,
    );
    flushSync(() => fireEvent.keyDown(terms, { key: "ArrowDown" }));
    if (document.activeElement !== recent)
      throw Error("The search field did not focus the saved team query");
    flushSync(() => fireEvent.click(recent));
    // Selecting a recent term writes its new position to SQLite before reporting offline.
    await waitFor(() => {
      if (terms.readOnly)
        throw Error("The selected recent query is still being saved");
      if (search.getByRole("alert").textContent !== "Нет соединения.")
        throw Error("The saved recent query did not report the offline result");
      if (terms.value !== savedTerm || document.activeElement !== terms)
        throw Error(
          "The offline recent query did not leave the search text ready to edit",
        );
    }, nativeWait);
    flushSync(() =>
      fireEvent.click(search.getByRole("button", { name: "Закрыть поиск" })),
    );
    if (
      document.activeElement !== searchTrigger ||
      field.value !== originalDraft
    )
      throw Error(
        "Closing offline search lost the header focus or channel draft",
      );
    if (
      !ui.getByRole<HTMLButtonElement>("button", {
        name: "Отправить сообщение",
      }).disabled
    )
      throw Error("An offline draft offered sending");
    const edited = field.value + " Ещё строка.";
    flushSync(() => fireEvent.input(field, { target: { value: edited } }));
    if (usesMacOSOverlay && !removeOutgoing) {
      const post = await saved();
      await checkRowPermalink(
        post,
        `${serverUrl}/fixture/pl/${"v".repeat(26)}`,
        false,
        "ru",
      );
      const opener = within(post).getByRole("button", { name: "Открыть тред" });
      opener.focus();
      flushSync(() => fireEvent.click(opener));
      const thread = await ui.findByRole("complementary", {
        name: "Тред",
      });
      within(thread).getByRole("heading", {
        name: "Тред",
        description: "# Town Square",
      });
      await within(thread).findByText(
        "Saved fixture room message",
        {},
        nativeWait,
      );
      const conversation = ui.getByRole("main", { name: "Town Square" });
      const channelBox = conversation.getBoundingClientRect();
      const threadBox = thread.getBoundingClientRect();
      if (
        !channelBox.width ||
        threadBox.width < 300 ||
        threadBox.left < channelBox.right - 1 ||
        threadBox.right > innerWidth + 1
      )
        throw Error(
          "The desktop thread panel overlaps or displaces the channel",
        );
      flushSync(() =>
        fireEvent.click(
          within(thread).getByRole("button", { name: "Закрыть тред" }),
        ),
      );
      if (
        thread.isConnected ||
        document.activeElement !== opener ||
        ui.getByRole("textbox", { name: "Написать в #Town Square…" }) !==
          field ||
        field.value !== edited
      )
        throw Error(
          "Closing the desktop thread lost the saved channel row or its draft",
        );
    }
    if (typeof navigator.clipboard?.writeText !== "function")
      throw Error("The packaged WebView cannot copy text");
    if (removeOutgoing) {
      const current = ui.getByText(stored.message).closest("article");
      if (!current) throw Error("The saved outgoing row is missing");
      const remove = within(current).getByRole<HTMLButtonElement>("button", {
        name: "Удалить",
      });
      remove.focus();
      flushSync(() => fireEvent.click(remove));
      await waitFor(() => {
        ui.getByText("Строка удалена только с устройства.");
        if (ui.queryByText(stored.message))
          throw Error("Removed outgoing row is still visible");
        if (
          document.activeElement !==
            ui.getByRole("region", { name: "Сообщения канала" }) ||
          field.value !== edited
        )
          throw Error(
            "Removing a local post lost the conversation focus or draft",
          );
      }, nativeWait);
    }
    if (!ui.getByRole("heading", { name: "Town Square" }))
      throw Error("offline startup lost the selected room");
    const profile = ui.getByRole("button", { name: "Аккаунт" });
    if (
      profile.hasAttribute("aria-describedby") ||
      profile.querySelector("[data-presence]")
    )
      throw Error("The offline account still displays server presence");
    flushSync(() => fireEvent.click(profile));
    const menu = ui.getByRole("dialog");
    within(menu).getByText(serverUrl.replace(/^https?:\/\//u, ""), {
      exact: true,
    });
    flushSync(() =>
      fireEvent.click(
        within(menu).getByRole("button", { name: "Закрыть меню аккаунта" }),
      ),
    );
    if (document.activeElement !== ui.getByRole("button", { name: "Аккаунт" }))
      throw Error("offline account menu lost its trigger");
    openChannelNavigation(element, "Каналы");
    const switcher = ui.getByRole("button", {
      name: "Меню команды, Fixture Team",
    });
    flushSync(() => fireEvent.click(switcher));
    flushSync(() =>
      fireEvent.click(ui.getByRole("button", { name: "Команды и серверы" })),
    );
    const pick = await ui.findByRole<HTMLButtonElement>("button", {
      name: "Fixture Team",
      current: true,
    });
    if (document.activeElement !== pick)
      throw Error("returning to the picker lost the current team focus");
    if (
      pick.getBoundingClientRect().height < 44 ||
      pick.getBoundingClientRect().right > innerWidth
    )
      throw Error("team selection does not fit its target window");
    flushSync(() => fireEvent.click(pick));
    if (document.activeElement !== switcher || !field.isConnected)
      throw Error(
        "Closing the current team lost its button or detached the channel",
      );
    if (!field.getClientRects().length) {
      flushSync(() =>
        fireEvent.click(
          ui.getByRole("button", { name: /^Town Square\b/u, current: "page" }),
        ),
      );
    }
    await saved();
    const restored = await restoredDraft(edited);
    flushSync(() =>
      fireEvent.input(restored, { target: { value: originalDraft } }),
    );
    fireEvent.focusOut(restored);
    const pending = await observer.readPendingPosts({
      channelId: "c".repeat(26),
      limit: 50,
    });
    const remains = pending.some((post) => post.pendingId === stored.pendingId);
    if (remains === removeOutgoing)
      throw Error(
        "The saved outgoing row does not match the choice in the window",
      );
    await waitFor(async () => {
      const draft = await observer.readDraft({ channelId: "c".repeat(26) });
      if (draft.message !== originalDraft)
        throw Error("the offline edit was not saved");
    }, nativeWait);
  } finally {
    flushSync(() => root.unmount());
    element.remove();
    await observer.close();
    if (macOS) {
      if (previous) Object.defineProperty(navigator, "onLine", previous);
      else Reflect.deleteProperty(navigator, "onLine");
    }
    if (!original.installations.includes(serverUrl))
      await forgetInstallation(serverUrl);
    if (original.selected && original.selected !== serverUrl)
      await selectInstallation(original.selected);
  }
}
