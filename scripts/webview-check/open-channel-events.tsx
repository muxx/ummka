import { invoke } from "@tauri-apps/api/core";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { useLayoutEffect } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { App } from "../../src/App.tsx";
import { ChannelsWorkspace } from "../../src/channels/ChannelsWorkspace.tsx";
import { liveChannelAudience } from "../../src/channels/live-channel-audience.ts";
import {
  AccountTeamWindow,
  type TeamWorkspace,
} from "../../src/entry/AccountTeamWindow.tsx";
import { createAccountDisplayLanguages } from "../../src/entry/account-display-language.ts";
import { emptyTeamSettingsVerifications } from "../../src/entry/team-settings-verifications.ts";
import {
  connectInstallation,
  forgetInstallation,
  readInstallationSelection,
  rememberInstallation,
  selectInstallation,
} from "../../src/mattermost/installation-registry.ts";
import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";
import { createThreadReadCoordination } from "../../src/mattermost/thread-read-coordination.ts";
import { checkDesktopBackground } from "./desktop-background.ts";
import { androidFixtureStep, fixtureStep } from "./fixture-step.ts";
import { checkFullscreenChrome } from "./fullscreen-chrome.ts";
import type { FullscreenPointer } from "./macos-fullscreen.ts";
import { openThreadFromMessageMenu } from "./published-post-actions.ts";
import { withVisibleTestWindow } from "./visible-window.ts";

function ObservedEventWorkspace({
  workspace,
  reportConnection,
}: {
  workspace: TeamWorkspace;
  reportConnection: (connection?: TeamWorkspace["connection"]) => void;
}) {
  const { connection } = workspace;
  useLayoutEffect(() => {
    reportConnection(connection);
    return () => reportConnection();
  }, [connection, reportConnection]);
  return (
    <ChannelsWorkspace
      teamVerifications={emptyTeamSettingsVerifications()}
      workspace={workspace}
      language="en"
    />
  );
}

function inspectThreadPane(pane: Element | null) {
  if (!pane) return null;
  const body = pane.querySelector(".channels-pane-body");
  const describe = (target: Element) => ({
    type: target.tagName,
    role: target.getAttribute("role"),
    label: target.getAttribute("aria-label"),
    id: target.getAttribute("data-post-id"),
    text: target.textContent?.replace(/\s+/g, " ").trim().slice(0, 160),
    hidden: target.getClientRects().length === 0,
  });
  return {
    connected: pane.isConnected,
    root: body
      ?.querySelector(".thread-root")
      ?.textContent?.replace(/\s+/g, " ")
      .trim()
      .slice(0, 180),
    composer: body?.querySelector("textarea")?.getAttribute("aria-label"),
    controls: Array.from(
      body?.querySelectorAll(
        "textarea, button, [role=status], [role=alert], .timeline-empty, .workspace-notice",
      ) ?? [],
      describe,
    ).slice(0, 16),
    posts: Array.from(body?.querySelectorAll("[data-post-id]") ?? [], (post) =>
      post.getAttribute("data-post-id"),
    ),
  };
}

export async function checkOpenChannelEvents(
  base: string,
  observe: (step: string, name: string) => Promise<void>,
  scenario?: "fullscreen" | "background",
) {
  const control = (step: string, detail = "") =>
    observe(`event-window-${step}`, encodeURIComponent(detail));
  const previous = await readInstallationSelection();
  await connectInstallation(base);
  try {
    await withVisibleTestWindow(async () => {
      const fullscreen = scenario === "fullscreen";
      const modes = fullscreen
        ? ["unread"]
        : scenario === "background"
          ? ["background"]
          : ["begin", "unread", "flat", "emoji", "typing"];
      async function checkMode(mode: string, server: string) {
        await control(mode, server === base ? "" : "isolated");
        // The isolated unread scenario owns a separate signed account scope.
        // Start its workspace directly, as for the emoji and typing scenarios.
        const signedWorkspace =
          (server !== base && mode !== "flat") ||
          mode === "emoji" ||
          mode === "typing";
        const host = document.createElement("div");
        host.style.cssText =
          "position:fixed;inset:0;background:white;z-index:10000";
        document.body.append(host);
        const root = createRoot(host),
          room = within(host);
        const options = { container: host, timeout: 5000, interval: 15 };
        const itemSelector = (id: string) =>
          `.channels-conversation .timeline-scroll [data-post-id='${id.repeat(26)}']`;
        const item = (id: string) =>
          host.querySelector<HTMLElement>(itemSelector(id));
        const expectEdit = (step: string) =>
          waitFor(() => {
            if (
              !item("a")?.textContent?.includes(`First event message (${step})`)
            )
              throw Error("The edit did not reach the open channel");
          }, options);
        async function replyField(pane: HTMLElement, phase: string) {
          try {
            return await within(pane).findByRole<HTMLTextAreaElement>(
              "textbox",
              { name: "Reply in thread…" },
              options,
            );
          } catch (cause) {
            const current = host.querySelector(".channels-thread");
            const focus = document.activeElement;
            const account = await openAccountRestConnection(
              server,
              "b".repeat(26),
            );
            let local: unknown;
            try {
              const stored = await account.readThreadWindow({
                teamId: "t".repeat(26),
                channelId: "c".repeat(26),
                rootId: "a".repeat(26),
                collapsedThreads: mode !== "flat",
                position: { kind: "latest" },
                limit: 1,
              });
              local =
                stored.kind === "ready"
                  ? {
                      kind: stored.kind,
                      up: stored.up.kind,
                      down: stored.down.kind,
                    }
                  : stored;
            } finally {
              await account.close();
            }
            const snapshot = {
              local,
              mode,
              phase,
              focus: focus?.getAttribute("aria-label") ?? focus?.tagName,
              visible: document.visibilityState,
              online: navigator.onLine,
              page: host
                .querySelector(".channels-panes")
                ?.getAttribute("data-page"),
              same: pane === current,
              observed: inspectThreadPane(pane),
              ...(pane !== current && { current: inspectThreadPane(current) }),
              rootInTimeline: Boolean(item("a")),
              replyInTimeline: Boolean(item("q")),
            };
            try {
              await observe(
                "event-window-reply-diagnostic",
                encodeURIComponent(JSON.stringify(snapshot)),
              );
            } catch (error) {
              console.error(
                "Could not report the thread snapshot",
                error,
                snapshot,
              );
            }
            throw new Error(
              `Reply check ${mode}/${phase}: ${JSON.stringify(snapshot)}`,
              { cause },
            );
          }
        }
        function openThread(row: HTMLElement) {
          const message = within(row);
          if (import.meta.env.UMMKA_PLATFORM === "android") {
            openThreadFromMessageMenu(
              message.getByRole("button", {
                name: /^Message actions(?: · .+)?$/,
              }),
            );
          } else {
            fireEvent.click(
              message.getByRole("button", { name: /Open thread/ }),
            );
          }
        }
        try {
          let connection: TeamWorkspace["connection"] | undefined;
          const reportConnection = (next?: TeamWorkspace["connection"]) => {
            connection = next;
          };
          flushSync(() =>
            root.render(
              signedWorkspace ? (
                <AccountTeamWindow
                  serverUrl={server}
                  userId={"b".repeat(26)}
                  language="en"
                  displayLanguages={createAccountDisplayLanguages()}
                  threadReads={createThreadReadCoordination()}
                  onSessionEnded={() => {
                    throw Error(
                      "Live workspace fixture account unexpectedly ended",
                    );
                  }}
                >
                  {(workspace) => (
                    <ObservedEventWorkspace
                      key={JSON.stringify([
                        workspace.connection.rid,
                        workspace.team.id,
                      ])}
                      workspace={workspace}
                      reportConnection={reportConnection}
                    />
                  )}
                </AccountTeamWindow>
              ) : (
                <App language="en" />
              ),
            ),
          );
          const draft = await room.findByRole<HTMLTextAreaElement>(
            "textbox",
            {
              name:
                mode === "typing"
                  ? "Message #Typing room…"
                  : "Message #Live room…",
            },
            {
              ...options,
              onTimeout: (error) => {
                const conversation = host.querySelector(
                  ".channels-conversation",
                );
                const snapshot = {
                  mode,
                  connected: Boolean(connection),
                  online: navigator.onLine,
                  visible: document.visibilityState,
                  page: host
                    .querySelector(".channels-panes")
                    ?.getAttribute("data-page"),
                  heading: conversation?.querySelector("h1")?.textContent,
                  notice: conversation?.querySelector(
                    ".workspace-composer-note, .workspace-notice",
                  )?.textContent,
                  editor: conversation
                    ?.querySelector("textarea")
                    ?.getAttribute("aria-label"),
                };
                return new Error(
                  `${error.message.split("\n")[0]}: ${JSON.stringify(snapshot)}`,
                );
              },
            },
          );
          await control("ready");
          if (mode === "typing") {
            if (!connection)
              throw Error("The live editor did not open its signed account");
            await checkComposerTyping(
              connection,
              draft,
              control,
              async () => {
                const first = await room.findByText(
                  "Channel with live typing",
                  {},
                  options,
                );
                const row = first.closest<HTMLElement>("article");
                if (!row)
                  throw Error("Expected the root in the visible conversation");
                openThread(row);
                const pane = await room.findByRole(
                  "complementary",
                  { name: "Thread" },
                  options,
                );
                return {
                  reply: await replyField(pane, "typing"),
                  async close() {
                    fireEvent.click(
                      within(pane).getByRole("button", {
                        name: "Close thread",
                      }),
                    );
                    await waitFor(() => {
                      if (pane.isConnected || !draft.getClientRects().length)
                        throw Error(
                          "The channel did not return after closing the thread",
                        );
                    }, options);
                  },
                };
              },
              (message) => room.findByText(message, {}, options),
            );
            await control("complete");
            return;
          }
          if (mode === "background") {
            await checkDesktopBackground(host, draft, control);
            await control("complete");
            return;
          }
          if (mode === "emoji") {
            await control("emoji-content");
            await control("emoji-held");
            const source = await waitFor(() => {
              const row = item("a");
              if (
                !row?.textContent?.includes(
                  "Северный отчёт :aurora_night: и 👋",
                )
              )
                throw Error(
                  "The history row did not render while its custom emoji was held",
                );
              return row;
            }, options);
            await control("emoji-release");
            const assertImages = (owner: HTMLElement, names: string[]) =>
              waitFor(() => {
                const images = Array.from(
                  owner.querySelectorAll<HTMLImageElement>(
                    ".published-inline-emoji",
                  ),
                );
                if (
                  images.map((image) => image.alt).join() !== names.join() ||
                  images.some(
                    (image) => !image.complete || image.naturalWidth === 0,
                  )
                )
                  throw Error(
                    `Incorrect published inline images: ${images.map((image) => image.alt)}`,
                  );
                for (const image of images) {
                  const style = getComputedStyle(image);
                  const font = Number.parseFloat(style.fontSize);
                  if (
                    Math.abs(image.getBoundingClientRect().width - 1.2 * font) >
                      0.1 ||
                    Math.abs(
                      Number.parseFloat(style.verticalAlign) + 0.18 * font,
                    ) > 0.01
                  )
                    throw Error("Published emoji geometry");
                }
              }, options);
            await assertImages(source, [":aurora_night:", ":aurora_night:"]);
            await control("emoji-root-rendered");
            for (let visit = 0; visit < 2; visit++) {
              openThread(source);
              const pane = await room.findByRole(
                "complementary",
                { name: "Thread" },
                options,
              );
              const row = await waitFor(() => {
                const reply = pane.querySelector<HTMLElement>(
                  `[data-post-id='${"q".repeat(26)}']`,
                );
                if (
                  !reply?.textContent?.includes("Неизвестно :missing-aurora:.")
                )
                  throw Error(
                    "Unknown emoji did not stay literal in the thread",
                  );
                return reply;
              }, options);
              await assertImages(row, [":aurora_night:", ":aurora2:"]);
              if (visit === 0) {
                await control("emoji-first-thread-rendered");
                if (!connection) throw Error("Missing signed emoji owner");
                // Join the lookup started by the visible row before releasing
                // its signed 404. A request arrival cannot prove it is cached.
                const [id] = await Promise.all([
                  connection.readPublishedCustomEmojiId("missing-aurora"),
                  control("emoji-release-missing"),
                ]);
                if (id !== undefined)
                  throw Error("The signed missing emoji resolved to an ID");
              }
              fireEvent.click(
                within(pane).getByRole("button", { name: "Close thread" }),
              );
              await waitFor(() => {
                if (pane.isConnected) throw Error("Thread did not close");
              }, options);
            }
            await control("complete");
            return;
          }
          if (item("a") || item("z"))
            throw Error("Event fixture should start with an empty channel.");
          if (mode === "unread") {
            fireEvent.input(draft, {
              target: { value: "Keep this channel draft" },
            });
            await checkLiveUnread(
              host,
              draft,
              control,
              fullscreen ? (step) => observe(step, "") : undefined,
            );
            if (!fullscreen) await control("complete");
            return;
          }
          fireEvent.input(draft, {
            target: { value: "Keep this channel draft" },
          });
          await control("first");
          await control("during");
          await waitFor(() => {
            if (
              item("a")?.textContent?.includes("First event message") !==
                true ||
              item("z")?.textContent?.includes("Second event message") !== true
            )
              throw Error("Both events did not appear");
          }, options);
          if (room.queryByRole("button", { name: "New messages" }))
            throw Error(
              "Arrivals at the live end should follow it without a jump",
            );
          await control("counts");
          if (mode === "begin") {
            if (import.meta.env.UMMKA_PLATFORM === "android") {
              await control("android-home");
              await room.findByText(
                "Held post before Android Home",
                {},
                options,
              );
              await room.findByText(
                "Post received after Android Home",
                {},
                options,
              );
              for (const id of ["a", "z", "v", "u"]) {
                const restored = host.querySelectorAll(itemSelector(id));
                if (restored.length !== 1)
                  throw Error(
                    `Replaying after Android Home rendered ${restored.length} rows for ${id}`,
                  );
              }
              if (document.visibilityState !== "visible")
                throw Error("Android did not restore the same signed view");
            }
            const original = Object.getOwnPropertyDescriptor(
              navigator,
              "onLine",
            );
            function online(value: boolean) {
              Object.defineProperty(navigator, "onLine", {
                configurable: true,
                value,
              });
              window.dispatchEvent(new Event(value ? "online" : "offline"));
            }
            try {
              online(false);
              await control("paused");
              await control("offline-edit");
              if (item("a")?.textContent?.includes("offline-edit"))
                throw Error("An offline view showed the unreceived edit");
              online(true);
              await expectEdit("offline-edit");
              await control("resumed-edit");
            } finally {
              if (original)
                Object.defineProperty(navigator, "onLine", original);
              else Reflect.deleteProperty(navigator, "onLine");
            }
          }
          if (draft.value !== "Keep this channel draft")
            throw Error("The live update replaced the channel draft");
          const first = item("a");
          if (!first) throw Error("Published root missing");
          const body = first.querySelector(".published-post p");
          if (!body) throw Error("Published root has no message body");
          fireEvent.click(body, { detail: 1 });
          const pane = await room.findByRole(
              "complementary",
              { name: "Thread" },
              options,
            ),
            thread = within(pane);
          const reply = await replyField(pane, "open");
          fireEvent.input(reply, {
            target: { value: "Keep this thread draft" },
          });
          await control("reply");
          await thread.findByText("Live event reply", {}, options);
          await control("edit");
          await thread.findByText("Edited event reply", {}, options);
          if (reply.value !== "Keep this thread draft")
            throw Error("The live edit replaced the thread draft");
          fireEvent.click(thread.getByRole("button", { name: "Close thread" }));
          await waitFor(() => {
            if (reply.isConnected)
              throw Error("Closing the thread did not retire its reply field");
            if (
              mode === "flat" &&
              !item("q")?.textContent?.includes("Edited event reply")
            )
              throw Error("Flat timeline did not show the edited reply");
            if (
              mode === "begin" &&
              (item("q") ||
                !within(first).queryByRole("button", { name: /1 reply/ }))
            )
              throw Error("CRT did not update its root summary");
          }, options);
          const reopenedRoot = item("a");
          if (!reopenedRoot) throw Error("Published root missing on reopening");
          openThread(reopenedRoot);
          const reopenedPane = await room.findByRole(
            "complementary",
            { name: "Thread" },
            options,
          );
          const reopened = within(reopenedPane);
          const restored = await replyField(reopenedPane, "reopen");
          await waitFor(() => {
            if (restored.value !== "Keep this thread draft")
              throw Error("Returning to the thread lost the draft");
          }, options);
          await reopened.findByText("Edited event reply", {}, options);
          if (mode === "begin") {
            await control("delete-reply");
            await waitFor(() => {
              if (reopened.queryByText("Edited event reply"))
                throw Error("Deleted reply still visible");
            }, options);
          }
          const channelId = "c".repeat(26);
          const saved = await openAccountRestConnection(server, "b".repeat(26));
          try {
            if (
              mode === "flat" &&
              (await saved.readSavedPost(channelId, "q".repeat(26)))?.rootId !==
                "a".repeat(26)
            )
              throw Error("The flat reply was never saved in SQLite");
            const message = " Keep this thread draft 🐻\nLast typed line  ";
            restored.focus({ preventScroll: true });
            fireEvent.input(restored, { target: { value: message } });
            restored.setSelectionRange(6, 11, "backward");
            const before = selectionState(restored);
            await control("delete-root");
            const locked = await waitFor(
              () => {
                const field = reopened.queryByRole<HTMLTextAreaElement>(
                  "textbox",
                  {
                    name: "Reply in thread…",
                    description: "Message deleted",
                  },
                );
                if (!field)
                  throw Error(
                    "Deleted discussion: " +
                      JSON.stringify(inspectThreadPane(reopenedPane)),
                  );
                return field;
              },
              { ...options, onTimeout: (error) => error },
            ).catch(async (error: Error) => {
              const snapshot = await saved.readThreadWindow({
                teamId: "t".repeat(26),
                channelId,
                rootId: "a".repeat(26),
                collapsedThreads: mode !== "flat",
                position: { kind: "latest" },
                limit: 1,
              });
              throw Error(
                `The deleted editor in ${mode} received SQLite ${snapshot.kind}${snapshot.kind === "unavailable" ? "/" + snapshot.reason : ""}. ${error.message}`,
              );
            });
            await control("root-deletion-observed");
            const send = reopened.getByRole<HTMLButtonElement>("button", {
              name: "Send message",
            });
            if (
              !locked.readOnly ||
              locked.disabled ||
              !send.disabled ||
              reopened.queryByText("Edited event reply") ||
              reopened.queryByText(/^First event message/)
            )
              throw Error(
                "The deleted thread did not keep only its own readonly draft",
              );
            if (
              locked !== restored ||
              document.activeElement !== locked ||
              locked.selectionStart !== 6 ||
              locked.selectionEnd !== 11 ||
              locked.selectionDirection !== "backward"
            )
              throw Error(
                `The deleted reply field lost its node, focus or selection in ${mode}: same node ${locked === restored}, before ${before}, after ${selectionState(locked)}`,
              );
            locked.select();
            if (
              document.activeElement !== locked ||
              locked.value.slice(locked.selectionStart, locked.selectionEnd) !==
                message
            )
              throw Error(
                "Could not select the exact unsaved draft in the deleted thread",
              );
            fireEvent.keyDown(locked, { key: "Enter" });
            fireEvent.keyDown(locked, { key: "Enter", metaKey: true });
            fireEvent.keyDown(locked, { key: "Enter", ctrlKey: true });
            send.click();
            await waitFor(async () => {
              const [root, reply] = await Promise.all([
                saved.readSavedPost(channelId, "a".repeat(26)),
                saved.readSavedPost(channelId, "q".repeat(26)),
              ]);
              if (root || reply)
                throw Error(
                  `SQLite kept deleted content (root=${Boolean(root)}, reply=${Boolean(reply)})`,
                );
            }, options);
            if (mode === "begin") {
              await control("revoke");
              await waitFor(() => {
                if (locked.isConnected || reopened.queryByDisplayValue(message))
                  throw Error(
                    "The revoked channel still shows the reply draft",
                  );
              }, options).catch(async (error: Error) => {
                const pending = await invoke("history_sync", {
                  rid: saved.rid,
                  operation: { kind: "pending" },
                });
                const window = await saved.readThreadWindow({
                  teamId: "t".repeat(26),
                  channelId,
                  rootId: "a".repeat(26),
                  collapsedThreads: true,
                  position: { kind: "latest" },
                  limit: 1,
                });
                throw Error(
                  "Channel refusal did not close the draft: " +
                    JSON.stringify({
                      pending,
                      local:
                        window.kind === "unavailable"
                          ? window.reason
                          : window.kind,
                      pane: inspectThreadPane(reopenedPane),
                    }),
                  { cause: error },
                );
              });
            } else {
              const close = reopened.getByRole("button", {
                name: "Close thread",
              });
              flushSync(() => fireEvent.click(close));
              await new Promise<void>((resolve, reject) => {
                requestAnimationFrame(() => {
                  const pane = host.querySelector<HTMLElement>(
                    ".channels-conversation .timeline-scroll",
                  );
                  if (!pane?.clientHeight)
                    reject(Error("The channel did not return"));
                  else if (item("q") || item("a"))
                    reject(
                      Error(
                        `The first visible flat frame kept deleted content (root=${Boolean(item("a"))}, reply=${Boolean(item("q"))})`,
                      ),
                    );
                  else resolve();
                });
              });
            }
          } finally {
            await saved.close();
          }
          await control("delete-second");
          await waitFor(() => {
            if (item("a") || item("z"))
              throw Error("Deleted roots still visible");
          }, options);
          if (mode === "flat") {
            await control("history");
            const row = (n: number) =>
              host.querySelector<HTMLElement>(
                `.channels-conversation [data-post-id="h${n.toString(36).padStart(25, "0")}"]`,
              );
            const pane = host.querySelector<HTMLElement>(
              ".channels-conversation .timeline-scroll",
            );
            if (!pane) throw Error("Missing open channel timeline");
            await waitFor(() => {
              if (!row(32) || !row(16))
                throw Error("The signed latest page did not reach the channel");
            }, options);
            const offset = () => {
              const anchor = row(16);
              if (!anchor) throw Error("Lost the visible reading anchor");
              return (
                anchor.getBoundingClientRect().top -
                pane.getBoundingClientRect().top
              );
            };
            pane.scrollTop += offset() + 3;
            pane.focus();
            const initial = offset();
            if (
              Math.abs(initial + 3) > 1 ||
              pane.scrollHeight - pane.clientHeight - pane.scrollTop < 20
            )
              throw Error("Could not establish an older reading position");
            await control("history-edit");
            await waitFor(() => {
              if (!row(15)?.textContent?.includes("Expanded older passage"))
                throw Error(
                  "Signed edit to the previous message was not rendered",
                );
            }, options);
            if (
              Math.abs(offset() - initial) > 1 ||
              document.activeElement !== pane
            )
              throw Error(
                "The signed edit displaced the older reading position or keyboard focus",
              );
            await control("navigate-begin");
            if (import.meta.env.UMMKA_PLATFORM === "android")
              fireEvent.click(
                room.getByRole("button", { name: "Open channels" }),
              );
            fireEvent.click(
              await room.findByRole("button", { name: "Other room" }, options),
            );
            await room.findByText("Independent channel position", {}, options);
            await control("navigate-release");
            const background = await openAccountRestConnection(
              server,
              "b".repeat(26),
            );
            try {
              await waitFor(async () => {
                const latest = await background.readChannelWindow({
                  channelId,
                  collapsedThreads: false,
                  kind: "latest",
                  limit: 120,
                });
                const delayed = "x".repeat(26);
                if (!latest?.posts.some((row) => row.id === delayed)) {
                  const body = await background.readSavedPost(
                    channelId,
                    delayed,
                  );
                  throw Error(
                    `The delayed post is absent from the previous channel window (records=${latest?.posts.length ?? 0}, body=${Boolean(body)}, first=${latest?.posts[0]?.createAt ?? 0})`,
                  );
                }
              }, options);
            } finally {
              await background.close();
            }
            if (
              item("x") ||
              room.queryByRole("separator", { name: "Unread messages" })
            )
              throw Error(
                "The old channel's signed update or unread episode reached the selected channel",
              );
            if (import.meta.env.UMMKA_PLATFORM === "android")
              fireEvent.click(
                room.getByRole("button", { name: "Open channels" }),
              );
            fireEvent.click(
              await room.findByRole("button", { name: "Live room" }, options),
            );
            await waitFor(() => {
              if (!row(32) || item("a") || item("q"))
                throw Error(
                  "Reopening the channel restored the deleted thread",
                );
            }, options);
          }
          await control("complete");
        } finally {
          flushSync(() => root.unmount());
          host.remove();
          await control("end");
        }
      }
      for (const mode of modes) {
        // Scenarios that recreate a deleted post ID need separate SQLite accounts.
        const server =
          ["unread", "flat", "emoji"].includes(mode) && !fullscreen
            ? base + "/" + mode
            : base;
        if (mode === "flat") await connectInstallation(server);
        else if (server !== base) await rememberInstallation(server);
        try {
          await androidFixtureStep(`open-channel-events-${mode}`, () =>
            checkMode(mode, server),
          );
        } finally {
          if (server !== base) await forgetInstallation(server);
        }
      }
    });
  } finally {
    await forgetInstallation(base);
    if (previous.selected) await selectInstallation(previous.selected);
  }
}

async function checkComposerTyping(
  account: TeamWorkspace["connection"],
  draft: HTMLTextAreaElement,
  control: (step: string, detail?: string) => Promise<void>,
  openThread: () => Promise<{
    reply: HTMLTextAreaElement;
    close: () => Promise<void>;
  }>,
  messageArrived: (message: string) => Promise<HTMLElement>,
) {
  const readCount = account.readChannelMemberCount;
  const resumeReads: {
    phase: string;
    enabled: boolean;
    caller: string;
    outcome: string;
  }[] = [];
  let resumePhase = "offline";
  const audience = liveChannelAudience(account);
  const channelId = "typingroom0000000000000000";
  const audienceIs = (count: number | undefined, phase: string) =>
    waitFor(
      () => {
        if (audience.confirmed(channelId) !== count)
          throw Error(
            `Expected live audience ${count} ${phase}, received ${audience.confirmed(channelId)}; enabled=${account.composerTyping.enabled()}; visible=${document.visibilityState}`,
          );
      },
      {
        timeout: 5000,
        onTimeout: (error) => new Error(error.message.split("\n")[0]),
      },
    );
  const edit = (field: HTMLTextAreaElement, value: string) => {
    if (!field.isConnected || field.readOnly)
      throw Error(
        `Composer unavailable for “${value}” (connected=${field.isConnected}, readOnly=${field.readOnly}, pane=${JSON.stringify(inspectThreadPane(document.querySelector(".channels-thread")))})`,
      );
    fireEvent.input(field, { target: { value } });
    if (field.value !== value)
      throw Error("The editor did not accept the text");
  };
  const online = Object.getOwnPropertyDescriptor(navigator, "onLine");
  const clock = Object.getOwnPropertyDescriptor(performance, "now");
  let time = performance.now();
  Object.defineProperty(performance, "now", {
    configurable: true,
    value: () => time,
  });
  const advance = () => {
    time += 4000;
  };
  function setOnline(value: boolean) {
    Object.defineProperty(navigator, "onLine", { configurable: true, value });
    window.dispatchEvent(new Event(value ? "online" : "offline"));
  }
  const policyIsDisabled = (phase: string) =>
    waitFor(async () => {
      const { server } = await account.readWorkspaceSettings();
      if (
        server?.nameFormat !== "full_name" ||
        account.composerTyping.enabled()
      )
        throw Error(`The signed disabled policy was not stored ${phase}`);
    });
  try {
    await control("typing-first-policy-arrived");
    const firstThread = await openThread();
    edit(draft, "Channel edit while the first policy is held");
    edit(firstThread.reply, "Reply edit while the first policy is held");
    if (account.composerTyping.enabled())
      throw Error("The first signed socket still permits the bootstrap policy");
    await control("typing-first-policy-release");
    await policyIsDisabled("for the first queue");
    if (
      !draft.isConnected ||
      !firstThread.reply.isConnected ||
      draft.value !== "Channel edit while the first policy is held" ||
      firstThread.reply.value !== "Reply edit while the first policy is held"
    )
      throw Error("Confirming the first policy changed an editor draft");
    advance();
    edit(draft, "Channel edit after the first disabled policy");
    edit(firstThread.reply, "Reply edit after the first disabled policy");
    await control("typing-first-policy-enable");
    await waitFor(() => {
      if (!account.composerTyping.enabled())
        throw Error("The signed event did not restore enabled typing");
    });
    await control("typing-first-policy-confirmed");
    // On phones the thread hides the channel's virtualized timeline. The
    // held-page assertion below belongs to the visible channel composer.
    await firstThread.close();
    await audienceIs(2, "after the first policy explicitly allows typing");
    await control("typing-hold-posts");
    edit(draft, "An ordinary channel edit");
    await control("typing-main");
    await messageArrived("History loaded while typing");
    const { reply } = await openThread();
    edit(reply, "Throttled across editors");
    advance();
    edit(reply, "An ordinary reply edit");
    await control("typing-thread");
    advance();
    await control("typing-hold-join-history");
    await control("typing-join");
    await audienceIs(undefined, "during stats refresh");
    edit(reply, "New draft while stats arrive");
    await control("typing-release");
    await audienceIs(3, "at the limit");
    edit(reply, "More users than allowed");
    await control("typing-leave");
    await audienceIs(2, "after peer left");
    edit(reply, "Typing enabled for this audience again");
    await control("typing-recovered");
    advance();
    await control("typing-hold-backlog-history");
    await control("typing-backlog");
    await audienceIs(undefined, "while the bounded event reader is blocked");
    edit(reply, "Typing while history and the event queue are held");
    await control(
      "typing-backlog-release",
      import.meta.env.UMMKA_PLATFORM === "android" ? "journaled" : "foreground",
    );
    await audienceIs(3, "after the event reader catches up");
    edit(reply, "Typing at the refreshed limit");
    await control("typing-team-leave");
    await audienceIs(2, "after the burst member left the team");
    await control("typing-user-active");
    await audienceIs(3, "after reactivation on the same socket");
    edit(reply, "Typing at the reactivated member limit");
    await control("typing-user-rename");
    await control("typing-user-inactive");
    await audienceIs(2, "after the member deactivated");
    await control("typing-user-active");
    await audienceIs(3, "before guest access is disabled");
    await control("typing-guests-disabled");
    await audienceIs(2, "after bulk guest deactivation");
    edit(reply, "Typing after guests are deactivated");
    await control("typing-active-recovered");
    await control("typing-user-active-held");
    await audienceIs(undefined, "during a held read after member reactivation");
    advance();
    edit(reply, "No typing while the obsolete statistics response is held");
    await control("typing-user-inactive");
    await audienceIs(2, "after replacing the held read on the same socket");
    advance();
    // The host sees HTTP traffic. Record which WebView call initiated each
    // reconnect read and whether it was superseded before its answer arrived.
    account.readChannelMemberCount = (id, signal) => {
      const probe = {
        phase: resumePhase,
        enabled: account.composerTyping.enabled(),
        caller: (new Error().stack ?? "")
          .split("\n")
          .slice(1, 5)
          .join(" ")
          .slice(0, 620),
        outcome: "pending",
      };
      resumeReads.push(probe);
      const result = readCount.call(account, id, signal);
      void result.then(
        () => {
          probe.outcome = signal?.aborted ? "cancelled" : "completed";
        },
        () => {
          probe.outcome = signal?.aborted ? "cancelled" : "failed";
        },
      );
      return result;
    };
    setOnline(false);
    await control("paused");
    edit(reply, "An offline edit");
    resumePhase = "resuming";
    setOnline(true);
    await control("typing-online");
    resumePhase = "socket ready";
    await audienceIs(2, "after reconnect");
    await waitFor(
      () => {
        if (
          !account.composerTyping.enabled() ||
          document.visibilityState !== "visible"
        )
          throw Error(
            `The reconnected editor policy is enabled=${account.composerTyping.enabled()}, visibility=${document.visibilityState}`,
          );
      },
      { timeout: 5000 },
    );
    if (String(reply.value) !== "An offline edit")
      throw Error("Reconnect changed the reply draft");
    advance();
    edit(reply, "A fresh online edit");
    await control("typing-final", JSON.stringify(resumeReads));
    account.readChannelMemberCount = readCount;
    await control("typing-disable");
    if (account.composerTyping.enabled())
      throw Error("A held policy refresh still permits typing");
    advance();
    edit(draft, "Writing to the channel while policy is unconfirmed");
    edit(reply, "Writing a reply while policy is unconfirmed");
    await control("typing-disabled-release");
    await policyIsDisabled("after the live configuration event");
    await control("typing-enable");
    await waitFor(() => {
      if (!account.composerTyping.enabled())
        throw Error("The signed event did not restore enabled typing");
    });
    if (
      String(draft.value) !==
        "Writing to the channel while policy is unconfirmed" ||
      String(reply.value) !== "Writing a reply while policy is unconfirmed"
    )
      throw Error("A policy refresh altered a composer draft");
    // A wide header can retain the confirmed count while typing is disabled.
    // Invalidate it on the socket so both layouts exercise a pending read.
    await audienceIs(2, "after re-enabling typing");
    await control("typing-policy-audience-held");
    await audienceIs(undefined, "while the membership refresh is held");
    advance();
    edit(draft, "Channel edit while the re-enabled audience is pending");
    await control("typing-policy-confirmed");
    await audienceIs(2, "after the re-enabled audience is confirmed");
    advance();
    edit(draft, "New channel edit after confirmed policy");
    await control("typing-policy-edited");
    // Replay a departure from a second team while typing in the joined team.
    // The departed room must lose its audience before the replay pong.
    const replayAudience = audience.view(
      "replayroom".padEnd(26, "0"),
      true,
      "u".repeat(26),
    );
    const unsubscribe = replayAudience.subscribe(() => {});
    try {
      await control("typing-replay-prepare");
      await control("typing-replay-held");
      try {
        await messageArrived("Reply replayed before the typing-policy update");
      } catch (error) {
        const post = await account.readSavedPost(
          channelId,
          "typingreply".padEnd(26, "0"),
        );
        const thread = await account.readThreadWindow({
          teamId: "t".repeat(26),
          channelId,
          rootId: "typingroot".padEnd(26, "0"),
          collapsedThreads: true,
          position: { kind: "latest" },
          limit: 10,
        });
        throw Error(
          "Replayed typing reply did not appear before pong: " +
            JSON.stringify({
              saved: post?.message,
              thread:
                thread.kind === "ready"
                  ? thread.replies.map((r) => r.message)
                  : thread.kind,
              pane: inspectThreadPane(
                document.querySelector(".channels-thread"),
              ),
            }),
          { cause: error },
        );
      }
      await audienceIs(undefined, "during a same-queue replay before its pong");
      await waitFor(() => {
        const status = replayAudience.snapshot().status;
        if (status !== "denied")
          throw Error(
            `The replayed team departure left audience status ${status} before pong`,
          );
      });
    } finally {
      unsubscribe();
    }
    advance();
    edit(reply, "Reply edit while the signed replay is incomplete");
    await control("typing-replay-release");
    await policyIsDisabled("after the same-queue replay");
    await control("typing-replay-enable");
    await waitFor(() => {
      if (!account.composerTyping.enabled())
        throw Error("The replay test did not restore enabled typing");
    });
    await control("typing-lost-queue");
    if (!navigator.onLine || account.composerTyping.enabled())
      throw Error(
        "Replacing a lost queue did not suspend typing while REST is online",
      );
    advance();
    edit(draft, "Channel edit while the replacement policy is held");
    edit(reply, "Reply edit while the replacement policy is held");
    await control("typing-lost-policy-release");
    await policyIsDisabled("for the replacement queue");
    advance();
    edit(draft, "Channel edit after the replacement policy was confirmed");
    edit(reply, "Reply edit after the replacement policy was confirmed");
    await control("typing-lost-policy-confirmed");
  } finally {
    account.readChannelMemberCount = readCount;
    if (online) Object.defineProperty(navigator, "onLine", online);
    else Reflect.deleteProperty(navigator, "onLine");
    if (clock) Object.defineProperty(performance, "now", clock);
    else Reflect.deleteProperty(performance, "now");
  }
}

async function checkLiveUnread(
  host: HTMLElement,
  draft: HTMLTextAreaElement,
  control: (step: string) => Promise<void>,
  pointer?: FullscreenPointer,
) {
  const room = within(host);
  const options = { container: host, timeout: 5000, interval: 15 };
  await control("history");
  const row = (n: number) =>
    host.querySelector<HTMLElement>(
      `.channels-conversation [data-post-id="h${n.toString(36).padStart(25, "0")}"]`,
    );
  const pane = host.querySelector<HTMLElement>(
    ".channels-conversation .timeline-scroll",
  );
  if (!pane) throw Error("Missing open channel timeline");
  await waitFor(() => {
    if (!row(32) || !row(16))
      throw Error("The signed latest page did not reach the channel");
  }, options);
  const offset = () => {
    const anchor = row(16);
    if (!anchor) throw Error("Lost the visible reading anchor");
    return (
      anchor.getBoundingClientRect().top - pane.getBoundingClientRect().top
    );
  };
  pane.scrollTop += offset() + 3;
  if (import.meta.env.UMMKA_PHYSICAL_FULLSCREEN && pointer) {
    await fixtureStep("macos-fullscreen-chrome", () =>
      checkFullscreenChrome(host, pane, offset, pointer),
    );
    return;
  }
  pane.focus();
  const initial = offset();
  if (
    Math.abs(initial + 3) > 1 ||
    pane.scrollHeight - pane.clientHeight - pane.scrollTop < 20
  )
    throw Error("Could not establish an older reading position");
  await control("unread-seed-own");
  await control("unread-replay");
  await room.findByText("Own published message", {}, options);
  await control("unread-own");
  if (
    room.queryByRole("button", { name: "New messages" }) ||
    room.queryByRole("separator", { name: "Unread messages" })
  )
    throw Error("An edit, replay, or own message started an unread episode");
  await control("unread-batch");
  await room.findByText("New published message 1", {}, options);
  await room.findByText("New published message 3", {}, options);
  if (room.queryByRole("button", { name: "New messages" }))
    throw Error(
      "A page without a signed incoming address created an unread episode",
    );
  await control("unread-first-address");
  const jump = await room.findByRole(
    "button",
    { name: "New messages" },
    options,
  );
  if (
    Math.abs(offset() - initial) > 1 ||
    draft.value !== "Keep this channel draft"
  )
    throw Error("Incoming messages changed the reading line or draft");
  if (jump.getBoundingClientRect().bottom > draft.getBoundingClientRect().top)
    throw Error("The jump is not above the composer");
  await control("unread-followup-addresses");
  await control("unread-delete-first");
  const { next, divider, action } = await waitFor(() => {
    if (room.queryByText("New published message 1"))
      throw Error("The deleted unread post remained in view");
    const next = room.getByText("New published message 2").closest("article");
    const divider = room.getByRole("separator", {
      name: "Unread messages",
    }).parentElement;
    if (!next || !divider || divider.nextElementSibling !== next)
      throw Error(
        "The divider did not move to the next unread published message",
      );
    const action = room.getByRole("button", { name: "New messages" });
    return { next, divider, action };
  }, options);
  action.focus();
  fireEvent.click(action);
  await waitFor(() => {
    if (
      document.activeElement !== next ||
      divider.getBoundingClientRect().top < pane.getBoundingClientRect().top ||
      divider.getBoundingClientRect().bottom >
        pane.getBoundingClientRect().bottom ||
      room.queryByRole("button", { name: "New messages" })
    )
      throw Error(
        "The jump did not focus the first unread published message in view",
      );
  }, options);
  const distanceToEnd = () =>
    pane.scrollHeight - pane.clientHeight - pane.scrollTop;
  const painted = () =>
    new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  const jumpFromOlder = async (
    operation: "unread-deep" | "unread-gap",
    passage: number,
    message: string,
  ) => {
    // WKWebView can bring the previously focused article back into view
    // after a scripted scroll. Start the next reading position in the viewport.
    pane.focus({ preventScroll: true });
    await painted();
    if (document.activeElement !== pane)
      throw Error(`Could not focus the reading viewport for ${operation}`);
    pane.scrollTop = pane.scrollHeight;
    await painted();
    if (distanceToEnd() > 2)
      throw Error("Could not reach the end of the previous unread episode");
    fireEvent.scroll(pane);
    const anchor = row(passage);
    if (!anchor)
      throw Error(`Missing reading passage ${passage} for ${operation}`);
    const readOffset = () =>
      anchor.getBoundingClientRect().top - pane.getBoundingClientRect().top;
    pane.scrollTop += readOffset() + 2;
    await painted();
    const before = readOffset();
    const gap = distanceToEnd();
    if (row(passage) !== anchor || Math.abs(before + 2) > 1 || gap < 20)
      throw Error(
        `Could not establish reading passage ${passage} for ${operation} (offset ${before}, distance to end ${gap}, mounted ${anchor.isConnected})`,
      );
    await control(operation);
    const action = await room.findByRole(
      "button",
      { name: "New messages" },
      options,
    );
    if (Math.abs(readOffset() - before) > 1 || !anchor.isConnected)
      throw Error("The visible line changed before the explicit jump");
    const seen = room.queryByText(message)?.closest("article");
    const viewport = pane.getBoundingClientRect();
    const seenBounds = seen?.getBoundingClientRect();
    if (
      seenBounds &&
      (operation === "unread-gap" ||
        (seenBounds.bottom > viewport.top && seenBounds.top < viewport.bottom))
    )
      throw Error(
        `${operation}: a new post appeared in the reading viewport or across the saved gap before the jump`,
      );
    fireEvent.click(action);
    const destination = await room.findByText(message, {}, options);
    await waitFor(() => {
      if (
        destination.closest("article") !== document.activeElement ||
        room.queryByRole("button", { name: "New messages" }) ||
        draft.value !== "Keep this channel draft"
      )
        throw Error(
          "The local jump did not focus the first published post and keep the draft",
        );
    }, options);
  };
  await jumpFromOlder("unread-deep", 1, "Deep published message 1");
  await jumpFromOlder("unread-gap", 16, "Across gap published message 1");
  if (row(16))
    throw Error("The recent and older saved blocks were incorrectly combined");
}

function selectionState(field: HTMLTextAreaElement) {
  return [
    document.hasFocus() ? "active window" : "inactive window",
    document.activeElement === field ? "focused field" : "unfocused field",
    `${field.selectionStart}..${field.selectionEnd} ${field.selectionDirection}`,
  ].join(", ");
}
