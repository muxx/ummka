import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ProfileCardIdentity } from "../channels/ProfileCard.tsx";
import type { OwnPresence } from "../channels/use-own-presence.ts";
import { workspaceCopy } from "../channels/workspace-copy.ts";
import { workspaceFailure } from "../channels/workspace-data.ts";
import type { ChannelProfile } from "../mattermost/channel-profiles.ts";
import type { TeamWorkspace } from "./AccountTeamWindow.tsx";
import type { EntryLanguage } from "./language.ts";
import { OwnProfileEditor } from "./OwnProfileEditor.tsx";
import { OwnProfileHeading } from "./OwnProfileHeading.tsx";
import { ownProfileCopy } from "./own-profile-copy.ts";
import type { OwnProfile } from "./own-profile-edit.ts";
import "./own-profile.css";

type Known = Pick<OwnProfile, "username" | "values">;
type Observation = { attempt: number; profile: OwnProfile | null };
const emptyValues = {
  firstName: null,
  lastName: null,
  nickname: null,
  position: null,
};

function cachedProfile(
  profile: ChannelProfile | undefined,
  owner: string,
): Known {
  return profile?.id === owner
    ? {
        username: profile.username,
        values: {
          firstName: profile.firstName,
          lastName: profile.lastName,
          nickname: profile.nickname,
          position: profile.position,
        },
      }
    : { username: null, values: emptyValues };
}

export function OwnProfileWindow({
  workspace,
  cached,
  presence,
  language,
  back,
  close,
}: {
  workspace: TeamWorkspace;
  cached?: ChannelProfile;
  presence?: OwnPresence;
  language: EntryLanguage;
  back: () => void;
  close: () => void;
}) {
  const { connection, online, userId, sessionIssue, policy } = workspace;
  const policyPending =
    policy.server.status === "loading" || policy.server.status === "refreshing";
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const edit = useRef<HTMLButtonElement>(null);
  const returning = useRef(false);
  const viewedEditor = useRef(false);
  const [editor, setEditor] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [observation, setObservation] = useState<Observation>();
  const [latest, setLatest] = useState<Known>();
  const [confirmed, setConfirmed] = useState(false);
  const loaded = observation?.attempt === attempt;
  const profile = loaded ? observation.profile : null;
  const known = latest ?? observation?.profile ?? cachedProfile(cached, userId);
  const copy = ownProfileCopy[language];

  function retry() {
    setAttempt((next) => next + 1);
  }
  useEffect(() => {
    if (!online || policyPending || loaded) return;
    const controller = new AbortController();
    const signal = controller.signal;
    void connection.readOwnProfileEditability(signal).then(
      (result) => {
        if (signal.aborted) return;
        setObservation({ attempt, profile: result });
        setLatest(result);
      },
      (cause: unknown) => {
        if (signal.aborted) return;
        const issue = workspaceFailure(cause, "network");
        if (issue === "session" || issue === "unauthorized")
          sessionIssue(issue);
        else setObservation({ attempt, profile: null });
      },
    );
    return () => controller.abort();
  }, [connection, online, policyPending, loaded, attempt, sessionIssue]);

  useLayoutEffect(() => {
    if (editor) return;
    const node = dialog.current;
    node?.showModal();
    const target = returning.current
      ? edit.current
      : node?.querySelector<HTMLHeadingElement>("h2");
    returning.current = false;
    target?.focus({ preventScroll: true });
    return () => node?.close();
  }, [editor]);

  function returnToProfile() {
    returning.current = true;
    setEditor(false);
  }
  if (editor) {
    return (
      <OwnProfileEditor
        account={connection}
        profile={profile}
        known={known}
        language={language}
        online={online}
        readStatus={loaded ? (profile ? "ready" : "failed") : "loading"}
        retry={retry}
        sessionIssue={sessionIssue}
        publish={(next) => {
          setObservation({ attempt, profile: next });
          setLatest(next);
        }}
        saved={(next) => {
          setLatest(next);
          setConfirmed(true);
          returnToProfile();
        }}
        close={returnToProfile}
      />
    );
  }

  const fullName = [known.values.firstName, known.values.lastName]
    .filter(Boolean)
    .join(" ")
    .trim();
  const name = fullName || known.username || undefined;
  const note =
    !name && online ? (loaded ? copy.failedLoad : copy.loading) : undefined;
  return (
    <dialog
      ref={dialog}
      className="directory-join-dialog own-profile-dialog modal-layout"
      aria-labelledby={title}
      onCancel={(event) => {
        event.preventDefault();
        back();
      }}
    >
      <OwnProfileHeading
        id={title}
        title={copy.mine}
        back={back}
        dismiss={close}
        backLabel={copy.back}
        closeLabel={copy.close}
      />
      <div className="directory-join-body own-profile-card-body modal-scroll">
        <ProfileCardIdentity
          name={name}
          title={name ?? copy.mine}
          username={known.username ?? undefined}
          note={note}
        />
        {presence && online && (
          <p className="own-profile-presence">
            {workspaceCopy[language].presence[presence]}
          </p>
        )}
        <button
          type="button"
          className="entry-secondary"
          ref={edit}
          onClick={() => {
            if (viewedEditor.current) retry();
            viewedEditor.current = true;
            setConfirmed(false);
            setEditor(true);
          }}
        >
          {copy.edit}
        </button>
        <p role="status" className="own-profile-saved">
          {confirmed ? copy.saved : ""}
        </p>
      </div>
    </dialog>
  );
}
