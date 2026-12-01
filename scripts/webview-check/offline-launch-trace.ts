import { invoke } from "@tauri-apps/api/core";

// Timing experiment for the first saved sidebar in the offline native fixture.
const deferredReads = new Set([
  "read_team_roles",
  "read_saved_profiles",
  "read_stored_command_catalog",
  "read_recent_emoji",
  "open_draft_file_workspace",
]);
type Trace = {
  sidebarGate: Promise<void>;
  releaseSidebar: () => void;
  observer: number;
  started: number;
  slot: number;
  rows: string[];
  timer: number;
  lastTick: number;
  longestGap: number;
  reachedRows: boolean;
};
let active: Trace | undefined;
const commands: Record<string, string> = {
  acknowledge_channel_notice: "cmdaa",
  acknowledge_channels_link: "cmdab",
  apply_channel_membership_change: "cmdac",
  begin_cached_post_observation: "cmdad",
  begin_channel_history_load: "cmdae",
  begin_channel_membership_change: "cmdaf",
  begin_channel_profile_load: "cmdag",
  begin_command_catalog_load: "cmdah",
  begin_composer_preference_write: "cmdai",
  begin_composer_preferences_read: "cmdaj",
  begin_conversation_visibility_write: "cmdak",
  begin_live_reaction_load: "cmdal",
  begin_own_post_history_change: "cmdam",
  begin_schedule_load: "cmdan",
  begin_schedule_verification: "cmdao",
  begin_server_draft_load: "cmdap",
  begin_sidebar_load: "cmdaq",
  begin_team_directory_load: "cmdar",
  begin_team_role_load: "cmdas",
  begin_workspace_policy_load: "cmdat",
  cancel_attachment_image: "cmdau",
  cancel_browser_sign_in: "cmdav",
  cancel_card_image_frame: "cmdaw",
  cancel_channel_history_load: "cmdax",
  cancel_channel_profile_load: "cmday",
  cancel_command_catalog_load: "cmdaz",
  cancel_composer_preferences_read: "cmdba",
  cancel_file_export: "cmdbb",
  cancel_original_acquisition: "cmdbc",
  cancel_original_viewer: "cmdbd",
  cancel_rest_request: "cmdbe",
  cancel_schedule_load: "cmdbf",
  cancel_server_draft_load: "cmdbg",
  cancel_sidebar_load: "cmdbh",
  cancel_team_directory_load: "cmdbi",
  cancel_team_role_load: "cmdbj",
  cancel_workspace_policy_load: "cmdbk",
  change_working_draft: "cmdbl",
  check_system_post_window: "cmdbm",
  choose_draft_files: "cmdbn",
  clear_working_server_draft: "cmdbo",
  close_cached_pdf: "cmdbp",
  close_card_image_view: "cmdbq",
  close_channel_observer: "cmdbr",
  close_draft_file_workspace: "cmdbs",
  close_post_edit_files: "cmdbt",
  close_rest_connection: "cmdbu",
  confirm_draft_file_upload_policy: "cmdbv",
  confirm_post_delivery: "cmdbw",
  confirm_schedule_attempt: "cmdbx",
  connect_installation: "cmdby",
  dismiss_pending_post: "cmdbz",
  end_composer_preference_write: "cmdca",
  end_conversation_visibility_write: "cmdcb",
  finish_cached_post_observation: "cmdcc",
  forget_installation: "cmdcd",
  forget_local_account: "cmdce",
  forget_team_search: "cmdcf",
  has_cached_original: "cmdch",
  list_account_ids: "cmdci",
  list_installations: "cmdcj",
  open_cached_pdf: "cmdck",
  open_card_image_view: "cmdcl",
  open_draft_file_workspace: "cmdcm",
  open_external_post_link: "cmdcn",
  open_post_edit_files: "cmdco",
  prepare_attachment_image: "cmdcr",
  prepare_card_image_frame: "cmdcs",
  prepare_channel_observer: "cmdct",
  prepare_draft_picker_fixture: "cmdcu",
  prepare_file_export: "cmdcv",
  prepare_original_acquisition: "cmdcw",
  prepare_original_viewer: "cmdcx",
  prepare_rest_request: "cmdcy",
  publish_command_catalog: "cmdcz",
  publish_schedule: "cmdda",
  publish_server_drafts: "cmddb",
  read_account_event_connection_id: "cmddc",
  read_attachment_image: "cmddd",
  read_cached_pdf_page: "cmdde",
  read_cached_pdf_page_size: "cmddf",
  read_card_image_frame: "cmddg",
  read_composer_draft: "cmddi",
  read_composer_preferences: "cmddj",
  read_conversation_visibility_version: "cmddk",
  read_draft_collection: "cmddl",
  read_draft_files: "cmddm",
  read_recent_emoji: "cmddq",
  read_recent_team_searches: "cmddr",
  read_rest_body: "cmdds",
  read_saved_post: "cmddt",
  read_saved_profiles: "cmddu",
  read_schedule_attempt: "cmddv",
  read_stored_command_catalog: "cmddw",
  read_stored_scheduled_posts: "cmddx",
  read_stored_synced_drafts: "cmddy",
  read_team_roles: "cmddz",
  read_working_drafts: "cmdeb",
  receive_original_acquisition: "cmded",
  record_post_refusal: "cmdee",
  record_schedule_attempt_missing: "cmdef",
  refuse_schedule_attempt: "cmdeg",
  release_channel_membership_change: "cmdeh",
  release_schedule_dispatch: "cmdei",
  remember_installation: "cmdej",
  remember_recent_emoji: "cmdek",
  remember_team_search: "cmdel",
  remove_draft_file: "cmdem",
  render_cached_pdf_region: "cmden",
  replace_sidebar_selection: "cmdeo",
  reserve_schedule_attempt: "cmdep",
  retire_delivered_posts: "cmdeq",
  retry_own_post_history_change: "cmder",
  retry_pending_post: "cmdes",
  run_channel_observer: "cmdet",
  save_attachment: "cmdeu",
  save_composer_draft: "cmdev",
  select_installation: "cmdew",
  select_joined_team: "cmdex",
  select_sidebar_channel: "cmdey",
  send_rest_request: "cmdez",
  set_channel_observer_active: "cmdfa",
  show_original_viewer: "cmdfb",
  sign_in_with_browser: "cmdfc",
  sign_out_account: "cmdfd",
  sign_out_on_device: "cmdfe",
  stage_composer_post: "cmdff",
  stage_draft_post_with_files: "cmdfg",
  start_draft_file_upload: "cmdfh",
  store_channel_history_changes: "cmdfi",
  store_channel_history_page: "cmdfj",
  store_channel_profiles: "cmdfk",
  store_composer_preference: "cmdfl",
  store_composer_preferences_read: "cmdfm",
  store_conversation_visibility: "cmdfn",
  store_live_reactions: "cmdfo",
  store_own_post_history_change: "cmdfp",
  store_team_directory: "cmdfq",
  store_team_roles: "cmdfr",
  store_team_sidebar: "cmdfs",
  store_workspace_policy: "cmdft",
  trace_webview_check: "cmdfu",
  transition_draft_command: "cmdfv",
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

export function startOfflineTrace(observer: number) {
  if (!import.meta.env.UMMKA_OFFLINE_TRACE) return;
  const started = performance.now();
  let releaseSidebar!: () => void;
  const sidebarGate = new Promise<void>((resolve) => {
    releaseSidebar = resolve;
  });
  const trace: Trace = {
    sidebarGate,
    releaseSidebar,
    observer,
    started,
    slot: 0,
    rows: [],
    timer: 0,
    lastTick: started,
    longestGap: 0,
    reachedRows: false,
  };
  trace.timer = window.setInterval(() => {
    const now = performance.now();
    trace.longestGap = Math.max(trace.longestGap, now - trace.lastTick);
    trace.lastTick = now;
  }, 250);
  active = trace;
}

export function stopOfflineTrace() {
  if (active) {
    window.clearInterval(active.timer);
    active.releaseSidebar();
  }
  const rows = traceRows();
  active = undefined;
  return rows;
}

export async function emitOfflineTrace(
  launch: "first" | "second",
  rows: string[],
) {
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
  if (active && (phase === "rows" || phase === "deadline"))
    active.reachedRows = true;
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
  if (!trace || trace.reachedRows || trace.rows.length >= 230) return forward();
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
  const call = () => {
    trace.rows.push(`${clock()}:${attempt}:${command}:${owner}${query}>`);
    return forward();
  };
  if (deferredReads.has(name)) trace.rows.push(`${clock()}:0:held-${command}`);
  const result = deferredReads.has(name)
    ? trace.sidebarGate.then(call)
    : call();
  if (name === "read_team_sidebar") {
    void result.then(trace.releaseSidebar, trace.releaseSidebar);
  }
  return result.then(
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
