const attribute = "data-tooltip";
const overflowAttribute = "data-tooltip-overflow";
const triggerAttribute = "data-tooltip-trigger";
const selector = "[data-tooltip]";
const openDelay = 500;
const closeDelay = 100;
const warmDuration = 300;
const edge = 8;
const gap = 6;

function anchor(node: EventTarget | null) {
  return node instanceof Element ? node.closest<HTMLElement>(selector) : null;
}

function hint(source: HTMLElement) {
  const text = source.getAttribute(attribute);
  if (!text) return null;
  const match = source.getAttribute(overflowAttribute);
  if (match === null) return text;
  const clipped = match ? source.querySelector<HTMLElement>(match) : source;
  return clipped && clipped.scrollWidth > clipped.clientWidth ? text : null;
}

/** One hover and keyboard hint per app window, including its modal surfaces. */
export function observeTextTooltips(target: Window) {
  const { document } = target;
  const tip = document.createElement("div");
  tip.className = "text-tooltip";
  tip.hidden = true;
  tip.setAttribute("role", "tooltip");
  // The control supplies its accessible name or description independently.
  tip.setAttribute("aria-hidden", "true");
  const content = document.createElement("div");
  content.className = "text-tooltip__content";
  content.tabIndex = -1;
  tip.append(content);
  document.body.append(tip);

  const lifetime = new AbortController();
  const { signal } = lifetime;
  // A scrollbar drag keeps keyboard focus on the tooltip's source.
  tip.addEventListener("mousedown", (event) => event.preventDefault(), {
    signal,
  });
  let source: HTMLElement | null = null;
  let suppressed: HTMLElement | null = null;
  let pending = 0;
  let leaving = 0;
  let warmUntil = 0;
  const shown = () => !tip.hidden;
  const keyboard = () => tip.getAttribute(triggerAttribute) === "keyboard";
  const observer = new MutationObserver(() => {
    if (!source) return;
    if (!source.isConnected || !source.getClientRects().length) {
      hide();
      return;
    }
    if (shown() && hint(source) !== content.textContent) show(source);
  });

  function hide() {
    target.clearTimeout(pending);
    target.clearTimeout(leaving);
    if (shown()) {
      tip.hidden = true;
      warmUntil = target.performance.now() + warmDuration;
    }
    source = null;
    tip.removeAttribute(triggerAttribute);
    observer.disconnect();
  }

  function show(next: HTMLElement) {
    if (source !== next || !next.isConnected) return;
    const text = hint(next);
    if (!text) {
      hide();
      return;
    }
    const scrollTop = shown() ? content.scrollTop : 0;
    const host = next.closest("dialog[open]") ?? document.body;
    if (tip.parentElement !== host) host.append(tip);
    content.textContent = text;
    tip.hidden = false;
    const viewport = target.visualViewport;
    const left = viewport?.offsetLeft ?? 0;
    const top = viewport?.offsetTop ?? 0;
    const right =
      left + (viewport?.width ?? document.documentElement.clientWidth);
    const bottom = top + (viewport?.height ?? target.innerHeight);
    tip.style.maxWidth = `${Math.min(280, right - left - 2 * edge)}px`;
    content.style.maxHeight = "";
    const rect = next.getBoundingClientRect();
    const above = rect.top - top - edge - gap;
    const below = bottom - rect.bottom - edge - gap;
    const natural = content.offsetHeight;
    const up = natural <= above || (natural > below && above > below);
    const room = up ? above : below;
    if (room <= 0) {
      hide();
      return;
    }
    content.style.maxHeight = `${room}px`;
    content.scrollTop = scrollTop;
    // Keep the visual gap inside the pointer area of the tooltip.
    tip.style.paddingTop = up ? "0px" : `${gap}px`;
    tip.style.paddingBottom = up ? `${gap}px` : "0px";
    const width = tip.offsetWidth;
    const height = tip.offsetHeight;
    const x = (rect.left + rect.right - width) / 2;
    tip.style.left = `${Math.max(left + edge, Math.min(x, right - edge - width))}px`;
    tip.style.top = `${up ? rect.top - height : rect.bottom}px`;
  }

  function request(next: HTMLElement | null, immediate = false) {
    target.clearTimeout(leaving);
    const trigger = immediate ? "keyboard" : "mouse";
    if (next && next === source) {
      tip.setAttribute(triggerAttribute, trigger);
      if (immediate && !shown()) {
        target.clearTimeout(pending);
        show(next);
      }
      return;
    }
    if (!next || next === suppressed || !hint(next)) {
      if (shown()) leaving = target.setTimeout(hide, closeDelay);
      else hide();
      return;
    }
    hide();
    source = next;
    tip.setAttribute(triggerAttribute, trigger);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [attribute, "hidden", "open"],
    });
    if (immediate || target.performance.now() < warmUntil) show(next);
    else pending = target.setTimeout(() => show(next), openDelay);
  }

  // The keyboard presentation starts outside pointer hit testing. A genuine
  // mouse movement can still enter it directly to use its scrollbar or wheel.
  function enterWithMouse({ clientX, clientY }: PointerEvent) {
    if (!keyboard()) return false;
    const { left, right, top, bottom } = tip.getBoundingClientRect();
    if (
      clientX < left ||
      clientX >= right ||
      clientY < top ||
      clientY >= bottom
    )
      return false;
    tip.setAttribute(triggerAttribute, "mouse");
    target.clearTimeout(leaving);
    return true;
  }
  document.addEventListener(
    "pointermove",
    (event) => {
      if (event.pointerType === "mouse") enterWithMouse(event);
    },
    { signal, passive: true },
  );
  document.addEventListener(
    "pointerover",
    (event) => {
      if (event.pointerType !== "mouse") return;
      if (
        (event.target instanceof Node && tip.contains(event.target)) ||
        enterWithMouse(event)
      ) {
        target.clearTimeout(leaving);
        return;
      }
      const next = anchor(event.target);
      if (next || !keyboard()) request(next);
    },
    { signal },
  );
  document.addEventListener(
    "pointerout",
    (event) => {
      if (event.pointerType !== "mouse") return;
      const next = anchor(event.relatedTarget);
      if (next !== suppressed) suppressed = null;
      if (
        event.relatedTarget instanceof Node &&
        tip.contains(event.relatedTarget)
      )
        return;
      if (!next && source && !keyboard()) request(null);
    },
    { signal },
  );
  document.addEventListener(
    "focusin",
    (event) => {
      if (!document.documentElement.hasAttribute("data-keyboard-navigation"))
        return;
      if (
        event.target instanceof Element &&
        event.target.matches(":focus-visible")
      )
        request(anchor(event.target), true);
    },
    { signal },
  );
  document.addEventListener(
    "focusout",
    (event) => {
      const next = anchor(event.relatedTarget);
      if (next !== suppressed) suppressed = null;
      if (next !== source) hide();
    },
    { signal },
  );
  document.addEventListener(
    "keydown",
    (event) => {
      if (!shown()) return;
      if (event.key === "Escape") {
        suppressed = source;
        hide();
      } else if (
        document.activeElement === source &&
        content.scrollHeight > content.clientHeight &&
        (event.key === "PageDown" || event.key === "PageUp")
      ) {
        content.scrollTop +=
          event.key === "PageDown"
            ? content.clientHeight
            : -content.clientHeight;
      } else return;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    { signal, capture: true },
  );
  for (const event of ["pointerdown", "scroll"])
    document.addEventListener(
      event,
      (event) => {
        const touch = "pointerType" in event && event.pointerType === "touch";
        if (
          touch ||
          !(event.target instanceof Node && tip.contains(event.target))
        )
          hide();
      },
      { signal, capture: true },
    );
  target.addEventListener("resize", hide, { signal });
  target.addEventListener("blur", hide, { signal });
  return () => {
    lifetime.abort();
    hide();
    tip.remove();
  };
}
