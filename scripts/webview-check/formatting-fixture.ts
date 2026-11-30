export const formattingOwner = {
  path: "/inbox-window",
  id: "f".repeat(26),
  initial: { post: false, comment: true, edit: false },
};

export const formattingPeer = {
  path: "/team/chat/command-suggestions-peer",
  id: "b".repeat(26),
  initial: { post: false, comment: true, edit: false },
};

export const formattingWrites = [
  ["post", true],
  ["comment", false],
  ["edit", true],
] as const;

export const formattingSaved = Object.fromEntries(formattingWrites);
