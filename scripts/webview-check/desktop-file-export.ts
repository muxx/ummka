import { invoke } from "@tauri-apps/api/core";
import {
  openAccountRestConnection,
  openNativeRestConnection,
} from "../../src/mattermost/native-rest.ts";

export async function checkDesktopFileExport(mode: string) {
  const cached = mode.startsWith("cached-");
  const address = cached
    ? `https://127.0.0.1:${new URLSearchParams(location.search).get("cachePort")}/cached-export`
    : `https://127.0.0.1:${String(import.meta.env.VITE_UMMKA_CHECK_PORTS).split(",")[0]}/team/chat/desktop-export`;
  const anonymous = await openNativeRestConnection(address);
  try {
    if ("saveAttachment" in anonymous || "saveCachedAttachment" in anonymous)
      throw Error("anonymous export available");
    let error: unknown;
    try {
      await invoke("prepare_file_export", {
        rid: anonymous.rid,
        fileId: "x".repeat(26),
      });
    } catch (failure) {
      error = failure;
    }
    if (
      typeof error !== "object" ||
      error === null ||
      !("kind" in error) ||
      error.kind !== "transport" ||
      !("cause" in error) ||
      error.cause !== "session_unavailable"
    )
      throw Error("anonymous export was not refused by the native account");
  } finally {
    await anonymous.close();
  }
  const signed = await openAccountRestConnection(
    address,
    "Abc01234567890123456789012",
  );
  try {
    const post = "p".repeat(26);
    const save = cached ? signed.saveCachedAttachment : signed.saveAttachment;
    if (!save) throw Error("missing signed desktop export");
    if (
      cached &&
      (await save(post, "x".repeat(26), "absent.bin")) !== "missing"
    )
      throw Error("missing original offered a file picker");
    if (cached && (await save(post, "v".repeat(26), "image.png")) !== "missing")
      throw Error("thumbnail and preview offered an original for export");
    if (mode.endsWith("cancel")) {
      if (
        (await save(post, (cached ? "q" : "x").repeat(26), "cancel.bin")) !==
        "cancelled"
      )
        throw Error("the system dialog did not cancel");
    } else if (mode.endsWith("owner-retired")) {
      if (
        (await save(post, (cached ? "q" : "x").repeat(26), "retire.bin")) !==
        "cancelled"
      )
        throw Error("the owner teardown did not cancel its sheet");
    } else if (mode.endsWith("save")) {
      for (const [key, name] of [
        ["q", "new.bin"],
        ["z", "empty.bin"],
        [cached ? "q" : "r", "replace.bin"],
      ] as const) {
        if ((await save(post, key.repeat(26), name)) !== "saved")
          throw Error(`the system dialog did not save ${name}`);
      }
    } else {
      throw Error("unexpected file export fixture");
    }
  } finally {
    if (!mode.endsWith("owner-retired")) await signed.close();
  }
}
