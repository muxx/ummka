/** Both LaunchServices stdout and Android logcat carry the native fixture receipt. */
export function checkSystemLinkReceipt(output: string) {
  const match = /\bUMMKA_WEBVIEW_CHECK FAIL\b([^\r\n]*)/u.exec(output);
  if (!match) return;
  const detail = match[1].replace(/^: /u, "").trim();
  const prefix = "WebView check stopped at ";
  if (detail.startsWith(prefix)) {
    const reason = new URLSearchParams(detail.slice(prefix.length)).get("fail");
    if (reason?.startsWith("system-post-flow ")) throw Error(reason);
  } else if (detail) {
    throw Error(detail);
  }
  throw Error("The WebView rejected the system link");
}
