import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { useReactionActivity } from "./use-reaction-activity.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
function fixture(failures = 0) {
  type Account = Parameters<typeof useReactionActivity>[0];
  const value = {
    membership: "0",
    compactTab: "mentions" as const,
  };
  const account = {
    readReactionActivity: vi
      .fn<Account["readReactionActivity"]>()
      .mockResolvedValue(value),
    subscribeToReactionActivity: vi.fn<Account["subscribeToReactionActivity"]>(
      () => vi.fn(),
    ),
    setCompactActivityTab: vi
      .fn<Account["setCompactActivityTab"]>()
      .mockImplementation(async (_team, tab) => ({
        ...value,
        compactTab: tab,
      })),
  };
  for (let i = 0; i < failures; i++)
    account.readReactionActivity.mockRejectedValueOnce(new Error("storage"));
  const hook = renderHook(() => useReactionActivity(account, "team"));
  return { account, ...hook };
}
test("only the latest compact tab choice is written when the initial membership arrives", async () => {
  const { account, result } = fixture();
  act(() => {
    result.current.select("reactions");
    result.current.select("mentions");
    result.current.select("reactions");
  });
  expect(account.setCompactActivityTab).not.toHaveBeenCalled();
  await waitFor(() => expect(result.current.ready).toBe(true));
  expect(account.setCompactActivityTab).toHaveBeenCalledExactlyOnceWith(
    "team",
    "reactions",
    "0",
  );
  expect(result.current.compactTab).toBe("reactions");
});

test("history updates recover the saved tab after a failed startup read without a selection", async () => {
  const { account, result } = fixture(1);
  await waitFor(() => expect(result.current.ready).toBe(true));
  account.readReactionActivity.mockResolvedValue({
    membership: "0",
    compactTab: "reactions",
  });
  const notify = account.subscribeToReactionActivity.mock.calls[0][0];
  await act(async () => notify("channel"));
  expect(result.current.compactTab).toBe("reactions");
  expect(account.setCompactActivityTab).not.toHaveBeenCalled();
  await act(async () => notify("channel"));
  expect(account.readReactionActivity).toHaveBeenCalledTimes(2);
});

test("a failed preference read retries on selection and on history changes until saved", async () => {
  const { account, result } = fixture(2);
  await waitFor(() => expect(result.current.ready).toBe(true));
  await act(async () => result.current.select("reactions"));
  expect(account.readReactionActivity).toHaveBeenCalledTimes(2);
  expect(account.setCompactActivityTab).not.toHaveBeenCalled();
  const notify = account.subscribeToReactionActivity.mock.calls[0][0];
  await act(async () => notify("channel"));
  expect(account.setCompactActivityTab).toHaveBeenCalledExactlyOnceWith(
    "team",
    "reactions",
    "0",
  );
  expect(result.current.compactTab).toBe("reactions");
  await act(async () => notify("channel"));
  expect(account.readReactionActivity).toHaveBeenCalledTimes(3);
});

test.each(["resolve", "reject"])(
  "compact tab writes commit in selection order after a delayed %s",
  async (outcome) => {
    const { account, result } = fixture();
    await waitFor(() => expect(result.current.ready).toBe(true));
    let stored = "mentions";
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    account.setCompactActivityTab.mockImplementation(
      async (_team, tab, membership) => {
        if (tab === "reactions") {
          await blocked;
          if (outcome === "reject") throw new Error("storage");
        }
        stored = tab;
        return { membership, compactTab: tab };
      },
    );
    await act(async () => {
      result.current.select("reactions");
      result.current.select("mentions");
    });
    const calls = account.setCompactActivityTab.mock.calls.length;
    expect(result.current.compactTab).toBe("mentions");
    await act(async () => release());
    expect(stored).toBe("mentions");
    expect(calls).toBe(1);
    expect(account.setCompactActivityTab).toHaveBeenCalledTimes(2);
    expect(result.current.compactTab).toBe("mentions");
  },
);

test("a delayed activity read cannot reset a later compact tab choice", async () => {
  const { account, result } = fixture();
  await waitFor(() => expect(result.current.ready).toBe(true));
  let pending!: () => void;
  account.readReactionActivity.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        pending = () =>
          resolve({
            membership: "0",
            compactTab: "mentions",
          });
      }),
  );
  act(() => account.subscribeToReactionActivity.mock.calls[0][0]());
  await act(async () => result.current.select("reactions"));
  await act(async () => pending());
  expect(result.current.compactTab).toBe("reactions");
});

test("channel updates skip tab reads and catalog changes coalesce", async () => {
  const { account, result } = fixture();
  await waitFor(() => expect(result.current.ready).toBe(true));
  const read = account.readReactionActivity;
  const before = result.current;
  read.mockClear();
  const notify = account.subscribeToReactionActivity.mock.calls[0][0];
  await act(async () => notify("channel"));
  expect(read).not.toHaveBeenCalled();
  await act(async () => {
    for (let i = 0; i < 100; i++) notify();
  });
  expect(read).toHaveBeenCalledTimes(2);
  expect(result.current).toBe(before);
});
