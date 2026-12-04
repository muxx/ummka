import type { EntryLanguage } from "../entry/language.ts";

// Mattermost Web uses 4000 until the client configuration supplies MaxPostSize.
export function composerLimit(serverLimit?: number) {
  return serverLimit ?? 4000;
}

export function ComposerLengthNotice({
  count,
  limit,
  language,
  id,
}: {
  count: number;
  limit: number;
  language: EntryLanguage;
  id: string;
}) {
  if (count <= limit) return null;
  return (
    <p className="composer-length-notice" id={id} role="status">
      {language === "ru" ? "Сообщение слишком длинное" : "Message is too long"}{" "}
      · {count} / {limit}
    </p>
  );
}
