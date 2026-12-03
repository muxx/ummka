const changed = "ummka-image-disclosure";
export function disclosureScope(server: string, user: string) {
  return "ummka:images:" + JSON.stringify([server, user]) + ":";
}
// Keep a confirmed command until a later server preference read commits.
const defaultKey = (scope: string) => scope + "default";
export function observeImageDefault(scope: string) {
  const key = defaultKey(scope);
  const started = globalThis.localStorage?.getItem(key);
  return () => {
    if (started && localStorage.getItem(key) === started) {
      localStorage.removeItem(key);
      window.dispatchEvent(new Event(changed));
    }
  };
}
export function clearImageDisclosure(scope: string, collapsed?: boolean) {
  for (const key of Object.keys(localStorage))
    if (key.startsWith(scope)) localStorage.removeItem(key);
  if (collapsed !== undefined)
    localStorage.setItem(
      defaultKey(scope),
      (collapsed ? "collapsed:" : "expanded:") +
        crypto.getRandomValues(new Uint32Array(2)).join("-"),
    );
  window.dispatchEvent(new Event(changed));
}
export function imageDisclosure(
  scope: string,
  post: string,
  place: string,
  collapsed: boolean,
) {
  const key = scope + JSON.stringify([post, place]);
  return {
    read() {
      const saved = localStorage.getItem(key);
      if (saved !== null) return saved === "true";
      const confirmed = localStorage.getItem(defaultKey(scope));
      return confirmed === null
        ? !collapsed
        : confirmed.startsWith("expanded:");
    },
    toggle(visible: boolean) {
      localStorage.setItem(key, String(visible));
      window.dispatchEvent(new Event(changed));
    },
    subscribe(update: () => void) {
      window.addEventListener(changed, update);
      window.addEventListener("storage", update);
      return () => {
        window.removeEventListener(changed, update);
        window.removeEventListener("storage", update);
      };
    },
  };
}
