import { openPostNavigation } from "../../src/channels/post-navigation.ts";
import { openResultTraversal } from "../../src/channels/result-traversal.ts";
import { openSearchResults } from "../../src/channels/search-results-session.ts";
import {
  openAccountRestConnection,
  openNativeRestConnection,
} from "../../src/mattermost/native-rest.ts";

export async function checkResultTraversal(url: string) {
  const account = await openAccountRestConnection(url, "f".repeat(26));
  const teamId = "Team0123456789012345678901",
    channelId = "c".repeat(26);
  const reply = "w".repeat(26),
    otherPost = "y".repeat(26);
  const source = openSearchResults(account, {
    teamId: null,
    terms: "walk targets",
    timeZoneOffsetSeconds: 0,
    includeDeletedChannels: false,
    isOrSearch: false,
  });
  const owner = new AbortController();
  try {
    await source.select("posts");
    const openTraversal = () =>
      openResultTraversal(
        { kind: "search", tab: "posts", model: source },
        { rid: account.rid, teamId, channelId, scroll: 19 },
        owner.signal,
      );
    const traversal = openTraversal();
    const rows: string[] = [];
    const open: Parameters<typeof traversal.open>[1] = async (
      target,
      signal,
    ) => {
      const result = await openPostNavigation(
        account,
        target,
        teamId,
        async () => false,
        signal,
      ).open();
      if (result.target.kind !== "ready")
        throw Error("Fixture target no longer accessible");
      if (
        result.target.teamId !== (target.id === reply ? teamId : "s".repeat(26))
      )
        throw Error(
          "The standard resolver did not identify the expected result team",
        );
      rows.push(result.target.post.id);
      return true;
    };
    if (
      !(await traversal.open(reply, open)) ||
      !(await traversal.step(1, open)) ||
      (await traversal.step(1, open))
    )
      throw Error("Could not traverse the two loaded search targets");
    const last = traversal.getSnapshot();
    if (
      last?.number !== 2 ||
      last.count !== 2 ||
      !last.partial ||
      last.canGoForward ||
      rows.join(",") !== [reply, otherPost].join(",")
    )
      throw Error("The last loaded result must keep its incomplete boundary");
    const verifyOrigin: Parameters<typeof traversal.takeOrigin>[1] = async (
      team,
      channel,
      signal,
    ) => {
      const target = await account.readPostDestination(reply, signal);
      return (
        target.channel.id === channel &&
        target.channel.joined &&
        target.team?.id === team &&
        target.team.joined
      );
    };
    const restored = await traversal.takeOrigin(account.rid, verifyOrigin);
    if (
      restored?.rowId !== otherPost ||
      restored.source.tab !== "posts" ||
      restored.scroll !== 19 ||
      restored.source.model !== source
    )
      throw Error("Did not return the exact row in the live search");
    const revoked = openTraversal();
    if (!(await revoked.open(otherPost, open)))
      throw Error("Could not reopen the cross-team search result");
    const control = await openNativeRestConnection(url);
    try {
      const answer = await control.fetchApi(
        `${control.basePath}/api/v4/system/ping?step=traversal-deny-origin`,
      );
      if (answer.status !== 204)
        throw Error("Could not revoke the fixture origin");
    } finally {
      await control.close();
    }
    if (await revoked.takeOrigin(account.rid, verifyOrigin))
      throw Error("Restored the search from a revoked source");
    const retired = openTraversal();
    if (!(await retired.open(otherPost, open)))
      throw Error("Could not start the retired account check");
    const otherAccount = await openAccountRestConnection(
      `${new URL(url).origin}/team/chat/secondary`,
      "b".repeat(26),
    );
    try {
      if (
        await retired.takeOrigin(otherAccount.rid, async () => {
          throw Error("Another signed account reached the previous origin");
        })
      )
        throw Error("Another signed account received the previous search");
    } finally {
      await otherAccount.close();
    }
    let release!: () => void;
    let reached!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const pending = retired.step(-1, async (target, signal) => {
      const ready = await open(target, signal);
      reached();
      await gate;
      return ready;
    });
    await Promise.race([
      started,
      pending.then(() => {
        throw Error("The scope did not open a neighboring result");
      }),
    ]);
    owner.abort();
    release();
    if ((await pending) || retired.getSnapshot())
      throw Error("Late old-account result changed the current position");
    console.log(
      "Native traversal verified the cross-team search, partial boundary, exact return and cancelled account scope.",
    );
  } finally {
    owner.abort();
    source.close();
    await account.close();
  }
}
