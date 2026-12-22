import { observeTextTooltips } from "../../../src/controls/text-tooltip.ts";
import "../../../src/controls/text-tooltip.css";
import { observeOverlayScrollbars } from "../../../src/controls/overlay-scrollbars.ts";

// Use actual native gutters. A modal may be in the row, in a different
// column or in a portal. Its own scrolling and that of a nested picker matter.
export async function checkOverlayScrollbars() {
  const host = document.createElement("section");
  host.style.cssText = "position:fixed;display:block;inset:0 auto auto 0";
  document.body.append(host);
  const stop = observeOverlayScrollbars();
  const stopTips = observeTextTooltips(window);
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
    const trigger = document.createElement("button");
    trigger.dataset.tooltip = "Clear search results";
    trigger.style.cssText =
      "position:fixed;left:260px;top:200px;width:40px;height:40px";
    menu.append(trigger);
    actions.style.cssText += ";position:fixed;top:260px;left:160px";
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    trigger.dispatchEvent(
      new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }),
    );
    await new Promise((resolve) => setTimeout(resolve, 600));
    const tip = menu.querySelector<HTMLElement>(".text-tooltip:not([hidden])");
    if (
      !tip ||
      tip.getBoundingClientRect().bottom > actions.getBoundingClientRect().top
    )
      throw Error(
        `Tip bottom ${tip?.getBoundingClientRect().bottom} list top ${actions.getBoundingClientRect().top}`,
      );
    check(actions, false);
    trigger.style.top = "350px";
    trigger.dataset.tooltip = "Clear all search results";
    await Promise.resolve();
    if (
      tip.getBoundingClientRect().top >= actions.getBoundingClientRect().bottom
    )
      throw Error("The tooltip must overlap the list");
    check(actions, true);
    window.dispatchEvent(new Event("blur"));
    check(actions, false);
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
    inbox.className = adjacent.className = "timeline-scroll";
    const source = document.createElement("article");
    inbox.append(source);
    source.setAttribute("data-quoting", "");
    check(inbox, true);
    check(adjacent, false);
    source.removeAttribute("data-quoting");
    check(inbox, false);
  } finally {
    stopTips();
    host.remove();
    stop();
  }
}
