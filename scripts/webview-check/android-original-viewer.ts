import { invoke } from "@tauri-apps/api/core";
import {
  getCurrentAccountId,
  openAccountRestConnection,
  openNativeRestConnection,
} from "../../src/mattermost/native-rest.ts";

const currentUser = "Abc01234567890123456789012";
const file = "CacheRestart01234567890123";
const post = "p".repeat(26);

async function ready(label: string) {
  const button = document.createElement("button");
  button.textContent = label;
  // Keep fixture controls clear of the Android status bar, display cutout and navigation gestures.
  Object.assign(button.style, {
    position: "fixed",
    top: "35%",
    left: "10%",
    width: "80%",
    minHeight: "56px",
  });
  document.body.append(button);
  // Only the host taps this control, after observing the actual Android Activity.
  await new Promise<void>((resolve) =>
    button.addEventListener("click", () => resolve(), { once: true }),
  );
  button.remove();
}
function equal(actual: unknown, expected: string) {
  if (actual !== expected) throw Error(`viewer expected ${expected}`);
}
async function expectError(action: Promise<unknown>, kind: string) {
  try {
    await action;
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "kind" in error &&
      error.kind === kind
    )
      return error;
  }
  throw Error(`viewer expected error ${kind}`);
}

async function expectServerFailure(
  action: Promise<unknown>,
  id: string,
  historyLimited: boolean,
) {
  const failure = await expectError(action, "server");
  const error = "error" in failure ? failure.error : undefined;
  if (
    !("history_limited" in failure) ||
    failure.history_limited !== historyLimited ||
    typeof error !== "object" ||
    error === null ||
    !("status_code" in error) ||
    error.status_code !== 403 ||
    !("id" in error) ||
    error.id !== id
  )
    throw Error(`viewer did not preserve 403 ${id}`);
}

/** A second installed UID receives the platform grant on the disposable Android emulator. */
export async function resumeAndroidOriginalViewer(port: string) {
  if (!navigator.userAgent.includes("Android")) return false;
  const base = `https://127.0.0.1:${port}/viewer`;
  const phase = location.search;
  if (!["?viewer", "?viewer-restored", "?viewer-refetched"].includes(phase)) {
    // Process death also drops the renderer. The actual saved viewer account identifies the interrupted handoff.
    if (phase || (await getCurrentAccountId(base)) !== currentUser)
      return false;
  }
  let stage = "open-account";
  try {
    await runViewer(port, (name) => {
      stage = name;
    });
    return true;
  } catch (error) {
    if (error instanceof Error) throw error;
    const stable = (value: unknown) =>
      typeof value === "string" && /^[a-z_]{1,48}$/u.test(value)
        ? value
        : "unclassified";
    const kind =
      typeof error === "object" && error !== null && "kind" in error
        ? stable(error.kind)
        : stable(error);
    const cause =
      typeof error === "object" && error !== null && "cause" in error
        ? stable(error.cause)
        : "unclassified";
    throw Error(`viewer ${stage} ${kind} ${cause}`);
  }
}
async function runViewer(port: string, mark: (stage: string) => void) {
  const connection = await openAccountRestConnection(
    `https://127.0.0.1:${port}/viewer`,
    currentUser,
  );
  if (location.search === "?viewer-restored") {
    await ready("Confirm restored account cannot use old grant");
    equal(await connection.signOutOnDevice(), "removed");
    const other = await openAccountRestConnection(
      `https://127.0.0.1:${port}/viewer-other`,
      currentUser,
    );
    equal(await other.signOutOnDevice(), "removed");
    await other.close();
    await connection.close();
    location.replace("/ipc-result.html?viewer-complete");
    return;
  }
  if (location.search === "?viewer") {
    const open = connection.openOriginalInViewer;
    if (!open) throw Error("missing Android signed viewer action");
    mark("unsigned");
    const anonymous = await openNativeRestConnection(connection.basePath);
    try {
      await expectError(
        invoke("prepare_original_viewer", {
          rid: anonymous.rid,
          postId: post,
          fileId: file,
        }),
        "transport",
      );
    } finally {
      await anonymous.close();
    }
    mark("invalid-id");
    await expectError(open("not a Mattermost id", file), "transport");
    await expectError(open(post, "other/attachment"), "transport");
    mark("cache-miss");
    equal(await open(post, "m".repeat(26)), "missing");
    mark("cached-derivatives-only");
    equal(await open(post, file), "missing");
    equal((await connection.acquireOriginal(file)).status, "ready");
    equal(await open(post, file, AbortSignal.abort()), "cancelled");
    mark("policy-denial");
    await expectError(open(post, file), "mobile_download_disabled");
    await expectError(open("q".repeat(26), file), "invalid_file");
    await expectServerFailure(
      open(post, file),
      "api.file.get_info.permissions",
      true,
    );
    await expectServerFailure(
      open(post, file),
      "api.file.get_file.abac_denied.app_error",
      false,
    );
    mark("absent-viewer");
    equal(await open(post, file), "no_viewer");
    const sync = async (phase: string, event: string) => {
      const url = `${connection.basePath}/api/v4/system/ping?viewer=${phase}-${event}`;
      const response = await connection.fetchApi(url);
      if (!response.ok) throw Error("viewer fixture synchronization failed");
      await response.text();
    };
    for (const stage of ["policy", "metadata"]) {
      const controller = new AbortController();
      mark("cancel-held");
      const waiting = open(post, file, controller.signal);
      await sync(stage, "started");
      controller.abort();
      equal(await waiting, "cancelled");
      await sync(stage, "closed");
    }
    const other = await openAccountRestConnection(
      connection.basePath,
      currentUser,
    );
    mark("owner-close");
    const pending = other.openOriginalInViewer?.(post, file);
    await sync("owner", "started");
    await other.close();
    equal(await pending, "cancelled");
    await sync("owner", "closed");
    mark("back");
    const draft = document.createElement("textarea");
    draft.value = "Retain my Channels draft";
    document.body.append(draft);
    equal(await open(post, file), "chooser_opened");
    await ready("Continue after Android Back");
    if (draft.value !== "Retain my Channels draft")
      throw Error("viewer lost draft");
    mark("other-account");
    const second = await openAccountRestConnection(
      `https://127.0.0.1:${port}/viewer-other`,
      currentUser,
    );
    equal(await second.openOriginalInViewer?.(post, file), "chooser_opened");
    await ready("Open the selected account original");
    await second.close();
    mark("primary-chooser");
    equal(await open(post, file), "chooser_opened");
    return;
  }
  if (location.search !== "?viewer-refetched") {
    await ready("Refetch the evicted original");
    await connection.close();
    location.replace("/ipc-result.html?viewer-refetch");
    return;
  }
  mark("fresh-chooser");
  await ready("Open the freshly downloaded original");
  equal(await connection.openOriginalInViewer?.(post, file), "chooser_opened");
  mark("revoke");
  await ready("Revoke the viewer grant");
  equal(await connection.signOutOnDevice(), "removed");
  await ready("Confirm original grant was revoked");
  await connection.close();
  location.replace("/ipc-result.html?viewer-reenter");
}
