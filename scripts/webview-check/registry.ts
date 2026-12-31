import { indexChannelProfiles } from "../../src/mattermost/channel-profiles.ts";
import { getDeviceLaunchContext } from "../../src/mattermost/device-launch.ts";
import {
  connectInstallation,
  forgetInstallation,
  listInstallations,
  readInstallationSelection,
  rememberInstallation,
  selectInstallation,
} from "../../src/mattermost/installation-registry.ts";
import { prepareKnownConversationSearch } from "../../src/mattermost/known-conversation-search.ts";
import {
  getCurrentAccountId,
  listAccountIds,
  openAccountRestConnection,
} from "../../src/mattermost/native-rest.ts";
import { resolveChannelsLink } from "../../src/mattermost/resolve-channels-link.ts";
import {
  resumeChannelsLink,
  routeChannelsLink,
} from "../../src/mattermost/route-channels-link.ts";
import { effectiveWorkspacePreferences } from "../../src/mattermost/workspace-preferences.ts";
import { checkSavedTeamWindow } from "./account-team-window.tsx";
import { checkAttachmentImages } from "./attachment-images.ts";
import { checkRefreshedAfterRestart } from "./channel-refresh.ts";
import { checkDraftRestore } from "./composer-drafts.ts";
import { androidFixtureStep } from "./fixture-step.ts";
import { verifyHistoryLoadsAfterRestart } from "./history-loads.ts";
import {
  postLinks,
  type SystemPostWindowMode,
  signInLinkServer,
} from "./link-examples.ts";
import { checkOfflineWindows } from "./local-history.ts";
import { checkColdOriginalAcquisition } from "./original-acquisition.ts";
import { checkCachedPdf, checkDoubleDensityPdf } from "./pdf.ts";
import { checkColdReminderReceiptHistory } from "./reminder-receipts.ts";
import {
  checkRestoredSidebarSelection,
  seedSidebarSelection,
} from "./sidebar-selection.ts";
import { checkSubmissionRestore } from "./submission.ts";
import { checkRestoredWorkingDrafts } from "./synced-drafts.ts";
import { checkSystemLinks } from "./system-links.ts";
import { checkSystemPostApp, preserveSourceDraft } from "./system-post-app.tsx";
import { checkRestoredTeamRoles } from "./team-role-storage.ts";

const first = "https://chat.example.test";
const second = "https://chat.example.test/Team";

export async function checkSystemPostWindowRestore(
  port: string,
  mode: SystemPostWindowMode,
) {
  const { server } = postLinks(port);
  // Each cold launch starts from the same signed-in installation and tests a
  // different state of its own window. The previous launch removed the target.
  await selectInstallation(second);
  await rememberInstallation(server);
  await checkSystemPostApp(server, second, first, mode);
}

async function checkLink(server: string, saved: boolean) {
  const target = await resolveChannelsLink(`${server}/team/messages/%40Ada`);
  if (saved) {
    if (
      target?.kind !== "conversation" ||
      target.serverUrl !== server ||
      target.team !== "team" ||
      target.route !== "messages" ||
      target.identifier !== "@Ada" ||
      target.postId !== null
    ) {
      throw Error("unexpected Channels target");
    }
  } else if (target !== null) {
    throw Error("forgotten installation still handles Channels links");
  }
}

// Each fresh host process must report the phase expected by the external runner.
export async function resumeRegistryCheck(
  checkEnlarged: () => Promise<void>,
): Promise<boolean> {
  let launch: Awaited<ReturnType<typeof getDeviceLaunchContext>>;
  try {
    launch = await getDeviceLaunchContext();
  } catch (error) {
    if (error !== "unsupported_schema") throw error;
    location.replace("/ipc-result.html?registry-unsupported");
    return true;
  }
  if (launch.status === "first_launch") return false;
  const urls = await listInstallations();
  const port = String(import.meta.env.VITE_UMMKA_CHECK_PORTS).split(",")[0];
  const { server } = postLinks(port);
  if (urls.includes(server)) {
    await checkSystemPostApp(server, second, first);
    return true;
  }
  if (urls.includes(signInLinkServer)) {
    await checkSystemLinks();
    return true;
  }
  const root = `https://127.0.0.1:${port}`;
  if (urls.length === 2 && urls[0] === first && urls[1] === second)
    await checkRestoredSidebarSelection(root);
  await androidFixtureStep("restart-offline-windows", () =>
    checkOfflineWindows(root),
  );
  await androidFixtureStep("restart-history", () =>
    verifyHistoryLoadsAfterRestart(root),
  );
  await androidFixtureStep("restart-reminders", () =>
    checkColdReminderReceiptHistory(root, "Abc01234567890123456789012"),
  );
  await androidFixtureStep("restart-refresh", () =>
    checkRefreshedAfterRestart(root),
  );
  const firstId = "Abc01234567890123456789012";
  for (const base of [root, `${root}/team/chat`]) {
    if ((await listAccountIds(base)).join(",") !== firstId)
      throw Error("wrong offline account list");
    const current = await getCurrentAccountId(base);
    if (current !== firstId) throw Error("wrong current account offline");
    const recovered = await androidFixtureStep(
      base === root ? "restart-primary-account" : "restart-team-account",
      () => openAccountRestConnection(base, current),
    );
    try {
      const saved = await recovered.readSavedProfiles({
        ids: [firstId],
        usernames: ["fixture"],
      });
      if (
        base === root
          ? Object.keys(saved.profiles).length !== 0
          : saved.usernames.fixture !== firstId ||
            saved.profiles[firstId]?.username !== "fixture" ||
            saved.profiles[firstId]?.timeZone !== "Asia/Tokyo"
      )
        throw Error("offline profile directory changed after process restart");
      await checkDraftRestore(recovered, base !== root);
      await checkRestoredTeamRoles(recovered, base !== root, firstId);
      await checkSubmissionRestore(recovered, base !== root);
      const settings = await recovered.readWorkspaceSettings();
      if (
        base !== root &&
        (settings.conversationVisibility?.groupShown["g".repeat(26)] !==
          false ||
          settings.preferences?.groupShown["g".repeat(26)])
      )
        throw Error(
          "Cold account storage lost the last confirmed closed conversation",
        );
      if (
        base === root
          ? settings.preferences !== null || settings.server !== null
          : settings.preferences?.limit !== 20 ||
            settings.preferences.separateUnreads !== false ||
            settings.preferences.composerKeys?.sendOnCtrlEnter !== true ||
            settings.preferences.composerKeys.codeBlockOnCtrlEnter !== false ||
            settings.server?.collapsedThreads !== "always_on" ||
            settings.server.sharedChannelDMs !== true ||
            settings.server.dmRecipientScope !== "team" ||
            settings.server.hideGuestTags !== false ||
            settings.server.uniqueReactionLimit !== "-2" ||
            settings.server.postEditLimitSeconds !== "9007199254740993" ||
            settings.server.search?.allTeams !== true ||
            settings.server.search.files !== false ||
            settings.server.search.archivedChannels !== true ||
            settings.server.mentions?.maxNotificationsPerChannel !==
              "9223372036854775807" ||
            settings.server.mentions.confirmNotifications ||
            !settings.server.mentions.customGroups ||
            !settings.server.mentions.ldapGroups ||
            !settings.server.lockNameFormat
      )
        throw Error(
          "offline workspace settings did not belong to the restored account",
        );
      const recent = await recovered.readRecentTeamSearches(
        "Team0123456789012345678901",
      );
      if (
        base === root
          ? recent.length !== 0
          : recent.length !== 1 || recent[0] !== "from:fixture Привет"
      )
        throw Error("Recent team searches changed after an offline restart");
      const teams = await recovered.readJoinedTeams();
      const catalog = await recovered.readTeamSidebar(
        "Team0123456789012345678901",
      );
      if (
        base === root
          ? catalog !== null
          : teams?.teams[0]?.groupConstrained !== true ||
            catalog?.selectedChannel !== "c".repeat(26) ||
            catalog.data.channels[0]?.createAt !== 90 ||
            catalog.data.channels[0]?.groupConstrained !== true ||
            catalog.data.channels[0]?.mentionCountRoot !== 2 ||
            catalog.data.channels[0]?.roles !== "channel_user custom_writer" ||
            catalog.data.categories[0]?.kind !== "managed"
      ) {
        throw Error(
          "offline channel catalog lost its account, order or selection",
        );
      }
      if (catalog && settings.preferences && settings.server) {
        const find = prepareKnownConversationSearch(
          catalog,
          {
            userId: current,
            preferences: effectiveWorkspacePreferences(
              settings.preferences,
              settings.server,
            ),
            profiles: indexChannelProfiles(
              Object.values(saved.profiles),
              saved.usernames,
            ),
            locale: "en",
          },
          [],
        );
        if (
          find("")[0]?.id !== catalog.selectedChannel ||
          find("~TOWN-SQUARE")[0]?.title !== "Town Square" ||
          find("unknown conversation").length
        )
          throw Error(
            "Offline conversation switcher lost the saved team or channel title",
          );
      }
      if (
        base === root
          ? teams !== null
          : teams?.selectedTeam !== "Team0123456789012345678901" ||
            teams.teams[0]?.name !== "fixture" ||
            teams.teams[0]?.roles !== "team_guest"
      ) {
        throw Error("wrong offline teams for restored installation");
      }
    } finally {
      await recovered.close();
    }
  }
  // Read the saved outgoing row on the first restart, then remove it on the second.
  const offline = await androidFixtureStep("restart-catalog", () =>
    openAccountRestConnection(`${root}/team/chat`, firstId),
  );
  try {
    const catalog = await offline.readStoredCommandCatalog(
      "Team0123456789012345678901",
    );
    if (
      catalog?.length !== 2 ||
      catalog[0].trigger !== "help" ||
      catalog[0].id !== "" ||
      catalog[1].trigger !== "release"
    )
      throw Error("Offline restart lost the signed command catalog");
  } finally {
    await offline.close();
  }
  await androidFixtureStep("restart-team-window", () =>
    checkSavedTeamWindow(
      `${root}/team/chat`,
      firstId,
      urls.length === 1 && urls[0] === second,
    ),
  );
  if ((await getCurrentAccountId(`${root}/team/chat/secondary`)) !== null)
    throw Error("signed-out installation has a current account offline");
  const forgotten = await openAccountRestConnection(
    `${root}/team/chat/secondary`,
    "b".repeat(26),
  ).catch((error: unknown) => error);
  if (forgotten !== "session_unavailable")
    throw Error("forgotten account restored offline");
  const message = "c18xpcpusjd88en1g4j7us31ur";
  const signedIn = await routeChannelsLink(`${second}/_redirect/pl/${message}`);
  if (
    signedIn?.status !== "ready" ||
    signedIn.userId !== firstId ||
    signedIn.target.serverUrl !== second ||
    signedIn.target.kind !== "permalink" ||
    signedIn.target.team !== null ||
    signedIn.target.postId !== message
  ) {
    throw Error("offline permalink lost its target or current account");
  }
  const cacheRoot = `https://127.0.0.1:${import.meta.env.VITE_UMMKA_CHECK_CACHE_RESTART_PORT}`;
  if (urls.length === 2 && urls[0] === first && urls[1] === second) {
    await checkColdOriginalAcquisition(root, firstId);
    if (launch.status !== "sign_in_required" || launch.serverUrl !== first)
      throw Error("lost selected signed-out installation on restart");
    const pending = await routeChannelsLink(`${first}/team/pl/${message}`);
    if (
      pending?.status !== "sign_in_required" ||
      pending.target.serverUrl !== first ||
      pending.target.kind !== "permalink" ||
      pending.target.team !== "team" ||
      pending.target.postId !== message
    )
      throw Error("expected the original sign-in destination");
    await checkAttachmentImages(true);
    await checkCachedPdf(cacheRoot);
    await checkLink(first, true);
    await checkLink(second, true);
    await forgetInstallation(first);
    if ((await resumeChannelsLink(pending)) !== null)
      throw Error("a removed installation still owns a pending link");
    if (navigator.userAgent.includes("Android")) await checkEnlarged();
    location.replace("/ipc-result.html?registry-removed");
  } else if (urls.length === 1 && urls[0] === second) {
    if (navigator.userAgent.includes("Android")) {
      await androidFixtureStep("restart-working-drafts", () =>
        checkRestoredWorkingDrafts(`${root}/synced-drafts`, firstId),
      );
      await androidFixtureStep("restart-pdf", () =>
        checkDoubleDensityPdf(cacheRoot),
      );
    }
    if ((await listAccountIds(`${root}/original-acquisition`)).length !== 0)
      throw Error("the original acquisition fixture account was not removed");
    if (
      launch.status !== "ready" ||
      launch.serverUrl !== second ||
      launch.userId !== firstId
    )
      throw Error("lost selected signed-in account on restart");
    await checkLink(first, false);
    await checkLink(second, true);
    await rememberInstallation(signInLinkServer);
    await androidFixtureStep("restart-cached-images", () =>
      checkAttachmentImages(false),
    );
    location.replace("/ipc-result.html?registry-confirmed");
  } else {
    throw Error("unexpected persisted installations");
  }
  return true;
}

export async function seedRegistry() {
  await connectInstallation(second);
  await connectInstallation(first);
  const added = await readInstallationSelection();
  if (added.selected !== first) throw Error("new installation was not opened");
  await selectInstallation(second);
  await connectInstallation(first);
  const urls = await listInstallations();
  if (urls.length !== 2 || urls[0] !== first || urls[1] !== second) {
    throw Error("registry seed failed");
  }
  const port = String(import.meta.env.VITE_UMMKA_CHECK_PORTS).split(",")[0];
  await preserveSourceDraft(second, true);
  await seedSidebarSelection(`https://127.0.0.1:${port}`);
  await selectInstallation(second);
  await rememberInstallation(postLinks(port).server);
}
