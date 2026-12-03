import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { MessageLinkPreview, PermalinkAccount } from "./MessageLinkPreview.tsx";
import { PublishedLinkNavigation } from "./PublishedPostLink.tsx";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

afterEach(cleanup);

const post = { id: "p".repeat(26), channelId: "c".repeat(26), updateAt: 3 };
const page = "https://site.test/releases";

test("the Open Graph heading and its illustration open the same page", async () => {
  const open = vi.fn();
  render(
    <PublishedLinkNavigation value={{ serverUrl: "https://chat.test", open }}>
      <MessageLinkPreview
        post={post}
        language="en"
        card={{
          linkPreview: { kind: "opengraph", href: page },
          title: "New release",
          fields: [],
          image: { url: "https://site.test/logo" },
        }}
        images={{
          revision: "1",
          read: async () => ({
            url: "/sample.png",
            width: 32,
            height: 32,
            sourceWidth: 32,
            sourceHeight: 32,
            format: "image/png",
          }),
        }}
      />
    </PublishedLinkNavigation>,
  );
  const image = await screen.findByRole("img", { name: "New release" });
  fireEvent.click(screen.getByText("New release"));
  fireEvent.click(image);
  expect(open.mock.calls.map((args) => args[0])).toEqual([page, page]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a confirmed source denial removes the quote, including when a previous profile read finishes later", async () => {
  const reference = {
    kind: "permalink" as const,
    postId: "s".repeat(26),
    channelId: "c".repeat(26),
    team: "sever",
    channelType: "P",
    channelName: "releases",
  };
  const source: LocalPost = {
    ...post,
    id: reference.postId,
    userId: "u".repeat(26),
    rootId: null,
    createAt: 1,
    editAt: 0,
    type: "",
    message: "**Private release**",
    messageSource: null,
    hashtags: "",
    isPinned: false,
  };
  const read = vi.fn().mockResolvedValueOnce(source).mockResolvedValue(null);
  let onHistory: (() => void) | undefined;
  const connection = {
    readPermalinkPost: read,
    readSavedProfiles: vi
      .fn()
      .mockResolvedValue({ profiles: {}, unavailable: [] }),
    readVisibleProfiles: vi.fn(),
    subscribeToChannelHistory: (
      _channel: string,
      listener: Parameters<WorkspaceConnection["subscribeToChannelHistory"]>[1],
    ) => {
      onHistory = () => listener(undefined);
      return () => {
        onHistory = undefined;
      };
    },
  };
  let resolve!: (p: unknown) => void;
  connection.readVisibleProfiles.mockImplementation(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  render(
    <PublishedLinkNavigation
      value={{ serverUrl: "https://chat.test", open: vi.fn() }}
    >
      <PermalinkAccount
        value={{
          connection,
          online: true,
          nameFormat: "username",
          team: "sever",
        }}
      >
        <MessageLinkPreview
          card={{ fields: [], linkPreview: reference }}
          images={null}
          language="en"
          post={post}
        />
      </PermalinkAccount>
    </PublishedLinkNavigation>,
  );
  expect(await screen.findByText("Private release")).toBeTruthy();
  await act(async () => onHistory?.());
  await waitFor(() => expect(screen.queryByText("Private release")).toBeNull());
  await act(async () =>
    resolve([channelProfile({ id: source.userId, username: "bear" })]),
  );
  expect(screen.queryByRole("link")).toBeNull();
});
