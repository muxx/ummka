(async () => {
  const invoke = window.__TAURI_INTERNALS__.invoke;
  const rid = FIXTURE_RID;
  const workspace = await invoke("open_draft_file_workspace", { rid });
  const draft = { channelId: "c".repeat(26), rootId: null };
  const args = { rid, workspace, draft };
  const chosen = await invoke("choose_draft_files", {
    ...args,
    policy: { kind: "allowed", maxFileBytes: "1024" },
  });
  return { chosen, draft: await invoke("read_draft_files", args) };
})()
  .catch((error) => ({ error }))
  .then((result) => {
    location.href =
      "/result?receipt=" + encodeURIComponent(JSON.stringify(result));
  });
