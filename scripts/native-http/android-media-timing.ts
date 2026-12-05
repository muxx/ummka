export const mediaFocusTimeout = 12_000;
export const mediaControlTimeout = 16_000;
// Opening and returning each require focus. Gallery multi-select waits for five picker states.
// This absolute deadline includes setup, UI dumps and input commands.
export const mediaDriverTimeout =
  2 * mediaFocusTimeout + 5 * mediaControlTimeout + 30_000;
export const mediaResponseMargin = 5_000;
export const mediaSelectionTimeout = mediaDriverTimeout + mediaResponseMargin;
export const mediaBackTimeout =
  2 * mediaFocusTimeout + 30_000 + mediaResponseMargin;
// The channel also dismisses both activities, uploads files and checks their removal.
export const mediaFilesTimeout =
  2 * mediaBackTimeout + mediaSelectionTimeout + 60_000;
export const mediaWorkspaceTimeout = mediaFilesTimeout + 30_000;
