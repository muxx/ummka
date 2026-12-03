import { invoke } from "@tauri-apps/api/core";
import { waitFor } from "@testing-library/dom";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { TeamSidebarIcon } from "../../src/channels/TeamSidebarIcon.tsx";
import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { withVisibleTestWindow } from "./visible-window.ts";

type Account = Awaited<ReturnType<typeof openAccountRestConnection>>;

export async function checkTeamImage(
  account: Account,
  userId: string,
  observed: (step: string, name: string) => Promise<void>,
) {
  const id = "Team0123456789012345678901";
  const current = { id, lastTeamIconUpdate: 23 };
  const grant = (version = 27, reader = account) =>
    invoke<string>("grant_image_source", {
      rid: reader.rid,
      source: { kind: "team", id, version },
    });
  const imageFrom = (path: string) => {
    const image = new Image();
    const origin =
      import.meta.env.UMMKA_PLATFORM === "android"
        ? "http://ummka-image.localhost"
        : "ummka-image://localhost";
    image.src = origin + "/" + path;
    return image;
  };
  for (const [letter, status, version] of [
    ["p", 200, 32],
    ["q", 200, -32],
    ["r", 200, 0],
    ["r", 200, undefined],
    ["r", 200, null],
    ["a", 200],
    ["b", 415],
    ["c", 413],
    ["d", 404],
    ["e", 501],
    ["f", 502],
  ] as const) {
    const source =
      letter === "p" || letter === "q" || letter === "r"
        ? { kind: "profile", id: letter.repeat(26), version }
        : { kind: "emoji", id: letter.repeat(26) };
    const resource = await invoke<string>("grant_image_source", {
      rid: account.rid,
      source,
    });
    try {
      const image = imageFrom(resource);
      const decoded = await image.decode().then(
        () => true,
        () => false,
      );
      const result = await invoke<{ status: number }>("image_source_result", {
        path: resource,
      });
      if (
        result.status !== status ||
        decoded !== (status === 200) ||
        (decoded && image.naturalWidth !== 48)
      ) {
        throw Error(
          `Unexpected ${source.kind} image result ${result.status} for ${letter}`,
        );
      }
    } finally {
      await invoke("revoke_image_source", { path: resource });
    }
  }
  const path = await grant();
  try {
    const image = imageFrom(path);
    await image.decode();
    if (image.naturalWidth !== 48)
      throw Error("Internal URL did not load the signed team picture");
  } finally {
    await invoke("revoke_image_source", { path });
  }
  for (const version of [28, 29]) {
    const invalid = await grant(version);
    try {
      await failed(imageFrom(invalid).decode());
    } finally {
      await invoke("revoke_image_source", { path: invalid });
    }
  }
  const held = await grant(30);
  const loading = failed(imageFrom(held).decode());
  await observed("received", "revoked-team-resource");
  await invoke("revoke_image_source", { path: held });
  await loading;
  await observed("closed", "revoked-team-resource");
  const unseen = await grant();
  await invoke("revoke_image_source", { path: unseen });
  if (
    await imageFrom(unseen)
      .decode()
      .then(
        () => true,
        () => false,
      )
  )
    throw Error("WebView loaded a revoked cold team URL");
  if ((await account.readTeamImage({ id })) !== null)
    throw Error("Missing version generated an image");
  await withVisibleTestWindow(async () => {
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;top:64px;left:16px;z-index:10000";
    document.body.append(host);
    const root = createRoot(host);
    try {
      const source = { ...current, account, online: true };
      const icon = (key: string) =>
        createElement(TeamSidebarIcon, { key, name: "Team", source });
      flushSync(() => root.render([icon("sidebar")]));
      if (host.textContent !== "T")
        throw Error("Team picture lost its initial");
      await waitFor(
        () => {
          const image = host.querySelector("img");
          if (
            image?.naturalWidth !== 48 ||
            !image.complete ||
            image.alt !== "" ||
            !image.src.includes("ummka-image")
          )
            throw Error("Displayed signed team PNG differs from fixture");
          const bounds = image.getBoundingClientRect();
          if (bounds.width !== 24 || bounds.height !== 24)
            throw Error("The signed team image changed the icon size");
        },
        { container: host, timeout: 5000 },
      );
      for (let open = 0; open < 10; open++) {
        const previous = host.querySelector("img")?.src;
        flushSync(() => root.render([icon("sidebar"), icon("menu")]));
        const copies = host.querySelectorAll("img");
        if (copies.length !== 2 || copies[1]?.src !== previous)
          throw Error(
            "Opening the menu replaced a confirmed team picture with its initial",
          );
        if (
          !copies[1].naturalWidth &&
          copies[1].parentElement?.textContent !== "T"
        )
          throw Error("The new menu image lost its initial while pending");
        await copies[1].decode();
        flushSync(() => root.render([icon("sidebar")]));
      }
    } finally {
      root.unmount();
      host.remove();
    }
  });

  const peer = await openAccountRestConnection(
    `${account.basePath}/command-suggestions-peer`,
    "b".repeat(26),
  );
  try {
    const denied = await failed(peer.readTeamImage(current));
    if (!(denied instanceof ResponseError) || denied.response.status !== 403)
      throw Error("Peer acquired an image without team access");
  } finally {
    await peer.close();
  }

  for (const [lastTeamIconUpdate, name] of [
    [24, "stale-team-image"],
    [25, "removed-team-image"],
  ] as const) {
    const error = await failed(
      account.readTeamImage({ id, lastTeamIconUpdate }),
    );
    if (
      !(error instanceof TypeError) ||
      !error.message.includes("version changed")
    )
      throw Error(`Unexpected version check result: ${String(error)}`);
    await observed("closed", name);
  }

  const base = `${account.basePath}/image-lifetime`;
  const port = Number(new URL(base).port);
  async function activate(peer: boolean) {
    await invoke("activate_image_fixture_account", { port, peer });
    return openAccountRestConnection(base, peer ? "b".repeat(26) : userId);
  }
  const retiring = await activate(false);
  try {
    const unused = await grant(27, retiring);
    const pending = failed(imageFrom(await grant(26, retiring)).decode());
    await Promise.race([
      observed("received", "retired-team-image"),
      pending.then(() => {
        throw Error("Team image ended before retirement");
      }),
    ]);
    if ((await retiring.signOutOnDevice()) !== "removed")
      throw Error("Image owner did not sign out");
    await pending;
    await observed("closed", "retired-team-image");
    await failed(imageFrom(unused).decode());

    let displayed: string | undefined;
    for (const peer of [false, true]) {
      const owner = await activate(peer);
      let cleanup: Awaited<ReturnType<Account["signOutOnDevice"]>> | undefined;
      try {
        const fresh = await grant(27, owner);
        const image = imageFrom(fresh);
        await image.decode();
        if (image.naturalWidth !== 48 || fresh === unused)
          throw Error("New account generation did not load its own team image");
        await failed(imageFrom(unused).decode());
        if (displayed) {
          const reused = await imageFrom(displayed)
            .decode()
            .then(
              () => true,
              () => false,
            );
          console.info(`Retired team URL showed a decoded image: ${reused}`);
          if (reused && import.meta.env.UMMKA_PLATFORM === "android")
            throw Error("Android reused a retired team URL");
        }
        displayed = fresh;
      } finally {
        cleanup = await owner.signOutOnDevice().catch(() => undefined);
      }
      if (cleanup !== "removed")
        throw Error("Fixture account did not sign out");
    }
  } finally {
    await retiring.close();
  }
}

async function failed(request: Promise<unknown>) {
  try {
    await request;
  } catch (error) {
    return error;
  }
  throw Error("Unexpectedly read a team image");
}
