import { expect, test, vi } from "vitest";
import { Configuration } from "../../vendor/mattermost/index.js";
import { prepareDesktopPost } from "./desktop-post.ts";

test.each([
  {
    status: 200,
    forced: true,
    accountSound: "true",
    melody: "Crackle",
    channelSound: "off",
    expected: undefined,
  },
  {
    status: 200,
    reminder: true,
    forced: false,
    accountSound: "true",
    melody: "Crackle",
    channelSound: "default",
    expected: "crackle",
  },
  {
    status: 503,
    forced: false,
    accountSound: "true",
    melody: "Crackle",
    channelSound: "default",
    expected: "crackle",
  },
  {
    status: 200,
    forced: false,
    accountSound: "true",
    melody: "Bing",
    channelSound: "default",
    expected: "bing",
  },
  {
    status: 200,
    forced: false,
    accountSound: "false",
    melody: "Bing",
    channelSound: "default",
    expected: undefined,
  },
  {
    status: 200,
    forced: false,
    accountSound: "false",
    melody: "Ripple",
    channelSound: "on",
    expected: "ripple",
  },
])(
  "a $status sender response uses account $accountSound/$melody and channel $channelSound (forced=$forced)",
  async ({
    status,
    forced,
    reminder,
    accountSound,
    melody,
    channelSound,
    expected,
  }) => {
    const cancel = vi.fn();
    const postId = "p".repeat(26),
      channelId = "c".repeat(26),
      authorId = "a".repeat(26),
      userId = "u".repeat(26);
    const config = new Configuration({
      basePath: "https://north.test",
      fetchApi: async (url) => {
        const path = new URL(String(url)).pathname;
        const profile = {
          id: userId,
          username: "reader",
          notify_props: {
            desktop: forced ? "none" : "mention",
            desktop_notification_sound: melody,
            desktop_sound: accountSound,
          },
        };
        if (path.endsWith("/posts/" + postId))
          return Response.json({
            id: postId,
            channel_id: channelId,
            user_id: authorId,
            root_id: "",
            create_at: 100,
            delete_at: 0,
            message: "Forced",
            props: forced ? { force_notification: "marker" } : {},
          });
        if (path.endsWith("/users/me")) return Response.json(profile);
        if (path.endsWith("/users/ids") && status === 503)
          return new Response(new ReadableStream({ cancel }), { status });
        if (path.endsWith("/users/ids"))
          return Response.json([
            { ...profile, id: authorId, username: "writer" },
          ]);
        throw Error("Unexpected request " + path);
      },
    });
    const result = await prepareDesktopPost(
      config,
      userId,
      {
        kind: "created",
        channelId,
        postId,
        rootId: null,
        audience: { mentioned: true, following: false },
        notification: { senderName: "@signed-sender" },
      },
      "en",
      {
        team: "winter",
        teamId: "t".repeat(26),
        channel: { id: channelId, type: "O", displayName: "Winter" },
        membership: {
          lastViewedAt: forced || reminder ? 200 : 0,
          notifyProps: { desktopSound: channelSound },
        },
        collapsed: false,
        nameFormat: "username",
        allowGroups: false,
        statuses: false,
        siteName: "North",
        allowPostUsernameOverride: false,
      },
      reminder ? "reminder" : "post",
      new AbortController().signal,
    );
    expect(result).toMatchObject({
      postId,
      force: forced,
      clearOnReadAt: reminder || forced ? 201 : 100,
      sound: expected,
      body: status === 200 ? "@writer: Forced" : "@signed-sender: Forced",
    });
    expect(cancel).toHaveBeenCalledTimes(status === 503 ? 1 : 0);
  },
);
