export const mediaFocusTimeout = 12_000;
export const mediaControlTimeout = 16_000;
// Multi-select waits for focus and four controls. Allow time for ADB inputs and IPC.
export const mediaSelectionTimeout =
  mediaFocusTimeout + 4 * mediaControlTimeout + 14_000;
// The channel also dismisses both activities, uploads files and checks their removal.
export const mediaFilesTimeout = mediaSelectionTimeout + 60_000;
export const mediaWorkspaceTimeout = mediaFilesTimeout + 30_000;
