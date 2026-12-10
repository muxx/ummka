import type { ChannelProfile } from "./channel-profiles.ts";
import type { LinkPreview } from "./integration-cards.ts";
import type { LocalPost } from "./local-history.ts";

export type Permalink = Extract<LinkPreview, { kind: "permalink" }>;
type Quote = { post: LocalPost; profile?: ChannelProfile };
type Target = { channelId: string; postId: string; sourceTeam?: string };

// This projection belongs to the displayed row. Symbols never enter stored posts,
// server payloads, or card signatures.
const openingQuote = Symbol("opening permalink quote");
type Projected = Permalink & { [openingQuote]?: () => Quote | undefined };
export function quoteForOpening(reference: Permalink) {
  return (reference as Projected)[openingQuote]?.();
}

export async function preparePermalinkQuotes(
  rows: LocalPost[],
  read: (targets: Target[]) => Promise<(LocalPost | null)[]>,
  authors: (
    ids: string[],
  ) => Promise<(id: string) => ChannelProfile | undefined>,
  observe: (channel: string) => () => boolean,
): Promise<LocalPost[]> {
  const sources = new Map<string, { target: Target; current: () => boolean }>();
  const references = new Map<Permalink, string>();
  for (const row of rows) {
    for (const card of row.cards ?? []) {
      const ref = card.linkPreview;
      if (ref?.kind !== "permalink") continue;
      const sourceTeam =
        ref.channelType === "O" || ref.channelType === "P"
          ? ref.team
          : undefined;
      const key = JSON.stringify([ref.channelId, ref.postId, sourceTeam]);
      references.set(ref, key);
      if (!sources.has(key))
        sources.set(key, {
          target: { channelId: ref.channelId, postId: ref.postId, sourceTeam },
          current: observe(ref.channelId),
        });
    }
  }
  if (!sources.size) return rows;
  // An unavailable quote or profile does not invalidate the timeline read.
  // Rebuild every reference below to discard any projection from a prior visit.
  const bodies = await read(
    Array.from(sources.values(), ({ target }) => target),
  ).catch(() => undefined);
  if (bodies && bodies.length !== sources.size)
    throw new TypeError("Incomplete SQLite quote projection");
  const ids = [
    ...new Set(bodies?.flatMap((body) => (body ? [body.userId] : []))),
  ];
  const profile = ids.length
    ? await authors(ids).catch(() => undefined)
    : undefined;
  const picked = new Map<string, Projected[typeof openingQuote]>();
  let index = 0;
  for (const [key, { current, target }] of sources) {
    const post = bodies?.[index++];
    if (
      profile &&
      post &&
      post.id === target.postId &&
      post.channelId === target.channelId
    )
      picked.set(key, () =>
        current() ? { post, profile: profile(post.userId) } : undefined,
      );
  }
  return rows.map((row) => {
    if (!row.cards?.some((card) => card.linkPreview?.kind === "permalink"))
      return row;
    return {
      ...row,
      cards: row.cards.map((card) => {
        const ref = card.linkPreview;
        if (ref?.kind !== "permalink") return card;
        const key = references.get(ref);
        return {
          ...card,
          linkPreview: {
            ...ref,
            [openingQuote]: key === undefined ? undefined : picked.get(key),
          },
        };
      }),
    };
  });
}
