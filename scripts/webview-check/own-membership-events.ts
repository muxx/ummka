import type { ChannelEventNotice } from "../../src/mattermost/account-channel-events.ts";
import type { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";

type Account = Awaited<ReturnType<typeof openAccountRestConnection>>;

function latch() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, wait };
}

export async function checkOwnMembershipEvents(account: Account) {
  const channelId = "c".repeat(26),
    teamId = "Team0123456789012345678901";
  const teamless = "g".repeat(26);
  const readDrafts = () =>
    Promise.all([
      account.readDraft({ channelId, rootId: "r".repeat(26) }),
      account.readDraft({ channelId, rootId: "x".repeat(26) }),
    ]);
  const drafts = await readDrafts();
  const [saved, absent] = drafts;
  if (
    !saved.revision ||
    !saved.message ||
    absent.revision !== null ||
    absent.message !== ""
  )
    throw Error("Expected one saved thread draft and one never-written draft");
  const before = await account.readTeamSidebar(teamId);
  const history = {
    kind: "latest" as const,
    channelId,
    collapsedThreads: true,
    limit: 2,
  };
  const cached = await account.readChannelWindow(history);
  if (before?.selectedChannel !== channelId || !cached?.posts.length)
    throw Error(
      "Expected the selected membership fixture to contain stored posts",
    );
  const owner = new AbortController();
  const rejected = Error("membership consumer did not commit its work");
  let previousPost = false,
    refused = false,
    confirmed = false,
    joined = 0,
    initial = false;
  function read(notice: ChannelEventNotice) {
    if (notice.kind === "reconcile") {
      if (initial) throw Error("Unexpected second replacement queue");
      initial = true;
      return;
    }
    if (!initial)
      throw Error("Membership escaped the replacement queue boundary");
    if (notice.kind === "posts") {
      if (notice.changes.length !== 1)
        throw Error("A post group crossed an own membership change");
      const id = notice.changes[0].postId;
      if (id === "1".padStart(26, "0") && !confirmed) {
        previousPost = true;
        return;
      }
      if (id !== "6".padStart(26, "0") || !confirmed || joined !== 2)
        throw Error("Misplaced post after own membership change");
      return "done";
    }
    if (notice.kind !== "ownChannelMembership" || !previousPost)
      throw Error("Unexpected membership recipient or order");
    if (notice.change === "left") {
      if (
        notice.channelId !== channelId ||
        Object.keys(notice).sort().join() !== "change,channelId,kind" ||
        confirmed
      )
        throw Error("Unexpected own removal fields or duplicate after commit");
      if (!refused) {
        refused = true;
        throw rejected;
      }
      confirmed = true;
    } else {
      if (
        !confirmed ||
        notice.channelId !== (joined === 0 ? channelId : teamless) ||
        Object.keys(notice).sort().join() !== "change,channelId,kind,teamId" ||
        notice.teamId !== (joined === 0 ? teamId : null)
      )
        throw Error("Unexpected join fields or order");
      joined++;
    }
  }
  const deadline = AbortSignal.timeout(18000);
  const signal = AbortSignal.any([deadline, owner.signal]);
  try {
    const blocked = latch();
    const rejectDelivery = latch();
    const observed = account.observeChannelEvents(async (notice) => {
      try {
        read(notice);
      } catch (error) {
        if (error !== rejected) throw error;
        blocked.open();
        await rejectDelivery.wait;
        throw error;
      }
    }, signal);
    try {
      await Promise.race([blocked.wait, observed]);
      deadline.throwIfAborted();
      const heldDrafts = await readDrafts();
      if (
        !refused ||
        confirmed ||
        joined ||
        JSON.stringify(heldDrafts) !== JSON.stringify(drafts)
      )
        throw Error(
          "An unacknowledged membership let later events or storage changes through",
        );
    } finally {
      rejectDelivery.open();
    }
    try {
      await observed;
      throw Error("The failed membership application was acknowledged");
    } catch (error) {
      if (error !== rejected) throw error;
    }
    if (confirmed || joined)
      throw Error("A later membership was applied after refusal");
    let done = false;
    await account.observeChannelEvents(async (notice) => {
      if (read(notice) === "done") {
        done = true;
        owner.abort();
      }
    }, signal);
    deadline.throwIfAborted();
    if (!done || !confirmed || joined !== 2)
      throw Error("The signed membership was not replayed");
    if (JSON.stringify(await readDrafts()) !== JSON.stringify(drafts))
      throw Error(
        "Membership replay changed local draft contents or revisions",
      );
    if (
      JSON.stringify(await account.readTeamSidebar(teamId)) !==
      JSON.stringify(before)
    )
      throw Error("Membership replay changed the sidebar");
    const after = await account.readChannelWindow(history);
    if (!after)
      throw Error("Membership replay removed the saved channel window");
    const expectedPosts = cached.posts.map((post, index) => {
      const expected = { ...post };
      // Both projections are stamped from the account observation in the same SQLite row.
      for (const key of [
        "reactionObservation",
        "threadSummaryObservation",
      ] as const) {
        const previous = post[key];
        if (previous === undefined) continue;
        const next = after.posts[index]?.[key];
        if (next === undefined || BigInt(next) <= BigInt(previous))
          throw Error(`Membership replay did not advance ${key}`);
        expected[key] = next;
      }
      if (
        expected.reactionObservation !== undefined &&
        expected.threadSummaryObservation !== undefined &&
        expected.reactionObservation !== expected.threadSummaryObservation
      )
        throw Error(
          "Membership replay returned different account observations for the same post",
        );
      return expected;
    });
    if (
      JSON.stringify(after) !==
      JSON.stringify({ ...cached, posts: expectedPosts })
    )
      throw Error(
        "Membership replay changed saved history contents or ordering",
      );
  } finally {
    owner.abort();
  }
}
