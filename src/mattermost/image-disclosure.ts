const changed = "ummka-image-disclosure";
export function disclosureScope(server: string, user: string) {
  return "ummka:images:" + JSON.stringify([server, user]) + ":";
}
// A command takes effect immediately, while the signed preference refresh is in flight.
const pendingDefaults = new Map<string, { expanded: boolean }>();
export function observeImageDefault(scope: string) {
  const started = pendingDefaults.get(scope);
  return () => {
    if (started && pendingDefaults.get(scope) === started) {
      pendingDefaults.delete(scope);
      window.dispatchEvent(new Event(changed));
    }
  };
}
export function clearImageDisclosure(scope: string, collapsed?: boolean) {
  for (const key of Object.keys(localStorage))
    if (key.startsWith(scope)) localStorage.removeItem(key);
  if (collapsed !== undefined)
    pendingDefaults.set(scope, { expanded: !collapsed });
  else pendingDefaults.delete(scope);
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
      return saved !== null
        ? saved === "true"
        : (pendingDefaults.get(scope)?.expanded ?? !collapsed);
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
