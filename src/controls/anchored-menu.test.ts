import { afterEach, expect, test, vi } from "vitest";
import { observeAnchoredMenu } from "./anchored-menu.ts";

afterEach(() => vi.unstubAllGlobals());

function fixture() {
  const viewport = Object.assign(new EventTarget(), {
    offsetLeft: 80,
    offsetTop: 100,
    width: 320,
    height: 300,
  });
  let resize = () => {};
  const observe = vi.fn();
  const disconnect = vi.fn();
  vi.stubGlobal("visualViewport", viewport);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(update: () => void) {
        resize = update;
      }
      observe = observe;
      disconnect = disconnect;
    },
  );
  const menu = document.createElement("dialog");
  const element = document.createElement("button");
  menu.getBoundingClientRect = () => new DOMRect(0, 0, 180, 100);
  const placement = () => [menu.style.left, menu.style.top];
  return {
    menu,
    element,
    viewport,
    resize: () => resize(),
    observe,
    disconnect,
    placement,
  };
}

test("keeps a menu aligned and within the visual viewport as its anchor or size changes", () => {
  const { menu, element, viewport, resize, observe, disconnect, placement } =
    fixture();
  let box = new DOMRect(110, 140, 30, 20);
  let align: "left" | "right" = "left";
  element.getBoundingClientRect = () => box;
  const stop = observeAnchoredMenu(menu, () => ({ element, align }));
  expect(placement()).toEqual(["110px", "164px"]);
  expect(observe.mock.calls).toEqual([[menu], [element]]);
  expect(menu.style.getPropertyValue("--anchored-menu-max-width")).toBe(
    "304px",
  );
  expect(menu.style.getPropertyValue("--anchored-menu-max-height")).toBe(
    "284px",
  );

  align = "right";
  box = new DOMRect(350, 370, 30, 20);
  resize();
  expect(placement()).toEqual(["200px", "266px"]);

  viewport.width = 200;
  viewport.dispatchEvent(new Event("resize"));
  expect(menu.style.getPropertyValue("--anchored-menu-max-width")).toBe(
    "184px",
  );
  expect(menu.hasAttribute("data-anchored-menu-compact")).toBe(true);
  expect(placement()).toEqual(["92px", "266px"]);
  viewport.offsetLeft = 170;
  viewport.dispatchEvent(new Event("scroll"));
  expect(placement()).toEqual(["182px", "266px"]);

  stop();
  expect(disconnect).toHaveBeenCalledOnce();
  viewport.offsetTop = 320;
  viewport.dispatchEvent(new Event("scroll"));
  window.dispatchEvent(new Event("resize"));
  expect(placement()).toEqual(["182px", "266px"]);
});

test("lets the mobile sheet styles take over when a viewport resize changes presentation", () => {
  const { menu, element, viewport, placement } = fixture();
  element.getBoundingClientRect = () => new DOMRect(110, 140, 30, 20);
  let sheet = false;
  const stop = observeAnchoredMenu(menu, () => ({ element, align: "left" }), {
    actionSheet: () => sheet,
  });
  expect(placement()).toEqual(["110px", "164px"]);
  expect(menu.hasAttribute("data-anchored-menu-compact")).toBe(false);
  viewport.height = 140;
  viewport.dispatchEvent(new Event("resize"));
  expect(menu.hasAttribute("data-anchored-menu-compact")).toBe(true);
  sheet = true;
  window.dispatchEvent(new Event("resize"));
  expect(placement()).toEqual(["", ""]);
  expect(menu.style.getPropertyValue("--anchored-menu-max-width")).toBe("");
  expect(menu.style.getPropertyValue("--anchored-menu-max-height")).toBe("");
  expect(menu.hasAttribute("data-anchored-menu-compact")).toBe(false);
  sheet = false;
  viewport.height = 300;
  window.dispatchEvent(new Event("resize"));
  expect(placement()).toEqual(["110px", "164px"]);
  expect(menu.style.getPropertyValue("--anchored-menu-max-width")).toBe(
    "304px",
  );
  stop();
});
