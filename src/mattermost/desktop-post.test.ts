import { expect, test } from "vitest";
import { Configuration } from "../../vendor/mattermost/index.js";
import { prepareDesktopPost } from "./desktop-post.ts";

test("a forced post from another author is eligible after a channel visit", async () => {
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
        notify_props: { desktop: "none" },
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
          props: { force_notification: "marker" },
        });
      if (path.endsWith("/users/me")) return Response.json(profile);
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
      audience: { mentioned: false, following: false },
      notification: {},
    },
    "en",
    {
      team: "winter",
      teamId: "t".repeat(26),
      channel: { id: channelId, type: "O", displayName: "Winter" },
      membership: { lastViewedAt: 200, notifyProps: {} },
      collapsed: false,
      nameFormat: "username",
      allowGroups: false,
      statuses: false,
      siteName: "North",
      allowPostUsernameOverride: false,
    },
    new AbortController().signal,
  );
  expect(result).toMatchObject({
    postId,
    force: true,
    body: "@writer: Forced",
  });
});
