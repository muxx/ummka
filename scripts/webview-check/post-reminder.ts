import type { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";
import { FetchError, ResponseError } from "../../vendor/mattermost/index.js";

export const reminderReceiptCase = "post-reminder-retired";
const reminderTime = 1_817_000_123;
export const reminderWrites = [
  ["", "p", reminderTime],
  ["/team/chat", "r", reminderTime + 60],
  ["", "p", reminderTime + 120],
  ["/team/chat", "f", reminderTime],
  ["/team/chat", "i", reminderTime],
  ["/team/chat", "a", reminderTime],
  ["/team/chat", "b", reminderTime],
  ["/team/chat", "c", reminderTime],
  ["/team/chat", "l", reminderTime],
  ["/team/chat", "s", reminderTime],
] as const;

type Account = Awaited<ReturnType<typeof openAccountRestConnection>>;

async function rejected(action: Promise<void>) {
  try {
    await action;
  } catch (error) {
    return error;
  }
  throw Error("The signed reminder unexpectedly succeeded");
}

export async function checkPostReminder(
  root: Account,
  prefixed: Account,
  userId: string,
  openAccount: typeof openAccountRestConnection,
  observe: (step: string, name: string) => Promise<void>,
) {
  for (const [prefix, code, targetTime] of reminderWrites.slice(0, 3))
    await (prefix ? prefixed : root).setOwnPostReminder({
      postId: code.repeat(26),
      targetTime,
    });

  const send = (code: string) =>
    prefixed.setOwnPostReminder({
      postId: code.repeat(26),
      targetTime: reminderTime,
    });
  for (const [code, status] of [
    ["f", 403],
    ["i", 500],
  ] as const) {
    const error = await rejected(send(code));
    if (!(error instanceof ResponseError) || error.response.status !== status)
      throw Error("The signed reminder lost its HTTP failure status");
    const body = await error.response.json();
    if (body.status_code !== status)
      throw Error("The signed reminder lost its failure body");
  }
  for (const code of ["a", "b", "c"]) {
    const error = await rejected(send(code));
    if (!(error instanceof Error))
      throw Error("The signed reminder did not reject a missing confirmation");
  }
  if (!((await rejected(send("l"))) instanceof FetchError))
    throw Error("The signed reminder lost its transport failure");

  const retiring = await openAccount(prefixed.basePath, userId);
  try {
    const pending = rejected(
      retiring.setOwnPostReminder({
        postId: "s".repeat(26),
        targetTime: reminderTime,
      }),
    );
    await Promise.race([
      observe("received", reminderReceiptCase),
      pending.then(() => {
        throw Error("The reminder was cancelled before reaching the server");
      }),
    ]);
    await retiring.close();
    if ((await pending) !== "cancelled")
      throw Error(
        "The retired account published an unexpected reminder result",
      );
    await observe("closed", reminderReceiptCase);
  } finally {
    if (!retiring.lifetime.aborted) await retiring.close();
  }
}
