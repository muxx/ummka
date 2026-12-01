import { afterEach, beforeEach, vi } from "vitest";
import { usesMacOSOverlay } from "../build-platform.ts";
import type { ChannelProfile } from "../mattermost/channel-profiles.ts";
import type {
  ObserveProfileAliases,
  VisibleProfileQuery,
} from "../mattermost/visible-profiles.ts";

export function workspaceCommandModifier() {
  return { metaKey: usesMacOSOverlay, ctrlKey: !usesMacOSOverlay };
}

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  // jsdom has no top layer. The two native WebViews exercise real modal focus and dismissal.
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      configurable: true,
      value: function (this: HTMLDialogElement) {
        this.setAttribute("open", "");
      },
    },
    close: {
      configurable: true,
      value: function (this: HTMLDialogElement) {
        this.removeAttribute("open");
      },
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

export function mockedProfileRefresh(initial: ChannelProfile[] = []) {
  const mock = vi
    .fn<
      (
        query: VisibleProfileQuery,
        signal?: AbortSignal,
      ) => Promise<ChannelProfile[]>
    >()
    .mockResolvedValue(initial);
  return {
    mock,
    async read(
      query: VisibleProfileQuery,
      signal?: AbortSignal,
      observe?: ObserveProfileAliases,
    ) {
      const profiles = await mock(query, signal);
      if (observe && !signal?.aborted) {
        const matched = new Map(
          profiles.map(({ username, id }) => [username, id]),
        );
        observe(
          new Map(
            query.usernames.map((name) => [name, matched.get(name) ?? null]),
          ),
        );
      }
      return profiles;
    },
  };
}
