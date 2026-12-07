import { useSyncExternalStore } from "react";

const key = "ummka.spellcheck";
const changed = "ummka-spellcheck-changed";
function subscribe(notify: () => void) {
  const receive = (event: StorageEvent) => {
    if (event.key === null || event.key === key) notify();
  };
  window.addEventListener("storage", receive);
  window.addEventListener(changed, notify);
  return () => {
    window.removeEventListener("storage", receive);
    window.removeEventListener(changed, notify);
  };
}
function read() {
  try {
    return window.localStorage.getItem(key) !== "false";
  } catch {
    return null;
  }
}
export function useDeviceSpelling() {
  return useSyncExternalStore(subscribe, read);
}
export function saveDeviceSpelling(enabled: boolean) {
  window.localStorage.setItem(key, String(enabled));
  window.dispatchEvent(new Event(changed));
}
