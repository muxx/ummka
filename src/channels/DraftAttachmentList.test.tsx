import { act, render } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type {
  ImageAddress,
  ImageTarget,
} from "../mattermost/account-image-sources.ts";
import type { DraftFile } from "./composer-file-workspace.ts";
import { DraftAttachmentList } from "./DraftAttachmentList.tsx";

test("taking a selected image out of a composer retires the native reader before its thumbnail resolves", async () => {
  let see: (() => void) | undefined;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(update: (entries: { isIntersecting: boolean }[]) => void) {
        see = () => update([{ isIntersecting: true }]);
      }
      observe() {}
      disconnect() {}
    },
  );
  try {
    let finish: ((address: ImageAddress) => void) | undefined;
    const acquire = vi.fn(
      (_source: ImageTarget, _signal: AbortSignal) =>
        new Promise<ImageAddress>((resolve) => {
          finish = resolve;
        }),
    );
    const file: DraftFile = {
      id: "draft-id",
      workspace: 1,
      document: { name: "photo.png", mimeType: "image/png", size: "72" },
      upload: { kind: "selected" },
    };
    const imageAccount = {
      online: true,
      lifetime: new AbortController().signal,
      imageSources: { peek: () => undefined, acquire },
    };
    const props = {
      imageAccount,
      online: true,
      files: [file],
      language: "en" as const,
      thread: true,
      disabled: false,
      notice: null,
      field: { current: null },
      remove: async () => true,
      retry: async () => true,
    };
    const view = render(<DraftAttachmentList {...props} />);
    act(() => see?.());
    expect(acquire).toHaveBeenCalledWith(
      { kind: "draft", workspace: 1, file: "draft-id" },
      expect.any(AbortSignal),
    );
    const active = acquire.mock.calls[0][1];
    view.rerender(
      <DraftAttachmentList
        {...props}
        online={false}
        imageAccount={{ ...imageAccount, online: false }}
      />,
    );
    expect(active.aborted).toBe(false);
    expect(acquire).toHaveBeenCalledTimes(1);
    view.rerender(<DraftAttachmentList {...props} files={[]} />);
    expect(active.aborted).toBe(true);
    await act(async () =>
      finish?.({
        url: "ummka-image://localhost/released",
        result: async () => null,
      }),
    );
    expect(view.container.querySelector("img")).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});
