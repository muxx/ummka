import type { ChannelMember } from "../../vendor/mattermost/index.js";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";
import type { loadTeamDirectory } from "./navigation-data.ts";

function amount(value: number | undefined) {
  if (value === undefined) return null;
  if (!isMattermostTime(value, 0))
    throw new TypeError("Invalid Mattermost sidebar counter or time.");
  return value;
}

export function projectChannelTotals(channel: {
  totalMsgCount?: number;
  totalMsgCountRoot?: number;
}) {
  return {
    totalMsgCount: amount(channel.totalMsgCount),
    totalMsgCountRoot: amount(channel.totalMsgCountRoot),
  };
}

export function projectMemberCounts(m: ChannelMember) {
  return {
    lastViewedAt: amount(m.lastViewedAt),
    msgCount: amount(m.msgCount),
    msgCountRoot: amount(m.msgCountRoot),
    mentionCount: amount(m.mentionCount),
    mentionCountRoot: amount(m.mentionCountRoot),
    urgentMentionCount: amount(m.urgentMentionCount),
  };
}

export type ChannelVisitReceipt = {
  channelId: string;
  order: string;
  counts: ReturnType<typeof projectMemberCounts>;
  totals?: {
    order: string;
    counts: Pick<SavedChannel, "totalMsgCount" | "totalMsgCountRoot">;
  };
};

export type ChannelMemberObservation = {
  channelId: string;
  confirm: (mark: ChannelVisitReceipt) => void;
};

export function projectTeamSidebar({
  channels,
  categories,
}: Awaited<ReturnType<typeof loadTeamDirectory>>) {
  return {
    channels: channels.map(({ channel: c, membership: m }) => {
      if (
        !isMattermostId(c.id) ||
        !c.type ||
        (c.groupConstrained != null &&
          typeof c.groupConstrained !== "boolean") ||
        (c.shared != null && typeof c.shared !== "boolean") ||
        c.name === undefined ||
        c.displayName === undefined ||
        !isMattermostTime(c.deleteAt, 0)
      )
        throw new TypeError("Invalid Mattermost channel identity.");
      return {
        id: c.id,
        kind: c.type,
        name: c.name,
        displayName: c.displayName,
        header: c.header ?? "",
        purpose: c.purpose ?? "",
        createAt: amount(c.createAt),
        deleteAt: c.deleteAt,
        shared: c.shared === true,
        groupConstrained: c.groupConstrained === true,
        lastPostAt: amount(c.lastPostAt),
        lastRootPostAt: amount(c.lastRootPostAt),
        ...projectChannelTotals(c),
        ...projectMemberCounts(m),
        muted: m.notifyProps?.markUnread === "mention",
        ...(m.roles === undefined ? {} : { roles: m.roles }),
      };
    }),
    categories: categories.map((c) => {
      if (
        !c.id ||
        c.displayName === undefined ||
        !c.type ||
        !Array.isArray(c.channelIds) ||
        c.sorting === undefined ||
        c.collapsed === undefined ||
        c.muted === undefined
      )
        throw new TypeError("Invalid Mattermost sidebar category.");
      return {
        id: c.id,
        kind: c.type,
        displayName: c.displayName,
        sorting: c.sorting,
        collapsed: c.collapsed,
        muted: c.muted,
        channelIds: c.channelIds,
      };
    }),
  };
}
type FreshSidebar = ReturnType<typeof projectTeamSidebar>;
type SavedChannel = Omit<
  FreshSidebar["channels"][number],
  "shared" | "groupConstrained"
> & {
  shared?: boolean;
  groupConstrained?: boolean;
};

export type SidebarSelectionDestination =
  | { kind: "initial" }
  | { kind: "channel"; channelId: string }
  | { kind: "list" };

export type SidebarSelection = SidebarSelectionDestination & {
  version: string;
};

export type SidebarSelectionReceipt = {
  previous: SidebarSelectionDestination;
  version: string;
};

export type TeamSidebar = {
  memberOrders?: Record<string, string>;
  totalOrders?: Record<string, string>;
  data: { categories: FreshSidebar["categories"]; channels: SavedChannel[] };
  selectedChannel: string | null;
  selection?: SidebarSelection;
};

export function personalReadReceipts(sidebar: TeamSidebar | null) {
  const receipts: ChannelVisitReceipt[] = [];
  if (!sidebar?.memberOrders) return receipts;
  for (const room of sidebar.data.channels) {
    if (room.kind !== "D" && room.kind !== "G") continue;
    const order = sidebar.memberOrders[room.id];
    if (order === undefined) continue;
    receipts.push(
      channelReadReceipt({
        channel: room,
        memberOrder: order,
        totalOrder: sidebar.totalOrders?.[room.id],
      }),
    );
  }
  return receipts;
}

export type StoredTeamSidebar = TeamSidebar & {
  selection: SidebarSelection;
  selectionSettings?: import("./workspace-preferences.ts").SavedWorkspaceSettings;
};

export function channelReadReceipt({
  channel: room,
  memberOrder: order,
  totalOrder,
}: {
  channel: SavedChannel;
  memberOrder: string;
  totalOrder?: string;
}): ChannelVisitReceipt {
  const {
    lastViewedAt,
    msgCount,
    msgCountRoot,
    mentionCount,
    mentionCountRoot,
    urgentMentionCount,
  } = room;
  return {
    channelId: room.id,
    ...(totalOrder !== undefined && {
      totals: {
        order: totalOrder,
        counts: {
          totalMsgCount: room.totalMsgCount,
          totalMsgCountRoot: room.totalMsgCountRoot,
        },
      },
    }),
    order,
    counts: {
      lastViewedAt,
      msgCount,
      msgCountRoot,
      mentionCount,
      mentionCountRoot,
      urgentMentionCount,
    },
  };
}
