import { act, render, within } from "@testing-library/react";
import { expect, test } from "vitest";
import {
  HistoricalPrivateMessage,
  PrivateMessages,
  type PrivateNotice,
  privateMessages,
  usePrivateMessages,
  usePrivateMessageWindow,
} from "./PrivateSystemMessages.tsx";
import { TimelineDays } from "./TimelineDays.tsx";
import "./workspace-dom.test-utils.ts";

function History({
  place,
  liveFeed,
}: {
  place: { channelId: string; rootId?: string };
  liveFeed?: Parameters<typeof usePrivateMessageWindow>[1];
}) {
  const personal = usePrivateMessageWindow(place, liveFeed);
  return (
    <>
      {liveFeed && <Days place={place} notices={personal.feed} />}
      <HistoricalPrivateMessage notices={personal.nearby} locale="en" />
    </>
  );
}
function Days({
  place,
  notices,
}: {
  place: { channelId: string; rootId?: string };
  notices?: readonly PrivateNotice[];
}) {
  const all = usePrivateMessages(place);
  return (
    <TimelineDays
      notices={notices ?? all}
      locale="en"
      timeZone="UTC"
      author={() => undefined}
      messages={[]}
      unknownDate="Unknown"
    >
      {() => null}
    </TimelineDays>
  );
}

test("private answers appear in the originating conversation and retire with the signed account", () => {
  const account = privateMessages();
  const channel = { channelId: "room" };
  const thread = { ...channel, rootId: "root" };
  const timeline = (store: typeof account, place: typeof channel) => (
    <PrivateMessages value={store}>
      <Days place={place} />
    </PrivateMessages>
  );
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

test.each([undefined, "thread"])(
  "commands stay visible in a historical window (%s)",
  (rootId) => {
    const account = privateMessages();
    const place = { channelId: "room", rootId };
    account.add(place, "Previous answer");
    const view = render(
      <PrivateMessages value={account}>
        <History place={place} />
      </PrivateMessages>,
    );
    const result = within(view.container);
    expect(result.queryByText("Previous answer")).toBeNull();
    act(() => account.add(place, "Images expanded"));
    expect(result.getByRole("article").textContent).toContain(
      "Images expanded",
    );
    act(() => account.add({ channelId: "other" }, "Different channel"));
    expect(result.queryByText("Different channel")).toBeNull();
    act(() => account.add(place, "Images collapsed"));
    expect(result.getByRole("article").textContent).toContain(
      "Images collapsed",
    );
    expect(result.queryByText("Images expanded")).toBeNull();
  },
);

test("an older thread shows the private receipt delivered after its editor closed", () => {
  const store = privateMessages(),
    place = { channelId: "room", rootId: "thread" };
  const show = (opened: boolean) => (
    <PrivateMessages value={store}>
      {opened && <History place={place} />}
    </PrivateMessages>
  );
  const view = render(show(true));
  view.rerender(show(false));
  store.add(place, "Deployment receipt", true);
  view.rerender(show(true));
  expect(within(view.container).getByText("Deployment receipt")).toBeTruthy();
  view.rerender(show(false));
  view.rerender(show(true));
  expect(within(view.container).queryByText("Deployment receipt")).toBeNull();
});
test("a private table stays readable without a published post address", () => {
  const account = privateMessages();
  const place = { channelId: "room" };
  account.add(place, "| Option | Value |\n| --- | --- |\n| Output | Quiet |");
  const view = render(
    <PrivateMessages value={account}>
      <Days place={place} />
    </PrivateMessages>,
  );
  const table = within(view.container).getByRole("table");
  expect(within(table).getByRole("cell", { name: "Quiet" })).toBeTruthy();
});

test("scrolling within the live timeline leaves a single copy of each action", () => {
  const account = privateMessages();
  const place = { channelId: "room" };
  const pane = document.createElement("div");
  Object.defineProperties(pane, {
    scrollHeight: { value: 300 },
    clientHeight: { value: 100 },
  });
  pane.scrollTop = 200;
  const liveFeed = { current: { getScrollPane: () => pane } };
  const view = render(
    <PrivateMessages value={account}>
      <History place={place} liveFeed={liveFeed} />
    </PrivateMessages>,
  );
  const result = within(view.container);
  act(() => {
    account
      .add(place, "", false, "pending")
      .update("Pending action", <button type="button">Confirm retry</button>);
  });
  const confirm = result.getByRole("button", { name: "Confirm retry" });
  confirm.focus();
  for (const top of [0, 200]) {
    act(() => {
      pane.scrollTop = top;
      pane.dispatchEvent(new Event("scroll"));
    });
    expect(result.getByRole("button", { name: "Confirm retry" })).toBe(
      document.activeElement,
    );
    expect(
      !!document.activeElement?.closest(".historical-private-message"),
    ).toBe(top === 0);
  }
});

test("dismissing a receipt beside a read-only draft returns focus to the conversation header", () => {
  const account = privateMessages();
  const place = { channelId: "room" };
  account.add(place, "Receipt", true);
  const view = render(
    <PrivateMessages value={account}>
      <section className="channels-conversation">
        <div className="channels-pane-head">
          <h2 tabIndex={-1}>Channel</h2>
        </div>
        <Days place={place} />
        <div className="draft-box">
          <textarea readOnly />
        </div>
      </section>
    </PrivateMessages>,
  );
  const result = within(view.container);
  act(() =>
    result.getByRole("button", { name: "Dismiss private response" }).click(),
  );
  expect(result.queryByText("Receipt")).toBeNull();
  expect(document.activeElement).toBe(
    result.getByRole("heading", { name: "Channel" }),
  );
});
