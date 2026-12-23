import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { RecentEmoji } from "../mattermost/account-recent-emoji.ts";
import { isMattermostEmojiName } from "../mattermost/model-fields.ts";
import type { StandardEmojiTone } from "../mattermost/standard-emoji-picker.ts";
import type { ComposerEmojiAccount } from "./ComposerEmojiPicker.tsx";
import { composerEmojiHistory } from "./composer-emoji-history.ts";
import { composerEmojiTone } from "./composer-emoji-tone.ts";
import { openEmojiPaletteResults } from "./emoji-palette-results.ts";
import type { ReactionWrite } from "./use-published-reactions.ts";
import { useStandardEmojiCatalog } from "./use-standard-emoji-catalog.ts";

export type ComposerReactionSource = () =>
  | {
      subscribe: (notify: () => void) => () => void;
      snapshot: () => ReactionWrite | null;
      customEmojiId?: (name: string) => Promise<string | undefined>;
      names: (write: ReactionWrite | null) => string[];
    }
  | undefined;

export type EmojiChoice = {
  reference: RecentEmoji;
  glyph?: string;
  alias?: string;
  owned: boolean;
};
type Directory = Exclude<
  ReturnType<typeof useStandardEmojiCatalog>,
  "failed" | undefined
>;
type Snapshot = ReturnType<
  ReturnType<typeof openEmojiPaletteResults>["getSnapshot"]
>;
const empty: readonly RecentEmoji[] = [];
const unsubscribe = () => {};
const inactive = () => unsubscribe;
const none = () => undefined;

function rankMatches(
  local: Directory,
  query: string,
  tone: StandardEmojiTone,
  recent: readonly RecentEmoji[],
  server: Snapshot,
  lowercase: Snapshot | undefined,
  badges: readonly RecentEmoji[],
  own: readonly string[],
  reaction: boolean,
) {
  const term = query.toLowerCase();
  function strength(name: string) {
    if (name === term) return 0;
    if (name.startsWith(term)) return 1;
    return name.includes(term) ? 2 : 3;
  }
  type Ranked = EmojiChoice & { rank: number; order: number };
  const choices = new Map<string, Ranked>();
  function add(
    reference: RecentEmoji,
    match: string,
    family: string,
    glyph?: string,
  ) {
    const canonical =
      reference.kind === "standard"
        ? local.findStandardEmoji(reference.name)?.primaryName
        : undefined;
    const index = recent.findIndex((item) =>
      reference.kind === "custom"
        ? item.kind === "custom" && item.id === reference.id
        : item.kind === "standard" && item.name === canonical,
    );
    const owned = own.includes(reference.name);
    const candidate = {
      owned,
      reference,
      glyph,
      alias: reference.name.toLowerCase().includes(term) ? undefined : match,
      rank: owned
        ? reference.name === query
          ? -1
          : strength(reference.name.toLowerCase())
        : 4 + strength(match),
      order: index < 0 ? recent.length : index,
    };
    const previous = choices.get(family);
    if (
      !previous ||
      candidate.rank < previous.rank ||
      (candidate.rank === previous.rank && candidate.order < previous.order)
    )
      choices.set(family, candidate);
  }
  // A pair can carry one tone per person. When the base matches, apply
  // the saved tone. Otherwise rank all variants matching the explicit fragment.
  const variant = /(?:_(?:medium_)?(?:light|medium|dark)_skin_tone)+$/;
  const matches = local.searchStandardEmoji(term);
  const matchingNames = new Set(matches.map((row) => row.primaryName));
  for (const { primaryName, aliases, match } of matches) {
    if (primaryName.startsWith("skin-tone-")) continue;
    const base = primaryName.replace(variant, "");
    if (primaryName !== base && matchingNames.has(base)) continue;
    const matched = aliases.includes(term) ? term : match;
    // Mattermost stores reactions by the original name. Several owned
    // aliases can map to the same glyph, even on a single post.
    for (const name of own) {
      const owned = local.findStandardEmoji(name);
      if (
        owned?.glyph &&
        isMattermostEmojiName(name) &&
        (owned.primaryName === primaryName ||
          (primaryName === base &&
            owned.primaryName.replace(variant, "") === base))
      ) {
        add({ kind: "standard", name }, matched, base, owned.glyph);
      }
    }
    const selected = local.standardEmojiForTone(primaryName, tone);
    if (!selected?.glyph) continue;
    let name = selected.primaryName;
    if (reaction && !isMattermostEmojiName(name)) {
      const shorter =
        selected.primaryName === primaryName &&
        aliases.find(isMattermostEmojiName);
      if (!shorter) continue;
      name = shorter;
    }
    add({ kind: "standard", name }, matched, base, selected.glyph);
  }
  if (!server.denied && !lowercase?.denied) {
    const remote = server.search.term === query ? server.search.entries : [];
    const fallback =
      lowercase?.search.term === term ? lowercase.search.entries : [];
    const seenIds = new Set<string>();
    for (const item of [
      ...remote,
      ...fallback,
      ...badges,
      ...server.browse.entries,
      ...recent,
    ]) {
      if (item.kind !== "custom") continue;
      const name = item.name.toLowerCase();
      if (
        !name.includes(term) ||
        local.findStandardEmoji(item.name) ||
        choices.has(item.name) ||
        seenIds.has(item.id) ||
        server.browse.missing?.has(item.id)
      )
        continue;
      seenIds.add(item.id);
      add(item, name, item.name);
    }
  }
  // For a shared "thumb" prefix keep the positive choice first, as in Mattermost.
  const label = (item: EmojiChoice) => item.alias ?? item.reference.name;
  return [...choices.values()].sort(
    (a, b) =>
      a.rank - b.rank ||
      a.order - b.order ||
      Number(a.reference.kind === "custom") -
        Number(b.reference.kind === "custom") ||
      (label(a) === "thumbsup" && label(b) === "thumbsdown"
        ? -1
        : label(a) === "thumbsdown" && label(b) === "thumbsup"
          ? 1
          : label(a).localeCompare(label(b), "en")),
  );
}

export function useComposerEmojiChoices(
  account: ComposerEmojiAccount | undefined,
  term: string | undefined,
  online: boolean,
  ownReactions: ComposerReactionSource | undefined,
  reaction: boolean,
) {
  const target = useMemo(() => ownReactions?.(), [ownReactions]);
  const write = useSyncExternalStore(
    target?.subscribe ?? inactive,
    target?.snapshot ?? none,
  );
  const own = useMemo(
    () => target?.names(write ?? null) ?? [],
    [target, write],
  );
  const active = term ? account : undefined;
  const local = useStandardEmojiCatalog(Boolean(active));
  const history = active && composerEmojiHistory(active);
  const tones = active && composerEmojiTone(active);
  const recent = useSyncExternalStore(
    history?.subscribe ?? inactive,
    history?.getSnapshot ?? none,
  );
  const tone = useSyncExternalStore(
    tones?.subscribe ?? inactive,
    tones?.getSuggestionTone ?? none,
  );
  useEffect(() => {
    void history?.refresh();
    void tones?.refresh();
  }, [history, tones]);
  // The signed lookup is case-sensitive. Preserve the typed spelling and
  // also cover lowercase names as Web does, sharing the same account catalog.
  const folded = term?.toLowerCase();
  const server = useEmojiSearch(active, term, online);
  const lowercase = useEmojiSearch(
    active,
    folded !== term ? folded : undefined,
    online,
  );
  // Reuse exact lookups from reaction badges. A case-sensitive server
  // search can miss the spelling already present on the target post.
  const lookup = target?.customEmojiId;
  // Badge snapshots can refresh without changing any names. Emoji codes
  // never contain spaces, so the joined names provide a stable lookup key.
  const names = useMemo(() => {
    if (
      !online ||
      !lookup ||
      !folded ||
      !local ||
      local === "failed" ||
      server?.denied
    )
      return "";
    return own
      .filter(
        (name) =>
          name.toLowerCase().includes(folded) &&
          !local.findStandardEmoji(name) &&
          isMattermostEmojiName(name),
      )
      .join(" ");
  }, [online, lookup, folded, local, server?.denied, own]);
  const [resolved, setResolved] = useState<{
    lookup: typeof lookup;
    names: string;
    rows: RecentEmoji[];
  }>();
  useEffect(() => {
    if (!names || !lookup) return;
    let live = true;
    void Promise.all(
      names.split(" ").map(async (name) => {
        const id = await lookup(name);
        return id ? [{ kind: "custom" as const, id, name }] : [];
      }),
    ).then((entries) => {
      if (live) setResolved({ lookup, names, rows: entries.flat() });
    });
    return () => {
      live = false;
    };
  }, [lookup, names]);
  const badges =
    resolved && resolved.lookup === lookup && resolved.names === names
      ? resolved.rows
      : empty;
  const choices = useMemo(
    () =>
      local && local !== "failed" && tone && term && server
        ? rankMatches(
            local,
            term,
            tone,
            recent ?? empty,
            server,
            lowercase,
            badges,
            own,
            reaction,
          )
        : [],
    [local, term, tone, recent, server, lowercase, badges, own, reaction],
  );
  const initializing = Boolean(
    active && (local === undefined || tone === undefined),
  );
  const pending =
    initializing ||
    Boolean(names && badges === empty) ||
    Boolean(
      online &&
        (searchPending(server, term) || searchPending(lowercase, folded)),
    );
  return { choices, pending, initializing };
}

function searchPending(server: Snapshot | undefined, term: string | undefined) {
  return (
    server &&
    !server.denied &&
    (server.search.term !== term || server.search.phase === "loading")
  );
}

function useEmojiSearch(
  account: ComposerEmojiAccount | undefined,
  term: string | undefined,
  online: boolean,
) {
  const active = term ? account : undefined;
  const results = useMemo(
    () => active && openEmojiPaletteResults(active),
    [active],
  );
  const server = useSyncExternalStore(
    results?.subscribe ?? inactive,
    results?.getSnapshot ?? none,
  );
  useEffect(() => {
    return results?.close;
  }, [results]);
  useEffect(() => {
    if (!results || !term || !online || server?.denied) return;
    const timer = window.setTimeout(() => void results.search(term), 150);
    return () => {
      window.clearTimeout(timer);
      results.clearSearch();
    };
  }, [results, term, online, server?.denied]);
  return server;
}
