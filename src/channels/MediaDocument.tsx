import { Fragment, useEffect, useMemo, useState } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import { PublishedPostBody } from "./PublishedPostBody.tsx";

// Bound the number of DOM cells separately from the byte limit on the native reader.
export function csvRows(source: string): string[][] {
  const text = source.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [],
    field = "",
    quoted = false,
    closed = false,
    cells = 0;
  function cell() {
    if (++cells > 12000) throw new RangeError("CSV cell limit");
    row.push(field);
    field = "";
    closed = false;
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (c === ",") cell();
    else if (c === "\r" || c === "\n") {
      cell();
      rows.push(row);
      row = [];
      if (c === "\r" && text[i + 1] === "\n") i++;
    } else if (c === '"' && !field && !closed) quoted = true;
    else if (closed || c === '"') throw new Error("Invalid CSV");
    else field += c;
  }
  if (quoted) throw new Error("Unclosed quotation");
  if (field || closed || row.length) {
    cell();
    rows.push(row);
  }
  return rows;
}

function Csv({ text, language }: { text: string; language: EntryLanguage }) {
  const rows = useMemo(() => {
    try {
      return csvRows(text);
    } catch {
      return null;
    }
  }, [text]);
  if (!rows)
    return (
      <p role="status">
        {language === "ru"
          ? "Не удалось показать таблицу. Доступен исходник."
          : "Can’t display this table. The source is available."}
      </p>
    );
  return (
    <table>
      <tbody>
        {rows.map((row, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: Rows and columns have fixed positions in the original file.
          <tr key={i}>
            {row.map((cell, j) => {
              const Cell = i ? "td" : "th";
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: Positional columns have no independent identity.
                <Cell key={j} scope={i ? undefined : "col"}>
                  {cell}
                </Cell>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function MarkdownSource({ text }: { text: string }) {
  const tokens = useMemo(
    () =>
      text.split(
        /(^ {0,3}#{1,6}[^\n]*|^ {0,3}(?:[-*+] |\d+\. |> )|\*\*[^*\n]+\*\*|`[^`\n]*`)/gm,
      ),
    [text],
  );
  return (
    <pre>
      {tokens.map((part, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: Tokens are fixed spans in an immutable file.
        <Fragment key={index}>
          {index % 2 ? <span className="media-syntax">{part}</span> : part}
        </Fragment>
      ))}
    </pre>
  );
}

export function MediaDocument({
  read,
  postId,
  fileId,
  online,
  language,
  format,
  raw,
}: {
  read: (
    postId: string,
    fileId: string,
    online: boolean,
    signal: AbortSignal,
  ) => Promise<string>;
  postId: string;
  fileId: string;
  online: boolean;
  language: EntryLanguage;
  format: "md" | "csv";
  raw: boolean;
}) {
  const [result, setResult] = useState<{ text: string } | { error: true }>();
  useEffect(() => {
    const owner = new AbortController();
    setResult(undefined);
    void read(postId, fileId, online, owner.signal).then(
      (text) => {
        if (!owner.signal.aborted) setResult({ text });
      },
      () => {
        if (!owner.signal.aborted) setResult({ error: true });
      },
    );
    return () => owner.abort();
  }, [read, postId, fileId, online]);
  return (
    <section
      key={String(raw)}
      className="media-doc-body"
      aria-label={language === "ru" ? "Содержимое файла" : "File contents"}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard readers need a scroll target even when a document contains no links.
      tabIndex={0}
    >
      <article className="media-paper">
        {!result ? (
          <p role="status">
            {language === "ru" ? "Загружаем файл…" : "Loading file…"}
          </p>
        ) : "error" in result ? (
          <p role="alert">
            {language === "ru"
              ? "Предпросмотр недоступен."
              : "Preview unavailable."}
          </p>
        ) : raw ? (
          format === "md" ? (
            <MarkdownSource text={result.text} />
          ) : (
            <pre>{result.text}</pre>
          )
        ) : format === "csv" ? (
          <Csv text={result.text} language={language} />
        ) : (
          <PublishedPostBody
            message={result.text}
            locale={language}
            authorName=""
            inlineBlocks
          />
        )}
      </article>
    </section>
  );
}
