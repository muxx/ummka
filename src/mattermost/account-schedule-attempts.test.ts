import { invoke } from "@tauri-apps/api/core";
import { beforeEach, expect, test, vi } from "vitest";
import { Configuration } from "../../vendor/mattermost/index.js";
import {
  accountScheduleAttempts,
  type ScheduleAttempt,
} from "./account-schedule-attempts.ts";
import { accountScheduledPosts } from "./account-scheduled-posts.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const user = "a".repeat(26);
const team = "b".repeat(26);
const channel = "c".repeat(26);
const thread = "d".repeat(26);
const identifier = "e".repeat(26);
const fileId = "f".repeat(26);
const selected = ["fa151778-087a-4d28-802e-628b41389dc7"];
const selection = {
  location: { teamId: team, channelId: channel, rootId: thread },
  revision: "aa".repeat(16),
  selected,
  scheduledAt: 1_900_000_000_000,
};
const attempt: ScheduleAttempt = {
  id: identifier,
  ...selection.location,
  includeDirectChannels: false,
  scheduledAt: selection.scheduledAt,
  manualSelectedAt: null,
  checkedMissing: false,
};
const checked = { ...attempt, checkedMissing: true };
const verification = { attempt, mayRecordMissing: true };
const prepared = {
  kind: "ready",
  attempt,
  reservation: 30,
  message: "The exact saved draft",
  fileIds: [fileId],
  props: { example: [false, 0, null] },
  priority: { priority: "important", requestedAck: false },
};
const receipt = {
  id: identifier,
  user_id: user,
  channel_id: channel,
  root_id: thread,
  message: prepared.message,
  create_at: 10,
  update_at: 10,
  scheduled_at: attempt.scheduledAt,
};

function fixture() {
  const lifetime = new AbortController();
  const changed = vi.fn();
  const http = vi.fn<typeof fetch>();
  const config = new Configuration({
    basePath: "https://schedule.example.test",
    accessToken: "synthetic-signed-session",
    fetchApi: http,
  });
  async function whileOpen<T>(
    operation: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ) {
    const active = signal
      ? AbortSignal.any([signal, lifetime.signal])
      : lifetime.signal;
    active.throwIfAborted();
    const result = await operation(active);
    active.throwIfAborted();
    return result;
  }
  const scheduled = accountScheduledPosts(
    config,
    user,
    whileOpen,
    async () => null,
    async () => null,
  );
  const schedule = accountScheduleAttempts(
    25,
    user,
    scheduled,
    whileOpen,
    changed,
  );
  return {
    schedule,
    window: schedule.attach(9),
    nextWindow: schedule.attach(10),
    lifetime,
    changed,
    http,
  };
}
beforeEach(() => {
  ipc.mockReset();
});

test("reads an unknown receipt using its original ID and never sends a second POST", async () => {
  const { schedule, window, nextWindow, changed, http } = fixture();
  ipc
    .mockResolvedValueOnce(prepared)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(attempt)
    .mockResolvedValueOnce({ kind: "existing", attempt })
    .mockResolvedValueOnce(verification)
    .mockResolvedValueOnce(checked)
    .mockResolvedValueOnce(verification)
    .mockResolvedValueOnce({
      kind: "confirmed",
      draft: { message: "", revision: "bb".repeat(16) },
      recentManualChoice: null,
    });
  http
    .mockRejectedValueOnce(new TypeError("connection closed after request"))
    .mockResolvedValueOnce(Response.json({ [team]: [] }))
    .mockResolvedValueOnce(
      Response.json({
        [team]: [
          { ...receipt, id: "g".repeat(26) },
          { ...receipt, channel_id: "h".repeat(26) },
          { ...receipt, root_id: "i".repeat(26) },
          receipt,
        ],
      }),
    );

  await expect(window.scheduleDraft(selection)).resolves.toEqual({
    kind: "unconfirmed",
    attempt,
  });
  await expect(
    schedule.readScheduleAttempt(selection.location),
  ).resolves.toEqual(attempt);
  await expect(nextWindow.scheduleDraft(selection)).resolves.toEqual({
    kind: "existing",
    attempt,
  });
  await expect(
    nextWindow.verifyScheduleAttempt(selection.location, identifier),
  ).resolves.toEqual({ kind: "unconfirmed", attempt: checked });
  expect(changed).not.toHaveBeenCalled();
  await expect(
    nextWindow.verifyScheduleAttempt(selection.location, identifier),
  ).resolves.toMatchObject({
    kind: "confirmed",
    post: { id: identifier },
    draft: { message: "" },
  });

  expect(http.mock.calls.map(([, options]) => options?.method)).toEqual([
    "POST",
    "GET",
    "GET",
  ]);
  for (const [, request] of http.mock.calls)
    expect(new Headers(request?.headers).get("Authorization")).toBe(
      "Bearer synthetic-signed-session",
    );
  expect(JSON.parse(String(http.mock.calls[0]?.[1]?.body))).toEqual({
    id: identifier,
    channel_id: channel,
    root_id: thread,
    scheduled_at: attempt.scheduledAt,
    message: prepared.message,
    file_ids: [fileId],
    props: prepared.props,
    priority: prepared.priority,
  });
  expect(ipc).toHaveBeenNthCalledWith(8, "confirm_schedule_attempt", {
    rid: 25,
    workspace: 10,
    receipt: {
      id: identifier,
      userId: user,
      channelId: channel,
      rootId: thread,
    },
  });
  expect(changed).toHaveBeenCalledOnce();
});

test("failed local reservation and cancellation before unknown dispatch never send", async () => {
  const { window, lifetime, http } = fixture();
  ipc.mockRejectedValueOnce("history_unavailable");
  await expect(window.scheduleDraft(selection)).rejects.toBe(
    "history_unavailable",
  );

  let commit!: (value: unknown) => void;
  const beforeDispatch = new Promise((resolve) => {
    commit = resolve;
  });
  ipc.mockReturnValueOnce(beforeDispatch);
  const booking = window.scheduleDraft(selection);
  await vi.waitFor(() => expect(ipc).toHaveBeenCalledTimes(2));
  lifetime.abort("retired");
  commit(prepared);
  await expect(booking).rejects.toBe("retired");
  expect(http).not.toHaveBeenCalled();
  expect(ipc).toHaveBeenLastCalledWith("release_schedule_dispatch", {
    rid: 25,
    reservation: prepared.reservation,
  });
});

test("reserves the exact manual selection before sending the scheduled post", async () => {
  const { window, http } = fixture();
  const manualSelectedAt = 1_800_000_000_005;
  const recentManualChoice = {
    scheduledAt: selection.scheduledAt,
    updatedAt: manualSelectedAt,
  };
  ipc.mockResolvedValueOnce(prepared).mockResolvedValueOnce({
    kind: "confirmed",
    draft: null,
    recentManualChoice,
  });
  http.mockResolvedValueOnce(Response.json(receipt, { status: 201 }));

  await expect(
    window.scheduleDraft({ ...selection, manualSelectedAt }),
  ).resolves.toMatchObject({
    kind: "confirmed",
    recentManualChoice,
  });
  expect(ipc).toHaveBeenNthCalledWith(1, "reserve_schedule_attempt", {
    rid: 25,
    workspace: 9,
    request: expect.objectContaining({ manualSelectedAt }),
  });
  expect(http).toHaveBeenCalledOnce();
  const wire = JSON.parse(String(http.mock.calls[0]?.[1]?.body));
  expect(wire).not.toHaveProperty("manualSelectedAt");
  expect(wire).not.toHaveProperty("manual_selected_at");
});

test("returns the recovered manual choice or preset from the exact native confirmation", async () => {
  const { nextWindow, http } = fixture();
  for (const manualSelectedAt of [1_800_000_000_005, null]) {
    const recentManualChoice =
      manualSelectedAt === null
        ? null
        : {
            scheduledAt: selection.scheduledAt,
            updatedAt: manualSelectedAt,
          };
    ipc
      .mockResolvedValueOnce({
        ...verification,
        attempt: { ...attempt, manualSelectedAt },
      })
      .mockResolvedValueOnce({
        kind: "confirmed",
        draft: null,
        recentManualChoice,
      });
    http.mockResolvedValueOnce(Response.json({ [team]: [receipt] }));
    await expect(
      nextWindow.verifyScheduleAttempt(selection.location, identifier),
    ).resolves.toMatchObject({
      kind: "confirmed",
      recentManualChoice,
    });
  }
  expect(http.mock.calls.map(([, options]) => options?.method)).toEqual([
    "GET",
    "GET",
  ]);
});

test("a signed permanent refusal releases only its attempt and preserves the draft", async () => {
  const { window, changed, http } = fixture();
  ipc.mockResolvedValueOnce(prepared).mockResolvedValueOnce(undefined);
  http.mockResolvedValueOnce(
    Response.json(
      {
        id: "api.scheduled_posts.license_error",
        status_code: 400,
        message: "Fixture license limit",
      },
      { status: 400 },
    ),
  );
  await expect(window.scheduleDraft(selection)).resolves.toMatchObject({
    kind: "refused",
    refusal: { status: 400, code: "api.scheduled_posts.license_error" },
  });
  expect(http).toHaveBeenCalledOnce();
  expect(ipc).toHaveBeenNthCalledWith(2, "refuse_schedule_attempt", {
    rid: 25,
    id: identifier,
  });
  expect(changed).not.toHaveBeenCalled();
});

test("a personal attempt uses the current visible team for the signed global direct group", async () => {
  const { window, http, changed } = fixture();
  const currentTeam = "m".repeat(26);
  const location = { ...selection.location, teamId: currentTeam };
  ipc
    .mockResolvedValueOnce({
      ...verification,
      attempt: { ...attempt, includeDirectChannels: true },
    })
    .mockResolvedValueOnce({
      kind: "confirmed",
      draft: null,
      recentManualChoice: null,
    });
  http.mockResolvedValueOnce(
    Response.json({
      [currentTeam]: [],
      directChannels: [receipt],
    }),
  );
  await expect(
    window.verifyScheduleAttempt(location, identifier),
  ).resolves.toMatchObject({
    kind: "confirmed",
    post: { id: identifier },
    draft: null,
  });
  expect(http).toHaveBeenCalledOnce();
  const url = new URL(String(http.mock.calls[0]?.[0]));
  expect(url.pathname).toBe(`/api/v4/posts/scheduled/team/${currentTeam}`);
  expect(url.search).toBe("?includeDirectChannels=true");
  expect(changed).not.toHaveBeenCalled();
});

test("an interrupted signed read does not permit a retry at the same deadline", async () => {
  const { window, nextWindow, http } = fixture();
  ipc
    .mockResolvedValueOnce(verification)
    .mockResolvedValueOnce({ kind: "existing", attempt });
  http.mockRejectedValueOnce(new Error("Lost verification response"));
  await expect(
    window.verifyScheduleAttempt(selection.location, identifier),
  ).rejects.toThrow();
  await expect(
    nextWindow.scheduleDraft({ ...selection, replaceMissingId: identifier }),
  ).resolves.toEqual({ kind: "existing", attempt });
  expect(ipc.mock.calls.map(([command]) => command)).toEqual([
    "begin_schedule_verification",
    "reserve_schedule_attempt",
  ]);
  expect(http.mock.calls.map(([, options]) => options?.method)).toEqual([
    "GET",
  ]);
});

test("an explicit retry at the same time sends a new ID after the signed empty read and ignores the old receipt", async () => {
  const { window, nextWindow, changed, http } = fixture();
  const next = {
    ...attempt,
    id: "n".repeat(26),
  };
  const mark = vi.fn();
  ipc.mockImplementation(async (command, args) => {
    switch (command) {
      case "begin_schedule_verification":
        return verification;
      case "record_schedule_attempt_missing":
        mark(args);
        return checked;
      case "reserve_schedule_attempt":
        return { ...prepared, attempt: next };
      case "confirm_schedule_attempt":
        return { kind: "changed" };
      case "release_schedule_dispatch":
        return;
      default:
        throw Error(command);
    }
  });
  let releaseRead!: (response: Response) => void;
  const heldRead = new Promise<Response>((resolve) => {
    releaseRead = resolve;
  });
  http
    .mockResolvedValueOnce(Response.json({ [team]: [] }))
    .mockReturnValueOnce(heldRead)
    .mockRejectedValueOnce(new TypeError("response lost"));

  await expect(
    window.verifyScheduleAttempt(selection.location, identifier),
  ).resolves.toMatchObject({ kind: "unconfirmed", attempt: checked });
  expect(mark).toHaveBeenCalledExactlyOnceWith({
    rid: 25,
    teamId: team,
    address: { channelId: channel, rootId: thread },
    id: identifier,
    mayRecordMissing: true,
  });
  expect(http).toHaveBeenCalledOnce();
  const previous = window.verifyScheduleAttempt(selection.location, identifier);
  await vi.waitFor(() => expect(http).toHaveBeenCalledTimes(2));
  await expect(
    nextWindow.scheduleDraft({
      ...selection,
      scheduledAt: next.scheduledAt,
      replaceMissingId: identifier,
    }),
  ).resolves.toMatchObject({ kind: "unconfirmed", attempt: next });
  releaseRead(Response.json({ [team]: [receipt] }));
  await expect(previous).resolves.toEqual({ kind: "changed" });
  expect(changed).not.toHaveBeenCalled();
  expect(mark).toHaveBeenCalledOnce();
  expect(http.mock.calls.map(([, options]) => options?.method)).toEqual([
    "GET",
    "GET",
    "POST",
  ]);
  expect(JSON.parse(String(http.mock.calls[2]?.[1]?.body))).toMatchObject({
    id: next.id,
    scheduled_at: next.scheduledAt,
  });
});
