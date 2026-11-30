import { useEffect, useMemo, useRef, useState } from "react";
import { firstGrapheme } from "./profile-initials.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

export type TeamIconSource = {
  account: Pick<WorkspaceConnection, "lifetime" | "readTeamImage">;
  id: string;
  lastTeamIconUpdate?: number;
  online: boolean;
};

export function TeamSidebarIcon({
  name,
  source,
}: {
  name: string;
  source?: TeamIconSource;
}) {
  const mark = useRef<HTMLSpanElement>(null);
  const { account, id, lastTeamIconUpdate, online } = source ?? {};
  const request = useMemo(
    () => ({ account, id, lastTeamIconUpdate, online }),
    [account, id, lastTeamIconUpdate, online],
  );
  const [shown, setShown] = useState<{
    request: typeof request;
    url: string;
  }>();

  useEffect(() => {
    const { account, id, lastTeamIconUpdate, online } = request;
    const target = mark.current;
    if (!target || !account || !id || !lastTeamIconUpdate || !online) return;
    const { lifetime } = account;
    if (lifetime.aborted) return;
    const owner = new AbortController();
    const signal = AbortSignal.any([owner.signal, lifetime]);
    let url: string | undefined;
    function release() {
      if (url) URL.revokeObjectURL(url);
      url = undefined;
    }
    const load = async () => {
      const png = await account.readTeamImage(
        { id, lastTeamIconUpdate },
        signal,
      );
      if (!png || signal.aborted) return;
      url = URL.createObjectURL(png);
      const image = new Image();
      image.src = url;
      await image.decode();
      if (url && !signal.aborted) setShown({ request, url });
    };

    const observer = new IntersectionObserver((entries) => {
      if (signal.aborted || !entries.some((entry) => entry.isIntersecting))
        return;
      observer.disconnect();
      void load().catch(release);
    });
    function retire() {
      observer.disconnect();
      release();
      setShown(undefined);
    }
    observer.observe(target);
    lifetime.addEventListener("abort", retire, { once: true });
    return () => {
      lifetime.removeEventListener("abort", retire);
      observer.disconnect();
      owner.abort();
      release();
    };
  }, [request]);

  return (
    <span ref={mark} className="channels-team__icon" aria-hidden="true">
      {shown?.request === request && !account?.lifetime.aborted ? (
        <img src={shown.url} alt="" width={24} height={24} />
      ) : (
        firstGrapheme(name)
      )}
    </span>
  );
}
