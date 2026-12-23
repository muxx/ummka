import { useEffect, useState } from "react";

type StandardCatalog = typeof import("../mattermost/standard-emoji.ts") &
  typeof import("../mattermost/standard-emoji-picker.ts");
let standardCatalog: StandardCatalog | undefined;

export function useStandardEmojiCatalog(active = true) {
  const [local, setLocal] = useState<StandardCatalog | "failed" | undefined>(
    standardCatalog,
  );
  useEffect(() => {
    if (!active || local) return;
    let live = true;
    void Promise.all([
      import("../mattermost/standard-emoji.ts"),
      import("../mattermost/standard-emoji-picker.ts"),
    ]).then(
      ([directory, picker]) => {
        standardCatalog ??= { ...directory, ...picker };
        if (live) setLocal(standardCatalog);
      },
      () => {
        if (live) setLocal("failed");
      },
    );
    return () => {
      live = false;
    };
  }, [active, local]);

  return local;
}
