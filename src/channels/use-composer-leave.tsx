import { useContext, useLayoutEffect, useRef, useState } from "react";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import type { DraftLocation } from "../mattermost/native-rest.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import { channelLeaveAction } from "./channel-leave-action.ts";
import { LeaveChannelPrompt } from "./LeaveChannelPrompt.tsx";
import { PrivateMessages } from "./PrivateSystemMessages.tsx";
import type { useCloseConversations } from "./use-close-conversations.ts";
import type { SidebarActions } from "./use-sidebar-actions.ts";

type Channel = TeamSidebar["data"]["channels"][number];
type Request = {
  revision: string;
  isCurrent: () => boolean;
  opener: HTMLElement | null;
  announce?: (text: string) => void;
};
export type LeaveCommand = (
  place: DraftLocation,
  draft: Request,
  signal: AbortSignal,
) => Promise<void>;
type Prompt = { signal: AbortSignal; finish: (confirmed: boolean) => void };

export function useComposerLeave(
  workspace: TeamWorkspace,
  language: EntryLanguage,
  channels: readonly Channel[] | undefined,
  guest: boolean,
  online: boolean,
  actions: SidebarActions,
  closing: ReturnType<typeof useCloseConversations>,
  report: (message: string) => void,
) {
  const personal = useContext(PrivateMessages);
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const disconnects = useRef(0);
  useLayoutEffect(() => {
    if (!online) disconnects.current++;
  }, [online]);
  const current = useRef({ channels, guest, online, actions, closing });
  useLayoutEffect(() => {
    current.current = { channels, guest, online, actions, closing };
  });
  useLayoutEffect(() => {
    if (prompt && !online) prompt.finish(false);
  }, [prompt, online]);
  const ru = language === "ru";
  const { connection, team } = workspace;
  const submit: LeaveCommand = async (place, draft, signal) => {
    const started = disconnects.current;
    const getChannel = () =>
      current.current.channels?.find((room) => room.id === place.channelId);
    const channel = getChannel();
    if (!current.current.online || signal.aborted || !draft.isCurrent()) return;
    const note = (text: string) => {
      if (personal) {
        personal.add(place, text, true);
        if (!signal.aborted && draft.opener?.isConnected)
          draft.announce?.(text);
      } else report(text);
    };
    const clear = async () => {
      await connection.saveDraft({
        ...place,
        expectedRevision: draft.revision,
        message: "",
      });
    };
    if (place.rootId) {
      note(
        ru
          ? "`/leave` в треде не работает. Покиньте канал из его ленты."
          : "`/leave` doesn’t work in a thread. Leave from the channel instead.",
      );
      await clear();
      return;
    }
    if (!channel || channel.deleteAt) return;
    const chat = channel.kind === "D" || channel.kind === "G";
    const refusal = (room: Channel) => {
      if (chat) return;
      if (room.name === "town-square")
        return ru
          ? "Из общего канала нельзя выйти: в нём состоят все участники команды."
          : "You can’t leave Town Square. All team members belong to this channel.";
      if (
        room.groupConstrained ||
        current.current.guest ||
        room.roles?.split(" ").includes("channel_guest")
      )
        return ru
          ? "У вас нет права покинуть этот канал."
          : "You don’t have permission to leave this channel.";
    };
    const reason = refusal(channel);
    if (reason) {
      note(reason);
      await clear();
      return;
    }
    if (channel.kind === "P") {
      const confirmed = await new Promise<boolean>((resolve) => {
        const cancel = () => finish(false);
        const finish = (answer: boolean) => {
          signal.removeEventListener("abort", cancel);
          setPrompt((value) => (value?.finish === finish ? null : value));
          resolve(answer);
        };
        signal.addEventListener("abort", cancel, { once: true });
        setPrompt({ signal, finish });
      });
      if (!confirmed) {
        if (!signal.aborted) draft.opener?.focus({ preventScroll: true });
        return;
      }
    }
    const saved = await connection.readDraft(place);
    const active = getChannel();
    if (
      signal.aborted ||
      !current.current.online ||
      !draft.isCurrent() ||
      started !== disconnects.current ||
      saved.revision !== draft.revision ||
      !active ||
      active.deleteAt ||
      active.kind !== channel.kind
    )
      return;
    const restricted = refusal(active);
    if (restricted) {
      note(restricted);
      await clear();
      return;
    }
    const settled = (accepted: boolean, reason?: string | null) => {
      if (!accepted)
        note(
          reason ||
            (ru
              ? "Сервер отклонил запрос. Вы по-прежнему в этой беседе."
              : "The server declined the request. You are still in this conversation."),
        );
      void clear().catch(() =>
        report(
          ru ? "Не удалось очистить черновик." : "Couldn’t clear the draft.",
        ),
      );
    };
    if (chat) {
      current.current.closing
        .action(channel.id, channel.kind, false)
        ?.activate(settled);
      return;
    }
    const { actions } = current.current;
    const pending = actions.blocked(["leave:" + channel.id]);
    if (pending) {
      if (pending.phase === "retry") actions.retry(pending);
      return;
    }
    actions.run(
      channelLeaveAction(
        connection,
        team.id,
        channel.id,
        workspace.sessionIssue,
        (reason) => settled(false, reason),
      ),
    );
  };
  return {
    submit,
    dialog: prompt && !prompt.signal.aborted && (
      <LeaveChannelPrompt
        language={language}
        privateChannel
        offline={!online}
        cancel={() => prompt.finish(false)}
        confirm={() => prompt.finish(true)}
      />
    ),
  };
}
