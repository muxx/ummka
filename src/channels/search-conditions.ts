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

// Mattermost keeps the quote characters on flag values, including calendar dates.
export function mattermostSearchTerms(terms: string) {
  let result = terms;
  for (const { key, start, end, value } of searchConditions(terms).reverse()) {
    if (key === "word" || !value || /\s/u.test(value)) continue;
    const flag = terms.slice(start, end);
    const quote = flag.indexOf('"');
    if (quote < 0 || !flag.endsWith('"')) continue;
    const suffix = result.slice(end);
    const space = suffix && !/^\s/u.test(suffix) ? " " : "";
    result = result.slice(0, start + quote) + value + space + suffix;
  }
  return result;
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
  for (const { key, start, end } of searchConditions(terms, true)) {
    if (key === "word" || caret < start || caret > end) continue;
    const colon = terms.indexOf(":", start);
    if (caret <= colon) continue;
    const raw = terms.slice(colon + 1, end).trimStart();
    const valueStart = end - raw.length;
    const quoted = raw.startsWith('"');
    return {
      key,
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

export function appendSearchFilter(terms: string, filter: string) {
  let prefix = terms;
  for (const condition of searchConditions(terms, true).reverse()) {
    if (condition.value || condition.end !== prefix.trimEnd().length) break;
    prefix = prefix.slice(0, condition.start);
  }
  return prefix + (prefix && !/\s$/u.test(prefix) ? " " : "") + filter;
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
