// Persist this fixture installation before restarting so a fresh WebView can verify traces offline.
export const signInLinkServer = "https://sign-in.example.test/Sub";
export const signedInLinkServer = "https://chat.example.test/Team";
export const coldLink =
  signedInLinkServer + "/_redirect/pl/c18xpcpusjd88en1g4j7us31ur";
export const warmLink = signInLinkServer + "/team/channels/town-square";

export function asUmmkaLink(href: string) {
  return href.replace(/^https:/u, "ummka:");
}

export const deniedPost = "x".repeat(26);
export const systemClassicChannel = "h".repeat(26);
export const systemRequestChannel = "q".repeat(26);
export const systemChannel = "d".repeat(26);
export const systemRoot = "v".repeat(26);
export const systemGroup = {
  id: "g".repeat(26),
  name: "b".repeat(40),
  display_name: "fixture-author, guest",
};
export const systemDirect = { id: "s".repeat(26), recipient: "f".repeat(26) };
export const systemReply = "w".repeat(26);
export type SystemPostWindowMode = "hidden" | "minimized";
export function postLinks(port: string | number) {
  const server = `https://127.0.0.1:${port}/system-post-check`;
  return {
    server,
    group: `${server}/browser/messages/${systemGroup.name}`,
    direct: `${server}/browser/messages/${systemDirect.recipient}`,
    channel: `${server}/browser/channels/design`,
    cold: `${server}/_redirect/pl/${systemRoot}`,
    warm: `${server}/browser/pl/${systemReply}`,
    warmNamedReply: `${server}/browser/channels/town-square/${systemReply}`,
    classic: `${server}/browser/channels/by-invitation`,
    request: `${server}/browser/channels/by-request`,
    denied: `${server}/browser/pl/${deniedPost}`,
  };
}
