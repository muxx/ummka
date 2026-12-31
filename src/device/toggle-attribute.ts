// Android 7 can ship a WebView without Element.toggleAttribute.
export function installToggleAttribute() {
  if (typeof Element.prototype.toggleAttribute === "function") return;
  Object.defineProperty(Element.prototype, "toggleAttribute", {
    configurable: true,
    writable: true,
    value(this: Element, name: string, force?: boolean) {
      const current = this.hasAttribute(name);
      const next = force === undefined ? !current : Boolean(force);
      if (next && !current) this.setAttribute(name, "");
      if (!next && current) this.removeAttribute(name);
      return next;
    },
  });
}
