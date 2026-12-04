type Flag = "in" | "channel" | "from" | "on" | "before" | "after" | "ext";

export type SearchCondition = {
  key: Flag | "word";
  value: string;
  excluded: boolean;
  start: number;
  end: number;
};

const filterPrefix = /^(-?)(in|channel|from|on|before|after|ext):(.*)$/i;

function queryWords(terms: string) {
  return terms.matchAll(/-?"[^"]*"?|[^\s"]+/gu);
}

// Mattermost splits quoted phrases before reading flags. Keep the original
// spans so removing a condition never edits quoted text or another occurrence.
export function searchConditions(
  terms: string,
  includeIncomplete = false,
): SearchCondition[] {
  const words = Array.from(queryWords(terms));
  const items: SearchCondition[] = [];
  for (let index = 0; index < words.length; index++) {
    const word = words[index];
    const [raw] = word;
    const flag = filterPrefix.exec(raw);
    if (flag) {
      const following = words[index + 1];
      const next =
        flag[3] || !following || filterPrefix.test(following[0])
          ? undefined
          : following;
      const value = flag[3] || next?.[0];
      if (value || includeIncomplete) {
        items.push({
          key: flag[2].toLowerCase() as Flag,
          value: (value ?? "").replace(/^"|"$/g, ""),
          excluded: flag[1] === "-",
          start: word.index,
          end: next ? next.index + next[0].length : word.index + raw.length,
        });
        if (next) index++;
      }
    } else if (raw.startsWith("-") && raw.length > 1) {
      items.push({
        key: "word",
        value: raw.slice(1).replace(/^"|"$/g, ""),
        excluded: true,
        start: word.index,
        end: word.index + raw.length,
      });
    }
  }
  return items;
}

export function positiveSearchWords(terms: string) {
  const query = removeSearchConditions(terms, searchConditions(terms));
  return Array.from(queryWords(query), ([word]) => word.replace(/^"|"$/gu, ""));
}

export function removeSearchConditions(
  terms: string,
  removed: readonly SearchCondition[],
) {
  for (const condition of [...removed].reverse()) {
    const left = terms.slice(0, condition.start).trimEnd();
    const right = terms.slice(condition.end).trimStart();
    terms = left && right ? left + " " + right : left + right;
  }
  return terms;
}

export function changeSearchScope(terms: string) {
  const removed = searchConditions(terms, true).filter(
    ({ key }) => key === "in" || key === "channel" || key === "from",
  );
  return {
    terms: removeSearchConditions(terms, removed),
    removed: removed.map(({ start, end }) => terms.slice(start, end)),
  };
}

export function searchFilterAt(terms: string, caret: number) {
  const words = Array.from(queryWords(terms));
  for (const [index, word] of words.entries()) {
    if (word.index > caret) break;
    const match = filterPrefix.exec(word[0]);
    if (!match) continue;
    const start = word.index + word[0].indexOf(":") + 1;
    if (caret < start) continue;
    let valueStart = start;
    let end = word.index + word[0].length;
    const next = words[index + 1];
    if (!match[3] && next && (next.index === end || caret >= next.index)) {
      if (filterPrefix.test(next[0])) continue;
      valueStart = next.index;
      end = valueStart + next[0].length;
    }
    if (caret > end) continue;
    const raw = terms.slice(valueStart, end);
    const quoted = raw.startsWith('"');
    return {
      key: match[2].toLowerCase() as Flag,
      start: valueStart,
      end,
      quoted,
      prefix: terms
        .slice(valueStart, caret)
        .replace(/^"|"$/gu, "")
        .replace(/^[@#~]/u, ""),
      value: raw.replace(/^"|"$/gu, ""),
    };
  }
  return null;
}

export function insertSearchValue(
  terms: string,
  token: NonNullable<ReturnType<typeof searchFilterAt>>,
  value: string,
) {
  const suffix = terms.slice(token.end);
  const replacement = token.quoted ? `"${value}"` : value;
  const separator = /^\s/u.test(suffix) ? "" : " ";
  return {
    terms: terms.slice(0, token.start) + replacement + separator + suffix,
    caret: token.start + replacement.length + 1,
  };
}

export function searchChannelValue(room: {
  kind: string;
  name: string;
  id: string;
}) {
  return room.kind === "D" || room.kind === "G" ? room.id : room.name;
}
