import { waitFor, within } from "@testing-library/dom";
import { useLayoutEffect } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ChannelsWorkspace } from "../../src/channels/ChannelsWorkspace.tsx";
import { useScheduledPostList } from "../../src/channels/use-scheduled-post-list.ts";
import {
  AccountTeamWindow,
  type TeamWorkspace,
} from "../../src/entry/AccountTeamWindow.tsx";
import { createAccountDisplayLanguages } from "../../src/entry/account-display-language.ts";
import { emptyTeamSettingsVerifications } from "../../src/entry/team-settings-verifications.ts";
import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";
import { createThreadReadCoordination } from "../../src/mattermost/thread-read-coordination.ts";

const north = "t".repeat(26);
const south = "u".repeat(26);
const peerId = "b".repeat(26);
const appointment = "s".repeat(26);
const direct = "j".repeat(26);
const southId = "m".repeat(26);
const peerPost = "p".repeat(26);

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}

type View = ReturnType<typeof useScheduledPostList> & {
  workspace: TeamWorkspace;
};
type LocalRead = TeamWorkspace["connection"]["readStoredScheduledPosts"];
type GateLocalRead = (read: LocalRead, teamId: string) => ReturnType<LocalRead>;

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

function Probe({
  workspace,
  open,
  report,
  duringLocalRead,
}: {
  workspace: TeamWorkspace;
  open: boolean;
  report: (view: View | null) => void;
  duringLocalRead: GateLocalRead;
}) {
  const { connection } = workspace;
  useLayoutEffect(() => {
    const read = connection.readStoredScheduledPosts;
    connection.readStoredScheduledPosts = (teamId) =>
      duringLocalRead(read, teamId);
    return () => {
      connection.readStoredScheduledPosts = read;
    };
  }, [connection, duringLocalRead]);
  const schedule = useScheduledPostList(workspace, open);
  useLayoutEffect(() => {
    report({ workspace, ...schedule });
    return () => {
      report(null);
    };
  }, [workspace, schedule, report]);
  return (
    <ChannelsWorkspace
      teamVerifications={emptyTeamSettingsVerifications()}
      key={JSON.stringify([workspace.connection.rid, workspace.team.id])}
      workspace={workspace}
      language="en"
    />
  );
}

export async function checkOpenSchedule(
  origin: string,
  owner: string,
  observe: (step: string, detail: string) => Promise<void>,
) {
  const primary = `${origin}/schedule-observation`;
  const peer = `${origin}/schedule-observation-peer`;
  async function selectInitialTeam(server: string, user: string) {
    const account = await openAccountRestConnection(server, user);
    try {
      check(
        await account.refreshJoinedTeams(),
        "Could not confirm joined teams",
      );
      check(
        await account.selectJoinedTeam(north),
        "Could not save the initial selection",
      );
    } finally {
      await account.close();
    }
  }
  await selectInitialTeam(primary, owner);
  await selectInitialTeam(peer, peerId);

  const control = (op: string, detail = "") =>
    observe(`schedule-list-${op}`, detail);
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0;background:white;z-index:10000";
  document.body.append(host);
  const root = createRoot(host);
  const options = { container: host, timeout: 7000 };
  const threadReads = createThreadReadCoordination();
  const displayLanguages = createAccountDisplayLanguages();
  const originalOnline = Object.getOwnPropertyDescriptor(navigator, "onLine");
  const sessionEnded = () => {
    throw Error("The signed session ended during schedule observation");
  };
  let view: View | null = null;
  let frames: View["state"][] = [];
  let localGate:
    | {
        started: ReturnType<typeof deferred>;
        release: ReturnType<typeof deferred>;
      }
    | undefined;
  function holdNextLocalRead() {
    check(!localGate, "A local read is already held");
    frames = [];
    localGate = { started: deferred(), release: deferred() };
    return localGate;
  }
  const duringLocalRead: GateLocalRead = (read, teamId) => {
    const gate = localGate;
    if (!gate) return read(teamId);
    localGate = undefined;
    // The data still comes from the normal signed SQLite command. Hold the
    // completion seen by React before the observer can start a network read.
    const stored = read(teamId);
    gate.started.resolve();
    return Promise.all([stored, gate.release.promise]).then(([value]) => value);
  };
  const report = (current: View | null) => {
    view = current;
    if (current && current.state.status !== "closed")
      frames.push(current.state);
  };
  function screen(open: boolean, replacement = false) {
    flushSync(() =>
      root.render(
        <AccountTeamWindow
          serverUrl={replacement ? peer : primary}
          userId={replacement ? peerId : owner}
          language="en"
          displayLanguages={displayLanguages}
          threadReads={threadReads}
          onSessionEnded={sessionEnded}
        >
          {(workspace) => (
            <Probe
              workspace={workspace}
              open={open}
              report={report}
              duringLocalRead={duringLocalRead}
            />
          )}
        </AccountTeamWindow>,
      ),
    );
  }
  const phase = (
    expectation: (current: NonNullable<typeof view>) => boolean,
    message: string,
  ) =>
    waitFor(() => {
      check(
        view && expectation(view),
        `${message}: ${JSON.stringify(view?.state)}`,
      );
      return view;
    }, options);
  const ready = (
    id: string,
    status: NonNullable<typeof view>["state"]["status"],
    rows: string[],
  ) =>
    phase(
      (current) =>
        current.workspace.userId === id &&
        current.state.status === status &&
        current.state.rows.map((row) => row.id).join(",") === rows.join(","),
      "Unexpected schedule observation",
    );
  function appears(text: string, id: string) {
    return waitFor(() => {
      const post = host.querySelector(`[data-post-id="${id}"]`);
      check(
        post?.textContent?.includes(text),
        `Ordinary post missing from the open channel: ${text}`,
      );
    }, options);
  }
  function checkFirstLocalFrame(
    ids: string[],
    label: string,
    status = ids.length ? "refreshing" : "loading",
  ) {
    const first = frames[0];
    check(
      first &&
        first.rows.map(({ id }) => id).join(",") === ids.join(",") &&
        first.status === status,
      `${label}: ${JSON.stringify(first)}`,
    );
  }

  try {
    screen(false);
    await phase(
      ({ workspace }) =>
        workspace.policy.server.value?.scheduledPostsEnabled === true,
      "Missing signed policy",
    );
    await within(host).findByRole(
      "textbox",
      { name: "Message #Rehearsal…" },
      options,
    );
    await control("ready");
    screen(true);
    await control("arrived", "cold");
    const cold = await ready(owner, "refreshing", []);
    check(
      cold.state.team === null && cold.state.directChannels === null,
      "Cold schedule was shown as confirmed empty",
    );

    await control("change");
    await appears("Published while schedule GET is held.", "a".repeat(26));
    await control("count", "1");
    await control("release", "cold");
    const current = await ready(owner, "ready", [direct, appointment]);
    check(
      current.state.rows[1].scheduledAt === 5400,
      "The same row did not move to the new deadline",
    );
    await control("count", "2");

    screen(false);
    await ready(owner, "closed", []);
    await control("closed-events");
    await appears("Published while schedule is closed.", "z".repeat(26));
    await control("count", "2");
    const warmLocal = holdNextLocalRead();
    screen(true);
    await warmLocal.started.promise;
    checkFirstLocalFrame([direct, appointment], "Warm frame before SQLite");
    await ready(owner, "refreshing", [direct, appointment]);
    await control("count", "2");
    warmLocal.release.resolve();
    await control("arrived", "warm");
    await ready(owner, "refreshing", [direct, appointment]);
    await control("release", "warm");
    await ready(owner, "failed", [direct, appointment]);

    await control("delete");
    const empty = await ready(owner, "ready", []);
    check(
      empty.state.team?.length === 0 &&
        empty.state.directChannels?.length === 0,
      "Signed empty response was shown as unknown",
    );
    await control("count", "4");

    await control("reconcile");
    await ready(owner, "ready", [direct, appointment]);
    await control("count", "5");
    await control("more");
    await control("arrived", "switch-team");
    const workspace = (await ready(owner, "refreshing", [direct, appointment]))
      .workspace;
    const another = workspace.teamChoice.teams.find(
      (team) => team.id === south,
    );
    check(
      another && (await workspace.teamChoice.select(another)),
      "Could not switch the signed team",
    );
    await control("aborted", "switch-team");
    await control("arrived", "south");
    const partial = await ready(owner, "refreshing", [direct]);
    check(
      partial.workspace.team.id === south && partial.state.team === null,
      "A selected team received the previous team's rows",
    );
    await control("release", "south");
    await ready(owner, "ready", [direct, southId]);

    await control("more");
    await control("arrived", "disabled");
    await control("disable");
    (
      await ready(owner, "refreshing", [direct, southId])
    ).workspace.policy.retry();
    await ready(owner, "closed", []);
    await control("aborted", "disabled");
    await control("more");
    await control("count", "8");

    await control("enable");
    const revokedLocal = holdNextLocalRead();
    (await ready(owner, "closed", [])).workspace.policy.retry();
    await revokedLocal.started.promise;
    checkFirstLocalFrame([], "First frame after revoked policy");
    await ready(owner, "loading", []);
    await control("count", "8");
    revokedLocal.release.resolve();
    await control("arrived", "switch-account");
    const peerLocal = holdNextLocalRead();
    screen(true, true);
    await control("aborted", "switch-account");
    await peerLocal.started.promise;
    checkFirstLocalFrame([], "First frame of the replacement account");
    await ready(peerId, "loading", []);
    await control("count", "9");
    peerLocal.release.resolve();
    const replacement = await ready(peerId, "ready", [peerPost]);
    check(
      replacement.state.team?.[0].userId === peerId &&
        replacement.state.directChannels?.length === 0,
      "Replacement account inherited old data",
    );
    await control("count", "10");
    await control("peer-online");

    screen(false, true);
    await ready(peerId, "closed", []);
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value: false,
    });
    window.dispatchEvent(new Event("offline"));
    await phase(
      ({ workspace }) => !workspace.online,
      "The signed window stayed online",
    );
    const offlineLocal = holdNextLocalRead();
    screen(true, true);
    await offlineLocal.started.promise;
    checkFirstLocalFrame(
      [peerPost],
      "Offline warm frame before SQLite",
      "offline",
    );
    const offline = await ready(peerId, "offline", [peerPost]);
    await control("peer-offline");
    offlineLocal.release.resolve();
    await phase(
      ({ state }) =>
        state !== offline.state &&
        state.status === "offline" &&
        state.rows[0]?.id === peerPost,
      "The signed cache did not settle offline",
    );
    await control("count", "10");
  } finally {
    flushSync(() => root.unmount());
    if (originalOnline)
      Object.defineProperty(navigator, "onLine", originalOnline);
    else Reflect.deleteProperty(navigator, "onLine");
    host.remove();
  }
  await control("complete");
}
