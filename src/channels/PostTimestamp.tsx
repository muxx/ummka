import { type ReactNode, useContext } from "react";
import { isMattermostId } from "../mattermost/model-fields.ts";
import { canonicalServerUrl } from "../mattermost/server-url.ts";
import {
  PublishedLinkNavigation,
  PublishedPostLink,
} from "./PublishedPostLink.tsx";
import "./message-metadata-link.css";

export function PostTimestamp({
  dateTime,
  label,
  description,
  className,
  postId,
  prepareOrigin,
  children,
}: {
  dateTime: string;
  label: string;
  description?: string;
  className?: string;
  postId?: string;
  prepareOrigin?: () => HTMLAnchorElement | null;
  children?: ReactNode;
}) {
  const navigation = useContext(PublishedLinkNavigation);
  const target =
    navigation && isMattermostId(postId)
      ? {
          kind: "web" as const,
          href: `${canonicalServerUrl(navigation.serverUrl)}/_redirect/pl/${postId}`,
        }
      : null;
  return (
    <time
      className={className}
      dateTime={dateTime}
      aria-description={description}
      data-tooltip={description}
    >
      <PublishedPostLink
        target={target}
        label={label}
        className="message-metadata-link"
        description={description}
        prepareOrigin={prepareOrigin}
      >
        {label}
      </PublishedPostLink>
      {children}
    </time>
  );
}
