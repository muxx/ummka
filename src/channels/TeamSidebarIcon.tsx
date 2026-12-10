import { useMemo, useState } from "react";
import { AvatarImage } from "./AvatarImage.tsx";
import { firstGrapheme } from "./profile-initials.ts";
import { useImageAddress } from "./use-image-address.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

export type TeamIconSource = {
  account: Pick<WorkspaceConnection, "lifetime" | "imageSources">;
  id: string;
  lastTeamIconUpdate?: number;
  revision?: number;
  online: boolean;
};
export function TeamSidebarIcon({
  name,
  source,
}: {
  name: string;
  source?: TeamIconSource;
}) {
  const { account, id, lastTeamIconUpdate, online, revision } = source ?? {};
  const identity = useMemo(
    () =>
      id && lastTeamIconUpdate && online
        ? { kind: "team" as const, id, version: lastTeamIconUpdate }
        : undefined,
    [id, lastTeamIconUpdate, online],
  );
  const { target, address } = useImageAddress(
    account?.imageSources,
    identity,
    account?.lifetime,
    false,
    revision,
  );
  const [failed, setFailed] = useState<string>();
  const imageKey = address && `${address.url}:${revision ?? 0}`;
  const initial = firstGrapheme(name);
  return (
    <span ref={target} className="channels-team__icon" aria-hidden="true">
      {address && imageKey && failed !== imageKey ? (
        <AvatarImage
          key={address.url}
          src={address.url}
          onError={() => setFailed(imageKey)}
        >
          {initial}
        </AvatarImage>
      ) : (
        initial
      )}
    </span>
  );
}
