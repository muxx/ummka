import { Fragment, type ReactNode } from "react";
import { PublishedInlineEmoji } from "./PublishedInlineEmoji.tsx";
import {
  type CompactPostText,
  compactTextRun,
} from "./published-post-excerpt.ts";
import "./published-compact-text.css";

const tags = {
  code: "code",
  emphasis: "em",
  strong: "strong",
  strike: "del",
} as const;

export function PublishedCompactText({
  content,
  start = 0,
  end = content.text.length,
}: {
  content: CompactPostText;
  start?: number;
  end?: number;
}) {
  const { runs } = content;
  const nodes: ReactNode[] = [];
  for (
    let index = compactTextRun(content, start);
    index < runs.length;
    index++
  ) {
    const run = runs[index];
    if (run.start >= end) break;
    let child: ReactNode = run.emoji ? (
      <span className="published-compact-emoji">
        <PublishedInlineEmoji name={run.emoji.name} literal={run.emoji.text} />
      </span>
    ) : (
      run.text.slice(Math.max(0, start - run.start), end - run.start)
    );
    for (let style = run.styles.length - 1; style >= 0; style--) {
      const Tag = tags[run.styles[style]];
      child = <Tag>{child}</Tag>;
    }
    nodes.push(<Fragment key={run.start}>{child}</Fragment>);
  }
  return nodes;
}
