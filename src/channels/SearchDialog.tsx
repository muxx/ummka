import {
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useModalDialog, WindowDialog } from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import type { NameFormat } from "../mattermost/channel-profiles.ts";
import type { JoinedTeam } from "../mattermost/joined-teams.ts";
import { PaneActionIcon } from "./PaneActionIcon.tsx";
import {
  SearchFilterField,
  type SearchRoomName,
} from "./SearchFilterField.tsx";
import type { SearchKind } from "./SearchResultsPanel.tsx";
import { SearchScopeNote, SearchScopeSelect } from "./SearchScopeSelect.tsx";
import { changeSearchScope, searchConditions } from "./search-conditions.ts";
import { searchCopy } from "./search-copy.ts";
import { fullScreenSearch } from "./search-layout.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

export type SearchAccount = Pick<
  WorkspaceConnection,
  | "readSearchAuthors"
  | "readSearchChannels"
  | "readJoinedTeams"
  | "readRecentTeamSearches"
  | "forgetTeamSearch"
  | "rememberTeamSearch"
  | "readSearchTimezone"
  | "readPostSearchPage"
  | "readChannelFile"
  | "readFileSearchPage"
>;
export type SearchInput = {
  terms: string;
  scope: JoinedTeam | null;
  kind: SearchKind;
};
export type SearchDraft = SearchInput & { removed?: readonly string[] };

function RecentTerms({
  account,
  scope,
  language,
  choose,
  focusInput,
  list,
  teamName,
  visible,
}: {
  account: SearchAccount;
  scope: string;
  language: EntryLanguage;
  choose: (term: string) => void;
  focusInput: () => void;
  list: RefObject<HTMLUListElement | null>;
  visible: boolean;
  teamName: string;
}) {
  const [rows, setRows] = useState<string[]>([]);
  const [error, setError] = useState(false);
  const active = useRef(false);
  const revision = useRef(0);
  const [removed, setRemoved] = useState("");
  const restore = useRef<number | null>(null);
  useLayoutEffect(() => {
    const next = restore.current;
    if (next === null) return;
    restore.current = null;
    const button =
      list.current?.children[Math.min(next, rows.length - 1)]?.querySelector(
        "button",
      );
    if (button) button.focus();
    else focusInput();
  }, [rows, focusInput, list]);
  const text = searchCopy[language];
  useEffect(() => {
    let live = true;
    active.current = true;
    account.readRecentTeamSearches(scope).then(
      (list) => {
        if (live) setRows(list);
      },
      () => {
        if (live) setError(true);
      },
    );
    return () => {
      live = false;
      active.current = false;
    };
  }, [account, scope]);
  async function forget(term: string) {
    let ticket: number | undefined;
    try {
      await account.forgetTeamSearch(scope, term);
      if (!active.current) return;
      // Reads are ordered by completed writes, even when clicks finish out of order.
      ticket = ++revision.current;
      const latest = await account.readRecentTeamSearches(scope);
      if (active.current && ticket === revision.current) {
        const focused = document.activeElement?.closest("li");
        if (
          list.current &&
          focused?.parentElement === list.current &&
          !latest.includes(focused.dataset.term ?? "")
        )
          restore.current = Array.from(list.current.children).indexOf(focused);
        setRows(latest);
        setRemoved(term);
        setError(false);
      }
    } catch {
      if (
        active.current &&
        (ticket === undefined || ticket === revision.current)
      )
        setError(true);
    }
  }
  return (
    <>
      {error && <p role="alert">{text.recentError}</p>}
      {visible && (
        <span role="status" className="search-recent-status">
          {removed && text.removed(removed)}
        </span>
      )}
      {visible && rows.length > 0 && (
        <section aria-label={text.recent} className="search-recent">
          <h3>
            {text.recentIn}{" "}
            {language === "ru" ? `«${teamName}»` : `“${teamName}”`}
          </h3>
          <ul ref={list}>
            {rows.map((term, index) => (
              <li key={term} data-term={term}>
                <button
                  type="button"
                  onClick={() => choose(term)}
                  onKeyDown={(event) => {
                    if (
                      event.nativeEvent.isComposing ||
                      event.keyCode === 229 ||
                      event.altKey ||
                      event.metaKey ||
                      event.ctrlKey ||
                      event.shiftKey
                    )
                      return;
                    if (event.key === "Delete" || event.key === "Backspace") {
                      event.preventDefault();
                      void forget(term);
                    } else if (
                      event.key === "ArrowUp" ||
                      event.key === "ArrowDown"
                    ) {
                      event.preventDefault();
                      const next = index + (event.key === "ArrowUp" ? -1 : 1);
                      if (next < 0) focusInput();
                      else
                        list.current?.children[next]
                          ?.querySelector("button")
                          ?.focus();
                    }
                  }}
                >
                  {term}
                </button>
                <button
                  type="button"
                  aria-label={`${text.forget}, ${term}`}
                  onClick={() => void forget(term)}
                >
                  <PaneActionIcon name="close" />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export function SearchDialog({
  account,
  team,
  allTeams,
  teams,
  directoryError,
  directoryKnown,
  files,
  initial,
  language,
  close,
  submit,
  retainedDraft,
  anchor,
  input,
  closeChoices,
  nameFormat,
  roomName,
  pending,
  issue,
}: {
  account: SearchAccount;
  team: JoinedTeam;
  allTeams: boolean;
  teams: readonly JoinedTeam[];
  directoryError: boolean;
  directoryKnown: boolean;
  files: boolean;
  initial: SearchDraft;
  language: EntryLanguage;
  close: () => void;
  submit: (query: SearchInput, draft: SearchDraft) => void;
  retainedDraft: RefObject<SearchDraft | null>;
  anchor: RefObject<HTMLElement | null>;
  input: RefObject<HTMLInputElement | null>;
  closeChoices: RefObject<(() => boolean) | null>;
  nameFormat: NameFormat;
  roomName: SearchRoomName;
  pending: boolean;
  issue: string | null;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const recents = useRef<HTMLUListElement>(null);
  const title = useId();
  const [draft, setDraft] = useState(initial);
  const [compact, setCompact] = useState(false);
  const movedFocus = useRef<string | null>(null);
  const [validation, setValidation] = useState<{
    message: string;
    caret: number;
  } | null>(null);
  useLayoutEffect(() => {
    if (!validation) return;
    input.current?.focus();
    input.current?.setSelectionRange(validation.caret, validation.caret);
  }, [input, validation]);
  const { terms, scope: chosenScope, removed = [] } = draft;
  const changeDraft = useCallback(
    (next: SearchDraft) => {
      setValidation(null);
      retainedDraft.current = next;
      setDraft(next);
    },
    [retainedDraft],
  );
  const chooseScope = allTeams && directoryKnown && teams.length > 1;
  const singleScope = !allTeams || (directoryKnown && !chooseScope);
  const scope = singleScope ? team : chosenScope;
  const kind = files ? draft.kind : "posts";
  const selected = !allTeams
    ? team
    : scope && teams.find((option) => option.id === scope.id);
  const unavailable = allTeams && directoryKnown && selected === undefined;
  const text = searchCopy[language];
  useLayoutEffect(() => {
    if (!singleScope || chosenScope?.id === team.id) return;
    changeDraft({ ...changeSearchScope(terms), scope: team, kind });
  }, [singleScope, chosenScope, team, terms, kind, changeDraft]);
  useLayoutEffect(() => {
    const modal = dialog.current;
    if (!modal) return;
    const trigger = anchor.current;
    const place = () => {
      const screen = fullScreenSearch();
      modal.dataset.layout = screen ? "screen" : "anchored";
      modal.toggleAttribute("data-covers-viewport", screen);
      if (screen || !trigger) {
        modal.style.removeProperty("--search-editor-top");
        modal.style.removeProperty("inset");
        modal.style.removeProperty("width");
        return;
      }
      const r = trigger.getBoundingClientRect();
      const width = Math.min(Math.max(600, r.width), window.innerWidth - 24);
      const left = Math.max(
        12,
        Math.min(r.left, window.innerWidth - width - 12),
      );
      modal.style.setProperty("--search-editor-top", `${r.bottom + 6}px`);
      modal.style.inset = `var(--search-editor-top) auto auto ${left}px`;
      modal.style.width = width + "px";
    };
    place();
    window.addEventListener("resize", place);
    const observer = new ResizeObserver(place);
    if (trigger) observer.observe(trigger);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [anchor]);
  useModalDialog(dialog, input);
  useLayoutEffect(() => {
    const modal = dialog.current;
    const row = input.current?.closest<HTMLElement>(".search-input-row");
    if (!modal || !row) return;
    const selector = movedFocus.current;
    if (selector) modal.querySelector<HTMLElement>(selector)?.focus();
    movedFocus.current = null;
    const measure = () => {
      const style = getComputedStyle(modal);
      const screen = modal.dataset.layout === "screen";
      const available = screen
        ? modal.clientHeight -
          parseFloat(style.paddingTop) -
          parseFloat(style.paddingBottom)
        : parseFloat(style.maxHeight);
      const queryHeight = row.getBoundingClientRect().height;
      modal.style.setProperty("--search-row-height", queryHeight + "px");
      // Use the available space, independent of the content being rearranged.
      // The fullscreen header can wrap onto two touch rows. Reserve a third
      // for the query, and four em plus the form gaps for wrapped feedback.
      const fontSize = parseFloat(style.fontSize);
      const minimum = screen
        ? 3 * Math.max(44, 2 * fontSize) + 4 * fontSize + 24
        : Math.max(120, 7 * fontSize);
      const inline = available < minimum;
      if (inline === compact) return;
      const active = document.activeElement;
      movedFocus.current = active?.matches(".search-editor-close")
        ? ".search-editor-close"
        : active?.matches(".search-kind-switch button")
          ? `.search-kind-switch [aria-pressed="${active.getAttribute("aria-pressed")}"]`
          : null;
      setCompact(inline);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(modal);
    observer.observe(row);
    return () => observer.disconnect();
  }, [compact, input]);
  function run(submitted: SearchDraft) {
    const value = submitted.terms.trim();
    if (pending || selected === undefined) return;
    if (!value) {
      setValidation({ message: text.enterTerms, caret: 0 });
      return;
    }
    const empty = searchConditions(submitted.terms, true).find(
      (condition) => condition.key !== "word" && !condition.value.trim(),
    );
    if (empty) {
      const colonEnd = submitted.terms.indexOf(":", empty.start) + 1;
      const quote = submitted.terms.slice(colonEnd, empty.end).indexOf('"');
      setValidation({
        message: text.fillFilter(submitted.terms.slice(empty.start, colonEnd)),
        caret: colonEnd + quote + 1,
      });
      return;
    }
    submit(
      {
        terms: value,
        scope: selected,
        kind: files ? kind : "posts",
      },
      submitted,
    );
  }
  const typeSwitch = files && (
    <fieldset className="search-kind-switch" aria-label={text.open}>
      {(["posts", "files"] as const).map((k) => (
        <button
          key={k}
          type="button"
          disabled={pending}
          aria-pressed={k === kind}
          tabIndex={k === kind ? 0 : -1}
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            changeDraft({
              terms,
              scope,
              kind: k === "posts" ? "files" : "posts",
              removed,
            });
            const other =
              event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(
                'button[aria-pressed="false"]',
              );
            other?.focus();
          }}
          onClick={() => {
            changeDraft({ terms, scope, kind: k, removed });
            input.current?.focus();
          }}
        >
          {text[k]}
        </button>
      ))}
    </fieldset>
  );
  const closeButton = (
    <button
      className="channels-icon-action search-editor-close"
      type="button"
      aria-label={text.close}
      onClick={close}
    >
      <PaneActionIcon name="close" />
    </button>
  );
  const header = (
    <header>
      <h2 id={title}>{files ? text.title : text.messageTitle}</h2>
      {typeSwitch}
      {!compact && closeButton}
    </header>
  );
  return (
    <WindowDialog
      presentation="screen"
      coversViewport={false}
      ref={dialog}
      className="channels-search-dialog search-query-editor modal-layout"
      data-compact={compact || undefined}
      aria-labelledby={title}
      onBackdropDismiss={close}
      onCancel={(e) => {
        e.preventDefault();
        if (!closeChoices.current?.()) close();
      }}
    >
      {!compact && header}
      <div className="modal-scroll">
        <search>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              run(draft);
            }}
          >
            {chooseScope && (
              <SearchScopeSelect
                teams={teams}
                team={team}
                scope={scope}
                language={language}
                disabled={pending}
                focusWhenRemoved={input}
                change={(next) => {
                  changeDraft({
                    ...changeSearchScope(terms),
                    scope: next,
                    kind,
                  });
                }}
              />
            )}
            {directoryError && <p role="alert">{text.readError}</p>}
            <SearchFilterField
              account={account}
              input={input}
              closeChoices={closeChoices}
              terms={terms}
              teamId={selected === null ? null : selected?.id}
              kind={kind}
              language={language}
              pending={pending}
              nameFormat={nameFormat}
              roomName={roomName}
              close={close}
              inlineClose={compact && closeButton}
              validation={validation?.message}
              recent={() => recents.current?.querySelector("button")?.focus()}
              change={(value) => changeDraft({ terms: value, scope, kind })}
            >
              {compact && header}
              {selected && (
                <RecentTerms
                  key={selected.id}
                  teamName={selected.displayName || selected.name}
                  account={account}
                  scope={selected.id}
                  language={language}
                  list={recents}
                  visible={!terms.trim()}
                  focusInput={() => input.current?.focus()}
                  choose={(term) => {
                    const next = { terms: term, scope, kind };
                    changeDraft(next);
                    input.current?.focus();
                    run(next);
                  }}
                />
              )}
            </SearchFilterField>
            {removed.length > 0 && (
              <SearchScopeNote removed={removed} language={language} />
            )}
            {unavailable && (
              <p
                className="search-scope-note search-scope-note--unavailable"
                role="status"
              >
                {text.teamUnavailableChoose}
              </p>
            )}
            {issue && <p role="alert">{issue}</p>}
          </form>
        </search>
      </div>
    </WindowDialog>
  );
}
