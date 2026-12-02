import {
  type ComponentProps,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { LocalPending } from "../mattermost/account-membership.ts";
import type { JoinedTeam } from "../mattermost/joined-teams.ts";
import { conversationLimits } from "../mattermost/sidebar-display-settings.ts";
import {
  channelUnreadCounts,
  managedSidebarChannelIds,
} from "../mattermost/sidebar-rows.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import { copyToClipboard } from "./post-action-scope.ts";
import { SidebarActionMenu, SidebarMenuItem } from "./SidebarActionMenu.tsx";
import {
  categoryNameLimit,
  sidebarCategoryCopy,
} from "./sidebar-category-copy.ts";
import { startConversationCopy } from "./start-conversation-copy.ts";
import { categoryNameTaken } from "./use-custom-sidebar-categories.ts";
import type { SidebarCategoryCatalog } from "./use-sidebar-category-catalog.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import type { ReportWorkspaceFeedback } from "./WorkspaceFeedback.tsx";

export type SidebarCommandContext = {
  connection: WorkspaceConnection;
  team: JoinedTeam;
  serverUrl: string;
  online: boolean;
  collapsedThreads: boolean;
  snapshot: TeamSidebar | null;
  limit: number;
  report: ReportWorkspaceFeedback;
  sessionIssue: (issue: "unauthorized") => void;
};

type Category = TeamSidebar["data"]["categories"][number];
type Channel = TeamSidebar["data"]["channels"][number];
type Change = Parameters<WorkspaceConnection["updateSidebarCategory"]>[2];
type Readback = (signal: AbortSignal) => Promise<unknown>;
type Page = "sort" | "show" | "rename" | "readAll" | "leave";

export function SidebarCommands({
  context,
  catalog,
  category,
  channel,
  unread,
  start,
  children,
  quickActions,
  ...menu
}: Omit<ComponentProps<typeof SidebarActionMenu>, "children"> & {
  children?: ReactNode;
  context: SidebarCommandContext;
  catalog: SidebarCategoryCatalog;
  category?: Category;
  channel?: Channel;
  unread: boolean;
  quickActions?: (tiles: ReactNode, rows: ReactNode) => ReactNode;
  start?: (opener: HTMLButtonElement) => void;
}) {
  const { connection, team, online, limit, report } = context;
  const text = sidebarCategoryCopy[menu.language];
  const [page, setPage] = useState<Page>();
  const [focus, setFocus] = useState<string>();
  const [name, setName] = useState(category?.displayName ?? "");
  const [failure, setFailure] = useState(false);
  const [retryRead, setRetryRead] = useState<Readback>();
  const [busy, setBusy] = useState(false);
  const running = useRef<AbortController | null>(null);
  const receipt = useRef<LocalPending | null>(null);
  const [checkLeave, setCheckLeave] = useState(false);
  useLayoutEffect(
    () => () => {
      running.current?.abort();
      void receipt.current?.release().catch(() => {});
    },
    [],
  );
  function close() {
    menu.dismiss();
    menu.anchor()?.focus({ preventScroll: true });
  }
  async function save(
    write: ((signal: AbortSignal) => Promise<unknown>) | undefined,
    read: Readback = catalog.refresh,
  ) {
    if (!online || running.current) return;
    const owner = new AbortController();
    running.current = owner;
    setBusy(true);
    setFailure(false);
    let confirmed = !write;
    try {
      if (write) await write(owner.signal);
      confirmed = true;
      owner.signal.throwIfAborted();
      if (!(await read(owner.signal)))
        throw Error("Sidebar refresh was superseded");
      if (!owner.signal.aborted) close();
    } catch (error) {
      if (catalog.failure(error, owner.signal) !== "closed") {
        if (confirmed) setRetryRead(() => read);
        setFailure(true);
      }
    } finally {
      running.current = null;
      if (!owner.signal.aborted) setBusy(false);
    }
  }
  function edit(change: Change) {
    if (category)
      void save((signal) =>
        connection.updateSidebarCategory(team.id, category.id, change, signal),
      );
  }
  async function leaveChannel(signal: AbortSignal) {
    if (!channel) return;
    if (!checkLeave) {
      const result = await connection.changeOwnMembership(
        { kind: "channel", id: channel.id, teamId: team.id },
        "leave",
        signal,
      );
      signal.throwIfAborted();
      if (result.kind === "unauthorized") {
        context.sessionIssue("unauthorized");
        signal.throwIfAborted();
        throw Error("Session expired");
      }
      if (result.kind === "refused") throw Error("Membership change refused");
      setCheckLeave(true);
      if (result.kind === "localPending") {
        receipt.current = result;
        throw Error("Local membership receipt pending");
      }
    } else if (receipt.current) {
      const local = receipt.current;
      if ((await local.retryLocal()).kind === "localPending")
        throw Error("Local membership receipt pending");
      await local.release();
      receipt.current = null;
    }
    const membership = await connection.readOwnChannelMembership(
      team.id,
      channel.id,
      signal,
    );
    signal.throwIfAborted();
    if (membership === "member") report(text.membershipActive);
  }
  const direct = category?.kind === "direct_messages";
  const sort =
    category?.sorting === "manual" || category?.sorting === "recent"
      ? category.sorting
      : "alpha";
  const managedIds = managedSidebarChannelIds(
    context.snapshot?.data.categories ?? [],
  );
  const categoryIds = new Set(category?.channelIds);
  const categoryUnreads =
    category && !direct
      ? (context.snapshot?.data.channels ?? [])
          .filter(
            (room) =>
              categoryIds.has(room.id) &&
              !managedIds.has(room.id) &&
              !room.deleteAt &&
              channelUnreadCounts(room, context.collapsedThreads).unread,
          )
          .map((room) => room.id)
      : [];
  const blocked = busy || !online;
  const returnToMenu = () => {
    if (!busy) {
      setFocus(page);
      setPage(undefined);
    }
  };
  const titles = {
    sort: text.sort,
    show: text.show,
    rename: text.rename,
    readAll: text.readAll,
    leave: text.leave,
  };
  function next(
    target: Page,
    icon: ComponentProps<typeof SidebarMenuItem>["icon"],
    detail?: string,
    disabled = false,
  ) {
    return (
      <SidebarMenuItem
        icon={icon}
        option={target}
        destructive={target === "leave"}
        label={titles[target]}
        detail={detail}
        disabled={disabled || blocked}
        onClick={() => setPage(target)}
      />
    );
  }
  let actions: ReactNode;
  if (retryRead) {
    actions = (
      <SidebarMenuItem
        icon="check"
        option="check"
        label={text.check}
        disabled={blocked}
        onClick={() => void save(undefined, retryRead)}
      />
    );
  } else if (page === "sort") {
    actions = (["alpha", "recent", "manual"] as const)
      .filter((mode) => mode !== "manual" || !direct)
      .map((mode) => (
        <SidebarMenuItem
          key={mode}
          icon={mode}
          label={text[mode]}
          current={sort === mode}
          disabled={blocked}
          onClick={() =>
            sort === mode ? close() : edit({ field: "sorting", value: mode })
          }
        />
      ));
  } else if (page === "show") {
    actions = conversationLimits.map((value) => (
      <SidebarMenuItem
        key={value}
        icon="group"
        label={String(value)}
        current={limit === value}
        disabled={blocked}
        onClick={() => {
          void save(
            (signal) =>
              connection.updateSidebarDisplaySetting(
                { kind: "conversationLimit", value },
                signal,
              ),
            (signal) => connection.refreshJoinedTeams(signal),
          );
        }}
      />
    ));
  } else if (page === "rename" && category) {
    const value = name.trim();
    const taken = categoryNameTaken(
      context.snapshot?.data.categories ?? [],
      value,
      menu.language,
      category.id,
    );
    actions = (
      <form
        className="sidebar-rename"
        onSubmit={(event) => {
          event.preventDefault();
          if (value && !taken && value.length <= categoryNameLimit)
            edit({ field: "displayName", value });
        }}
      >
        <label>
          {text.name}
          <input
            data-sidebar-menu-option="name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            maxLength={categoryNameLimit}
            disabled={busy}
          />
        </label>
        {taken && <small role="alert">{text.unique}</small>}
        <button
          type="submit"
          disabled={
            blocked || !value || taken || value.length > categoryNameLimit
          }
        >
          {text.done}
        </button>
      </form>
    );
  } else if (
    (page === "readAll" && category) ||
    (page === "leave" && channel)
  ) {
    actions = (
      <>
        {page === "leave" && channel?.kind === "P" && (
          <p className="sidebar-confirm-note">{text.privateLeave}</p>
        )}
        <SidebarMenuItem
          icon="back"
          label={text.cancel}
          onClick={returnToMenu}
          disabled={busy}
        />
        <SidebarMenuItem
          icon={page === "leave" ? "logout" : "check"}
          label={page === "leave" && checkLeave ? text.check : titles[page]}
          disabled={blocked}
          onClick={() => {
            if (page === "readAll" && category)
              void save((signal) =>
                connection.markChannelsRead(categoryUnreads, signal),
              );
            if (page === "leave" && channel) void save(leaveChannel);
          }}
        />
      </>
    );
  } else if (category) {
    actions = (
      <>
        {!direct &&
          next("readAll", "check", undefined, !categoryUnreads.length)}
        {!direct && (
          <SidebarMenuItem
            icon="bell"
            label={category.muted ? text.unmuteCategory : text.muteCategory}
            disabled={blocked}
            onClick={() => edit({ field: "muted", value: !category.muted })}
          />
        )}
        {category.kind === "custom" && next("rename", "edit")}
        {next("sort", sort, text[sort])}
        {direct && next("show", "group", String(limit))}
        {direct && (
          <SidebarMenuItem
            icon="chat"
            label={startConversationCopy[menu.language].action}
            onClick={() => {
              const opener = menu.anchor();
              close();
              if (opener) start?.(opener);
            }}
          />
        )}
        {children}
      </>
    );
  } else if (channel) {
    const teamChannel = channel.kind === "O" || channel.kind === "P";
    const read = (
      <SidebarMenuItem
        icon="check"
        label={unread ? text.read : text.unread}
        disabled={blocked}
        onClick={() =>
          void save(async (signal) => {
            if (unread)
              return connection.markChannelsRead([channel.id], signal);
            const postId = await connection.readLatestChannelPostId(
              channel.id,
              context.collapsedThreads,
              signal,
            );
            if (!postId) throw Error("No accessible post to mark unread");
            return connection.markPostUnread(channel.id, postId, signal);
          })
        }
      />
    );
    const mute = (
      <SidebarMenuItem
        icon="bell"
        tile={Boolean(quickActions)}
        label={channel.muted ? text.unmute : text.mute}
        disabled={blocked}
        onClick={() =>
          void save((signal) =>
            connection.updateChannelNotifications(
              channel.id,
              { markUnread: channel.muted ? "all" : "mention" },
              signal,
            ),
          )
        }
      />
    );
    const link = teamChannel && (
      <SidebarMenuItem
        icon="link"
        tile={Boolean(quickActions)}
        label={text.copyLink}
        onClick={() => {
          const url = new URL(
            encodeURIComponent(team.name) +
              "/channels/" +
              encodeURIComponent(channel.name),
            context.serverUrl.replace(/\/?$/, "/"),
          );
          void copyToClipboard(
            url.href,
            () => !connection.lifetime.aborted,
          ).then(
            (copied) => {
              if (copied) report(text.copied);
            },
            () => report(text.copyFailed),
          );
          close();
        }}
      />
    );
    const leave =
      teamChannel &&
      channel.name !== "town-square" &&
      !channel.groupConstrained &&
      next("leave", "logout");
    actions = quickActions ? (
      quickActions(
        <>
          {mute}
          {link}
        </>,
        <>
          {read}
          {leave}
        </>,
      )
    ) : (
      <>
        {read}
        {mute}
        {children}
        {link}
        {leave}
      </>
    );
  } else actions = children;
  return (
    <SidebarActionMenu
      {...menu}
      busy={busy}
      title={page ? titles[page] : menu.title}
      subtitle={page ? menu.title : menu.subtitle}
      dismiss={() => {
        if (!busy) menu.dismiss();
      }}
      focus={
        page
          ? page === "rename"
            ? "name"
            : undefined
          : (focus ?? menu.focus ?? (channel ? "favorite" : undefined))
      }
      back={retryRead ? undefined : page ? returnToMenu : menu.back}
      key={retryRead ? "check" : (page ?? "menu")}
    >
      {actions}
      {failure && (
        <p className="sidebar-category-editor__error" role="alert">
          {retryRead
            ? text.checkFailed
            : checkLeave
              ? text.checkMembership
              : text.commandFailed}
        </p>
      )}
    </SidebarActionMenu>
  );
}
