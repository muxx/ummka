import {
  type ReactNode,
  type RefObject,
  useMemo,
  useRef,
  useState,
} from "react";
import type { EntryLanguage } from "../entry/language.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import {
  DirectoryPosition,
  type DirectoryVisit,
  useDirectoryStart,
} from "./DirectoryPosition.tsx";
import {
  DirectoryChannelRow,
  DirectoryMembershipState,
  DirectorySearch,
  directoryCopy,
} from "./DirectorySurface.tsx";
import { ListLoading } from "./ListLoading.tsx";
import { PanelState } from "./PanelState.tsx";
import { workspaceCopy } from "./workspace-copy.ts";
import type { WorkspaceRead } from "./workspace-data.ts";

const compareNames = new Intl.Collator().compare;

function folded(value: string) {
  return value.toLowerCase().replaceAll("ё", "е");
}

export function JoinedChannelDirectory({
  state,
  canBrowse = false,
  language,
  choose,
  retry,
  initial,
  scroll,
  visible,
  createAction,
}: {
  state: WorkspaceRead<TeamSidebar>;
  canBrowse?: boolean;
  language: EntryLanguage;
  choose: (channelId: string) => void;
  retry: () => void;
  initial?: DirectoryVisit;
  scroll: RefObject<HTMLDivElement | null>;
  visible: boolean;
  createAction?: ReactNode;
}) {
  const text = directoryCopy[language],
    workspace = workspaceCopy[language];
  const region = useRef<HTMLElement>(null);
  const emptyHeading = useRef<HTMLHeadingElement>(null);
  const [input, setInput] = useState(initial?.filter ?? "");
  const channels = state.value?.data.channels;
  const rows = useMemo(() => {
    return (channels ?? [])
      .filter((c) => c.kind === "O" || c.kind === "P")
      .map((c) => ({
        id: c.id,
        channel: c,
        title: c.displayName || c.name,
        key: folded(c.displayName || c.name),
        handle: folded(c.name),
      }))
      .sort((a, b) => compareNames(a.title, b.title));
  }, [channels]);
  const query = folded(input.trim().replace(/^#/, ""));
  const matches = useMemo(
    () =>
      query
        ? rows.filter((r) => r.key.includes(query) || r.handle.includes(query))
        : rows,
    [rows, query],
  );
  const { status } = state;
  const denied =
    status === "forbidden" || status === "unauthorized" || status === "session";
  const firstRead =
    !state.value && (status === "loading" || status === "refreshing");
  const content = visible && (
    <section
      ref={region}
      tabIndex={-1}
      className="channel-directory panel-column"
      data-loading={firstRead || undefined}
      aria-label={text.joined}
    >
      {!denied && state.value && (
        <DirectorySearch
          language={language}
          value={input}
          onChange={(event) => setInput(event.target.value)}
        />
      )}
      {!denied && createAction}
      {firstRead && <ListLoading message={workspace.loading} />}
      {denied ? (
        <PanelState
          variant="error"
          role="alert"
          message={workspace.forbidden}
        />
      ) : !state.value ? (
        <DirectoryMembershipState
          status={status}
          language={language}
          region={region}
          retry={retry}
        />
      ) : matches.length ? (
        <ul aria-label={text.joined} data-directory-rows>
          {matches.map(({ channel, title }) => {
            const kind = channel.kind === "P" ? "private" : "public";
            const meta = channel.deleteAt > 0 ? text.archived : undefined;
            return (
              <DirectoryChannelRow
                key={channel.id}
                id={channel.id}
                title={title}
                name={[title, text[kind], meta].filter(Boolean).join(", ")}
                purpose={channel.purpose}
                fallback={text[kind]}
                kind={meta ? "archived" : kind}
                meta={meta}
                onClick={() => choose(channel.id)}
              />
            );
          })}
        </ul>
      ) : query ? (
        <PanelState
          variant="empty"
          role="status"
          title={text.noMatches}
          titleRef={emptyHeading}
          message={canBrowse ? text.changeQueryOrTab : text.changeQuery}
        />
      ) : (
        <PanelState
          variant="empty"
          role="status"
          title={workspace.empty}
          titleRef={emptyHeading}
        />
      )}
    </section>
  );
  useDirectoryStart(scroll, initial, visible, matches);
  return (
    <DirectoryPosition
      scroll={scroll}
      visible={visible}
      query={query}
      rows={matches}
      layout={[language, canBrowse, status, Boolean(state.value)]}
    >
      {content}
    </DirectoryPosition>
  );
}
