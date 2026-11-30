import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";

type Adb = (...args: string[]) => Promise<string>;
const receiver = "io.github.muxx.ummka.viewercheck";
const label = "Ummka viewer check";
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (
    xml: string,
    options: { contentType: "text/xml" },
  ) => { window: { document: Document; close(): void } };
};

const viewerHierarchy = `set -e
file=$(mktemp /data/local/tmp/ummka-viewer.XXXXXXXX)
trap 'rm -f "$file"' EXIT
uiautomator dump "$file" >&2
cat "$file"`;

export async function readViewerHierarchy(adb: Adb) {
  // Read the closed file over shell v2. UIAutomator's diagnostics use stderr,
  // and adb reports a failed writer or reader as a failed command.
  const xml = (await adb("shell", "-T", viewerHierarchy)).trim();
  assert(
    xml.startsWith("<?xml ") && xml.endsWith("</hierarchy>"),
    `Android UIAutomator did not emit a complete hierarchy (${Buffer.byteLength(xml)} bytes, tail: ${JSON.stringify(xml.slice(-160))})`,
  );
  const { window } = new JSDOM(xml, { contentType: "text/xml" });
  try {
    const root = window.document.documentElement;
    assert.equal(
      root.tagName,
      "hierarchy",
      "Expected an Android UIAutomator hierarchy",
    );
    assert(
      root.querySelector(":scope > node[package]"),
      "Android UIAutomator hierarchy has no root node",
    );
    return [...root.getElementsByTagName("node")].map((node) => ({
      packageName: node.getAttribute("package"),
      text: node.getAttribute("text"),
      description: node.getAttribute("content-desc"),
      bounds: node.getAttribute("bounds"),
    }));
  } finally {
    window.close();
  }
}

async function waitControl(
  adb: Adb,
  text: string,
  packages: string[],
  signal: AbortSignal,
  source: string,
) {
  const deadline = Date.now() + 150_000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const running = await adb("shell", "ps", "-A", "-o", "PID,NAME");
    const pid = running
      .split(/\r?\n/u)
      .map((row) => row.trim().split(/\s+/u))
      .find(([, name]) => name === source)?.[0];
    if (pid) {
      const js = await adb(
        "logcat",
        "-d",
        `--pid=${pid}`,
        "-s",
        "RustStdoutStderr:I",
      );
      if (js.includes("UMMKA_WEBVIEW_CHECK FAIL"))
        throw Error(
          js
            .split(/\r?\n/u)
            .filter(
              (line) =>
                line.includes("UMMKA_WEBVIEW_CHECK FAIL") ||
                line.includes("WebView check stopped at"),
            )
            .join("\n"),
        );
    }
    const focus = (await adb("shell", "dumpsys", "window"))
      .split(/\r?\n/u)
      .find((line) => line.includes("mCurrentFocus="));
    if (!focus || !packages.some((pkg) => focus.includes(` ${pkg}/`))) {
      await delay(150, undefined, { signal });
      continue;
    }
    for (const node of await readViewerHierarchy(adb)) {
      if (!node.packageName || !packages.includes(node.packageName)) continue;
      if (node.text !== text && node.description !== text) continue;
      const bounds = /^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/u.exec(
        node.bounds ?? "",
      );
      if (
        bounds &&
        Number(bounds[1]) < Number(bounds[3]) &&
        Number(bounds[2]) < Number(bounds[4])
      ) {
        return [
          Math.floor((Number(bounds[1]) + Number(bounds[3])) / 2),
          Math.floor((Number(bounds[2]) + Number(bounds[4])) / 2),
        ].map(String);
      }
    }
    await delay(150, undefined, { signal });
  }
  throw Error(`Android did not show ${text}`);
}

/** Operates only on the dedicated emulator and labels of the fixture and Android chooser. */
export async function checkAndroidViewerGrant(
  adb: Adb,
  app: string,
  activity: string,
  firstPid: string,
) {
  const signal = AbortSignal.timeout(180_000);
  const own = [app];
  const chooser = ["android", "com.android.intentresolver"];
  const button = async (text: string, packages: string[]) => {
    const point = await waitControl(adb, text, packages, signal, app);
    await adb("shell", "input", "tap", ...point);
  };
  const verify = async (phase: string) =>
    assert.match(
      await adb(
        "shell",
        "am",
        "broadcast",
        "-n",
        `${receiver}/.GrantCheck`,
        "--es",
        "phase",
        phase,
      ),
      /data="ummka-viewer-verified"/u,
    );
  await waitControl(adb, label, chooser, signal, app);
  await adb("shell", "input", "keyevent", "KEYCODE_BACK");
  await button("Continue after Android Back", own);
  await button(label, chooser);
  await waitControl(
    adb,
    "Verified other account original",
    [receiver],
    signal,
    app,
  );
  assert.match(
    await adb("shell", "am", "start", "-W", "-n", activity),
    /Status: ok/u,
  );
  await button("Open the selected account original", own);
  await button(label, chooser);
  await waitControl(adb, "Verified viewer original", [receiver], signal, app);
  await verify("live");
  const receiverPid = (await adb("shell", "pidof", "-s", receiver)).trim();
  assert.match(receiverPid, /^\d+$/u);
  const address = await adb(
    "shell",
    "am",
    "broadcast",
    "-n",
    `${receiver}/.GrantCheck`,
    "--es",
    "phase",
    "address",
  );
  const uri = /data="(content:\/\/[A-Za-z0-9.%?=_&/:+-]+)"/u.exec(address)?.[1];
  assert(uri);
  assert.equal(new URL(uri).hostname, `${app}.original-viewer`);
  // The shell UID received no chooser grant. Keep the validated fixture URI one shell argument.
  assert.match(
    await adb("shell", `content query --uri '${uri}' 2>&1`),
    /SecurityException|Permission Denial/u,
  );

  assert.match(
    await adb(
      "shell",
      "am",
      "broadcast",
      "-n",
      activity.replace(/MainActivity$/u, "ViewerCheckExit"),
    ),
    /data="ummka-exiting-fixture-process"/u,
  );
  const deadline = Date.now() + 8000;
  while (
    (await adb("shell", "ps", "-A", "-o", "PID,NAME"))
      .split(/\r?\n/u)
      .some(
        (line) => line.trim().split(/\s+/u).join(" ") === `${firstPid} ${app}`,
      )
  ) {
    assert(
      Date.now() < deadline,
      "disposable source process survived termination",
    );
    await delay(100);
  }
  // Reopening from the still-running receiver starts a fresh provider process with the existing grant.
  await verify("live");
  assert.equal(
    (await adb("shell", "pidof", "-s", receiver)).trim(),
    receiverPid,
    "the external Activity must retain its own process and temporary grant",
  );
  const restarted = (await adb("shell", "pidof", "-s", app)).trim();
  assert.match(restarted, /^\d+$/u);
  assert.notEqual(restarted, firstPid);

  assert.match(
    await adb("shell", "am", "start", "-W", "-n", activity),
    /Status: ok/u,
  );
  await waitControl(adb, "Refetch the evicted original", own, signal, app);
  const scope = new URL(uri).pathname.split("/")[2];
  assert(scope && /^[a-f0-9]{64}$/u.test(scope));
  assert.match(
    await adb(
      "shell",
      "am",
      "broadcast",
      "-n",
      activity.replace(/MainActivity$/u, "ViewerCheckExit"),
      "-a",
      "io.github.muxx.ummka.test.EVICT_ORIGINAL",
      "--es",
      "scope",
      scope,
    ),
    /data="ummka-evicted-fixture-original"/u,
  );
  await verify("evicted");
  await button("Refetch the evicted original", own);
  await waitControl(
    adb,
    "Open the freshly downloaded original",
    own,
    signal,
    app,
  );
  await verify("evicted");
  await button("Open the freshly downloaded original", own);
  await button(label, chooser);
  await waitControl(
    adb,
    "Verified freshly downloaded original",
    [receiver],
    signal,
    app,
  );
  await verify("renewed");
  assert.match(
    await adb("shell", "am", "start", "-W", "-n", activity),
    /Status: ok/u,
  );
  await waitControl(adb, "Revoke the viewer grant", own, signal, app);
  await verify("live");
  await button("Revoke the viewer grant", own);
  await waitControl(
    adb,
    "Confirm original grant was revoked",
    own,
    signal,
    app,
  );
  await verify("retired");
  await button("Confirm original grant was revoked", own);
  await waitControl(
    adb,
    "Confirm restored account cannot use old grant",
    own,
    signal,
    app,
  );
  await verify("replaced");
  await button("Confirm restored account cannot use old grant", own);
  console.log(
    "A separate Android viewer UID opened the original, lost its grant after sign-out, and retained its already-open file descriptor.",
  );
}
