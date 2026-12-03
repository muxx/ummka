import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import { ProfileAvatar, ProfileAvatars } from "./ProfileAvatar.tsx";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { authorsFor } from "./warm-author-profiles.ts";

const elements = new Set<Element>();
let report!: (entries: { target: Element; isIntersecting: boolean }[]) => void;
beforeEach(() => {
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
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("a confirmed version change keeps the visible owner's single image read", () => {
  const owner = new AbortController();
  const prepareProfileImage = vi.fn<WorkspaceConnection["prepareProfileImage"]>(
    () => new Promise(() => {}),
  );
  const account = {
    lifetime: owner.signal,
    prepareProfileImage,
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
  expect(prepareProfileImage).not.toHaveBeenCalled();
  const read = authorsFor(account).begin([id]);
  act(() => read.publish([id], () => after, "server"));
  read.stop();
  expect(prepareProfileImage).toHaveBeenCalledOnce();
  const signal = prepareProfileImage.mock.calls[0][1];
  rerender(scene(after));
  expose();
  expect(prepareProfileImage).toHaveBeenCalledOnce();
  expect(signal?.aborted).toBe(false);
  act(() => owner.abort());
});

test("a remounted copy requests the retained URL only after entering the viewport", async () => {
  const account = {
    lifetime: new AbortController().signal,
    prepareProfileImage: vi.fn(async () => ({
      url: "ummka-image://localhost/retained",
      weight: 16,
      release: () => {},
    })),
    readSavedProfiles: vi.fn(),
  };
  const profile = channelProfile({
    id: "a".repeat(26),
    username: "vera",
    lastPictureUpdate: 10,
  });
  const scene = (key: string) => (
    <ProfileAvatars account={account} online>
      <ProfileAvatar key={key} profile={profile}>
        V
      </ProfileAvatar>
    </ProfileAvatars>
  );
  const { container, rerender } = render(scene("first"));
  const see = async (visible: boolean) =>
    act(async () =>
      report(
        [...elements].map((target) => ({ target, isIntersecting: visible })),
      ),
    );
  await see(true);
  expect(container.querySelector("img")).toBeTruthy();
  rerender(scene("second"));
  await see(false);
  expect(container.querySelector("img")).toBeNull();
  await see(true);
  expect(container.querySelector("img")?.src).toBe(
    "ummka-image://localhost/retained",
  );
  expect(account.prepareProfileImage).toHaveBeenCalledOnce();
});
