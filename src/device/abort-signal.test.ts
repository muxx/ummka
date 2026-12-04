import { expect, test, vi } from "vitest";
import { installAbortSignalMethods, withAbortSignals } from "./abort-signal.ts";

test("settled operations drop their listeners on shared owners in older WebViews", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, "any");
  Reflect.deleteProperty(AbortSignal, "any");
  const account = new AbortController().signal;
  const workspace = new AbortController().signal;
  const subscriptions = [account, workspace].map((signal) => ({
    added: vi.spyOn(signal, "addEventListener"),
    removed: vi.spyOn(signal, "removeEventListener"),
  }));
  try {
    installAbortSignalMethods();
    for (let i = 0; i < 10; i++) {
      await withAbortSignals([workspace, account], async (active) =>
        expect(active.aborted).toBe(false),
      );
    }
    for (const { added, removed } of subscriptions) {
      expect(added).toHaveBeenCalledTimes(10);
      expect(removed.mock.calls).toEqual(added.mock.calls);
    }
  } finally {
    if (descriptor) Object.defineProperty(AbortSignal, "any", descriptor);
    else Reflect.deleteProperty(AbortSignal, "any");
  }
});
