import { useLayoutEffect, useRef } from "react";
import { isMobile } from "../build-platform.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { ChannelTimeline, type TimelineProps } from "./ChannelTimeline.tsx";
import {
  type OutgoingAccount,
  useConversationOutgoing,
} from "./use-conversation-outgoing.tsx";

type Props = TimelineProps & {
  connection: OutgoingAccount;
  userId: string;
  rootId?: string;
  latest: boolean;
  sessionIssue: (issue: "session" | "unauthorized") => void;
};
const noPosts: readonly LocalPost[] = [];

export function ConversationTimeline(props: Props) {
  const previous = useRef(props.channelId);
  const pending = useRef(false);
  const hasPage = props.page !== null;
  useLayoutEffect(() => {
    if (previous.current !== props.channelId) {
      previous.current = props.channelId;
      pending.current = true;
    }
    if (!pending.current || !hasPage) return;
    pending.current = false;
    if (
      isMobile ||
      !window.matchMedia?.(
        "(min-width: 741px) and (prefers-reduced-motion: no-preference)",
      ).matches
    )
      return;
    const animation = props.viewport?.current?.animate?.(
      [{ opacity: 0.55 }, { opacity: 1 }],
      { duration: 150, easing: "ease-out" },
    );
    return () => animation?.cancel();
  }, [props.channelId, hasPage, props.viewport]);
  return (
    <Conversation
      key={JSON.stringify([
        props.connection.rid,
        props.channelId,
        props.rootId,
      ])}
      {...props}
    />
  );
}

function Conversation({
  connection,
  userId,
  rootId,
  sessionIssue,
  latest,
  ...timeline
}: Props) {
  const outgoing = useConversationOutgoing({
    channelId: timeline.channelId,
    history: timeline.page?.posts ?? noPosts,
    locale: timeline.locale,
    connection,
    userId,
    rootId,
    sessionIssue,
    placement: latest ? "timeline" : "hidden",
  });
  return (
    <ChannelTimeline
      {...timeline}
      messages={outgoing.messages}
      ownName={outgoing.ownName}
      localNotice={outgoing.localNotice}
      renderOutgoing={outgoing.renderOutgoing}
    />
  );
}
