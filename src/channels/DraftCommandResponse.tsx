import {
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { EntryLanguage } from "../entry/language.ts";
import type { DraftLocation } from "../mattermost/native-rest.ts";
import { draftCopy } from "./draft-copy.ts";
import { PendingCommandActions } from "./PendingCommandActions.tsx";
import {
  PrivateMessages,
  type privateMessages,
} from "./PrivateSystemMessages.tsx";
import type { PendingCommandAction } from "./resolve-pending-command.ts";

type Props = {
  place: DraftLocation;
  revision: string | null;
  pending: boolean;
  known: boolean;
  interrupted: boolean;
  language: EntryLanguage;
  message: string;
  online: boolean;
  busy: boolean;
  tooLong: boolean;
  sendAsText: (revision: string) => void;
  resolve: (action: PendingCommandAction, revision: string) => void;
};

// An actionable message belongs to the revision that can still perform its actions.
const emptySubscription = () => () => {};
export function DraftCommandResponse(props: Props) {
  const personal = useContext(PrivateMessages);
  const {
    place,
    revision,
    pending,
    known,
    interrupted,
    language,
    message,
    online,
    busy,
    tooLong,
  } = props;
  const acknowledged = useSyncExternalStore(
    personal?.subscribe ?? emptySubscription,
    () => personal?.acknowledgedRevision(place),
  );
  const answered = known || (revision !== null && acknowledged === revision);
  const handlers = useRef(props);
  const [row, setRow] = useState<ReturnType<
    ReturnType<typeof privateMessages>["add"]
  > | null>(null);
  const [confirming, setConfirming] = useState<typeof row>(null);
  const asking = row !== null && confirming === row;
  useLayoutEffect(() => {
    handlers.current = props;
  });
  useLayoutEffect(() => {
    if (!personal || !revision) return;
    const notice = personal.add(
      place,
      "",
      !pending,
      pending ? revision : undefined,
    );
    setRow(notice);
    return () => {
      notice.remove();
      setRow(null);
      setConfirming(null);
    };
  }, [personal, place, revision, pending]);
  useLayoutEffect(() => {
    if (!revision) return;
    if (pending) {
      row?.update(
        "",
        <PendingCommandActions
          language={language}
          message={message}
          known={answered}
          interrupted={interrupted}
          online={online}
          busy={busy}
          asking={asking}
          setAsking={(next) => setConfirming(next ? row : null)}
          act={(action) => {
            setConfirming(null);
            handlers.current.resolve(action, revision);
          }}
        />,
      );
    } else {
      row?.update(
        draftCopy[language].unknownCommand,
        <button
          type="button"
          className="private-response-action"
          disabled={!online || busy || tooLong}
          onClick={() => handlers.current.sendAsText(revision)}
        >
          {draftCopy[language].asText}
        </button>,
      );
    }
  }, [
    row,
    asking,
    revision,
    pending,
    answered,
    interrupted,
    language,
    message,
    online,
    busy,
    tooLong,
  ]);
  return null;
}
