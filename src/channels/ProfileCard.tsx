import { firstGrapheme } from "./profile-initials.ts";
import "./profile-card.css";

export function ProfileCardIdentity({
  name,
  title,
  username,
  note,
}: {
  name?: string;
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
        {name && firstGrapheme(name)}
      </span>
      <div>
        <h3>{title}</h3>
        {username && <p>@{username}</p>}
        {note && <p role="status">{note}</p>}
      </div>
    </div>
  );
}
