import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { ChannelEventNotice } from "../mattermost/account-channel-events.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import { ProfileAvatar, ProfileAvatars } from "./ProfileAvatar.tsx";
import { useAccountPostObserver } from "./use-account-post-observer.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { authorsFor } from "./warm-author-profiles.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function fixture() {
  const owner = new AbortController();
  const observeChannelEvents = vi
    .fn<WorkspaceConnection["observeChannelEvents"]>()
    .mockResolvedValue();
  const readProfileImage = vi.fn<WorkspaceConnection["readProfileImage"]>(
    () => new Promise(() => {}),
  );
  const refreshSavedProfiles = vi
    .fn<WorkspaceConnection["refreshSavedProfiles"]>()
    .mockResolvedValue([]);
  const account = {
    lifetime: owner.signal,
    observeChannelEvents,
    readProfileImage,
    refreshSavedProfiles,
    readSavedProfiles: vi.fn(),
  } as unknown as WorkspaceConnection;
  return {
    account,
    owner,
    observeChannelEvents,
    readProfileImage,
    refreshSavedProfiles,
  };
}

const sessionIssue = vi.fn();
const own = channelProfile({ id: "o".repeat(26), username: "own" });
const peer = channelProfile({ id: "p".repeat(26), username: "peer" });
const offscreen = channelProfile({ id: "f".repeat(26), username: "offscreen" });
const picture = (
  userId: string,
  lastPictureUpdate: number,
): ChannelEventNotice => ({
  kind: "profilePicture",
  userId,
  lastPictureUpdate,
});

function Scene({ account }: { account: WorkspaceConnection }) {
  useAccountPostObserver(account, sessionIssue);
  return (
    <ProfileAvatars account={account} online>
      <ProfileAvatar profile={own}>Own</ProfileAvatar>
      <ProfileAvatar profile={peer}>Channel</ProfileAvatar>
      <ProfileAvatar profile={peer}>Thread</ProfileAvatar>
      <ProfileAvatar profile={offscreen}>Offscreen</ProfileAvatar>
    </ProfileAvatars>
  );
}

test("signed picture delivery follows the open account and reconciles one batch of visible owners", async () => {
  let notify!: (
    entries: { target: Element; isIntersecting: boolean }[],
  ) => void;
  const watched = new Set<Element>();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: typeof notify) {
        notify = callback;
      }
      observe(target: Element) {
        watched.add(target);
      }
      unobserve(target: Element) {
        watched.delete(target);
      }
    },
  );
  const expose = () =>
    act(() =>
      notify(
        [...watched].map((target) => ({
          target,
          isIntersecting: target.textContent !== "Offscreen",
        })),
      ),
    );
  const first = fixture();
  const second = fixture();
  const { rerender } = render(<Scene account={first.account} />);
  expose();

  const signal = new AbortController().signal;
  const [deliver] = first.observeChannelEvents.mock.calls[0];
  const send = (notice: ChannelEventNotice) =>
    act(async () => {
      await deliver(notice, signal);
    });
  await send(picture(peer.id, 11));
  await send(picture(peer.id, 11));
  await send(picture(own.id, 12));
  await send(picture(offscreen.id, 13));
  await send(picture("x".repeat(26), 14));
  expect(first.refreshSavedProfiles).not.toHaveBeenCalled();
  expect(authorsFor(first.account).knows(peer.id)).toBe(false);
  expect(first.readProfileImage.mock.calls.map(([key]) => key)).toEqual([
    { id: peer.id, lastPictureUpdate: 11 },
    { id: own.id, lastPictureUpdate: 12 },
  ]);

  first.refreshSavedProfiles.mockResolvedValueOnce([
    { ...own, lastPictureUpdate: 12 },
    { ...peer, lastPictureUpdate: -15 },
  ]);
  await send({ kind: "reconcile" });
  expect(first.refreshSavedProfiles).toHaveBeenCalledExactlyOnceWith(
    { ids: expect.arrayContaining([own.id, peer.id]), usernames: [] },
    expect.any(AbortSignal),
  );
  expect(first.refreshSavedProfiles.mock.calls[0][0].ids).toHaveLength(2);
  expect(first.readProfileImage).toHaveBeenCalledTimes(2);
  expect(first.readProfileImage.mock.calls[0][1]?.aborted).toBe(true);

  rerender(<Scene account={second.account} />);
  expose();
  await expect(deliver(picture(peer.id, 16), signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(second.readProfileImage).not.toHaveBeenCalled();
  expect(first.readProfileImage).toHaveBeenCalledTimes(2);
  act(() => {
    first.owner.abort();
    second.owner.abort();
  });
});
