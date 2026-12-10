import { createContext, type ReactNode, useContext } from "react";
import { DisplayPreferences } from "./display-preferences.ts";
import {
  PublishedCustomEmoji,
  PublishedEmojiAccount,
} from "./PublishedCustomEmoji.tsx";
import { useStandardEmojiLookup } from "./standard-emoji-lookup.ts";

export const RenderPostEmoticons = createContext(true);

export function PublishedTextEmoticon({
  name,
  literal,
  quoteSource,
  renderText = (text) => text,
}: {
  name: string;
  literal: string;
  quoteSource?: string;
  renderText?: (text: string) => ReactNode;
}) {
  const inMessage = useContext(RenderPostEmoticons);
  const display = useContext(DisplayPreferences);
  if (quoteSource)
    return <span data-quote-source={quoteSource}>{renderText(literal)}</span>;
  if (!inMessage || display?.renderEmoticons === false)
    return renderText(literal);
  return literal.startsWith("\\") ? (
    <span data-quote-source={literal}>{renderText(literal.slice(1))}</span>
  ) : (
    <PublishedInlineEmoji name={name} literal={literal} />
  );
}

export function PublishedInlineEmoji({
  name,
  literal,
}: {
  name: string;
  literal: string;
}) {
  const findEmoji = useStandardEmojiLookup();
  const account = useContext(PublishedEmojiAccount);
  if (!findEmoji) return literal;
  const standard = findEmoji(name.toLowerCase());
  if (standard) return standard.glyph ?? literal;
  return account ? (
    <PublishedCustomEmoji account={account} name={name} literal={literal} />
  ) : (
    literal
  );
}
