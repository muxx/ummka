import { invoke } from "@tauri-apps/api/core";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { useLayoutEffect } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ChannelsWorkspace } from "../../src/channels/ChannelsWorkspace.tsx";
import { useWorkingDraftList } from "../../src/channels/use-working-draft-list.ts";
import {
  AccountTeamWindow,
  type TeamWorkspace,
} from "../../src/entry/AccountTeamWindow.tsx";
import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";
import { createThreadReadCoordination } from "../../src/mattermost/thread-read-coordination.ts";

const team = "t".repeat(26);
const channel = "c".repeat(26);
const fileChannel = "f".repeat(26);
const rootId = "r".repeat(26);
type View = ReturnType<typeof useWorkingDraftList>;
type FileOwner = Awaited<
  ReturnType<TeamWorkspace["connection"]["openDraftFileWorkspace"]>
>;
type Read = FileOwner["readWorkingDrafts"];

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}

function Probe({
  workspace,
  report,
  holdRead,
}: {
  workspace: TeamWorkspace;
  report: (view: View) => void;
  holdRead: (read: Read, teamId: string) => ReturnType<Read>;
}) {
  const { connection } = workspace;
  useLayoutEffect(() => {
    const open = connection.openDraftFileWorkspace;
    connection.openDraftFileWorkspace = async () => {
      const files = await open();
      return {
        ...files,
        readWorkingDrafts: (teamId) =>
          holdRead(files.readWorkingDrafts, teamId),
      };
    };
    return () => {
      connection.openDraftFileWorkspace = open;
    };
  }, [connection, holdRead]);
  const source = useWorkingDraftList(connection, workspace.team.id);
  useLayoutEffect(() => report(source), [report, source]);
  return <ChannelsWorkspace workspace={workspace} language="en" />;
}

export async function checkOpenWorkingDrafts(
  origin: string,
  owner: string,
  observe: (step: string, detail: string) => Promise<void>,
) {
  const serverUrl = `${origin}/draft-observation`;
  const account = await openAccountRestConnection(serverUrl, owner);
  try {
    check(
      await account.refreshJoinedTeams(),
      "Could not prepare the signed team",
    );
    check(
      await account.selectJoinedTeam(team),
      "Could not select the draft team",
    );
  } finally {
    await account.close();
  }
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0;background:white;z-index:10000";
  document.body.append(host);
  const root = createRoot(host);
  const ui = within(host);
  const options = { container: host, timeout: 7000 };
  let current: View | undefined;
  let hold: { started: () => void; finished: Promise<void> } | undefined;
  const holdRead = (read: Read, teamId: string) => {
    const value = read(teamId);
    if (!hold) return value;
    const gate = hold;
    hold = undefined;
    gate.started();
    return Promise.all([value, gate.finished]).then(([snapshot]) => snapshot);
  };
  function holdNextRead() {
    let release!: () => void;
    const held = new Promise<void>((started) => {
      hold = {
        started,
        finished: new Promise<void>((resolve) => {
          release = resolve;
        }),
      };
    });
    return { held, release };
  }
  const control = (step: string) => observe(`working-drafts-${step}`, "");
  const rows = (matches: (view: View["state"]) => boolean, label: string) =>
    waitFor(
      () =>
        check(
          current && matches(current.state),
          `${label}: ${JSON.stringify(current?.state)}`,
        ),
      options,
    );
  const ordered = (addresses: string[]) =>
    rows(
      ({ value }) =>
        value?.drafts.map((row) => row.rootId ?? row.channelId).join() ===
        addresses.join(),
      "Unexpected working drafts",
    );
  const input = (field: HTMLTextAreaElement, message: string) =>
    flushSync(() => fireEvent.input(field, { target: { value: message } }));
  const click = (button: HTMLElement) =>
    flushSync(() => fireEvent.click(button));
  async function select(name: string) {
    const back = ui.queryByRole("button", { name: "Channels" });
    if (back) click(back);
    click(await ui.findByRole("button", { name }, options));
    return ui.findByRole<HTMLTextAreaElement>(
      "textbox",
      { name: `Message #${name}…` },
      options,
    );
  }
  flushSync(() =>
    root.render(
      <AccountTeamWindow
        serverUrl={serverUrl}
        userId={owner}
        language="en"
        threadReads={createThreadReadCoordination()}
        onSessionEnded={() => {
          throw Error("The signed draft window lost its session");
        }}
      >
        {(workspace) => (
          <Probe
            workspace={workspace}
            report={(view) => {
              current = view;
            }}
            holdRead={holdRead}
          />
        )}
      </AccountTeamWindow>,
    ),
  );
  try {
    await rows(
      ({ value, status }) =>
        status === "ready" &&
        value?.server.kind === "available" &&
        value.drafts.length === 0,
      "Confirmed cold empty list",
    );
    const town = await ui.findByRole<HTMLTextAreaElement>(
      "textbox",
      { name: "Message #Town Square…" },
      options,
    );
    input(town, "Local channel draft");
    await ordered([channel]);
    const main = (
      await ui.findByText("Release rehearsal discussion", {}, options)
    ).closest("article");
    check(main, "Could not find the thread root");
    click(within(main).getByRole("button", { name: /^Message actions/ }));
    click(
      await within(document.body).findByRole(
        "button",
        { name: "Reply in thread" },
        options,
      ),
    );
    const reply = await ui.findByRole<HTMLTextAreaElement>(
      "textbox",
      { name: "Reply in thread…" },
      options,
    );
    input(reply, "Local thread draft");
    await ordered([rootId, channel]);
    click(ui.getByRole("button", { name: "Close thread" }));

    const fileDraft = await select("Files");
    const fileComposer = fileDraft.closest<HTMLElement>(".draft-wrap");
    check(fileComposer && !fileDraft.value, "Expected an empty file composer");
    await invoke<void>("prepare_draft_picker_fixture", { choice: "fast" });
    click(within(fileComposer).getByRole("button", { name: "Attach a file" }));
    await ordered([fileChannel, rootId, channel]);
    check(
      current?.state.value?.drafts[0]?.fileCount === 1,
      "The picked file did not produce a draft",
    );
    click(
      await within(fileComposer).findByRole(
        "button",
        { name: /^(Remove|Cancel uploading) bridge-fast.txt$/ },
        options,
      ),
    );
    await ordered([rootId, channel]);
    await control("local");
    const townAgain = await select("Town Square");

    await control("saved");
    await control("burst");
    await ui.findByText("A live message during draft refresh", {}, options);
    await control("release");
    await rows(
      ({ value }) =>
        value?.drafts.some(
          (row) =>
            row.message === "Local channel draft" &&
            row.serverAlternative?.message === "Latest device edit",
        ) === true,
      "Local draft and the later remote alternative must agree",
    );
    await control("deleted");
    await rows(
      ({ value }) =>
        value?.drafts.some(
          (row) =>
            row.message === "Local channel draft" && !row.serverAlternative,
        ) === true,
      "Remote delete did not remove only the alternative",
    );

    const composer = townAgain.closest<HTMLElement>(".draft-wrap");
    check(composer, "Could not reopen the channel composer");
    click(within(composer).getByRole("button", { name: "Send message" }));
    await control("queued");
    await ordered([rootId]);
    await control("finish");
    await control("silent");

    const warm = holdNextRead();
    current?.reopen();
    await warm.held;
    check(
      current?.state.value?.drafts[0]?.rootId === rootId,
      "The first warm frame lost its thread draft",
    );
    warm.release();
    await rows(
      ({ value }) =>
        value?.drafts.some(
          (row) =>
            (row.serverAlternative?.message ?? row.message) ===
            "Notice missed until reopen",
        ) === true,
      "Reopen did not reconcile without an event",
    );
    await control("team-denied");
    const stale = holdNextRead();
    current?.reopen();
    await stale.held;
    await rows(
      ({ status, value }) => status === "forbidden" && value === null,
      "A confirmed team refusal must clear rows before held SQLite returns",
    );
    stale.release();
    await control("team-allowed");
    current?.reopen();
    await rows(
      ({ status, value }) =>
        status === "ready" &&
        value?.drafts.some((row) => row.rootId === rootId) === true,
      "A fresh catalog and signed observation must restore the preserved draft",
    );
    await control("disabled");
    current?.reopen();
    await rows(
      ({ value }) =>
        value?.server.kind === "disabled" &&
        value.drafts.length === 1 &&
        value.drafts[0]?.rootId === rootId,
      "Disabled sync must keep the local thread draft",
    );
    await control("verify");
  } finally {
    flushSync(() => root.unmount());
    host.remove();
  }
}
