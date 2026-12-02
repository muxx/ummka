import {
  type ChannelProfile,
  type NameFormat,
  teammateName,
} from "../mattermost/channel-profiles.ts";
import type {
  CardExcerptSource,
  IntegrationCard,
} from "../mattermost/integration-cards.ts";
import {
  hasPublishedMessage,
  type PublishedBlock,
  type PublishedInline,
  publishedPostDocument,
} from "./published-post-document.ts";
import {
  integrationCardBody,
  integrationCardFields,
  integrationCardHeading,
} from "./published-post-summary.ts";

export type PublishedMention = Extract<PublishedInline, { kind: "mention" }>;
type Group = { id: string; handle: string };
type Special = "all" | "channel" | "here";

function specialHandle(handle: string): Special | undefined {
  if (handle === "all" || handle === "channel" || handle === "here")
    return handle;
}

function* localCandidates(handle: string) {
  // A remote handle must never open the profile of a similarly named local user.
  if (handle.includes(":")) return;
  const base = handle.replace(/[._-]+$/u, "");
  if (!base || base.length > 64) return;
  const shortest = base.length + Number(!!specialHandle(base));
  for (let end = Math.min(64, handle.length); end >= shortest; end--)
    yield handle.slice(0, end);
}

function* mentions(
  document: readonly PublishedBlock[],
): Generator<PublishedMention> {
  function* inlines(
    nodes: readonly PublishedInline[],
  ): Generator<PublishedMention> {
    for (const node of nodes) {
      if (node.kind === "mention") yield node;
      else if ("children" in node) yield* inlines(node.children);
    }
  }

  for (const block of document) {
    if ("children" in block) yield* inlines(block.children);
    else if (block.kind === "quote") yield* mentions(block.blocks);
    else if (block.kind === "list") {
      for (const item of block.items) yield* mentions(item.blocks);
    } else if (block.kind === "table") {
      for (const row of [block.header, ...block.rows])
        for (const cell of row) yield* inlines(cell);
    }
  }
}

type MentionSource = {
  message?: string;
  cards?: readonly (CardExcerptSource & Partial<IntegrationCard>)[];
};

function* mentionDocuments(
  post: MentionSource,
): Generator<readonly PublishedBlock[]> {
  if (hasPublishedMessage(post) && post.message.includes("@"))
    yield publishedPostDocument(post);
  for (const card of post.cards ?? []) {
    if (card.pretext?.includes("@"))
      yield publishedPostDocument({ message: card.pretext });
    if (card.title?.includes("@"))
      yield [
        { kind: "paragraph", children: integrationCardHeading(card).nodes },
      ];
    if (card.text?.includes("@")) yield integrationCardBody(card).blocks;
    if (card.fields?.some((field) => field.value?.includes("@")))
      for (const field of integrationCardFields({
        ...card,
        fields: card.fields,
      }))
        yield field.blocks;
  }
}

export function visibleMentionNames(posts: readonly MentionSource[]) {
  const handles = new Set<string>();
  const names = new Set<string>();
  for (const post of posts) {
    for (const document of mentionDocuments(post))
      for (const { handle } of mentions(document)) {
        for (const name of localCandidates(handle)) {
          handles.add(handle);
          names.add(name);
        }
      }
  }
  return { usernames: [...names].sort(), handles: [...handles].sort() };
}

export function mentionDisplayName(
  profile: ChannelProfile,
  format: NameFormat,
) {
  return `@${teammateName(profile, format)}`;
}

export function unclaimedGroupMentions(
  handles: readonly string[],
  unmatched: (name: string) => boolean,
) {
  return handles.filter((handle) =>
    [...localCandidates(handle)].every(unmatched),
  );
}

export function publishedMentionTarget(
  { handle }: PublishedMention,
  person: (name: string) => ChannelProfile | undefined,
  group: (name: string) => Group | undefined,
  unmatched: (name: string) => boolean,
) {
  const special = specialHandle(handle);
  if (special) return { kind: "special", handle: special } as const;
  const candidates = [...localCandidates(handle)];
  for (const name of candidates) {
    const profile = person(name);
    if (profile?.username === name && !profile.deleteAt)
      return { kind: "person", handle: name, profile } as const;
    if (!unmatched(name)) return;
  }
  for (const name of candidates) {
    const entry = group(name);
    if (entry?.handle === name)
      return { kind: "group", handle: name, group: entry } as const;
  }
  const trimmed = specialHandle(handle.replace(/[._-]+$/u, ""));
  if (trimmed) return { kind: "special", handle: trimmed } as const;
}
