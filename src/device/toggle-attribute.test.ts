import { expect, test } from "vitest";
import { installToggleAttribute } from "./toggle-attribute.ts";

test("the WebView fallback toggles attributes and preserves existing values", () => {
  const prototype = Element.prototype;
  const native = Object.getOwnPropertyDescriptor(prototype, "toggleAttribute");
  if (!native) throw Error("Missing test DOM method");
  try {
    installToggleAttribute();
    expect(prototype.toggleAttribute).toBe(native.value);
    Reflect.deleteProperty(prototype, "toggleAttribute");
    installToggleAttribute();
    const root = document.createElement("div");
    expect(root.toggleAttribute("data-mobile-ui", true)).toBe(true);
    expect(root.getAttribute("data-mobile-ui")).toBe("");
    root.setAttribute("data-mobile-ui", "android");
    expect(root.toggleAttribute("data-mobile-ui", true)).toBe(true);
    expect(root.getAttribute("data-mobile-ui")).toBe("android");
    expect(root.toggleAttribute("data-mobile-ui", false)).toBe(false);
    expect(root.hasAttribute("data-mobile-ui")).toBe(false);
    expect(root.toggleAttribute("data-mobile-ui")).toBe(true);
    expect(root.toggleAttribute("data-mobile-ui")).toBe(false);
  } finally {
    Object.defineProperty(prototype, "toggleAttribute", native);
  }
});
