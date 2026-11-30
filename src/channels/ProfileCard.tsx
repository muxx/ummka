import { ProfileAvatar } from "./ProfileAvatar.tsx";
import type { ProfileAvatarIdentity } from "./profile-avatar-store.ts";
import { firstGrapheme } from "./profile-initials.ts";
import "./profile-card.css";

export function ProfileCardIdentity({
  name,
  profile,
  title,
  username,
  note,
}: {
  name?: string;
  profile?: ProfileAvatarIdentity;
  title: string;
  username?: string;
  note?: string;
}) {
  return (
    <div className="profile-card-identity">
      <span
        className="timeline-avatar profile-card-avatar"
        aria-hidden="true"
        data-empty={!name || undefined}
      >
        <ProfileAvatar profile={name ? profile : undefined}>
          {name && firstGrapheme(name)}
        </ProfileAvatar>
      </span>
      <div>
        <h3>{title}</h3>
        {username && <p>@{username}</p>}
        {note && <p role="status">{note}</p>}
      </div>
    </div>
  );
}
