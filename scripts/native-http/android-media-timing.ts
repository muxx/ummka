export const mediaFocusTimeout = 12_000;
export const mediaControlTimeout = 16_000;
// Opening and returning each require focus. Gallery multi-select waits for four controls.
// This absolute deadline includes setup, UI dumps and input commands.
export const mediaDriverTimeout =
  2 * mediaFocusTimeout + 4 * mediaControlTimeout + 30_000;
export const mediaSelectionTimeout = mediaDriverTimeout + 5_000;
// The channel also dismisses both activities, uploads files and checks their removal.
export const mediaFilesTimeout = mediaSelectionTimeout + 60_000;
export const mediaWorkspaceTimeout = mediaFilesTimeout + 30_000;
