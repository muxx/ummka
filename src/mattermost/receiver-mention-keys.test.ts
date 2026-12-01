import { expect, test } from "vitest";
import { receiverMentionKeys } from "./receiver-mention-keys.ts";

const robin = { username: "robin", firstName: "Robin" };

test("derives only the automatic handle without configured mention keys", () => {
  expect(
    receiverMentionKeys(
      {
        ...robin,
        notifyProps: { firstName: "false", channel: "false" },
      },
      [],
    ).keys,
  ).toEqual([{ key: "@robin" }]);

  expect(
    receiverMentionKeys(
      {
        ...robin,
        firstName: "",
        notifyProps: { firstName: "true" },
      },
      [],
    ).keys,
  ).toEqual([{ key: "@robin" }]);
});

test("retains phrases and both sensitivities, with broadcast keys enabled by the account", () => {
  const notifyProps = {
    mentionKeys: "duty roster,robin,Robin,@robin",
    firstName: "true",
    channel: "true",
    highlightKeys: "quiet",
  };
  const result = receiverMentionKeys({ ...robin, notifyProps }, ["north"]);
  expect(result).toEqual({
    usernameKey: "@robin",
    channelMentions: true,
    keys: [
      { key: "duty roster" },
      { key: "robin" },
      { key: "Robin" },
      { key: "@robin" },
      { key: "Robin", caseSensitive: true },
      { key: "@channel" },
      { key: "@all" },
      { key: "@here" },
      { key: "@north" },
    ],
  });
});

test("keeps explicit broadcast keys and isolates the second recipient's profile and groups", () => {
  const robinInput = {
    ...robin,
    notifyProps: { channel: "false", mentionKeys: "@all" },
  };
  const first = receiverMentionKeys(robinInput, ["north"]);
  const second = receiverMentionKeys(
    { username: "lou", notifyProps: { channel: "false" } },
    ["south"],
  );

  expect(first).toEqual({
    usernameKey: "@robin",
    channelMentions: false,
    keys: [{ key: "@all" }, { key: "@robin" }, { key: "@north" }],
  });
  expect(second.keys).toEqual([{ key: "@lou" }, { key: "@south" }]);
  expect(receiverMentionKeys(robinInput, []).keys).toEqual([
    { key: "@all" },
    { key: "@robin" },
  ]);
});

test("requires a complete signed profile for mention keys", () => {
  expect(() => receiverMentionKeys(robin, [])).toThrow(
    "Missing signed mention profile.",
  );
  expect(() =>
    receiverMentionKeys({ username: "", notifyProps: {} }, []),
  ).toThrow("Missing signed mention profile.");
});
