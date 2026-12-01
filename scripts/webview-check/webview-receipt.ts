/** Both LaunchServices stdout and Android logcat carry the native fixture receipt. */
export function checkWebviewFailure(output: string, context?: string) {
  const match = /\bUMMKA_WEBVIEW_CHECK FAIL\b([^\r\n]*)/u.exec(output);
  if (!match) return;
  const detail = match[1].replace(/^: /u, "").trim();
  const prefix = "WebView check stopped at ";
  const reason = detail.startsWith(prefix)
    ? new URLSearchParams(detail.slice(prefix.length)).get("fail")
    : null;
  const message = reason || detail || "The WebView fixture failed";
  throw Error(context ? `${message}\n${context}` : message);
}
