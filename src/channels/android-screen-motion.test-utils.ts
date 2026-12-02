import { onTestFinished, vi } from "vitest";
import * as androidMotion from "../appearance/android-screen-motion.ts";

export function compactScreenMotion() {
  const width = vi
    .spyOn(HTMLElement.prototype, "offsetWidth", "get")
    .mockImplementation(function (this: HTMLElement) {
      const page = this.parentElement?.dataset.page;
      const tag =
        page === "details" || page === "thread"
          ? "ASIDE"
          : page === "conversation"
            ? "MAIN"
            : "NAV";
      return this.tagName === tag ? 390 : 0;
    });
  const motion = vi
    .spyOn(androidMotion, "animateAndroidScreen")
    .mockImplementation(() => undefined);
  onTestFinished(() => {
    motion.mockRestore();
    width.mockRestore();
  });
  return motion;
}
