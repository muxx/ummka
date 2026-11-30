import { Fragment, type ReactNode } from "react";
import { PublishedInlineEmoji } from "./PublishedInlineEmoji.tsx";
import { PublishedMentionText } from "./PublishedMention.tsx";
import {
  type CompactPostText,
  compactTextRange,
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
  resolveMentions = false,
  start = 0,
  end = content.text.length,
}: {
  content: CompactPostText;
  resolveMentions?: boolean;
  start?: number;
  end?: number;
}) {
  const nodes: ReactNode[] = [];
  for (const run of compactTextRange(content, start, end)) {
    let child: ReactNode = run.text;
    if (run.token?.kind === "emoji") {
      child = (
        <span className="published-compact-emoji">
          <PublishedInlineEmoji
            name={run.token.name}
            literal={run.token.text}
          />
        </span>
      );
    } else if (resolveMentions && run.token?.kind === "mention") {
      child = <PublishedMentionText node={run.token} />;
    }
    for (let style = run.styles.length - 1; style >= 0; style--) {
      const Tag = tags[run.styles[style]];
      child = <Tag>{child}</Tag>;
    }
    nodes.push(<Fragment key={run.start}>{child}</Fragment>);
  }
  return nodes;
}
