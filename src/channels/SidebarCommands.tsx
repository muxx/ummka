import {
  type ComponentProps,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { isAndroid } from "../build-platform.ts";
import { PromptDialog } from "../controls/WindowDialog.tsx";
import { threadBulkWaitMs } from "../mattermost/account-followed-threads.ts";
import type { LocalPending } from "../mattermost/account-membership.ts";
import type { JoinedTeam } from "../mattermost/joined-teams.ts";
import {
  type ChannelMembership,
  ChannelMembershipChanged,
} from "../mattermost/own-channel-membership.ts";
import { conversationLimits } from "../mattermost/sidebar-display-settings.ts";
import {
  channelUnreadCounts,
  managedSidebarChannelIds,
} from "../mattermost/sidebar-rows.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import { bulkReadCopy } from "./BulkReadConfirmation.tsx";
import { channelVisitsFor } from "./channel-visit.ts";
import { copyToClipboard } from "./post-action-scope.ts";
import {
  SidebarActionIcon,
  SidebarActionMenu,
  SidebarMenuItem,
} from "./SidebarActionMenu.tsx";
import {
  categoryNameLimit,
  sidebarCategoryCopy,
} from "./sidebar-category-copy.ts";
import { startConversationCopy } from "./start-conversation-copy.ts";
import { categoryNameKey } from "./use-custom-sidebar-categories.ts";
import {
  previewCategory,
  previewChannel,
  previewRead,
  type SidebarActions,
} from "./use-sidebar-actions.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import type { ReportWorkspaceFeedback } from "./WorkspaceFeedback.tsx";

export type SidebarCommandContext = {
  connection: WorkspaceConnection;
  team: JoinedTeam;
  serverUrl: string;
  online: boolean;
  catalogReady: boolean;
  collapsedThreads: boolean;
  separateUnreads: boolean;
  actions: SidebarActions;
  categoryNameTaken: (name: string, exceptId?: string) => boolean;
  snapshot: TeamSidebar | null;
  limit: number;
  report: ReportWorkspaceFeedback;
  sessionIssue: (issue: "unauthorized") => void;
};

type Category = TeamSidebar["data"]["categories"][number];
type Channel = TeamSidebar["data"]["channels"][number];
type Change = Parameters<WorkspaceConnection["updateSidebarCategory"]>[2];
type Action = Parameters<SidebarActions["run"]>[0];
type Page = "sort" | "show" | "rename" | "readAll" | "leave";

export function SidebarCommands({
  context,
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
  category?: Category;
  channel?: Channel;
  unread: boolean;
  quickActions?: (tiles: ReactNode, rows: ReactNode) => ReactNode;
  start?: (opener: HTMLButtonElement) => void;
}) {
  const { connection, team, online, limit, report } = context;
  const text = sidebarCategoryCopy[menu.language];
  const [selection, setPage] = useState<
    Exclude<Page, "readAll"> | { kind: "readAll"; channelIds: string[] }
  >();
  const page = typeof selection === "object" ? selection.kind : selection;
  const [focus, setFocus] = useState<string>();
  const [name, setName] = useState(category?.displayName ?? "");
  if (!online && page === "readAll") setPage(undefined);
  const dialog = useRef<HTMLDialogElement>(null);
  const confirming = page === "leave" || page === "readAll";
  const safeAction = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!confirming) return;
    const modal = dialog.current;
    modal?.showModal();
    safeAction.current?.focus({ preventScroll: true });
    return () => modal?.close();
  }, [confirming]);
  function close() {
    dialog.current?.close();
    menu.dismiss();
    menu.anchor()?.focus({ preventScroll: true });
  }
  function save(action: Action) {
    if (online && context.actions.run(action)) close();
  }
  function categoryKeys(change: Change["field"]) {
    if (!category) return [];
    return [
      category.id + ":" + change,
      ...(change === "muted"
        ? category.channelIds.map((id) => "mute:" + id)
        : []),
    ];
  }
  function edit(change: Change) {
    if (!category) return;
    const project = previewCategory(category.id, {
      [change.field]: change.value,
    });
    const members = new Set(category.channelIds);
    save({
      target: "team",
      keys:
        change.field === "displayName"
          ? [
              ...categoryKeys(change.field),
              categoryNameKey(category.displayName),
              categoryNameKey(change.value),
            ]
          : categoryKeys(change.field),
      preview: (data) => {
        const next = project(data);
        return change.field !== "muted"
          ? next
          : {
              ...next,
              channels: next.channels.map((room) =>
                members.has(room.id) ? { ...room, muted: change.value } : room,
              ),
            };
      },
      write: (signal) =>
        connection.updateSidebarCategory(team.id, category.id, change, signal),
    });
  }
  function leaveChannel() {
    if (!channel) return;
    const id = channel.id;
    let local: LocalPending | undefined;
    let departed = false;
    let confirmedAbsent = false;
    save({
      target: "team",
      keys: ["leave:" + id],
      departure: { channelId: id, confirmed: () => confirmedAbsent },
      preview: (data) => ({
        ...data,
        channels: data.channels.filter((row) => row.id !== id),
      }),
      async write(signal) {
        const result = await connection.changeOwnMembership(
          { kind: "channel", id, teamId: team.id },
          "leave",
          signal,
        );
        if (result.kind === "unauthorized")
          context.sessionIssue("unauthorized");
        if (result.kind === "refused" || result.kind === "unauthorized")
          return false;
        confirmedAbsent =
          result.kind === "applied" || result.kind === "localPending";
        departed = result.kind === "applied" && !("local" in result);
        if (result.kind === "localPending") local = result;
        return true;
      },
      async verify(signal, { catalog, report, language }, publish) {
        const membership = await connection.readOwnChannelMembership(
          team.id,
          id,
          signal,
        );
        signal.throwIfAborted();
        async function publishMembership(observed: ChannelMembership) {
          if (observed === "absent" && !confirmedAbsent) {
            confirmedAbsent = true;
            publish();
          }
          if (local) {
            const receipt = local;
            if (observed === "absent") {
              try {
                const result = await receipt.retryLocal();
                if (result.kind === "localPending") return false;
                departed = result.kind === "applied";
              } catch (error) {
                local = undefined; // retryLocal releases terminal receipts.
                throw error;
              }
            }
            await receipt.release();
            local = undefined;
          }
          if (observed === "member" || !departed) {
            if (
              !(await connection.reconcileChannelMembership(
                team.id,
                id,
                observed,
                signal,
              ))
            )
              return false;
            departed = observed === "absent";
          }
          if (
            !(await catalog.refresh(signal, undefined, {
              channelId: id,
              state: observed,
            }))
          )
            return false;
          return observed === "member"
            ? () => report(sidebarCategoryCopy[language].membershipActive)
            : true;
        }
        try {
          return await publishMembership(membership);
        } catch (error) {
          if (!(error instanceof ChannelMembershipChanged)) throw error;
          // The signed catalog saw a change since the preceding membership read.
          // Reconcile it before issuing a new sidebar ticket.
          return publishMembership(error.observed);
        }
      },
    });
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
  const rooms = context.snapshot?.data.channels ?? [];
  const readIds = channel
    ? [channel.id]
    : typeof selection === "object"
      ? selection.channelIds
      : categoryUnreads;
  const readKeys = [
    ...readIds.map((id) => "read:" + id),
    ...(category ? ["read-category:" + category.id] : []),
  ];
  const pendingRead = context.actions.blocked(readKeys);
  const pendingLeave =
    channel && context.actions.blocked(["leave:" + channel.id]);
  const check = (op: NonNullable<typeof pendingRead>) => {
    context.actions.retry(op);
    close();
  };
  const sharedRead = rooms.some(
    (room) =>
      readIds.includes(room.id) && (room.kind === "D" || room.kind === "G"),
  );
  const readTarget = sharedRead ? "conversation" : "team";
  const readBlocked = !context.catalogReady || !online;
  function markRead() {
    const visits = channelVisitsFor(connection);
    const selected = rooms.filter((row) => readIds.includes(row.id));
    const observed = context.snapshot?.memberOrders ?? {};
    let preview = previewRead(selected, observed);
    let confirmed: number | undefined;
    let partialReported = false;
    save({
      target: readTarget,
      keys: readKeys,
      preview: (data, snapshot) => preview(data, snapshot),
      retainPreview: () => confirmed !== undefined && confirmed > 0,
      receiptTimeout: threadBulkWaitMs,
      write: (signal, dispatch) =>
        visits.markChannels(
          readIds,
          async (keepReservation) => {
            signal.throwIfAborted();
            // Preceding post marks have settled. Keep the selected channels and
            // their message totals, but include member receipts before this write.
            const marks = visits.snapshot();
            const atSend = selected.map((room) => {
              const member = marks.get(room.id);
              if (
                !member ||
                BigInt(member.order) <= BigInt(observed[room.id] ?? 0)
              )
                return room;
              return { ...room, ...member.counts };
            });
            const receipt = await connection.recordChannelsRead(
              readIds,
              signal,
              () => {
                dispatch();
                keepReservation();
              },
            );
            confirmed = Object.keys(receipt.times).length;
            preview = previewRead(atSend, observed, receipt);
          },
          signal,
        ),
      async verify(signal, { catalog, report, language }) {
        if (
          category &&
          !partialReported &&
          confirmed !== undefined &&
          confirmed < readIds.length
        ) {
          report(bulkReadCopy[language].partial(confirmed, readIds.length));
          partialReported = true;
        }
        return visits.afterPending(() => {
          signal.throwIfAborted();
          return catalog.refresh(signal);
        }, readIds);
      },
    });
  }
  const blocked = !online;
  const returnToMenu = () => {
    setFocus(page);
    setPage(undefined);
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
        onClick={() =>
          setPage(
            target === "readAll"
              ? { kind: target, channelIds: categoryUnreads }
              : target,
          )
        }
      />
    );
  }
  if (confirming) {
    const leaving = page === "leave";
    const privateChannel = channel?.kind === "P";
    const title = leaving
      ? privateChannel
        ? text.privateLeaveTitle
        : text.leaveTitle
      : text.readAllTitle;
    const pending = leaving ? pendingLeave : pendingRead;
    return (
      <PromptDialog
        ref={dialog}
        presentation={leaving ? "alert" : "task"}
        className="directory-join-dialog archive-channel-dialog"
        aria-labelledby={menu.id + "-title"}
        aria-describedby={menu.id + "-detail"}
        heading={
          <>
            {isAndroid && !leaving && (
              <button
                type="button"
                className="directory-join-close"
                aria-label={text.back}
                onClick={returnToMenu}
              >
                <SidebarActionIcon name="back" />
              </button>
            )}
            <h2 id={menu.id + "-title"}>{title}</h2>
          </>
        }
        close={
          isAndroid &&
          !leaving && (
            <button
              type="button"
              className="directory-join-close"
              aria-label={text.close}
              onClick={close}
            >
              <SidebarActionIcon name="close" />
            </button>
          )
        }
        onCancel={(event) => {
          event.preventDefault();
          returnToMenu();
        }}
        cancel={
          <button type="button" ref={safeAction} onClick={returnToMenu}>
            {text.cancel}
          </button>
        }
        action={
          <button
            type="button"
            className={leaving && !pending ? "archive-action" : undefined}
            disabled={
              blocked ||
              (!leaving && !pending && readBlocked) ||
              Boolean(pending && pending.phase !== "retry")
            }
            onClick={() =>
              pending ? check(pending) : leaving ? leaveChannel() : markRead()
            }
          >
            {pending ? text.check : leaving ? text.leave : text.confirmRead}
          </button>
        }
      >
        <p id={menu.id + "-detail"} className="archive-channel-note">
          {leaving
            ? privateChannel
              ? text.privateLeave
              : text.publicLeave
            : menu.title}
        </p>
      </PromptDialog>
    );
  }
  let actions: ReactNode;
  if (page === "sort") {
    actions = (["alpha", "recent", "manual"] as const)
      .filter((mode) => mode !== "manual" || !direct)
      .map((mode) => (
        <SidebarMenuItem
          key={mode}
          icon={mode}
          label={text[mode]}
          current={sort === mode}
          disabled={
            blocked || !!context.actions.blocked([category?.id + ":sorting"])
          }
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
        disabled={blocked || !!context.actions.blocked(["limit"])}
        onClick={() =>
          save({
            target: "preferences",
            keys: ["limit"],
            limit: value,
            write: (signal) =>
              connection.updateSidebarDisplaySetting(
                { kind: "conversationLimit", value },
                signal,
              ),
            verify: async (signal, runtime) =>
              (await connection.refreshJoinedTeams(signal)) &&
              runtime.reloadPreferences(),
          })
        }
      />
    ));
  } else if (page === "rename" && category) {
    const value = name.trim();
    const taken = context.categoryNameTaken(value, category.id);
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
          />
        </label>
        {taken && <small role="alert">{text.unique}</small>}
        <button
          type="submit"
          disabled={
            blocked ||
            !!context.actions.blocked([category.id + ":displayName"]) ||
            !value ||
            taken ||
            value.length > categoryNameLimit
          }
        >
          {text.done}
        </button>
      </form>
    );
  } else if (category) {
    actions = (
      <>
        {!direct &&
          (!context.separateUnreads || pendingRead?.phase === "retry") &&
          (pendingRead?.phase === "retry" ? (
            <SidebarMenuItem
              icon="check"
              label={text.check}
              disabled={blocked}
              onClick={() => check(pendingRead)}
            />
          ) : (
            next(
              "readAll",
              "check",
              undefined,
              readBlocked || !!pendingRead || !categoryUnreads.length,
            )
          ))}
        {!direct && (
          <SidebarMenuItem
            icon="bell"
            label={category.muted ? text.unmuteCategory : text.muteCategory}
            disabled={
              blocked || !!context.actions.blocked(categoryKeys("muted"))
            }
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
        label={
          pendingRead?.phase === "retry"
            ? text.check
            : unread
              ? text.read
              : text.unread
        }
        disabled={
          blocked ||
          (!pendingRead && readBlocked) ||
          Boolean(pendingRead && pendingRead.phase !== "retry")
        }
        onClick={() => {
          if (pendingRead) return check(pendingRead);
          if (unread) return markRead();
          save({
            target: readTarget,
            keys: readKeys,
            preview: previewChannel(channel.id, {
              msgCount: Math.max(0, (channel.totalMsgCount ?? 0) - 1),
              msgCountRoot: Math.max(0, (channel.totalMsgCountRoot ?? 0) - 1),
            }),
            async write(signal) {
              const postId = await connection.readLatestChannelPostId(
                channel.id,
                context.collapsedThreads,
                signal,
              );
              if (!postId) return false;
              return connection.markPostUnread(
                channel.id,
                postId,
                signal,
                context.collapsedThreads,
              );
            },
          });
        }}
      />
    );
    const mute = (
      <SidebarMenuItem
        icon="bell"
        tile={Boolean(quickActions)}
        label={channel.muted ? text.unmute : text.mute}
        disabled={blocked || !!context.actions.blocked(["mute:" + channel.id])}
        onClick={() =>
          save({
            target: teamChannel ? "team" : "conversation",
            keys: ["mute:" + channel.id],
            preview: previewChannel(channel.id, { muted: !channel.muted }),
            write: (signal) =>
              connection.updateChannelNotifications(
                channel.id,
                { markUnread: channel.muted ? "all" : "mention" },
                signal,
              ),
          })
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
      (pendingLeave?.phase === "retry" ? (
        <SidebarMenuItem
          icon="check"
          label={text.check}
          disabled={blocked}
          onClick={() => check(pendingLeave)}
        />
      ) : (
        next("leave", "logout", undefined, !!pendingLeave)
      ));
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
      dialogRef={dialog}
      title={page ? titles[page] : menu.title}
      subtitle={page ? menu.title : menu.subtitle}
      dismiss={menu.dismiss}
      focus={
        page
          ? page === "rename"
            ? "name"
            : undefined
          : (focus ?? menu.focus ?? (channel ? "favorite" : undefined))
      }
      back={page ? returnToMenu : menu.back}
      key={page ?? "menu"}
    >
      {actions}
    </SidebarActionMenu>
  );
}
