import { type RefObject, useEffect, useEffectEvent, useRef } from "react";
import { createPortal } from "react-dom";
import type { EntryLanguage } from "../entry/language.ts";
import { elementAt, quoteSelection } from "./quote-selection.ts";
import "./selection-reply.css";

type Candidate = {
  body: HTMLElement;
  range: Range;
  version: string | undefined;
  text: string;
  backwards: boolean;
};

function position(button: HTMLElement, item: Candidate, feed: HTMLElement) {
  const rects = Array.from(item.range.getClientRects()).filter(
    (rect) => rect.width && rect.height,
  );
  const end = item.backwards ? rects[0] : rects.at(-1);
  if (!end) return false;
  const pane = feed.getBoundingClientRect();
  const clip =
    item.body
      .closest(".post-body-disclosure-viewport")
      ?.getBoundingClientRect() ?? pane;
  const boundary = item.backwards
    ? item.range.startContainer
    : item.range.endContainer;
  const scrollport =
    elementAt(boundary)?.closest("pre, .post-table")?.getBoundingClientRect() ??
    pane;
  if (
    end.right <= Math.max(pane.left, clip.left, scrollport.left) ||
    end.left >= Math.min(pane.right, clip.right, scrollport.right) ||
    end.bottom <= Math.max(pane.top, clip.top, scrollport.top) ||
    end.top >= Math.min(pane.bottom, clip.bottom, scrollport.bottom)
  )
    return false;
  const { offsetWidth: width, offsetHeight: height } = button;
  let top = (end.top + end.bottom - height) / 2;
  let left = end.right + 8;
  const walker = document.createTreeWalker(item.body, NodeFilter.SHOW_TEXT);
  const line = document.createRange();
  while (walker.nextNode()) {
    line.selectNodeContents(walker.currentNode);
    for (const rect of line.getClientRects()) {
      if (rect.bottom > top && rect.top < top + height)
        left = Math.max(left, rect.right + 8);
    }
  }
  if (left + width > pane.right - 8 || left - end.right > width) {
    const bounds = item.range.getBoundingClientRect();
    left = Math.max(
      pane.left + 8,
      Math.min(
        (item.backwards ? end.left : end.right) - width / 2,
        pane.right - width - 8,
      ),
    );
    top =
      bounds.top >= pane.top + height + 8
        ? bounds.top - height - 8
        : bounds.bottom + 8;
  }
  button.style.left =
    Math.max(pane.left, Math.min(left, pane.right - width)) + "px";
  button.style.top =
    Math.max(pane.top, Math.min(top, pane.bottom - height)) + "px";
  return true;
}

export function SelectionReply({
  field,
  language,
  inThread,
  channelId,
  insert,
}: {
  field: RefObject<HTMLTextAreaElement | null>;
  language: EntryLanguage;
  inThread: boolean;
  channelId: string;
  insert: (text: string) => void;
}) {
  const action = useRef<HTMLButtonElement>(null);
  const apply = useEffectEvent(insert);
  useEffect(() => {
    const input = field.current;
    const owner = input?.closest(
      inThread ? ".thread-window" : ".channels-conversation",
    );
    const button = action.current;
    if (!input || !owner || !button) return;
    const pane = owner;
    const controller = new AbortController();
    const options = { signal: controller.signal, capture: true };
    let current: Candidate | null = null;
    let dragging = false;
    let cursor = false;
    let keyboardSelection = false;
    let link: { x: number; y: number; start?: Range } | undefined;
    let draggedLink = false;
    const hide = () => {
      current?.body.closest("article")?.removeAttribute("data-quoting");
      observer.disconnect();
      current = null;
      button.hidden = true;
    };
    const sourceFeed = (body: Element) => {
      const feed = body.closest<HTMLElement>(".timeline-scroll");
      return feed &&
        pane.contains(feed) &&
        (inThread
          ? feed.classList.contains("thread-feed")
          : feed.dataset.channelId === channelId)
        ? feed
        : null;
    };
    function eligible(item: Candidate) {
      return (
        item.body.isConnected &&
        item.body.dataset.quoteVersion === item.version &&
        input?.isConnected &&
        !input.readOnly &&
        !input.disabled &&
        !pane.closest("[inert], [hidden]") &&
        Boolean(input.closest(".draft-box")?.getClientRects().length) &&
        !document.querySelector("dialog[open]") &&
        sourceFeed(item.body)
      );
    }
    function show() {
      if (!button || dragging || !cursor || document.activeElement === button)
        return;
      hide();
      const selection = document.getSelection();
      if (selection?.rangeCount !== 1 || selection.isCollapsed) return;
      const range = selection.getRangeAt(0);
      const body = elementAt(
        range.commonAncestorContainer,
      )?.closest<HTMLElement>("[data-quote-version]");
      if (!body) return;
      if (
        keyboardSelection &&
        document.activeElement !== document.body &&
        !body.closest("article")?.contains(document.activeElement)
      )
        return;
      const item: Candidate = {
        body,
        range: range.cloneRange(),
        version: body.dataset.quoteVersion,
        text: "",
        backwards:
          selection.focusNode === range.startContainer &&
          selection.focusOffset === range.startOffset,
      };
      const feed = eligible(item);
      if (!feed) return;
      item.text = quoteSelection(range, body);
      if (!item.text) return;
      button.hidden = false;
      if (!position(button, item, feed)) {
        button.hidden = true;
        return;
      }
      current = item;
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["data-quote-version", "hidden", "inert", "open"],
      });
      body.closest("article")?.setAttribute("data-quoting", "");
    }
    document.addEventListener(
      "pointerdown",
      (event) => {
        draggedLink = false;
        keyboardSelection = false;
        link = undefined;
        if (button.contains(event.target as Node)) {
          event.preventDefault();
          return;
        }
        hide();
        dragging = true;
        cursor =
          event.isPrimary &&
          event.button === 0 &&
          event.pointerType !== "touch";
        const anchor = (event.target as Element).closest?.(
          "[data-quote-version] a",
        );
        if (
          cursor &&
          anchor &&
          sourceFeed(anchor) &&
          event.pointerType === "mouse" &&
          event.button === 0 &&
          !event.altKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.shiftKey
        ) {
          link = { x: event.clientX, y: event.clientY };
        }
      },
      options,
    );
    document.addEventListener(
      "pointermove",
      (event) => {
        if (
          !link ||
          !event.buttons ||
          Math.hypot(event.clientX - link.x, event.clientY - link.y) < 3
        )
          return;
        link.start ??=
          document.caretRangeFromPoint?.(link.x, link.y) ?? undefined;
        if (!link.start) return;
        event.preventDefault();
        const end = document.caretRangeFromPoint(event.clientX, event.clientY);
        if (!end) return;
        document
          .getSelection()
          ?.setBaseAndExtent(
            link.start.startContainer,
            link.start.startOffset,
            end.startContainer,
            end.startOffset,
          );
        draggedLink = true;
      },
      options,
    );
    document.addEventListener(
      "dragstart",
      (event) => {
        // Chromium can start dragging the text selected by the first pointermove.
        if (link?.start) event.preventDefault();
      },
      options,
    );
    document.addEventListener(
      "click",
      (event) => {
        if (draggedLink && event.detail) {
          event.preventDefault();
          event.stopImmediatePropagation();
          draggedLink = false;
        }
      },
      options,
    );
    document.addEventListener(
      "pointerup",
      () => {
        dragging = false;
        link = undefined;
        if (button.hidden) show();
      },
      options,
    );
    document.addEventListener(
      "pointercancel",
      () => {
        dragging = false;
        link = undefined;
        hide();
      },
      options,
    );
    document.addEventListener(
      "selectionchange",
      () => {
        if (keyboardSelection) show();
        else if (current && document.activeElement !== button) {
          const selection = document.getSelection();
          const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
          if (
            !range ||
            current.range.compareBoundaryPoints(Range.START_TO_START, range) !==
              0 ||
            current.range.compareBoundaryPoints(Range.END_TO_END, range) !== 0
          )
            hide();
        }
      },
      options,
    );
    document.addEventListener(
      "keydown",
      (event) => {
        keyboardSelection =
          event.shiftKey && /^(Arrow|Home|End)/u.test(event.key);
        if (keyboardSelection) cursor = true;
        if (!current) return;
        if (!eligible(current)) {
          hide();
          return;
        }
        if (event.key === "Tab" && event.shiftKey) {
          hide();
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopImmediatePropagation();
          if (document.activeElement === button)
            current.body.closest("article")?.focus({ preventScroll: true });
          hide();
        } else if (
          event.key === "Tab" &&
          !event.shiftKey &&
          document.activeElement !== button
        ) {
          event.preventDefault();
          button.focus({ preventScroll: true });
        }
      },
      options,
    );
    document.addEventListener(
      "keyup",
      () => {
        if (keyboardSelection) show();
        keyboardSelection = false;
      },
      options,
    );
    document.addEventListener(
      "focusin",
      (event) => {
        if (
          current &&
          event.target !== button &&
          event.target !== current.body.closest("article")
        ) {
          keyboardSelection = false;
          hide();
        }
      },
      options,
    );
    button.addEventListener("blur", hide, options);
    button.addEventListener(
      "click",
      () => {
        const item = current;
        hide();
        if (
          item &&
          eligible(item) &&
          quoteSelection(item.range, item.body) === item.text
        ) {
          document.getSelection()?.removeAllRanges();
          apply(item.text);
        }
      },
      options,
    );
    function reposition() {
      if (!current || !button) return;
      const feed = eligible(current);
      if (!feed || !position(button, current, feed)) hide();
    }
    document.addEventListener("scroll", reposition, options);
    window.addEventListener("resize", reposition, options);
    const observer = new MutationObserver(() => {
      if (current && !eligible(current)) {
        keyboardSelection = false;
        hide();
      }
    });
    return () => {
      controller.abort();
      observer.disconnect();
      hide();
    };
  }, [field, inThread, channelId]);
  const label =
    language === "ru"
      ? "Reply — процитировать выделенное в " + (inThread ? "треде" : "канале")
      : "Reply with selection in " + (inThread ? "thread" : "channel");
  return createPortal(
    <button
      type="button"
      ref={action}
      className="selection-reply"
      hidden
      aria-label={label}
    >
      <svg
        viewBox="0 0 24 24"
        width="15"
        height="15"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M4 6h6v6a5 5 0 0 1-5 5m-1-5h6M14 6h6v6a5 5 0 0 1-5 5m-1-5h6" />
      </svg>
      Reply
    </button>,
    document.body,
  );
}
