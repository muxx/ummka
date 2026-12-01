import {
  type Configuration,
  type Preference,
  PreferencesApi,
} from "../../vendor/mattermost/index.js";
import type { NativeRequestInit } from "./native-fetch.ts";

export async function writeOwnPreferences(
  config: Configuration,
  preference: Preference[],
  signal?: AbortSignal,
  composerPreferenceReservation?: number,
) {
  signal?.throwIfAborted();
  const options: NativeRequestInit = {
    signal,
    ...(composerPreferenceReservation === undefined
      ? {}
      : { composerPreferenceReservation }),
  };
  try {
    const response = await new PreferencesApi(config).updatePreferencesRaw(
      { userId: "me", preference },
      options,
    );
    if (response.raw.status !== 200) {
      void response.raw.body?.cancel().catch(() => {});
    } else if ((await response.value())?.status === "OK") {
      return "confirmed" as const;
    }
    throw new TypeError("Mattermost did not confirm the preference change.");
  } finally {
    // The generated runtime wraps cancellation received before response headers.
    signal?.throwIfAborted();
  }
}
