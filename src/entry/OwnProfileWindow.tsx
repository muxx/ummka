import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ProfileCard } from "../channels/ProfileCard.tsx";
import type { OwnPresence } from "../channels/use-own-presence.ts";
import { workspaceCopy } from "../channels/workspace-copy.ts";
import { workspaceFailure } from "../channels/workspace-data.ts";
import { WindowDialog } from "../controls/WindowDialog.tsx";
import {
  accountProfilesFor,
  beginOwnProfileEdit,
} from "../mattermost/account-profile-observations.ts";
import type { ChannelProfile } from "../mattermost/channel-profiles.ts";
import type { TeamWorkspace } from "./AccountTeamWindow.tsx";
import type { EntryLanguage } from "./language.ts";
import { OwnProfileEditor } from "./OwnProfileEditor.tsx";
import { OwnProfileHeading } from "./OwnProfileHeading.tsx";
import { ownProfileCopy } from "./own-profile-copy.ts";
import { type OwnProfile, profileFields } from "./own-profile-edit.ts";
import "./own-profile.css";

type Known = Pick<OwnProfile, "username" | "values">;
type Observation = {
  attempt: number;
  server: TeamWorkspace["policy"]["server"];
  profile: OwnProfile | null;
};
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
  editorOnly = false,
}: {
  workspace: TeamWorkspace;
  cached?: ChannelProfile;
  presence?: OwnPresence;
  language: EntryLanguage;
  back: () => void;
  close: () => void;
  editorOnly?: boolean;
}) {
  const { connection, online, userId, sessionIssue, policy } = workspace;
  const { server } = policy;
  const policyReady = server.status === "ready";
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const edit = useRef<HTMLButtonElement>(null);
  const returning = useRef(false);
  const viewedEditor = useRef(false);
  const [editor, setEditor] = useState(editorOnly);
  const [attempt, setAttempt] = useState(0);
  const [observation, setObservation] = useState<Observation>();
  const [latest, setLatest] = useState<Known>();
  const [confirmed, setConfirmed] = useState(false);
  const loaded =
    observation?.attempt === attempt && observation.server === server;
  // A previous decision can keep the offline field editable. Online writes
  // require the profile projected against this workspace policy snapshot.
  const profile = online
    ? policyReady && loaded
      ? observation.profile
      : null
    : (observation?.profile ?? null);
  const pending =
    server.status === "loading" ||
    server.status === "refreshing" ||
    server.status === "offline" ||
    (policyReady && !loaded);
  const readStatus = pending ? "loading" : profile ? "ready" : "failed";
  const known = latest ?? observation?.profile ?? cachedProfile(cached, userId);
  const copy = ownProfileCopy[language];

  function retry() {
    setAttempt((next) => next + 1);
  }
  useEffect(() => {
    if (!online || !policyReady || loaded) return;
    const controller = new AbortController();
    const signal = controller.signal;
    void connection.readOwnProfileEditability(signal).then(
      (result) => {
        if (signal.aborted) return;
        setObservation({ attempt, server, profile: result });
        setLatest(result);
      },
      (cause: unknown) => {
        if (signal.aborted) return;
        const issue = workspaceFailure(cause, "network");
        if (issue === "session" || issue === "unauthorized")
          sessionIssue(issue);
        else setObservation({ attempt, server, profile: null });
      },
    );
    return () => controller.abort();
  }, [connection, online, policyReady, loaded, attempt, server, sessionIssue]);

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
    if (editorOnly) {
      back();
      return;
    }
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
        readStatus={readStatus}
        retry={policyReady ? retry : policy.retry}
        sessionIssue={sessionIssue}
        publish={(next) => {
          if (policyReady) setObservation({ attempt, server, profile: next });
          setLatest(next);
        }}
        beginSave={() => beginOwnProfileEdit(connection.lifetime, userId)}
        saved={(next, patch, receipt) => {
          const values = { ...known.values };
          const editedValues = { ...next.values };
          for (const field of profileFields) {
            values[field] = next.values[field] ?? values[field];
            if (patch[field] === undefined) editedValues[field] = null;
          }
          const accepted = receipt.confirm({
            updateAt: next.updateAt,
            values: editedValues,
          });
          const current = accountProfilesFor(connection.lifetime).confirmed(
            userId,
          );
          setLatest(
            accepted
              ? {
                  username: next.username ?? known.username,
                  values: { ...values, ...receipt.laterValues() },
                }
              : cachedProfile(current ?? undefined, userId),
          );
          setConfirmed(accepted);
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
    !name && online ? (pending ? copy.loading : copy.failedLoad) : undefined;
  return (
    <WindowDialog
      presentation="task"
      ref={dialog}
      className="directory-join-dialog own-profile-dialog modal-layout"
      aria-labelledby={title}
      onBackdropDismiss={close}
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
      <ProfileCard
        className="own-profile-card-body modal-scroll"
        name={name}
        profile={cached?.id === userId ? cached : undefined}
        title={name ?? copy.mine}
        username={known.username ?? undefined}
        note={note}
        language={language}
        presence={online ? presence : undefined}
      >
        {name && online && presence && (
          // The portrait already names the presence for assistive technology.
          <p className="own-profile-presence" aria-hidden="true">
            {workspaceCopy[language].presence[presence]}
          </p>
        )}
        <button
          type="button"
          className="entry-secondary own-profile-edit"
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
      </ProfileCard>
    </WindowDialog>
  );
}
