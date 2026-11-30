import {
  useEffect,
  useEffectEvent,
  useMemo,
  useSyncExternalStore,
} from "react";
import { liveChannelAudience } from "./live-channel-audience.ts";
import type { SectionValue } from "./use-info-read.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

export function useLiveChannelAudience(
  account: WorkspaceConnection,
  channelId: string | null,
  online: boolean,
  sessionIssue: (reason: "session" | "unauthorized") => void,
  denied?: () => void,
) {
  const view = useMemo(
    () => liveChannelAudience(account).view(channelId, online),
    [account, channelId, online],
  );
  const value = useSyncExternalStore(view.subscribe, view.snapshot);
  const deny = useEffectEvent(() => denied?.());
  const session = useEffectEvent(sessionIssue);
  useEffect(() => {
    if (value.status === "denied") deny();
    if (value.status === "session" || value.status === "unauthorized")
      session(value.status);
  }, [value]);
  const display: SectionValue<number> =
    value.status === "session" || value.status === "unauthorized"
      ? { status: "loading" }
      : value;
  return { value: display, retry: view.retry };
}
