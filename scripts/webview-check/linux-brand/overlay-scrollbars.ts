import { observeOverlayScrollbars } from "../../../src/controls/overlay-scrollbars.ts";

// Use actual native gutters. A modal may be in the row, in a different
// column or in a portal. Its own scrolling and that of a nested picker matter.
export async function checkOverlayScrollbars() {
  const host = document.createElement("section");
  host.style.cssText = "position:fixed;display:block;inset:0 auto auto 0";
  document.body.append(host);
  const stop = observeOverlayScrollbars();
  function area(parent: HTMLElement) {
    const list = document.createElement("div");
    list.style.cssText = "width:120px;height:80px;overflow:auto";
    const content = document.createElement("div");
    content.style.height = "300px";
    list.append(content);
    parent.append(list);
    list.scrollTop = 42;
    return list;
  }
  const inbox = area(host);
  const adjacent = area(host);
  const width = inbox.clientWidth;
  const overlay = width === inbox.offsetWidth;
  const menu = document.createElement("dialog");
  inbox.append(menu);
  const picker = document.createElement("dialog");
  host.append(picker);
  function check(list: HTMLElement, covered: boolean) {
    const expected = covered && overlay ? "none" : "auto";
    if (
      getComputedStyle(list).scrollbarWidth !== expected ||
      list.clientWidth !== width ||
      list.scrollTop !== 42
    )
      throw Error(
        `${host.className}/${list.className}: expected ${expected}/${width}/42, got ${getComputedStyle(list).scrollbarWidth}/${list.clientWidth}/${list.scrollTop}`,
      );
  }
  try {
    check(inbox, false);
    menu.showModal();
    const actions = area(menu);
    await Promise.resolve();
    check(inbox, true);
    check(adjacent, true);
    check(actions, false);
    picker.showModal();
    const options = area(picker);
    await Promise.resolve();
    check(actions, true);
    check(options, false);
    picker.close();
    await Promise.resolve();
    check(actions, false);
    check(inbox, true);
    menu.remove();
    await Promise.resolve();
    check(inbox, false);
    check(adjacent, false);
    inbox.setAttribute("data-behind-search", "");
    check(inbox, true);
    check(adjacent, false);
    inbox.removeAttribute("data-behind-search");
    check(inbox, false);
    const layer = document.createElement("div");
    host.append(layer);
    for (const [pane, scroller, popup] of [
      ["channels-conversation", "timeline-scroll", "draft-command-popup"],
      ["channels-thread", "timeline-scroll", "selection-reply"],
      ["channels-sidebar", "channels-pane-body", "sidebar-drag-ghost"],
    ]) {
      host.className = pane;
      inbox.className = scroller;
      layer.className = popup;
      check(inbox, true);
      check(adjacent, false);
      layer.className = "";
      check(inbox, false);
    }
    host.className = "";
    inbox.className = "";
    const tip = document.createElement("div");
    tip.className = "text-tooltip";
    host.append(tip);
    const text = area(tip);
    text.className = "text-tooltip__content";
    check(inbox, true);
    check(text, false);
    tip.hidden = true;
    check(inbox, false);
  } finally {
    host.remove();
    stop();
  }
}
