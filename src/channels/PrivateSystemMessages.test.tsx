import { act, render, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { PrivateMessages, privateMessages } from "./PrivateSystemMessages.tsx";
import { TimelineDays } from "./TimelineDays.tsx";
import "./workspace-dom.test-utils.ts";

test("private answers appear in the originating conversation and retire with the signed account", () => {
  const account = privateMessages();
  const channel = { channelId: "room" };
  const thread = { ...channel, rootId: "root" };
  function timeline(store: typeof account, place: typeof channel) {
    return (
      <PrivateMessages value={store}>
        <TimelineDays
          privatePlace={place}
          locale="en"
          timeZone="UTC"
          author={() => undefined}
          messages={[]}
          unknownDate="Unknown"
        >
          {() => null}
        </TimelineDays>
      </PrivateMessages>
    );
  }
  const view = render(timeline(account, thread));
  act(() => {
    account.add(channel, "Channel answer");
    account.add(thread, "Thread answer");
  });
  const result = within(view.container);
  expect(
    result.getByText("Thread answer").closest("article")?.querySelector("time"),
  ).toBeTruthy();
  expect(result.getByText("Only visible to you")).toBeTruthy();
  expect(result.queryByText("Channel answer")).toBeNull();
  view.rerender(timeline(account, channel));
  expect(result.getByText("Channel answer")).toBeTruthy();
  expect(result.queryByText("Thread answer")).toBeNull();
  view.rerender(timeline(privateMessages(), channel));
  expect(result.queryByText("Channel answer")).toBeNull();
});
