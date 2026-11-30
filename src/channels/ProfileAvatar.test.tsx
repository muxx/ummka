import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import { ProfileAvatar, ProfileAvatars } from "./ProfileAvatar.tsx";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { authorsFor } from "./warm-author-profiles.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("a confirmed version change keeps the visible owner's single image read", () => {
  const elements = new Set<Element>();
  let report!: (
    entries: { target: Element; isIntersecting: boolean }[],
  ) => void;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: typeof report) {
        report = callback;
      }
      observe(target: Element) {
        elements.add(target);
      }
      unobserve(target: Element) {
        elements.delete(target);
      }
    },
  );
  const owner = new AbortController();
  const readProfileImage = vi.fn<WorkspaceConnection["readProfileImage"]>(
    () => new Promise(() => {}),
  );
  const account = {
    lifetime: owner.signal,
    readProfileImage,
    readSavedProfiles: vi.fn(),
  };
  const id = "a".repeat(26);
  const before = channelProfile({ id, username: "vera", lastPictureUpdate: 0 });
  const after = channelProfile({ id, username: "vera", lastPictureUpdate: 13 });
  const scene = (profile: typeof before) => (
    <ProfileAvatars account={account} online>
      <ProfileAvatar profile={profile}>V</ProfileAvatar>
      <ProfileAvatar profile={profile}>V</ProfileAvatar>
    </ProfileAvatars>
  );
  const { rerender } = render(scene(before));
  const expose = () =>
    act(() =>
      report([...elements].map((target) => ({ target, isIntersecting: true }))),
    );
  expose();
  expect(readProfileImage).not.toHaveBeenCalled();
  const read = authorsFor(account).begin([id]);
  act(() => read.publish([id], () => after, "server"));
  read.stop();
  expect(readProfileImage).toHaveBeenCalledOnce();
  const signal = readProfileImage.mock.calls[0][1];
  rerender(scene(after));
  expose();
  expect(readProfileImage).toHaveBeenCalledOnce();
  expect(signal?.aborted).toBe(false);
  act(() => owner.abort());
});
