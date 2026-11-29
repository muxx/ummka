import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
} from "react";
import { ResponseError } from "../../vendor/mattermost/index.js";
import type { EntryLanguage } from "../entry/language.ts";
import { sidebarCategoryName } from "../mattermost/sidebar-rows.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import {
  categoryNameLimit,
  sidebarCategoryCopy,
} from "./sidebar-category-copy.ts";
import type { SidebarCategoryCatalog } from "./use-sidebar-category-catalog.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

type Connection = Pick<
  WorkspaceConnection,
  "createCustomCategory" | "removeCustomCategory"
>;
type PickedRoom = { id: string; name: string };
type CategoryEdit =
  | {
      kind: "create";
      rooms: readonly PickedRoom[];
      moved: (ids: readonly string[]) => void;
    }
  | {
      kind: "delete";
      id: string;
      name: string;
      openRoom?: string;
      neighbour?: string;
    };
type Edit = CategoryEdit & {
  finish: (categoryId?: string) => void;
};
type Editor = {
  form: Edit;
  phase: "edit" | "sending" | "unknown" | "receipt" | "checking" | "found";
  error?: string;
  note?: string;
  operation?: Operation;
  found?: string;
};
type Operation = {
  form: Edit;
  name: string;
  readAfter: number;
  phase: "sending" | "confirming" | "unknown" | "checking";
  receipt?: Awaited<ReturnType<Connection["createCustomCategory"]>> | "removed";
};
type Notice = {
  message: string;
  shown: boolean;
  sequence: number;
};

function normalized(name: string) {
  return name.toLocaleLowerCase("ru-RU").replaceAll("ё", "е");
}

function operationKey(form: CategoryEdit, name: string) {
  return form.kind === "create" ? `name:${normalized(name)}` : `id:${form.id}`;
}

function categoryWithId(sidebar: TeamSidebar | null, id: string) {
  return sidebar?.data.categories.find(
    (row) => row.kind === "custom" && row.id === id,
  );
}

export function useCustomSidebarCategories({
  connection,
  teamId,
  online,
  denied,
  sidebar,
  confirmed,
  readRevision,
  readAttempt,
  catalog,
  language,
}: {
  connection: Connection;
  teamId: string;
  online: boolean;
  denied: boolean;
  sidebar: TeamSidebar | null;
  confirmed: TeamSidebar | null;
  readRevision: number;
  readAttempt: { readonly current: number };
  catalog: SidebarCategoryCatalog;
  language: EntryLanguage;
}) {
  const text = sidebarCategoryCopy[language];
  const owner = useMemo(
    () => ({
      connection,
      teamId,
      denied,
      controller: null as AbortController | null,
      editor: null as Editor | null,
      notice: null as Notice | null,
      operations: new Map<string, Operation>(),
    }),
    [connection, teamId, denied],
  );
  const [, repaint] = useReducer((n: number) => n + 1, 0);
  const context = useRef({
    catalog,
    online,
    sidebar,
    text,
    language,
  });
  useLayoutEffect(() => {
    context.current = {
      catalog,
      online,
      sidebar,
      text,
      language,
    };
  });

  useLayoutEffect(() => {
    if (owner.denied) return;
    const controller = new AbortController();
    owner.controller = controller;
    return () => {
      controller.abort();
      owner.controller = null;
    };
  }, [owner]);

  const notification = owner.notice;
  useEffect(() => {
    if (!notification?.shown) return;
    const timer = window.setTimeout(() => {
      if (owner.notice === notification) {
        owner.notice = { ...notification, shown: false };
        repaint();
      }
    }, 2600);
    return () => window.clearTimeout(timer);
  }, [notification, owner]);

  function notify(message: string, shown: boolean) {
    owner.notice = {
      message,
      shown,
      sequence: (owner.notice?.sequence ?? 0) + 1,
    };
    repaint();
  }

  function change(next: Editor | null) {
    owner.editor = next;
    repaint();
  }

  function finish(editor: Editor, focus?: string) {
    change(null);
    editor.form.finish(focus);
  }

  function reportResult(
    operation: Operation,
    message: string,
    focus?: string,
    moved?: readonly string[],
  ) {
    const open = owner.editor;
    if (moved?.length && operation.form.kind === "create")
      operation.form.moved(moved);
    if (open?.form === operation.form) finish(open, focus);
    notify(message, open?.form !== operation.form);
  }

  function settle(operation: Operation, saved: TeamSidebar) {
    const { form, name, receipt } = operation;
    const open = owner.editor?.form === form ? owner.editor : null;
    const t = context.current.text;
    if (receipt) {
      if (form.kind === "delete" && receipt === "removed") {
        if (categoryWithId(saved, form.id)) return false;
        owner.operations.delete(operationKey(form, name));
        reportResult(operation, t.removed(name), form.neighbour);
        return true;
      }
      if (
        form.kind !== "create" ||
        receipt === "removed" ||
        !categoryWithId(saved, receipt.id)
      )
        return false;
      const left = form.rooms
        .filter((room) => !receipt.channelIds.includes(room.id))
        .map((room) => room.name);
      owner.operations.delete(operationKey(form, name));
      reportResult(
        operation,
        t.created(name) + (left.length ? t.left(left) : ""),
        receipt.id,
        receipt.channelIds,
      );
      return true;
    }

    owner.operations.delete(operationKey(form, name));
    if (form.kind === "delete") {
      if (categoryWithId(saved, form.id)) {
        if (open) change({ form, phase: "edit", note: t.listStill(name) });
        else notify(t.listStill(name), true);
      } else {
        reportResult(operation, t.listRemoved(name), form.neighbour);
      }
      return true;
    }
    const found = saved.data.categories.find(
      (row) =>
        row.kind === "custom" &&
        normalized(row.displayName) === normalized(name),
    );
    const note = found ? t.listFound(name) : t.listMissing(name);
    if (open) {
      change(
        found
          ? { form, phase: "found", found: found.id, note }
          : { form, phase: "edit", note },
      );
    } else notify(note, true);
    return true;
  }

  function keepForRead(operation: Operation, failedRead = false) {
    if (operation.phase !== "unknown")
      operation.readAfter = readAttempt.current;
    operation.phase = "unknown";
    const open = owner.editor;
    const t = context.current.text;
    const creating = operation.form.kind === "create";
    const error = operation.receipt
      ? t.updateFailed
      : creating
        ? t.lostCreate(operation.name)
        : t.lostDelete;
    if (open?.form === operation.form) {
      change({
        form: operation.form,
        operation,
        phase: operation.receipt ? "receipt" : "unknown",
        error,
        note: failedRead && !operation.receipt ? t.checkFailed : undefined,
      });
    } else {
      const title = creating
        ? t.createdTitle(operation.name)
        : t.removedTitle(operation.name);
      notify(
        operation.receipt
          ? `${title}. ${error}`
          : failedRead
            ? t.checkFailed
            : error,
        true,
      );
    }
  }

  function confirmsReceipt(operation: Operation, saved: TeamSidebar) {
    const { receipt, form } = operation;
    if (!receipt) return true;
    if (receipt === "removed")
      return form.kind === "delete" && !categoryWithId(saved, form.id);
    return Boolean(categoryWithId(saved, receipt.id));
  }

  async function verify(operation: Operation, signal: AbortSignal) {
    try {
      const { catalog, online } = context.current;
      if (!online) throw new TypeError("No connection.", { cause: "network" });
      const saved = await catalog.refresh(signal, (snapshot) =>
        confirmsReceipt(operation, snapshot),
      );
      signal.throwIfAborted();
      if (saved && settle(operation, saved)) return;
    } catch (error) {
      if (context.current.catalog.failure(error, signal, true) === "closed")
        return;
    }
    keepForRead(operation, true);
  }

  async function send(operation: Operation, signal: AbortSignal) {
    const { form, name } = operation;
    try {
      if (form.kind === "create") {
        operation.receipt = await owner.connection.createCustomCategory(
          owner.teamId,
          name,
          form.rooms.map((room) => room.id),
          signal,
        );
      } else {
        await owner.connection.removeCustomCategory(
          owner.teamId,
          form.id,
          signal,
        );
        operation.receipt = "removed";
      }
    } catch (error) {
      const http =
        error instanceof ResponseError ? error.response.status : null;
      if (context.current.catalog.failure(error, signal) === "closed") return;
      if (http !== null && http >= 400 && http < 500 && http !== 408) {
        // A missing DELETE target is checked against the signed directory.
        if (http === 404 && form.kind === "delete") {
          operation.phase = "checking";
          await verify(operation, signal);
          return;
        }
        const currentCatalog = context.current.catalog;
        if (
          http === 403 &&
          form.kind === "create" &&
          form.rooms.length &&
          !(await currentCatalog.recheckAssignments(signal))
        )
          return;
        if (signal.aborted) return;
        owner.operations.delete(operationKey(form, name));
        const t = context.current.text;
        const error =
          form.kind === "delete"
            ? t.refusedDelete
            : form.rooms.some(({ id }) => currentCatalog.isManaged(id))
              ? t.managed
              : t.refusedCreate;
        if (owner.editor?.form === form) change({ form, phase: "edit", error });
        else
          notify(
            form.kind === "create"
              ? t.createFailed(name)
              : t.deleteFailed(name),
            true,
          );
      } else keepForRead(operation);
      return;
    }
    if (signal.aborted) return;
    operation.phase = "confirming";
    await verify(operation, signal);
  }

  const recover = useEffectEvent((saved: TeamSidebar, revision: number) => {
    for (const operation of owner.operations.values()) {
      if (operation.phase === "unknown" && revision > operation.readAfter)
        settle(operation, saved);
    }
  });
  useLayoutEffect(() => {
    if (online && confirmed && owner.controller)
      recover(confirmed, readRevision);
  }, [owner, online, readRevision, confirmed]);

  function check(editor: Editor, signal: AbortSignal) {
    const operation = editor.operation;
    if (operation?.phase !== "unknown") return;
    if (!context.current.online) {
      change({ ...editor, note: context.current.text.checkingOffline });
      return;
    }
    operation.phase = "checking";
    change({ ...editor, phase: "checking", error: undefined, note: undefined });
    void verify(operation, signal);
  }

  function submit(value: string) {
    const editor = owner.editor;
    const signal = owner.controller?.signal;
    if (!editor || !signal || signal.aborted) return;
    const { form, phase } = editor;
    const { sidebar, catalog, online, text, language } = context.current;
    if (phase === "sending" || phase === "checking") return;
    if (phase === "found") {
      finish(editor, editor.found);
      return;
    }
    if (
      phase === "receipt" ||
      (phase === "unknown" && form.kind === "create")
    ) {
      check(editor, signal);
      return;
    }
    const fail = (error: string) =>
      change({ ...editor, error, note: undefined });
    const name = form.kind === "create" ? value.trim() : form.name;
    const key = operationKey(form, name);
    const pending = owner.operations.get(key);
    if (
      pending?.phase === "unknown" &&
      (pending.receipt || form.kind === "create")
    ) {
      // The old operation owns the payload and any returned ID. A reopened
      // form can verify it using the new opener for focus.
      pending.form = { ...pending.form, finish: form.finish };
      change({ ...editor, form: pending.form });
      keepForRead(pending);
      return;
    }
    if (pending && pending.phase !== "unknown")
      return fail(
        form.kind === "create"
          ? text.pendingCreate(name)
          : text.pendingDelete(name),
      );
    if (form.kind === "create") {
      if (
        !name ||
        sidebar?.data.categories.some(
          (row) =>
            normalized(sidebarCategoryName(row, language)) === normalized(name),
        )
      )
        return fail(text.unique);
      if (name.length > categoryNameLimit)
        return fail(text.tooLong(name.length - categoryNameLimit));
    } else if (!categoryWithId(sidebar, form.id)) {
      finish(editor, form.neighbour);
      return;
    }
    if (!online)
      return fail(
        form.kind === "create" ? text.offlineCreate : text.offlineDelete,
      );
    if (!sidebar) return fail(text.unavailable);
    if (form.kind === "create" && form.rooms.length) {
      const access = catalog.movement(form.rooms.map((room) => room.id));
      if (access !== "allowed")
        return fail(access === "managed" ? text.managed : text.noRights);
      if (
        form.rooms.some(
          (room) =>
            !sidebar.data.channels.some(
              ({ id, deleteAt }) => id === room.id && deleteAt === 0,
            ),
        )
      )
        return fail(text.unavailable);
    }

    const operation: Operation = {
      form,
      name,
      phase: "sending",
      readAfter: readAttempt.current,
    };
    owner.operations.set(key, operation);
    change({ form, operation, phase: "sending" });
    void send(operation, signal);
  }

  return {
    notice: owner.notice,
    editor: owner.editor,
    open(form: Edit) {
      if (owner.controller) change({ form, phase: "edit" });
    },
    submit,
    dismiss(back: boolean) {
      const editor = owner.editor;
      if (!editor) return;
      change(null);
      if (!back) editor.form.finish();
    },
  };
}

export type CustomSidebarCategories = ReturnType<
  typeof useCustomSidebarCategories
>;
