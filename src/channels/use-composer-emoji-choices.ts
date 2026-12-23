import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { RecentEmoji } from "../mattermost/account-recent-emoji.ts";
import type { StandardEmojiTone } from "../mattermost/standard-emoji-picker.ts";
import type { ComposerEmojiAccount } from "./ComposerEmojiPicker.tsx";
import { composerEmojiHistory } from "./composer-emoji-history.ts";
import { composerEmojiTone } from "./composer-emoji-tone.ts";
import { openEmojiPaletteResults } from "./emoji-palette-results.ts";
import { useStandardEmojiCatalog } from "./use-standard-emoji-catalog.ts";

export type EmojiChoice = {
  reference: RecentEmoji;
  glyph?: string;
  alias?: string;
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
  term: string,
  tone: StandardEmojiTone,
  recent: readonly RecentEmoji[],
  server: Snapshot,
  own: readonly string[],
) {
  const choices: (EmojiChoice & { rank: number; order: number })[] = [];
  function add(reference: RecentEmoji, match: string, glyph?: string) {
    const index = recent.findIndex((item) =>
      reference.kind === "custom"
        ? item.kind === "custom" && item.id === reference.id
        : item.kind === "standard" && item.name === reference.name,
    );
    choices.push({
      reference,
      glyph,
      alias: reference.name.includes(term) ? undefined : match,
      rank: own.includes(reference.name)
        ? 0
        : match === term
          ? 1
          : match.startsWith(term)
            ? 2
            : 3,
      order: index < 0 ? recent.length : index,
    });
  }
  const seen = new Set<string>();
  const variant = /_(?:medium_)?(?:light|medium|dark)_skin_tone$/;
  for (const { primaryName, match } of local.searchStandardEmoji(term)) {
    if (primaryName.startsWith("skin-tone-")) continue;
    const base = primaryName.replace(variant, "");
    if (seen.has(base)) continue;
    const exact = own.find((name) => {
      const owned = local.findStandardEmoji(name)?.primaryName;
      return (
        owned &&
        (owned === primaryName ||
          (primaryName === base && owned.replace(variant, "") === base))
      );
    });
    const selected = exact
      ? local.findStandardEmoji(exact)
      : local.standardEmojiForTone(primaryName, tone);
    if (!selected?.glyph) continue;
    seen.add(base);
    add(
      { kind: "standard", name: exact ?? selected.primaryName },
      match,
      selected.glyph,
    );
  }
  if (!server.denied) {
    const remote = server.search.term === term ? server.search.entries : [];
    const seenIds = new Set<string>();
    for (const item of [...remote, ...server.browse.entries, ...recent]) {
      if (
        item.kind !== "custom" ||
        !item.name.includes(term) ||
        local.findStandardEmoji(item.name) ||
        seen.has(item.name) ||
        seenIds.has(item.id) ||
        server.browse.missing?.has(item.id)
      )
        continue;
      seenIds.add(item.id);
      seen.add(item.name);
      add(item, item.name);
    }
  }
  // For a shared "thumb" prefix keep the positive choice first, as in Mattermost.
  const label = (item: EmojiChoice) => item.alias ?? item.reference.name;
  return choices.sort(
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
  own: readonly string[],
) {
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
    tones?.getSnapshot ?? none,
  );
  const results = useMemo(
    () => active && openEmojiPaletteResults(active),
    [active],
  );
  const server = useSyncExternalStore(
    results?.subscribe ?? inactive,
    results?.getSnapshot ?? none,
  );
  useEffect(() => {
    void history?.refresh();
    void tones?.refresh();
    return results?.close;
  }, [history, tones, results]);
  useEffect(() => {
    if (!results || !term || !online || server?.denied) return;
    const timer = window.setTimeout(() => void results.search(term), 150);
    return () => {
      window.clearTimeout(timer);
      results.clearSearch();
    };
  }, [results, term, online, server?.denied]);
  return useMemo(
    () =>
      local && local !== "failed" && term && server
        ? rankMatches(
            local,
            term,
            tone ?? "default",
            recent ?? empty,
            server,
            own,
          )
        : [],
    [local, term, tone, recent, server, own],
  );
}
