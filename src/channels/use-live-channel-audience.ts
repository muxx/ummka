import {
  useEffect,
  useEffectEvent,
  useMemo,
  useSyncExternalStore,
} from "react";
import { liveChannelAudience } from "./live-channel-audience.ts";
import type { SectionValue } from "./use-info-read.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

const inactive: SectionValue<number> = { status: "loading" };
const noSubscription = () => () => {};
const inactiveSnapshot = () => inactive;

export function useLiveChannelAudience(
  account: WorkspaceConnection | undefined,
  channelId: string | null,
  online: boolean,
  teamId: string | null,
  sessionIssue: (reason: "session" | "unauthorized") => void,
  denied?: () => void,
) {
  const view = useMemo(
    () =>
      account && liveChannelAudience(account).view(channelId, online, teamId),
    [account, channelId, online, teamId],
  );
  const value = useSyncExternalStore(
    view?.subscribe ?? noSubscription,
    view?.snapshot ?? inactiveSnapshot,
  );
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
  return { value: display, retry: () => view?.retry() };
}
