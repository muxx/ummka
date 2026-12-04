import { useCallback, useEffect, useMemo, useState } from "react";
import { usesMacOSOverlay } from "./build-platform";
import { ChannelsWorkspace } from "./channels/ChannelsWorkspace";
import { PublishedLinkNavigation } from "./channels/PublishedPostLink";
import { AccountTeamWindow } from "./entry/AccountTeamWindow";
import { EntryWindow } from "./entry/EntryWindow";
import { type EntryLanguage, entryText } from "./entry/language";
import { ServerSignIn } from "./entry/ServerSignIn";
import type { SignedInPresentation } from "./entry/SignInMethods";
import { sessionText } from "./entry/session-text";
import { useSystemPermalink } from "./entry/use-system-permalink";
import { desktopAccountConnections } from "./mattermost/desktop-account-connections";
import { getDeviceLaunchContext } from "./mattermost/device-launch";
import { macNotifications } from "./mattermost/mac-notifications.ts";
import { openAccountRestConnection } from "./mattermost/native-rest";
import {
  createThreadReadCoordination,
  type ThreadReadCoordination,
} from "./mattermost/thread-read-coordination";
import { AppUpdates } from "./updates/AppUpdates";

type DeviceLaunch = Awaited<ReturnType<typeof getDeviceLaunchContext>>;
type Launch =
  | Exclude<DeviceLaunch, { status: "ready" }>
  | (Extract<DeviceLaunch, { status: "ready" }> & {
      claimConnection: ReturnType<typeof prepareAccountConnection>["claim"];
    });

type DesktopAccounts = ReturnType<typeof desktopAccountConnections> &
  ReturnType<typeof macNotifications>;

function prepareAccountConnection(
  serverUrl: string,
  userId: string,
  desktop: DesktopAccounts | null,
) {
  const pending = (desktop?.acquire ?? openAccountRestConnection)(
    serverUrl,
    userId,
  );
  let unclaimed = true;
  // The result can arrive before the route is ready to handle a rejection.
  void pending.catch(() => {});
  return {
    claim() {
      if (!unclaimed) throw new Error("Account preparation already consumed");
      unclaimed = false;
      return pending;
    },
    discard() {
      if (!unclaimed) return;
      unclaimed = false;
      void pending.then((connection) => connection.close()).catch(() => {});
    },
  };
}

export function App({ language }: { language: EntryLanguage }) {
  const [desktop] = useState(() => {
    if (!usesMacOSOverlay) return null;
    const notifications = macNotifications(language);
    return {
      ...desktopAccountConnections(notifications.listener),
      ...notifications,
    };
  });
  useEffect(() => {
    if (!desktop) return;
    window.addEventListener("focus", desktop.refreshPermission);
    return () => {
      window.removeEventListener("focus", desktop.refreshPermission);
      desktop.close();
    };
  }, [desktop]);
  const [threadReads] = useState(createThreadReadCoordination);
  const [entry, setEntry] = useState<{
    attempt: number;
    signedIn?: SignedInPresentation;
  }>({ attempt: 0 });
  const reopen = useCallback((signedIn?: SignedInPresentation) => {
    setEntry(({ attempt }) => ({ attempt: attempt + 1, signedIn }));
  }, []);
  const recheckPrepared = useCallback(() => {
    setEntry((current) =>
      current === entry
        ? { ...current, attempt: current.attempt + 1 }
        : current,
    );
  }, [entry]);
  const inbox = useSystemPermalink(language, reopen);
  return (
    <AppUpdates language={language}>
      <EntryRoute
        desktop={desktop}
        key={entry.attempt}
        language={language}
        reopen={reopen}
        recheckPrepared={recheckPrepared}
        inbox={inbox}
        signedIn={entry.signedIn}
        threadReads={threadReads}
      />
    </AppUpdates>
  );
}
function EntryRoute({
  desktop,
  language,
  reopen,
  recheckPrepared,
  inbox,
  signedIn,
  threadReads,
}: {
  desktop: DesktopAccounts | null;
  language: EntryLanguage;
  reopen: (signedIn?: SignedInPresentation) => void;
  recheckPrepared: () => void;
  inbox: ReturnType<typeof useSystemPermalink>;
  signedIn?: SignedInPresentation;
  threadReads: ThreadReadCoordination;
}) {
  const [requestAtStart] = useState(inbox.request);
  const [preparingServer, setPreparingServer] = useState<string | null>();
  const [prepared, setPrepared] = useState<{
    launch: Launch | "failed";
    routed: boolean;
  }>();
  useEffect(() => {
    let active = true;
    let preparation: ReturnType<typeof prepareAccountConnection> | undefined;
    getDeviceLaunchContext((serverUrl) => {
      if (active) setPreparingServer(serverUrl);
    }).then(
      (result) => {
        if (!active) return;
        if (result.status === "ready") {
          preparation = prepareAccountConnection(
            result.serverUrl,
            result.userId,
            desktop,
          );
          setPrepared({
            launch: { ...result, claimConnection: preparation.claim },
            routed: false,
          });
        } else setPrepared({ launch: result, routed: false });
      },
      () => {
        if (active) setPrepared({ launch: "failed", routed: false });
      },
    );
    return () => {
      active = false;
      preparation?.discard();
    };
  }, [desktop]);
  useEffect(() => {
    if (!inbox.ready || prepared?.routed) return;
    const launch = prepared?.launch;
    const link = inbox.request;
    // A preparation begun after this request already read the current selection.
    if (link && link !== requestAtStart) {
      const selected =
        launch === undefined || launch === "failed"
          ? preparingServer
          : "serverUrl" in launch
            ? launch.serverUrl
            : null;
      const anotherInstallation =
        selected !== undefined && selected !== link.target.serverUrl;
      const differentSavedUser =
        link.expectedUserId !== undefined &&
        launch !== undefined &&
        launch !== "failed" &&
        (launch.status !== "ready" || launch.userId !== link.expectedUserId);
      if (launch === "failed" || anotherInstallation || differentSavedUser) {
        recheckPrepared();
        return;
      }
    }
    if (launch !== undefined) setPrepared({ launch, routed: true });
  }, [
    inbox.ready,
    inbox.request,
    prepared,
    preparingServer,
    recheckPrepared,
    requestAtStart,
  ]);
  const launch = prepared?.routed ? prepared.launch : "reading";
  useEffect(() => {
    if (typeof launch === "object")
      desktop?.reconcile(
        "installations" in launch ? launch.installations : [],
        "serverUrl" in launch ? launch.serverUrl : null,
        launch.status === "ready",
      );
  }, [desktop, launch]);
  const text = sessionText[language];
  const address =
    typeof launch === "object" && "serverUrl" in launch
      ? launch.serverUrl
      : null;
  const links = useMemo(
    () =>
      address
        ? {
            serverUrl: address,
            open: inbox.openPost,
            openBookmark: inbox.openBookmark,
          }
        : null,
    [address, inbox.openPost, inbox.openBookmark],
  );
  if (!inbox.ready)
    return (
      <>
        <EntryWindow>
          <p role="status">{text.opening}</p>
        </EntryWindow>
        {inbox.notice(false, { blockingStartup: true })}
      </>
    );
  const request =
    inbox.request?.target.serverUrl === address ? inbox.request : undefined;
  const needsSignIn =
    typeof launch === "object" && launch.status === "sign_in_required";
  const signInLink = needsSignIn ? request : undefined;
  const opening =
    typeof launch === "object" &&
    launch.status === "ready" &&
    inbox.opening?.serverUrl === launch.serverUrl
      ? inbox.opening
      : undefined;
  const resultInEntry =
    launch === "reading" ||
    (typeof launch === "object" && launch.status !== "ready");
  const notice =
    signInLink || (resultInEntry && inbox.entryResult)
      ? null
      : inbox.notice(needsSignIn, {
          visibleServer: address,
          blockingStartup: launch === "reading",
        });
  function screen() {
    if (launch === "reading")
      return (
        <EntryWindow>
          <p role="status">{text.opening}</p>
        </EntryWindow>
      );
    if (launch === "failed")
      return (
        <EntryWindow>
          <p role="alert">{text.storage}</p>
          <button
            className="entry-primary"
            type="button"
            onClick={() => reopen()}
          >
            {text.retry}
          </button>
          {inbox.request && !notice && (
            <button
              type="button"
              className="entry-secondary"
              onClick={inbox.request.dismiss}
            >
              {entryText[language].declineLink}
            </button>
          )}
        </EntryWindow>
      );
    if (launch.status === "ready") {
      const identity =
        signedIn?.serverUrl === launch.serverUrl &&
        signedIn.userId === launch.userId
          ? signedIn
          : undefined;
      return (
        <PublishedLinkNavigation.Provider value={links}>
          <AccountTeamWindow
            serverUrl={launch.serverUrl}
            userId={launch.userId}
            openConnection={desktop?.acquire}
            registerReading={desktop?.registerReading}
            claimPreparedConnection={launch.claimConnection}
            language={language}
            threadReads={threadReads}
            onSessionEnded={(connection) => {
              if (connection) desktop?.retire(launch.serverUrl, connection.rid);
              reopen();
            }}
            systemPost={request}
            opening={opening}
            linkNotice={notice}
            siteName={identity?.siteName}
            deviceServers={{
              installations: launch.installations,
              select: inbox.selectSaved,
              restore: inbox.restoreSaved,
              connect: inbox.connect,
              changed: reopen,
            }}
          >
            {(workspace) => (
              <ChannelsWorkspace
                key={JSON.stringify([
                  workspace.connection.rid,
                  workspace.team.id,
                ])}
                workspace={workspace}
                language={language}
              />
            )}
          </AccountTeamWindow>
        </PublishedLinkNavigation.Provider>
      );
    }
    return (
      <ServerSignIn
        connect={inbox.connect}
        language={language}
        savedServer={
          launch.status === "sign_in_required" ? launch.serverUrl : undefined
        }
        link={signInLink}
        linkResult={inbox.entryResult}
        installations={
          signInLink
            ? inbox.installations
            : launch.status === "sign_in_required"
              ? launch.installations
              : undefined
        }
        selectSaved={inbox.selectSaved}
        onAccountChanged={reopen}
      />
    );
  }
  return (
    <>
      {screen()}
      {opening ? null : notice}
    </>
  );
}
