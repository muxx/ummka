import {
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  AutocompleteCommand,
  AutocompleteSuggestion,
} from "../../vendor/mattermost/index.js";
import type { EntryLanguage } from "../entry/language.ts";
import { DraftFileIcon } from "./DraftAttachmentList.tsx";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";
import "./draft-command-suggestions.css";

export type ComposerCommandSource = {
  teamId: string;
  catalog: readonly AutocompleteCommand[] | null;
  read: WorkspaceConnection["readCommandSuggestions"];
};

type Input = { message: string; start: number; end: number };
type Hint = { title: string; description: string };
type Option = Hint & { hint?: string; completion: string };

const copy = {
  en: {
    list: "Composer suggestions",
    missing: (trigger: string) => `Command “${trigger}” was not found.`,
    offline: "Argument suggestions will be available when you’re back online.",
  },
  ru: {
    list: "Подсказки редактора",
    missing: (trigger: string) => `Команды «${trigger}» нет.`,
    offline: "Варианты аргументов — когда вернётся связь.",
  },
};
const noOptions: readonly Option[] = [];

function fieldInput(field: HTMLTextAreaElement): Input {
  return {
    message: field.value,
    start: field.selectionStart,
    end: field.selectionEnd,
  };
}

function sample(
  trigger: string,
  hint: string | undefined,
  description: string,
): Hint {
  return { title: hint ? `${trigger} ${hint}` : trigger, description };
}

export function useComposerCommandSuggestions({
  source,
  location,
  field,
  language,
  online,
  enabled,
  message,
  change,
  sessionIssue,
}: {
  source?: ComposerCommandSource;
  location: { channelId: string; rootId?: string };
  field: RefObject<HTMLTextAreaElement | null>;
  language: EntryLanguage;
  online: boolean;
  enabled: boolean;
  message: string;
  change: (message: string) => void;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const catalog = source?.catalog ?? null;
  const teamId = source?.teamId;
  const read = source?.read;
  const { channelId, rootId } = location;
  const id = useId();
  const popup = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const current = useRef<Input | null>(null);
  const request = useRef<AbortController | null>(null);
  const selection = useRef<{ node: HTMLTextAreaElement; input: Input }>(null);
  const [input, setInput] = useState<Input | null>(null);
  const [cursor, setCursor] = useState(0);
  const [response, setResponse] = useState<{
    input: Input;
    signal: AbortSignal;
    rows: AutocompleteSuggestion[];
  } | null>(null);

  const eligible =
    enabled && input?.message === message && input.start === input.end
      ? input
      : null;
  const beforeCaret = eligible?.message.slice(0, eligible.start) ?? "";
  const slash = beforeCaret.startsWith("/") && !/[\r\n]/u.test(beforeCaret);
  const split = beforeCaret.search(/\s/u);
  const argumentsStarted = slash && split >= 0;
  const trigger = (split < 0 ? beforeCaret : beforeCaret.slice(0, split))
    .slice(1)
    .toLowerCase();
  const commands = useMemo(
    () =>
      catalog
        ?.filter(
          (row): row is AutocompleteCommand & { trigger: string } =>
            row.autoComplete === true && Boolean(row.trigger),
        )
        .sort((a, b) => a.trigger.localeCompare(b.trigger, "en")),
    [catalog],
  );
  const command = commands?.find((entry) => entry.trigger === trigger);
  const query =
    argumentsStarted && trigger && online && (command || catalog === null)
      ? beforeCaret
      : null;

  const issue = useEffectEvent((error: unknown) => {
    const problem = workspaceFailure(error, "network");
    if (problem === "session" || problem === "unauthorized")
      sessionIssue(problem);
  });
  useEffect(() => {
    if (!read || !teamId || !eligible || !query) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    const timer = window.setTimeout(() => {
      if (signal.aborted) return;
      void read({ teamId, channelId, rootId, userInput: query }, signal).then(
        (rows) => {
          if (!signal.aborted && current.current === eligible)
            setResponse({ input: eligible, signal, rows });
        },
        (error: unknown) => {
          if (signal.aborted || current.current !== eligible) return;
          issue(error);
          setResponse({ input: eligible, signal, rows: [] });
        },
      );
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      if (request.current === controller) request.current = null;
    };
  }, [eligible, read, query, teamId, channelId, rootId]);

  const rows =
    query && response?.input === eligible && !response.signal.aborted
      ? response.rows
      : null;
  let options = noOptions;
  let hint: Hint | undefined;
  let missing = "";
  if (slash && !argumentsStarted && commands) {
    options = commands
      .filter((entry) => entry.trigger.startsWith(trigger))
      .map((entry) => ({
        title: `/${entry.trigger}`,
        completion: `/${entry.trigger}`,
        hint: entry.autoCompleteHint,
        description: entry.autoCompleteDesc ?? "",
      }));
    if (!options.length) missing = beforeCaret;
  } else if (argumentsStarted) {
    const name = `/${trigger}`;
    if (!command && commands) missing = name;
    else if (!online && command) {
      hint = sample(
        name,
        command.autoCompleteHint,
        [command.autoCompleteDesc, copy[language].offline]
          .filter(Boolean)
          .join(". "),
      );
    } else {
      options =
        rows
          ?.filter((row) => row.suggestion)
          .map((row) => ({
            title: `${name} ${row.suggestion}`,
            completion: `/${row.complete}`,
            hint: row.hint,
            description: row.description ?? "",
          })) ?? noOptions;
      const free = !options.length && rows?.find((row) => !row.suggestion);
      if (free)
        hint = sample(
          name,
          free.hint,
          free.description || command?.autoCompleteDesc || "",
        );
    }
  }

  const popupKind = options.length
    ? "choices"
    : hint
      ? "hint"
      : missing
        ? "missing"
        : null;
  useLayoutEffect(() => {
    if (!popupKind) return;
    const panel = popup.current;
    const editor = field.current?.closest(".draft-box");
    const viewport = editor?.closest(
      ".channels-pane-body, .channels-conversation",
    );
    if (!panel || !editor || !viewport) return;
    const panes = viewport.closest(".channels-panes");
    const history = viewport.querySelector(
      ":scope > .channels-conversation-body",
    );
    const update = () => {
      const area = viewport.getBoundingClientRect();
      const clip = panes?.getBoundingClientRect() ?? area;
      const top = Math.max(
        0,
        area.top,
        clip.top,
        history?.getBoundingClientRect().top ?? area.top,
      );
      const edge = Math.min(window.innerHeight, area.bottom, clip.bottom);
      const anchor = editor.getBoundingClientRect().top - 4;
      const minimum = Math.min(60, Math.max(0, edge - top));
      const bottom = Math.min(edge, Math.max(top + minimum, anchor));
      panel.style.setProperty(
        "--draft-command-space",
        `${Math.max(0, bottom - top)}px`,
      );
      panel.style.setProperty("--draft-command-shift", `${bottom - anchor}px`);
    };
    const observer = new ResizeObserver(update);
    observer.observe(viewport);
    if (panes) observer.observe(panes);
    observer.observe(editor);
    const onScroll = (event: Event) => {
      if (event.target !== panel) update();
    };
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", update);
    update();
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", update);
    };
  }, [field, popupKind]);

  const selected = Math.min(cursor, options.length - 1);
  const listId = `${id}-commands`;
  const hintId = `${id}-hint`;
  const optionId = (index: number) => `${listId}-${index}`;
  const missingText = missing ? copy[language].missing(missing) : "";

  function retain(next: Input | null) {
    const prior = current.current;
    if (
      prior?.message === next?.message &&
      prior?.start === next?.start &&
      prior?.end === next?.end
    )
      return;
    request.current?.abort();
    current.current = next;
    setInput(next);
    setCursor(0);
  }
  function dismiss() {
    retain(null);
  }
  function type(node: HTMLTextAreaElement) {
    if (source && enabled && !composing.current && node.value.startsWith("/"))
      retain(fieldInput(node));
    else dismiss();
  }
  function select(node: HTMLTextAreaElement) {
    // WKWebView can report selection on the previous DOM value while React
    // is committing a completion. A caret event doesn't replace the draft.
    if (current.current?.message === node.value) type(node);
  }
  function composition(node: HTMLTextAreaElement, active: boolean) {
    composing.current = active;
    if (active) dismiss();
    else type(node);
  }
  function choose(option: Option) {
    const node = field.current;
    if (
      !eligible ||
      current.current !== eligible ||
      !node ||
      node !== document.activeElement ||
      node.value !== eligible.message ||
      node.selectionStart !== eligible.start ||
      node.selectionEnd !== eligible.end
    )
      return;
    const completion = option.completion.endsWith(" ")
      ? option.completion
      : `${option.completion} `;
    const next = {
      message: completion + node.value.slice(eligible.start),
      start: completion.length,
      end: completion.length,
    };
    selection.current = { node, input: next };
    retain(next);
    change(next.message);
  }
  useLayoutEffect(() => {
    const next = selection.current;
    if (!next || next.input.message !== message) return;
    selection.current = null;
    if (next.node === field.current && document.activeElement === next.node)
      next.node.setSelectionRange(next.input.start, next.input.end);
  });
  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      event.defaultPrevented ||
      composing.current ||
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229
    )
      return true;
    if (event.key === "Tab") {
      dismiss();
      return false;
    }
    if (
      event.key === "Escape" &&
      (options.length || hint || missing || (query && rows === null))
    ) {
      event.preventDefault();
      event.stopPropagation();
      dismiss();
      return true;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      return false;
    if (event.key === "Enter" && (selected >= 0 || (slash && event.repeat))) {
      event.preventDefault();
      if (!event.repeat && selected >= 0) choose(options[selected]);
      return true;
    }
    if (selected < 0 || !["ArrowDown", "ArrowUp"].includes(event.key))
      return false;

    event.preventDefault();
    const index =
      (selected + (event.key === "ArrowDown" ? 1 : -1) + options.length) %
      options.length;
    setCursor(index);
    const list = popup.current;
    const row = list?.children[index];
    if (list && row) {
      const viewport = list.getBoundingClientRect();
      const bounds = row.getBoundingClientRect();
      list.scrollTop +=
        Math.min(0, bounds.top - viewport.top) ||
        Math.max(0, bounds.bottom - viewport.bottom);
    }
    return true;
  }

  return {
    dismiss,
    type,
    select,
    composition,
    keyDown,
    fieldProps: {
      "aria-autocomplete": source && enabled ? ("list" as const) : undefined,
      "aria-controls": options.length ? listId : undefined,
      "aria-activedescendant": selected >= 0 ? optionId(selected) : undefined,
      "aria-describedby": hint || missing ? hintId : undefined,
    },
    panel: (
      <>
        {options.length > 0 && (
          <div
            className="draft-command-popup draft-command-list"
            ref={popup}
            id={listId}
            role="listbox"
            aria-label={copy[language].list}
          >
            {options.map((option, index) => (
              <button
                type="button"
                className="draft-command-option"
                id={optionId(index)}
                key={optionId(index)}
                role="option"
                tabIndex={-1}
                aria-selected={selected === index}
                aria-label={[
                  [option.title, option.hint].filter(Boolean).join(" "),
                  option.description,
                ]
                  .filter(Boolean)
                  .join(". ")}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => choose(option)}
              >
                <span className="draft-command-title">
                  {option.title}
                  {option.hint && (
                    <span className="draft-command-args"> {option.hint}</span>
                  )}
                </span>
                {option.description && (
                  <span className="draft-command-description">
                    {option.description}
                  </span>
                )}
              </button>
            ))}
          </div>
        )}
        {hint && (
          <div
            className="draft-command-popup draft-command-hint"
            ref={popup}
            id={hintId}
          >
            <span className="draft-command-title">{hint.title}</span>
            <span className="draft-command-description">
              {hint.description}
            </span>
          </div>
        )}
        {missingText && (
          <div
            className="draft-command-popup draft-command-hint draft-command-missing"
            ref={popup}
            id={hintId}
          >
            <DraftFileIcon name="failure" />
            <span>{missingText}</span>
          </div>
        )}
        {source && (
          <span className="draft-announcement" role="status">
            {missingText}
          </span>
        )}
      </>
    ),
  };
}
