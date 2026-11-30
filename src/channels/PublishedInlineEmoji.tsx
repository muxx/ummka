import { useContext } from "react";
import {
  PublishedCustomEmoji,
  PublishedEmojiAccount,
} from "./PublishedCustomEmoji.tsx";
import { useStandardEmojiLookup } from "./standard-emoji-lookup.ts";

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
