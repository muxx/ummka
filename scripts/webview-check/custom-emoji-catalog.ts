import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";
import { ResponseError } from "../../vendor/mattermost/index.js";
import {
  emojiCatalogIds,
  emojiCatalogPng,
} from "../native-http/emoji-catalog-fixture-data.ts";

type Signed = Awaited<ReturnType<typeof openAccountRestConnection>>;
type Catalog = Awaited<ReturnType<Signed["readCustomEmojiPage"]>>;
type Thumbnail = Awaited<ReturnType<Signed["readCustomEmojiImage"]>>;

function check(value: unknown, reason: string): asserts value {
  if (!value) throw Error(`custom emoji catalog: ${reason}`);
}

async function rejected(action: Promise<unknown>): Promise<unknown> {
  try {
    await action;
  } catch (error) {
    return error;
  }
  throw Error("custom emoji catalog: unexpected success");
}

function names(result: Catalog) {
  check(result.kind === "ready", "expected available catalog");
  return result.emoji.map((emoji) => emoji.name).join(",");
}

async function image(result: Thumbnail, expected: string) {
  check(
    result.kind === "found" && result.image.type === "image/png",
    "image type",
  );
  const bytes = new Uint8Array(await result.image.arrayBuffer());
  check(String.fromCharCode(...bytes) === atob(expected), "image bytes");
  return result.image;
}

export async function checkCustomEmojiCatalog(
  prefixed: Signed,
  root: Signed,
  userId: string,
) {
  const control = async (phase: string) => {
    const response = await prefixed.fetchApi(
      `${prefixed.basePath}/api/v4/system/ping?emoji-catalog-check=${phase}`,
    );
    check(response.ok, `fixture synchronization: ${phase}`);
    await response.json();
  };
  const page = (page: number) =>
    prefixed.readCustomEmojiPage({ page, perPage: 1 });
  check(names(await page(0)) === "fixture_moon", "first sorted page");
  check(names(await page(1)) === "fixture_wave", "second sorted page");
  check(names(await page(2)) === "", "end of catalog");
  check(
    names(await prefixed.searchCustomEmoji("wav")) === "fixture_wave",
    "substring",
  );
  check(
    names(await prefixed.searchCustomEmoji("absent")) === "",
    "empty search",
  );
  const denied = await rejected(prefixed.searchCustomEmoji("restricted"));
  check(
    denied instanceof ResponseError &&
      denied.response.status === 403 &&
      (await denied.response.json()).id === "fixture.emoji.restricted",
    "access failure",
  );
  check(
    (await prefixed.searchCustomEmoji("disabled")).kind === "disabled",
    "explicit disable",
  );

  const cancelOne = new AbortController();
  const one = rejected(
    prefixed.readCustomEmojiImage(emojiCatalogIds.wave, cancelOne.signal),
  );
  const two = prefixed.readCustomEmojiImage(emojiCatalogIds.wave);
  await control("started-shared");
  cancelOne.abort("emoji-reader-aborted");
  check(
    (await one) === "emoji-reader-aborted",
    "one thumbnail consumer cancelled",
  );
  await control("release-shared");
  const cached = await image(await two, emojiCatalogPng.prefix);
  const again = await prefixed.readCustomEmojiImage(emojiCatalogIds.wave);
  check(
    again.kind === "found" && again.image === cached,
    "positive cache in this connection",
  );
  await image(
    await root.readCustomEmojiImage(emojiCatalogIds.wave),
    emojiCatalogPng.root,
  );

  const cancelSearch = new AbortController();
  const pendingSearch = rejected(
    prefixed.searchCustomEmoji("cancel", cancelSearch.signal),
  );
  await control("started-search");
  cancelSearch.abort("emoji-search-aborted");
  check(
    (await pendingSearch) === "emoji-search-aborted",
    "search cancellation",
  );
  await control("closed-search");

  const disposable = await openAccountRestConnection(prefixed.basePath, userId);
  try {
    const thumbnail = rejected(
      disposable.readCustomEmojiImage(emojiCatalogIds.held),
    );
    await control("started-retirement");
    await disposable.close();
    await control("closed-retirement");
    check((await thumbnail) === "cancelled", "retirement cancellation");
    check(
      (await rejected(
        disposable.readCustomEmojiImage(emojiCatalogIds.held),
      )) === "unknown_connection",
      "retired account rejects new reads",
    );
  } finally {
    await disposable.close().catch((error) => {
      if (error !== "unknown_connection") throw error;
    });
  }
}
