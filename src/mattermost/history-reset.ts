import { invoke } from "@tauri-apps/api/core";

export type ResetPrompt = { rid: number; username: string };
type Resolution =
  | { status: "signed_in"; user_id: string }
  | {
      status: "superseded";
      user_id: string | null;
      username: string | null;
      revocation_confirmed: boolean;
    }
  | { status: "cancelled" };

export function resolveHistoryReset(rid: number, confirm: boolean) {
  return invoke<Resolution>("resolve_history_reset", { rid, confirm });
}
