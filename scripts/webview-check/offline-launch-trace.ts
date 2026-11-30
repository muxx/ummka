import { invoke } from "@tauri-apps/api/core";

type Trace = {
  observer: number;
  started: number;
  slot: number;
  rows: string[];
  timer: number;
  lastTick: number;
  longestGap: number;
};
let active: Trace | undefined;
const commands: Record<string, string> = {
  pending_channels_link: "inbox",
  read_installation_selection: "registry",
  get_current_account_id: "current",
  open_rest_connection: "connection",
  read_joined_teams: "teams",
  read_team_sidebar: "sidebar",
  read_workspace_settings: "policy",
  read_channel_window: "history",
  read_pending_posts: "outbox",
};

export async function startOfflineTrace(observer: number) {
  if (!import.meta.env.UMMKA_OFFLINE_TRACE) return;
  await invoke("trace_webview_check", {
    step: "native-cold-start",
    finished: true,
  });
  const started = performance.now();
  const trace: Trace = {
    observer,
    started,
    slot: 0,
    rows: [],
    timer: 0,
    lastTick: started,
    longestGap: 0,
  };
  trace.timer = window.setInterval(() => {
    const now = performance.now();
    trace.longestGap = Math.max(trace.longestGap, now - trace.lastTick);
    trace.lastTick = now;
  }, 250);
  active = trace;
}

export function stopOfflineTrace() {
  if (active) window.clearInterval(active.timer);
  const rows = traceRows();
  active = undefined;
  return rows;
}

export async function emitOfflineTrace(
  launch: "first" | "second",
  rows: string[],
) {
  await invoke("trace_webview_check", {
    step: "native-cold-end",
    finished: true,
  });
  for (const row of rows) {
    const encoded = row
      .toLowerCase()
      .replace(/[0-9]/gu, (digit) => "qwertyuiop"[Number(digit)])
      .replace(/[/:]/gu, "-")
      .replace(">", "-begin")
      .replace("<", "-done-")
      .replace("!", "-error-")
      .replaceAll(/[^a-z-]/gu, "");
    await invoke("trace_webview_check", {
      step: `offline-${launch}-${encoded}`,
      finished: true,
    });
  }
}

function traceRows() {
  if (!active) return;
  const now = performance.now();
  const longest = Math.round(
    Math.max(active.longestGap, now - active.lastTick),
  );
  return [
    ...active.rows,
    `${Math.round(now - active.started)}:0:heartbeat-gap-${longest}`,
  ];
}

function resultTag(command: string, result: unknown) {
  if (!result || typeof result !== "object")
    return result == null ? "none" : "value";
  const { selectedChannel, data, posts, teams } = result as {
    selectedChannel?: string;
    data?: { channels?: unknown[] };
    posts?: unknown[];
    teams?: unknown[];
  };
  switch (command) {
    case "sidebar":
      return `selected-${Boolean(selectedChannel)}/rooms-${data?.channels?.length ?? 0}`;
    case "history":
      return `rows-${posts?.length ?? "-"}`;

    case "teams":
      return `rows-${teams?.length ?? "-"}`;
    case "outbox":
      return `rows-${Array.isArray(result) ? result.length : "-"}`;
    default:
      return "ok";
  }
}

export function markOfflinePhase(
  phase: "mount" | "wait" | "deadline" | "rows",
) {
  if (active)
    active.rows.push(
      `${Math.round(performance.now() - active.started)}:0:${phase}`,
    );
}

export function traceOfflineInvoke<T>(
  name: string,
  input: unknown,
  forward: () => Promise<T>,
): Promise<T> {
  const trace = active;
  if (!trace || trace.rows.length > 80) return forward();
  const args = input as
    | {
        event?: string;
        rid?: number;
        query?: { collapsedThreads?: boolean; kind?: string };
      }
    | undefined;
  const command =
    name === "plugin:event|listen" && args?.event === "channels-link-available"
      ? "inbox-listen"
      : commands[name];
  if (!command) return forward();
  const attempt = ++trace.slot;
  const clock = () => Math.round(performance.now() - trace.started);
  const owner = args?.rid === trace.observer ? "observer" : "app";
  const query =
    name === "read_channel_window" && args?.query?.kind === "latest"
      ? `/latest/${Boolean(args.query.collapsedThreads)}`
      : "";
  trace.rows.push(`${clock()}:${attempt}:${command}:${owner}${query}>`);
  return forward().then(
    (result) => {
      trace.rows.push(`${clock()}:${attempt}<${resultTag(command, result)}`);
      return result;
    },
    (error: unknown) => {
      const tag = [
        "cancelled",
        "session_unavailable",
        "history_storage_unavailable",
        "unknown_connection",
      ].includes(String(error))
        ? String(error)
        : "error";
      trace.rows.push(`${clock()}:${attempt}!${tag}`);
      throw error;
    },
  );
}
