import { FetchError, ResponseError } from "../../vendor/mattermost/index.js";

const localErrors = new Set([
  "history_storage_unavailable",
  "credential_storage_unavailable",
  "invalid_stored_credential",
  "invalid_directory",
  "invalid_history_request",
]);

export function isHistoryStorageCode(code: unknown) {
  return typeof code === "string" && localErrors.has(code);
}

export function nativeFailureCode(error: unknown) {
  const native = error instanceof FetchError ? error.cause : error;
  return native instanceof TypeError ? native.cause : native;
}

export type HistoryPageFailure = "offline" | "server" | "unknown";

export function historyPageFailure(
  error: unknown,
  online: boolean | undefined,
): HistoryPageFailure {
  if (error instanceof ResponseError && error.response.status >= 500)
    return "server";
  const code = nativeFailureCode(error);
  if (isHistoryStorageCode(code)) return "unknown";
  if (online === false || code === "network") return "offline";
  return "unknown";
}

export function temporaryHistoryFailure(error: unknown) {
  return (
    historyPageFailure(error, undefined) !== "unknown" ||
    (error instanceof ResponseError &&
      [408, 429].includes(error.response.status))
  );
}
