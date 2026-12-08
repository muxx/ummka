import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { guardButtonActivation } from "../controls/button-activation.ts";
import {
  useDialogViewport,
  useModalDialog,
  WindowDialog,
} from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import {
  type ChannelProfile,
  type NameFormat,
  teammateName,
} from "../mattermost/channel-profiles.ts";
import { ContextPanelHeader } from "./ContextPanelHeader.tsx";
import { channelMemberManagementCopy } from "./channel-member-management-copy.ts";
import { ProfileAvatar } from "./ProfileAvatar.tsx";
import { initials } from "./profile-initials.ts";
import { SearchMark } from "./SearchMark.tsx";
import { useChannelListControls } from "./use-channel-list-controls.tsx";
import { useChannelListPages } from "./use-channel-list-pages.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

type Account = Pick<
  WorkspaceConnection,
  | "readChannelMemberCandidates"
  | "changeChannelMember"
  | "readChannelMemberState"
>;
const candidateId = (profile: ChannelProfile) => profile.id;

export function ChannelMemberPicker({
  account,
  channelId,
  teamId,
  language,
  nameFormat,
  allowed,
  online,
  close,
  changed,
  sessionIssue,
}: {
  account: Account;
  channelId: string;
  teamId: string;
  language: EntryLanguage;
  nameFormat: NameFormat;
  allowed: boolean;
  online: boolean;
  close: (refresh?: boolean) => void;
  changed: (message?: string) => void;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const t = channelMemberManagementCopy[language];
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const operation = useRef<AbortController | null>(null);
  const access = useRef({ allowed, online });
  useLayoutEffect(() => {
    access.current = { allowed, online };
  }, [allowed, online]);
  useLayoutEffect(() => () => operation.current?.abort(), []);
  useModalDialog(dialog, field);
  useDialogViewport(dialog);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(new Map<string, ChannelProfile>());
  const [added, setAdded] = useState(new Set<string>());
  const [unknown, setUnknown] = useState(new Set<string>());
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState({ message: "", retry: false });
  const cursors = useRef(new Map<number, string>());
  const term = query.trim();
  const reading = useChannelListPages({
    channelId,
    query: term,
    online: online && allowed,
    id: candidateId,
    sessionIssue,
    async load(page, signal) {
      const result = await account.readChannelMemberCandidates(
        teamId,
        channelId,
        term
          ? { kind: "search", term }
          : { kind: "page", page, cursor: cursors.current.get(page) },
        signal,
      );
      signal.throwIfAborted();
      if (!term) {
        if (page === 0) cursors.current.clear();
        if (result.nextPage !== null && result.nextCursor)
          cursors.current.set(result.nextPage, result.nextCursor);
      }
      return { page, rows: result.profiles, next: result.nextPage };
    },
  });
  const controls = useChannelListControls({
    reading,
    heading,
    scroll,
    search: field,
    automatic: false,
    online: online && allowed,
    language,
    copy: { more: t.more, loading: t.loading, denied: t.loadError },
    empty: { title: t.noCandidates },
  });
  const held = unknown.size > 0;
  const blocked = !online || (!held && !allowed) || !selected.size;
  function dismiss() {
    if (!operation.current) close(held);
  }
  async function submit() {
    if (operation.current || blocked) return;
    const controller = new AbortController();
    const { signal } = controller;
    operation.current = controller;
    setBusy(true);
    const targets = held ? [...unknown] : [...selected.keys()];
    const confirmed = new Set<string>();
    const unresolved = new Set(unknown);
    let stopped = "";
    try {
      for (const userId of targets) {
        if (
          signal.aborted ||
          !access.current.online ||
          (!held && !access.current.allowed)
        )
          break;
        const address = { channelId, userId };
        if (held) {
          const state = await account.readChannelMemberState(address, signal);
          if (state.kind === "member") confirmed.add(userId);
          else stopped = t.notApplied;
          unresolved.delete(userId);
          continue;
        }
        const result = await account.changeChannelMember(
          address,
          { kind: "add" },
          signal,
        );
        if (result.kind === "applied") confirmed.add(userId);
        else if (result.kind === "unconfirmed") {
          unresolved.add(userId);
          stopped = t.unconfirmed;
          break;
        } else if (result.kind === "unauthorized") {
          sessionIssue("unauthorized");
          stopped = t.permission;
          break;
        } else if (result.kind === "refused" && result.refusal.status === 403) {
          stopped = t.permission;
          break;
        } else stopped = t.failed;
      }
    } catch (error) {
      if (signal.aborted) return;
      const failure = workspaceFailure(error, "network");
      if (failure === "unauthorized" || failure === "session")
        sessionIssue(failure);
      stopped = held ? t.unconfirmed : t.failed;
    } finally {
      if (operation.current === controller) operation.current = null;
      if (!signal.aborted) setBusy(false);
    }
    if (signal.aborted) return;
    const result = t.added(confirmed.size, selected.size);
    if (confirmed.size)
      changed(confirmed.size === selected.size ? result : undefined);
    if (confirmed.size === selected.size) {
      close();
      return;
    }
    if (confirmed.size) reading.refresh();
    setSelected(new Map([...selected].filter(([id]) => !confirmed.has(id))));
    setAdded(new Set([...added, ...confirmed]));
    setUnknown(unresolved);
    setStatus({
      message: confirmed.size
        ? [result, stopped].filter(Boolean).join(" ")
        : stopped,
      retry: Boolean(stopped),
    });
  }
  const visible = reading.rows.filter((profile) => !added.has(profile.id));
  return createPortal(
    <WindowDialog
      ref={dialog}
      presentation="screen"
      className="modal-layout recipient-picker"
      aria-labelledby={title}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onBackdropDismiss={dismiss}
    >
      <ContextPanelHeader
        id={title}
        heading={heading}
        title={t.add}
        status={controls.headerStatus}
        dialog
        close={{ label: t.cancel, run: dismiss, disabled: busy, compact: true }}
      />
      <label className="recipient-picker__search">
        <SearchMark />
        <input
          ref={field}
          type="search"
          aria-label={t.search}
          placeholder={t.search}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      <div
        ref={scroll}
        className="modal-scroll recipient-picker__results"
        aria-busy={controls.loading || undefined}
      >
        {controls.top}
        {visible.map((profile) => {
          const name = teammateName(profile, nameFormat);
          return (
            <label
              key={profile.id}
              className="recipient-picker__row"
              data-channel-list-row={profile.id}
            >
              <input
                type="checkbox"
                checked={selected.has(profile.id)}
                disabled={busy || held || !allowed}
                onChange={(event) => {
                  const next = new Map(selected);
                  if (event.target.checked) next.set(profile.id, profile);
                  else next.delete(profile.id);
                  setSelected(next);
                }}
              />
              <span className="recipient-picker__avatar" aria-hidden="true">
                <ProfileAvatar profile={profile}>
                  {initials(name)}
                </ProfileAvatar>
              </span>
              <span className="recipient-picker__person">
                {name}
                <small>@{profile.username}</small>
              </span>
            </label>
          );
        })}
        {controls.bottom}
      </div>
      <footer className="recipient-picker__footer">
        <span role="status">
          {!allowed && !held
            ? t.permission
            : status.message || t.selected(selected.size)}
        </span>
        <button
          type="button"
          className="recipient-picker__primary"
          aria-disabled={busy || blocked || undefined}
          aria-busy={busy || undefined}
          onKeyDown={(event) => guardButtonActivation(event, busy || blocked)}
          onClick={() => void submit()}
        >
          {busy
            ? t.working
            : held
              ? t.check
              : status.retry
                ? t.retry
                : t.addSelected}
        </button>
      </footer>
    </WindowDialog>,
    document.body,
  );
}
