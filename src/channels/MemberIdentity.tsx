import { useContext } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import type { ChannelProfile } from "../mattermost/channel-profiles.ts";
import { CustomStatusName } from "./CustomUserStatus.tsx";
import { HideGuestTags } from "./display-preferences.ts";
import { ProfileAvatar } from "./ProfileAvatar.tsx";
import { initials } from "./profile-initials.ts";

const labels = {
  en: { admin: "Admin", guest: "Guest" },
  ru: { admin: "Админ", guest: "Гость" },
};

export function MemberIdentity({
  profile,
  name,
  language,
  guest,
  admin,
  showStatus,
}: {
  profile: ChannelProfile;
  name: string;
  language: EntryLanguage;
  guest: boolean;
  admin: boolean;
  showStatus?: boolean;
}) {
  const text = labels[language];
  const hideGuests = useContext(HideGuestTags);
  return (
    <>
      <span aria-hidden="true" className="timeline-avatar">
        <ProfileAvatar profile={profile}>{initials(name)}</ProfileAvatar>
      </span>
      <span className="member-identity">
        <span className="member-identity__name">
          <strong>
            {showStatus ? (
              <CustomStatusName person={profile} language={language}>
                {name}
              </CustomStatusName>
            ) : (
              name
            )}
          </strong>
          {guest && !hideGuests && (
            <small className="member-identity__role">{text.guest}</small>
          )}
          {admin && (
            <small className="member-identity__role">{text.admin}</small>
          )}
        </span>
        <span className="channel-member-handle">@{profile.username}</span>
      </span>
    </>
  );
}
