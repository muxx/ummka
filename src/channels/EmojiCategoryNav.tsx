import { type KeyboardEvent, useLayoutEffect, useRef } from "react";
import type { EmojiGridGroup } from "./emoji-grid-layout.ts";

// Tabler Icons. See public/licenses/tabler-icons.txt.
const icons: Record<string, readonly string[]> = {
  recent: ["M12 8l0 4l2 2", "M3.05 11a9 9 0 1 1 .5 4m-.5 5v-5h5"],
  "on-post": ["M8 10h8", "M8 14h4", "M5 19l1-4H4V5h16v11H9z"],
  custom: [
    "M8 9l5 5v7h-5v-4m0 4h-5v-7l5 -5m1 1v-6a1 1 0 0 1 1 -1h10a1 1 0 0 1 1 1v17h-8",
    "M13 7l0 .01",
    "M17 7l0 .01",
    "M17 11l0 .01",
    "M17 15l0 .01",
  ],
  "smileys-emotion": [
    "M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0",
    "M9 10l.01 0",
    "M15 10l.01 0",
    "M9.5 15a3.5 3.5 0 0 0 5 0",
  ],
  "people-body": [
    "M5 7a4 4 0 1 0 8 0a4 4 0 1 0 -8 0",
    "M3 21v-2a4 4 0 0 1 4 -4h4a4 4 0 0 1 4 4v2",
    "M16 3.13a4 4 0 0 1 0 7.75",
    "M21 21v-2a4 4 0 0 0 -3 -3.85",
  ],
  "animals-nature": [
    "M14.7 13.5c-1.1 -2 -1.441 -2.5 -2.7 -2.5c-1.259 0 -1.736 .755 -2.836 2.747c-.942 1.703 -2.846 1.845 -3.321 3.291c-.097 .265 -.145 .677 -.143 .962c0 1.176 .787 2 1.8 2c1.259 0 3 -1 4.5 -1s3.241 1 4.5 1c1.013 0 1.8 -.823 1.8 -2c0 -.285 -.049 -.697 -.146 -.962c-.475 -1.451 -2.512 -1.835 -3.454 -3.538z",
    "M20.188 8.082a1.039 1.039 0 0 0 -.406 -.082h-.015c-.735 .012 -1.56 .75 -1.993 1.866c-.519 1.335 -.28 2.7 .538 3.052c.129 .055 .267 .082 .406 .082c.739 0 1.575 -.742 2.011 -1.866c.516 -1.335 .273 -2.7 -.54 -3.052z",
    "M9.474 9c.055 0 .109 0 .163 -.011c.944 -.128 1.533 -1.346 1.32 -2.722c-.203 -1.297 -1.047 -2.267 -1.932 -2.267c-.055 0 -.109 0 -.163 .011c-.944 .128 -1.533 1.346 -1.32 2.722c.204 1.293 1.048 2.267 1.933 2.267z",
    "M16.456 6.733c.214 -1.376 -.375 -2.594 -1.32 -2.722a1.164 1.164 0 0 0 -.162 -.011c-.885 0 -1.728 .97 -1.93 2.267c-.214 1.376 .375 2.594 1.32 2.722c.054 .007 .108 .011 .162 .011c.885 0 1.73 -.974 1.93 -2.267z",
    "M5.69 12.918c.816 -.352 1.054 -1.719 .536 -3.052c-.436 -1.124 -1.271 -1.866 -2.009 -1.866c-.14 0 -.277 .027 -.407 .082c-.816 .352 -1.054 1.719 -.536 3.052c.436 1.124 1.271 1.866 2.009 1.866c.14 0 .277 -.027 .407 -.082z",
  ],
  "food-drink": [
    "M3 14c.83 .642 2.077 1.017 3.5 1c1.423 .017 2.67 -.358 3.5 -1c.83 -.642 2.077 -1.017 3.5 -1c1.423 -.017 2.67 .358 3.5 1",
    "M8 3a2.4 2.4 0 0 0 -1 2a2.4 2.4 0 0 0 1 2",
    "M12 3a2.4 2.4 0 0 0 -1 2a2.4 2.4 0 0 0 1 2",
    "M3 10h14v5a6 6 0 0 1 -6 6h-2a6 6 0 0 1 -6 -6v-5z",
    "M16.746 16.726a3 3 0 1 0 .252 -5.555",
  ],
  "travel-places": [
    "M8 16l2 -6l6 -2l-2 6l-6 2",
    "M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0",
    "M12 3l0 2",
    "M12 19l0 2",
    "M3 12l2 0",
    "M19 12l2 0",
  ],
  activities: [
    "M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0 -18 0",
    "M5.65 5.65l12.7 12.7",
    "M5.65 18.35l12.7 -12.7",
    "M12 3a9 9 0 0 0 9 9",
    "M3 12a9 9 0 0 1 9 9",
  ],
  objects: [
    "M3 5a1 1 0 0 1 1 -1h16a1 1 0 0 1 1 1v10a1 1 0 0 1 -1 1h-16a1 1 0 0 1 -1 -1v-10",
    "M7 20h10",
    "M9 16v4",
    "M15 16v4",
  ],
  symbols: ["M5 9l14 0", "M5 15l14 0", "M11 4l-4 16", "M17 4l-4 16"],
  flags: [
    "M5 5a5 5 0 0 1 7 0a5 5 0 0 0 7 0v9a5 5 0 0 1 -7 0a5 5 0 0 0 -7 0v-9z",
    "M5 21v-7",
  ],
};

export function EmojiCategoryNav({
  groups,
  active,
  label,
  gridId,
  go,
}: {
  groups: readonly EmojiGridGroup[];
  active?: string;
  label: string;
  gridId: string;
  go: (id: string) => void;
}) {
  const nav = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!active) return;
    const strip = nav.current;
    const tab = strip?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!strip || !tab) return;
    const view = strip.getBoundingClientRect();
    const target = tab.getBoundingClientRect();
    if (target.left < view.left) strip.scrollLeft += target.left - view.left;
    else if (target.right > view.right)
      strip.scrollLeft += target.right - view.right;
  }, [active]);
  function move(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = groups.length - 1;
    const next = {
      ArrowLeft: index === 0 ? last : index - 1,
      ArrowRight: index === last ? 0 : index + 1,
      Home: 0,
      End: last,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    go(groups[next].id);
    nav.current
      ?.querySelectorAll("button")
      [next]?.focus({ preventScroll: true });
  }
  return (
    <nav ref={nav} className="composer-emoji-categories" aria-label={label}>
      {groups.map(({ id, title }, index) => (
        <button
          type="button"
          key={id}
          data-tooltip={title}
          aria-label={title}
          aria-controls={`${gridId}-group-${id}`}
          aria-current={id === active || undefined}
          tabIndex={id === active ? 0 : -1}
          onClick={() => go(id)}
          onKeyDown={(event) => move(event, index)}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            {icons[id]?.map((d) => (
              <path key={d} d={d} />
            ))}
          </svg>
        </button>
      ))}
    </nav>
  );
}
