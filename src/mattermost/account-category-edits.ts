import {
  type ChannelsApi,
  ResponseError,
  type SidebarCategoryWithChannels,
} from "../../vendor/mattermost/index.js";
import { isMattermostId, normalizedCategoryName } from "./model-fields.ts";
import {
  checkedSidebarCategory,
  orderedSidebarCategories,
} from "./navigation-data.ts";

export class TeamCategoryReadDenied extends ResponseError {
  readonly teamId: string;
  constructor(teamId: string, error: ResponseError) {
    super(error.response, error.message);
    this.teamId = teamId;
  }
}

type Category = Required<SidebarCategoryWithChannels>;
type Change =
  | { field: "displayName"; value: string }
  | { field: "collapsed" | "muted"; value: boolean }
  | { field: "sorting"; value: "alpha" | "recent" | "manual" };
type ChannelPlacement = "menu" | { after: string | null };

function validChange(category: Category, change: Change) {
  switch (change.field) {
    case "displayName":
      return (
        category.type === "custom" &&
        typeof change.value === "string" &&
        change.value.length > 0
      );
    case "muted":
      return (
        category.type !== "direct_messages" && typeof change.value === "boolean"
      );
    case "collapsed":
      return typeof change.value === "boolean";
    case "sorting":
      return (
        change.value === "alpha" ||
        change.value === "recent" ||
        (change.value === "manual" && category.type !== "direct_messages")
      );
  }
}

function checkedPersonal(category: Category) {
  const personal =
    category.type === "custom"
      ? isMattermostId(category.id)
      : ["channels", "direct_messages", "favorites"].includes(category.type) &&
        category.id ===
          `${category.type}_${category.userId}_${category.teamId}`;
  if (!personal) throw new TypeError("Invalid personal sidebar category.");
  return category;
}

function orderedAfter(
  ids: string[],
  moving: ReadonlySet<string>,
  after: string | null,
) {
  const rest = ids.filter((id) => !moving.has(id));
  const index = after === null ? 0 : rest.indexOf(after) + 1;
  if (after !== null && index === 0)
    throw new TypeError("Unknown sidebar position.");
  return [...rest.slice(0, index), ...moving, ...rest.slice(index)];
}

function sameIds(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((id, i) => right[i] === id);
}

type Send = <T>(
  call: (
    scope: { userId: string; teamId: string },
    options: { signal: AbortSignal },
  ) => Promise<T>,
) => Promise<T>;
type PersonalCatalog = {
  ordered: Category[];
  owners: Map<string, string>;
  send: Send;
};

export function accountCategoryEdits(
  channels: ChannelsApi,
  userId: string,
  run: <T>(
    teamId: string,
    operation: (active: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ) => Promise<T>,
) {
  function withCatalog<T>(
    teamId: string,
    signal: AbortSignal | undefined,
    apply: (catalog: PersonalCatalog) => Promise<T>,
  ) {
    const scope = { userId: "me", teamId };
    return run(
      teamId,
      async (active) => {
        const send: Send = (call) => {
          active.throwIfAborted();
          return call(scope, { signal: active });
        };
        const full = await send(async (scope, options) => {
          const response = await channels.getSidebarCategoriesForTeamForUserRaw(
            scope,
            options,
          );
          if (response.raw.status !== 200)
            throw new TypeError("Incomplete Mattermost sidebar catalog.");
          return response.value();
        }).catch((error: unknown) => {
          if (
            error instanceof ResponseError &&
            [403, 404].includes(error.response.status)
          )
            throw new TeamCategoryReadDenied(teamId, error);
          throw error;
        });
        const ordered = orderedSidebarCategories(userId, teamId, full).map(
          checkedPersonal,
        );
        const owners = new Map<string, string>();
        for (const category of ordered) {
          for (const id of category.channelIds) {
            if (owners.has(id))
              throw new TypeError("Ambiguous sidebar channel.");
            owners.set(id, category.id);
          }
        }
        return apply({ ordered, owners, send });
      },
      signal,
    );
  }

  function existing(ordered: Category[], id: string) {
    const category = ordered.find((row) => row.id === id);
    if (!category) throw new TypeError("Unknown personal sidebar category.");
    return category;
  }

  function confirm(row: SidebarCategoryWithChannels, expected: Category) {
    const category = checkedPersonal(
      checkedSidebarCategory(userId, expected.teamId, row),
    );
    const acceptedIds = new Set(category.channelIds);
    if (
      category.id !== expected.id ||
      category.type !== expected.type ||
      category.sorting !== expected.sorting ||
      category.displayName !== expected.displayName ||
      category.muted !== expected.muted ||
      category.collapsed !== expected.collapsed ||
      acceptedIds.size !== category.channelIds.length ||
      expected.channelIds.some((id) => !acceptedIds.has(id))
    )
      throw new TypeError("Mattermost did not confirm the sidebar category.");
    return category;
  }

  return {
    updateSidebarCategory(
      teamId: string,
      categoryId: string,
      change: Change,
      signal?: AbortSignal,
    ) {
      const edit = { ...change };
      return withCatalog(teamId, signal, async ({ ordered, send }) => {
        const original = existing(ordered, categoryId);
        if (!validChange(original, edit))
          throw new TypeError("Unsupported sidebar category change.");
        if (
          edit.field === "displayName" &&
          ordered.some(
            (row) =>
              row.id !== categoryId &&
              row.type === "custom" &&
              normalizedCategoryName(row.displayName) ===
                normalizedCategoryName(edit.value),
          )
        )
          throw new TypeError("Sidebar category name is already in use.");
        const updated = { ...original, [edit.field]: edit.value };
        const response = await send((scope, options) =>
          channels.updateSidebarCategoryForTeamForUserRaw(
            { ...scope, categoryId, sidebarCategoryWithChannels: updated },
            options,
          ),
        );
        if (response.raw.status !== 200)
          throw new TypeError("Unexpected sidebar category status.");
        return confirm(await response.value(), updated);
      });
    },

    moveSidebarCategory(
      teamId: string,
      categoryId: string,
      after: string | null,
      signal?: AbortSignal,
    ) {
      return withCatalog(teamId, signal, async ({ ordered, send }) => {
        existing(ordered, categoryId);
        const ids = ordered.map((row) => row.id);
        const order = orderedAfter(ids, new Set([categoryId]), after);
        if (sameIds(ids, order)) return ids;
        const response = await send((scope, options) =>
          channels.updateSidebarCategoryOrderForTeamForUserRaw(
            { ...scope, requestBody: order },
            options,
          ),
        );
        const receipt = await response.value();
        if (
          response.raw.status !== 200 ||
          !Array.isArray(receipt) ||
          !sameIds(order, receipt)
        )
          throw new TypeError("Mattermost did not confirm the sidebar order.");
        return receipt;
      });
    },

    async moveSidebarChannels(
      teamId: string,
      categoryId: string,
      channelIds: readonly string[],
      placement: ChannelPlacement,
      signal?: AbortSignal,
    ) {
      const selected = [...channelIds];
      const moving = new Set(selected);
      if (
        !selected.length ||
        moving.size !== selected.length ||
        !selected.every(isMattermostId)
      )
        throw new TypeError("Invalid sidebar selection.");
      const after = placement === "menu" ? null : placement.after;
      return withCatalog(teamId, signal, async ({ ordered, owners, send }) => {
        const target = existing(ordered, categoryId);
        const sources = new Set(selected.map((id) => owners.get(id)));
        if (sources.has(undefined))
          throw new TypeError("Unknown sidebar channel.");
        const sameCategory = sources.size === 1 && sources.has(target.id);
        const automatic =
          target.sorting === "alpha" ||
          target.sorting === "recent" ||
          target.type === "direct_messages";
        const order = orderedAfter(target.channelIds, moving, after);
        if (
          sameCategory &&
          (placement === "menu" ||
            automatic ||
            sameIds(order, target.channelIds))
        )
          return;

        if (
          !sameCategory &&
          (target.type === "channels" || target.type === "direct_messages")
        ) {
          const rows = await send((scope, options) =>
            channels.getChannelsForTeamForUser(
              { ...scope, includeDeleted: true },
              options,
            ),
          );
          const permitted = new Set(
            rows
              .filter((row) =>
                target.type === "direct_messages"
                  ? (row.type === "D" || row.type === "G") && row.teamId === ""
                  : (row.type === "O" || row.type === "P") &&
                    row.teamId === teamId,
              )
              .map((row) => row.id),
          );
          if (selected.some((id) => !permitted.has(id)))
            throw new TypeError("Incompatible sidebar channel.");
        }
        const sorting =
          placement !== "menu" &&
          target.type !== "direct_messages" &&
          target.sorting === ""
            ? "manual"
            : target.sorting;
        const updated = [
          ...ordered
            .filter((row) => row.id !== target.id && sources.has(row.id))
            .map((row) => ({
              ...row,
              channelIds: row.channelIds.filter((id) => !moving.has(id)),
            })),
          { ...target, sorting, channelIds: order },
        ];
        const response = await send((scope, options) =>
          channels.updateSidebarCategoriesForTeamForUserRaw(
            { ...scope, sidebarCategoryWithChannels: updated },
            options,
          ),
        );
        const receipt = await response.value();
        if (
          response.raw.status !== 200 ||
          !Array.isArray(receipt) ||
          receipt.length !== updated.length
        )
          throw new TypeError("Mattermost did not confirm the sidebar move.");
        const byId = new Map(receipt.map((row) => [row.id, row]));
        for (const expected of updated) {
          const row = byId.get(expected.id);
          if (!row) throw new TypeError("Missing sidebar move confirmation.");
          const accepted = confirm(row, expected).channelIds;
          if (expected.id !== target.id) {
            if (accepted.some((id) => moving.has(id)))
              throw new TypeError(
                "Mattermost did not confirm the channels left in the source category.",
              );
          } else if (
            target.type !== "direct_messages" &&
            !sameIds(accepted, order)
          ) {
            throw new TypeError(
              "Mattermost did not confirm the channel order.",
            );
          }
        }
      });
    },
  };
}
