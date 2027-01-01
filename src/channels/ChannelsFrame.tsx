import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useContext,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import smallMark from "../../src-tauri/icons/symbols/ummka-small.svg?no-inline";
import {
  animateAndroidScreen,
  visibleAndroidPane,
} from "../appearance/android-screen-motion.ts";
import {
  isAndroid,
  isIPad,
  isMobile,
  targetPlatform,
  usesMacOSOverlay,
} from "../build-platform.ts";
import { guardButtonActivation } from "../controls/button-activation.ts";
import { hasOpenScreenDialog, watchDialogs } from "../controls/open-dialog.ts";
import { useDeviceSpelling } from "../device/spelling";
import compactLockup from "../entry/brand/lockup-small.svg?no-inline";
import type { EntryLanguage } from "../entry/language.ts";
import type { SaveUpdateDrafts } from "../updates/AppUpdates";
import { UpdateNotice, useUpdateInteractionLock } from "../updates/AppUpdates";
import { CustomStatusMark, useCustomUserStatus } from "./CustomUserStatus.tsx";
import { ListRefresh } from "./ListLoading.tsx";
import { PaneActionIcon } from "./PaneActionIcon.tsx";
import { PanelState } from "./PanelState.tsx";
import {
  PaneExpansion,
  PaneResizer,
  PaneSizeToggle,
  PaneWidthNotice,
} from "./PaneWidthControls.tsx";
import { AvatarPortrait, ProfileAvatar } from "./ProfileAvatar.tsx";
import { PublishedMentionProfiles } from "./PublishedMention.tsx";
import { PaneVisible } from "./pane-visible.ts";
import type { ProfileAvatarIdentity } from "./profile-avatar-store.ts";
import {
  ThreadOpening,
  type ThreadPhase,
  ThreadProgress,
  ThreadRefreshIndicator,
} from "./ReadingPaneLoading.tsx";
import {
  type HistoryRefreshFailure,
  useHistoryRefreshStatus,
} from "./RefreshStatus.tsx";
import { SearchDrawerLayer } from "./SearchDrawerLayer.tsx";
import { fullScreenSearch, watchSearchLayout } from "./search-layout.ts";
import { type TeamIconSource, TeamSidebarIcon } from "./TeamSidebarIcon.tsx";
import type { VisibilityTrigger } from "./use-delayed-visibility.ts";
import { useDesktopWindowChrome } from "./use-desktop-window-chrome.ts";
import {
  type OwnPresence,
  type OwnPresenceSource,
  useOwnPresence,
} from "./use-own-presence.ts";
import { usePaneWidths } from "./use-pane-widths.ts";
import { AvatarPresenceScope } from "./use-visible-avatar-presence.ts";
import { workspaceCopy } from "./workspace-copy.ts";
import "./frame.css";
import "./message-metadata-link.css";

const uncoveredReadingAreas: readonly HTMLElement[] = [];

type FrameLabels = {
  navigation: string;
  chooseTeam: string;
  account: string;
  closeThread: string;
};

type FrameProps = {
  compact?: boolean;
  onConversationVisibilityChange?: (
    visible: boolean,
    canPairThread: boolean,
  ) => void;
  saveDrafts?: SaveUpdateDrafts;
  labels: FrameLabels;
  teamName: string;
  teamIcon?: TeamIconSource;
  accountName: string;
  accountProfile?: ProfileAvatarIdentity;
  accountDescription?: string;
  accountPresence?: OwnPresenceSource;
  accountMenu?: (status: OwnPresence | undefined) => ReactNode;
  accountRef?: RefObject<HTMLButtonElement | null>;
  bearRef?: RefObject<HTMLButtonElement | null>;
  channel: { id: string; title: string } | null;
  workspaceSection?: boolean;
  emptyTitle: string;
  page: "navigation" | "conversation";
  onNavigation: (opener: HTMLButtonElement) => void;
  drawerOpen?: boolean;
  routePending?: boolean;
  onSourceRouteChange?: () => void;
  channelSwitchRequest?: number;
  addressRequestId?: number;
  addressFromDialog?: boolean;
  returningToAddress?: boolean;
  panelRoute?: string | number;
  returningToPanel?: boolean;
  conversationBack?: { destinationId: string; label: string; run: () => void };
  dismissNavigation?: { label: string; run: () => void };
  onTeam: (opener: HTMLButtonElement) => void;
  onAccount: () => void;
  navigationHeader?: ReactNode;
  navigation: ReactNode;
  children: ReactNode;
  searchTrigger?: ReactNode;
  searchReturn?: ReactNode;
  toolbar?: ReactNode;
  refreshingChannel?: VisibilityTrigger;
  refreshFailure?: HistoryRefreshFailure;
  refreshedViewport?: HistoryRefreshFailure["viewport"];
  channelHeading?: (
    id: string,
    ref: RefObject<HTMLHeadingElement | null>,
  ) => ReactNode;
  searchDrawer?: {
    queryKey: string | undefined;
    content: ReactNode;
    collapse: () => void;
  };
  sidePanel?: ReactNode;
  standalonePanel?: boolean;
  language?: EntryLanguage;
  sidePanelHidden?: boolean;
  informationButton?: ReactNode;
  conversationNotice?: ReactNode;
  resultReturn?: ReactNode;
  globalBack?: ReactNode;
  readingInThread?: boolean;
  composer?: ReactNode;
  draftRef?: RefObject<HTMLElement | null>;
  focusConversation?: () => boolean;
  focusChannelChange?: boolean;
  focusChannelHeading?: boolean;
  directoryOpen?: boolean;
  inboxPlaceholder?: { title: string; message: string };
  conversationFocus?: number;
  thread?: {
    preferChannel?: boolean;
    id: string;
    title: string;
    subtitle?: string;
    status?: string;
    refreshAllowed?: boolean;
    openChannel?: (origin: HTMLButtonElement) => void;
    unavailable?: boolean;
    controlsRef?: (node: HTMLDivElement | null) => void;
    retainOpener?: boolean;
    back?: { label: string; run: () => void };
    content: ReactNode;
    replyRef?: RefObject<HTMLElement | null>;
    close: () => void;
  };
};

export function ThreadMark() {
  return (
    <svg
      width="21"
      height="21"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M21 14l-3 -3h-7a1 1 0 0 1 -1 -1v-6a1 1 0 0 1 1 -1h9a1 1 0 0 1 1 1v10 M14 15v2a1 1 0 0 1 -1 1h-7l-3 3v-10a1 1 0 0 1 1 -1h2" />
    </svg>
  );
}

export function Chevron({ direction }: { direction: "back" | "down" }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={direction === "back" ? "m14 5-7 7 7 7" : "m6 9 6 6 6-6"} />
    </svg>
  );
}

function ChannelListIcon() {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 6a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2v-12 M9 4v16" />
    </svg>
  );
}

export function ChannelsFrame({
  compact = false,
  onConversationVisibilityChange,
  saveDrafts,
  labels,
  teamName,
  teamIcon,
  accountName,
  accountProfile,
  accountDescription,
  accountPresence,
  accountMenu,
  accountRef,
  bearRef,
  channel,
  workspaceSection,
  emptyTitle,
  page,
  onNavigation,
  drawerOpen,
  routePending,
  onSourceRouteChange,
  channelSwitchRequest,
  addressRequestId,
  addressFromDialog,
  returningToAddress,
  panelRoute,
  returningToPanel,
  conversationBack,
  dismissNavigation,
  onTeam,
  onAccount,
  navigationHeader,
  navigation,
  children,
  searchTrigger,
  searchReturn,
  toolbar,
  channelHeading,
  refreshingChannel,
  refreshFailure,
  refreshedViewport,
  sidePanel,
  searchDrawer,
  standalonePanel,
  language = "en",
  sidePanelHidden,
  informationButton,
  conversationNotice,
  resultReturn,
  globalBack,
  readingInThread,
  composer,
  draftRef,
  focusConversation,
  focusChannelChange = true,
  focusChannelHeading,
  conversationFocus,
  thread,
  inboxPlaceholder,
  directoryOpen,
}: FrameProps) {
  const presence = useOwnPresence(accountPresence);
  const accountReady = accountName.trim();
  const status = accountReady ? presence?.badge : undefined;
  const statusLabel = status && workspaceCopy[language].presence[status];
  const statusDescription = useId();
  const profileDescription = accountDescription ?? labels.account;
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const documentRoot = root.current?.ownerDocument.documentElement;
    documentRoot?.setAttribute("data-channels-workspace", "");
    return () => documentRoot?.removeAttribute("data-channels-workspace");
  }, []);
  const sidebar = useRef<HTMLElement>(null);
  const dismissList = useRef<HTMLButtonElement>(null);
  const team = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const customStatus = useCustomUserStatus(accountProfile, language);
  const hasStatusDescription = Boolean(statusLabel || customStatus);
  const threadHeading = useRef<HTMLHeadingElement>(null);
  const lastConversationControl = useRef<HTMLElement>(null);
  const threadOpener = useRef<HTMLElement>(null);
  const lastFocus = useRef<HTMLElement>(null);
  const interactionLock = useUpdateInteractionLock();
  const screenSearch = useSyncExternalStore(
    watchSearchLayout,
    fullScreenSearch,
  );
  const searchOpen = Boolean(searchDrawer);
  const covered = searchOpen && screenSearch;
  const readingObscured = useSyncExternalStore(
    watchDialogs,
    hasOpenScreenDialog,
  );
  const workspaceVisible = !readingObscured && !covered;
  const [searchCoveredAreas, setSearchCoveredAreas] = useState<
    readonly HTMLElement[]
  >(uncoveredReadingAreas);
  const workspaceLock = covered
    ? { ...interactionLock, inert: true, "aria-hidden": true as const }
    : interactionLock;
  const headingId = useId();
  const navigationId = useId();
  const threadId = useId();
  const threadContextId =
    thread?.status || thread?.subtitle ? `${threadId}-context` : undefined;
  const overlay = usesMacOSOverlay;
  const chrome = useDesktopWindowChrome();
  const channelId = channel?.id;
  const openThread = thread?.id;
  const [threadPhase, setThreadPhase] = useState<ThreadPhase>(null);
  const replyRef = thread?.replyRef;
  const retainOpener = thread?.retainOpener;
  const showingPanel = Boolean(sidePanel) && !sidePanelHidden;
  const contentPage = showingPanel
    ? "details"
    : openThread
      ? "thread"
      : "conversation";
  const routePage = drawerOpen
    ? "navigation"
    : contentPage === "conversation"
      ? page
      : contentPage;
  const routeId =
    contentPage === "details"
      ? panelRoute
      : contentPage === "thread"
        ? openThread
        : channelId;
  const backDestinationId = conversationBack?.destinationId;
  const sourceRouteChanged = useEffectEvent(() => onSourceRouteChange?.());
  const priorRoute = useRef({
    page: routePage,
    contentPage,
    id: routeId,
    backDestinationId,
    addressRequestId,
    channelSwitchRequest,
    channelId,
    drawerOpen,
  });
  useLayoutEffect(() => {
    const old = priorRoute.current;
    // Keep the drawer's original destination until it closes.
    if (old.drawerOpen && drawerOpen) return;
    const enteringAddress =
      addressRequestId !== undefined &&
      addressRequestId !== old.addressRequestId;
    const paneChanged = old.page !== routePage || old.id !== routeId;
    // A route chosen in the still-interactive source supersedes any deferred destination.
    if (paneChanged || enteringAddress) sourceRouteChanged();
    if (routePending) return;
    priorRoute.current = {
      page: routePage,
      contentPage,
      id: routeId,
      backDestinationId,
      addressRequestId,
      channelSwitchRequest,
      channelId,
      drawerOpen,
    };
    if (
      !isAndroid ||
      searchDrawer ||
      (!paneChanged && !(enteringAddress && addressFromDialog)) ||
      !root.current ||
      root.current.clientWidth > 740
    )
      return;
    const panes = root.current.querySelector(".channels-panes");
    if (!panes) return;
    const openingEditor =
      backDestinationId !== undefined && old.id === backDestinationId;
    const restoringEditorSource =
      old.backDestinationId !== undefined && routeId === old.backDestinationId;
    const channelSwitch =
      !enteringAddress &&
      !openingEditor &&
      !restoringEditorSource &&
      Boolean(channelId) &&
      !workspaceSection &&
      routePage === "conversation" &&
      (old.page === "navigation" ||
        old.page === "conversation" ||
        (channelSwitchRequest !== undefined &&
          channelSwitchRequest !== old.channelSwitchRequest)) &&
      old.channelId !== channelId;
    const returning = enteringAddress
      ? returningToAddress
      : old.drawerOpen
        ? old.contentPage === contentPage &&
          old.id === routeId &&
          old.channelId === channelId
        : restoringEditorSource ||
          (routePage === "navigation" && !drawerOpen) ||
          (routePage === "conversation" && old.page !== "conversation") ||
          (old.page === "details" && routePage === "thread") ||
          (routePage === "details" && returningToPanel);
    const direction = channelSwitch ? "switch" : returning ? "back" : "forward";
    let cancel: (() => void) | undefined;
    const enterVisiblePane = () => {
      const destination = visibleAndroidPane(panes);
      if (!destination) return false;
      const target = channelSwitch
        ? destination.querySelector<HTMLElement>(".channel-timeline")
        : null;
      cancel = animateAndroidScreen(target ?? destination, direction);
      return true;
    };
    if (enterVisiblePane()) return cancel;
    // The search results pane mounts after its lazy module resolves.
    const mounted = new MutationObserver(() => {
      if (enterVisiblePane()) mounted.disconnect();
    });
    mounted.observe(panes, { childList: true });
    return () => {
      mounted.disconnect();
      cancel?.();
    };
  }, [
    searchDrawer,
    routePage,
    contentPage,
    workspaceSection,
    backDestinationId,
    routeId,
    channelId,
    drawerOpen,
    returningToPanel,
    channelSwitchRequest,
    routePending,
    addressRequestId,
    addressFromDialog,
    returningToAddress,
  ]);
  // The focused editor chooses the visible pane, not a new route. A resize
  // must leave an in-flight navigation from this channel intact.
  const visiblePage =
    routePage === "thread" && thread?.preferChannel ? page : routePage;
  const inboxSplit = !showingPanel && Boolean(inboxPlaceholder);
  const paneMode = inboxSplit
    ? "thread"
    : openThread && !showingPanel
      ? "channelThread"
      : showingPanel && !standalonePanel
        ? "right"
        : "closed";
  const panes = usePaneWidths(root, paneMode);
  const geometry = panes.geometry;
  // Match the short-window container query in this render. Waiting for the
  // bar to resize would unmount the list opener during drawer dismissal.
  const shortColumn = panes.shortWindow && !geometry;
  const collapsedBar =
    shortColumn && (visiblePage === "conversation" || visiblePage === "thread");
  const singleThread = Boolean(geometry?.single);
  const mentions = useContext(PublishedMentionProfiles);
  // Keep the hidden editor mounted while details occupy its column.
  const canPairThread = !compact && !singleThread && !showingPanel;
  const parked = Boolean(thread?.preferChannel && !canPairThread);
  const threadVisible = !parked && (!compact || visiblePage === "thread");
  const showChannelProgress =
    refreshingChannel !== undefined && channel && !workspaceSection;
  const panelVisible =
    !sidePanelHidden && (!compact || visiblePage === "details");
  const conversationVisible =
    !(showingPanel && standalonePanel) &&
    (compact
      ? visiblePage === "conversation"
      : !(singleThread && visiblePage === "thread"));
  const showConversation = workspaceVisible && conversationVisible;
  const refreshStatus = useHistoryRefreshStatus(
    refreshFailure,
    refreshedViewport,
    language,
    showConversation,
  );
  const showPanel = workspaceVisible && panelVisible;
  const showThread = workspaceVisible && threadVisible;
  const result = typeof threadPhase === "object" ? threadPhase : null;
  const threadStatus = useHistoryRefreshStatus(
    result?.failure,
    result?.refreshed,
    language,
    showThread,
  );
  useLayoutEffect(() => {
    onConversationVisibilityChange?.(conversationVisible, canPairThread);
  }, [conversationVisible, canPairThread, onConversationVisibilityChange]);
  const returnInThread =
    Boolean(openThread) &&
    !parked &&
    (compact || singleThread) &&
    !conversationBack;
  const adjustable =
    paneMode !== "closed" &&
    geometry &&
    !singleThread &&
    (!inboxSplit || geometry.right.min !== geometry.right.max);
  const canTogglePane =
    adjustable &&
    (inboxSplit ||
      panes.expanded ||
      geometry.right.expanded > geometry.right.max);
  const threadBack = singleThread
    ? (thread?.back ?? conversationBack)
    : compact
      ? conversationBack
      : undefined;
  const threadCloseLabel =
    threadBack?.label ??
    (!singleThread
      ? labels.closeThread
      : inboxSplit
        ? workspaceCopy[language].backToThreads
        : workspaceCopy[language].backToChannel);
  const widthStyles =
    geometry &&
    ({
      "--navigation-choice": `${geometry.navigation.width}px`,
      "--right-choice": `${panes.expanded ? geometry.right.expanded : geometry.right.width}px`,
    } as CSSProperties);
  const previous = useRef({
    page,
    channelId,
    openThread,
    conversationFocus,
    showingPanel,
    singleThread,
    compact,
    collapsedBar,
    returnInThread,
    parked,
  });
  const unavailableThread = thread?.unavailable;

  useLayoutEffect(() => {
    if (
      unavailableThread &&
      lastFocus.current &&
      !lastFocus.current.isConnected &&
      document.activeElement === document.body
    )
      threadHeading.current?.focus({ preventScroll: true });
  }, [unavailableThread]);

  useLayoutEffect(() => {
    const control = lastFocus.current;
    if (
      !control?.dataset.paneWidthControl ||
      control.isConnected ||
      document.activeElement !== document.body
    )
      return;
    const toNavigation =
      (!geometry && !showingPanel && !openThread && page === "navigation") ||
      (geometry && control.dataset.paneWidthControl === "navigation");
    const target = toNavigation
      ? (sidebar.current?.querySelector<HTMLElement>('[aria-current="page"]') ??
        team.current)
      : (root.current?.querySelector<HTMLElement>(
          ".channels-panes > aside:not([hidden]) :is(.channels-pane-head, .context-panel-header) h2",
        ) ?? heading.current);
    target?.focus({ preventScroll: true });
  });

  useLayoutEffect(() => {
    const old = previous.current;
    previous.current = {
      page,
      channelId,
      openThread,
      conversationFocus,
      showingPanel,
      singleThread,
      compact,
      collapsedBar,
      returnInThread,
      parked,
    };
    // The results heading owns focus when search replaces a collection or channel details.
    if (searchOpen) return;
    if (showingPanel && !drawerOpen) {
      // The window arrow unmounts, but a compact-only panel arrow is hidden by CSS.
      const focused = lastFocus.current;
      if (
        old.showingPanel &&
        old.compact !== compact &&
        focused &&
        (document.activeElement === document.body ||
          document.activeElement === focused)
      ) {
        const panelBack = ".context-panel-header__back";
        if (compact && focused.matches(".global-back"))
          root.current
            ?.querySelector<HTMLButtonElement>(
              `.channels-panes > aside:not([hidden]) ${panelBack}`,
            )
            ?.focus({ preventScroll: true });
        else if (!compact && focused.matches(`${panelBack}[data-compact-only]`))
          root.current
            ?.querySelector<HTMLButtonElement>(".channels-bar .global-back")
            ?.focus({ preventScroll: true });
      }
      return;
    }
    function focusNavigation() {
      const current = sidebar.current?.querySelector<HTMLElement>(
        '[aria-current="page"]',
      );
      (dismissList.current ?? current ?? team.current)?.focus();
    }
    function focusVisiblePane() {
      if (drawerOpen || (!openThread && page === "navigation")) {
        focusNavigation();
        return;
      }
      if (openThread && singleThread && inboxSplit) {
        threadHeading.current?.focus({ preventScroll: true });
        return;
      }
      if (
        openThread &&
        retainOpener &&
        (root.current?.clientWidth ?? 0) > 740 &&
        lastConversationControl.current?.isConnected
      ) {
        lastConversationControl.current.focus({ preventScroll: true });
        return;
      }
      if (!openThread && focusConversation?.()) return;
      const field = openThread
        ? replyRef?.current
        : focusChannelHeading
          ? null
          : draftRef?.current;
      // Compact layouts focus the title so navigating never raises the on-screen keyboard.
      if (field && (root.current?.clientWidth ?? 0) > 740) {
        field.focus();
        if (document.activeElement === field) return;
      }
      (openThread ? threadHeading : heading).current?.focus();
    }
    if (channelId !== old.channelId) {
      lastConversationControl.current = null;
      threadOpener.current = null;
    }
    if (
      openThread &&
      openThread !== old.openThread &&
      (!retainOpener || !old.openThread)
    )
      threadOpener.current = lastConversationControl.current;
    if (
      old.parked &&
      !parked &&
      openThread &&
      openThread === old.openThread &&
      (compact || singleThread)
    )
      threadHeading.current?.focus({ preventScroll: true });
    else if (
      conversationFocus !== undefined &&
      conversationFocus !== old.conversationFocus
    )
      focusVisiblePane();
    else if (
      openThread !== old.openThread ||
      page !== old.page ||
      (channelId !== old.channelId &&
        (focusChannelChange || document.activeElement === document.body))
    ) {
      const opener = threadOpener.current;
      if (!openThread) threadOpener.current = null;
      if (
        old.openThread &&
        !openThread &&
        page === "conversation" &&
        channelId === old.channelId
      ) {
        // The timeline restores its reading position after fitting the wider pane.
        if (!focusConversation?.()) {
          if (opener?.isConnected) opener.focus({ preventScroll: true });
          if (!opener?.isConnected || document.activeElement !== opener)
            heading.current?.focus();
        }
      } else focusVisiblePane();
    } else if (
      old.showingPanel &&
      document.activeElement === document.body &&
      lastFocus.current &&
      !lastFocus.current.isConnected
    ) {
      // A revoked panel can disappear together with the button that opened it.
      focusVisiblePane();
    }
    const scene = root.current;
    if (!scene) return;
    const focused = lastFocus.current;
    const action = focused?.dataset.resultAction;
    const back = focused?.classList.contains("global-back");
    const results = focused?.classList.contains("search-drawer-return");
    if (
      ((back &&
        (old.compact !== compact || old.collapsedBar !== collapsedBar)) ||
        (results && old.collapsedBar !== collapsedBar) ||
        (action && old.returnInThread !== returnInThread)) &&
      focused &&
      old.openThread === openThread &&
      !focused.isConnected &&
      document.activeElement === document.body
    ) {
      scene
        .querySelector<HTMLButtonElement>(
          back
            ? "button.global-back"
            : results
              ? "button.search-drawer-return"
              : `button[data-result-action="${action}"]`,
        )
        ?.focus({ preventScroll: true });
    } else if (
      singleThread &&
      !old.singleThread &&
      !parked &&
      openThread &&
      focused &&
      focused.getClientRects().length === 0 &&
      (document.activeElement === document.body ||
        document.activeElement === focused)
    )
      threadHeading.current?.focus({ preventScroll: true });
    const observer = new ResizeObserver(() => {
      const el = lastFocus.current;
      if (!el?.isConnected || el.getClientRects().length > 0) return;
      // The bar can disappear one render before Back moves to the heading.
      // Let the handoff above keep focus instead of focusing the editor.
      if (
        targetPlatform === "ios" &&
        el.matches(".channels-bar .global-back, .search-drawer-return")
      )
        return;
      const active = document.activeElement;
      if (active === document.body || scene.contains(active))
        focusVisiblePane();
    });
    observer.observe(scene);
    return () => observer.disconnect();
  }, [
    conversationFocus,
    page,
    channelId,
    openThread,
    draftRef,
    focusConversation,
    drawerOpen,
    focusChannelChange,
    focusChannelHeading,
    replyRef,
    searchOpen,
    showingPanel,
    retainOpener,
    inboxSplit,
    singleThread,
    compact,
    collapsedBar,
    returnInThread,
    parked,
  ]);

  // Keep the focused button mounted when it moves between Back and Close.
  const leadingThreadBack = compact && readingInThread;
  const threadClose = leadingThreadBack
    ? globalBack
    : thread && (
        <button
          key="thread-close"
          className="channels-icon-action pane-header-action thread-close"
          type="button"
          aria-label={threadCloseLabel}
          onClick={threadBack ? () => threadBack.run() : thread.close}
        >
          <span className="thread-back-icon">
            {singleThread ? (
              <PaneActionIcon name="back" />
            ) : (
              <Chevron direction="back" />
            )}
          </span>
          <PaneActionIcon name="close" className="thread-close-icon" />
        </button>
      );
  const spelling = useDeviceSpelling();
  const pad = isIPad();
  const phone = isMobile && !pad;
  // The iPad header has a dedicated list button even in a draft.
  const listBack = pad || shortColumn ? undefined : conversationBack;
  // Keep the opener mounted under the drawer so dismissal restores focus.
  const replaceList =
    globalBack && ((phone && !drawerOpen && !collapsedBar) || listBack);
  function listButton(primary: boolean) {
    return (
      <button
        type="button"
        ref={primary && !listBack ? bearRef : undefined}
        className="channels-mobile-back channels-icon-action"
        aria-label={listBack?.label ?? labels.navigation}
        onClick={(event) =>
          listBack ? listBack.run() : onNavigation(event.currentTarget)
        }
      >
        {listBack ? <Chevron direction="back" /> : <ChannelListIcon />}
      </button>
    );
  }
  return (
    <div
      ref={root}
      className="channels-frame"
      spellCheck={isMobile ? undefined : (spelling ?? undefined)}
      data-android={isAndroid || undefined}
      data-ipad={pad || undefined}
      data-short-reading={collapsedBar ? visiblePage : undefined}
      data-mobile={isMobile || undefined}
      style={widthStyles || undefined}
      data-macos-overlay={overlay || undefined}
      data-window-chrome={overlay ? chrome : undefined}
      onFocusCapture={(event) => {
        lastFocus.current = event.target;
      }}
    >
      {panes.storageFailure !== undefined && (
        <PaneWidthNotice key={panes.storageFailure} language={language} />
      )}
      <header
        {...workspaceLock}
        hidden={collapsedBar}
        className="channels-bar"
        data-surface="topbar"
        data-tauri-drag-region={overlay || undefined}
      >
        {overlay && (
          <img
            className="channels-fullscreen-brand"
            data-visible={chrome === "fullscreen" || undefined}
            src={compactLockup}
            alt=""
            width="74"
            height="22"
          />
        )}
        <div
          className="channels-bar-brand"
          data-tauri-drag-region={overlay || undefined}
        >
          {targetPlatform === "linux" && (
            <img
              className="channels-linux-lockup"
              src={compactLockup}
              alt=""
              width="74"
              height="22"
            />
          )}
          {phone && (
            <button
              ref={collapsedBar ? undefined : bearRef}
              type="button"
              className="channels-bear-menu"
              aria-label={
                language === "ru" ? "Открыть каналы" : "Open channels"
              }
              aria-controls={navigationId}
              aria-expanded={visiblePage === "navigation"}
              onClick={(event) => {
                if (drawerOpen || visiblePage !== "navigation")
                  onNavigation(event.currentTarget);
              }}
            />
          )}
          {(isMobile || targetPlatform === "linux") && (
            <img
              className="channels-brand-mark"
              src={smallMark}
              alt={isMobile ? "Ummka" : ""}
              width="24"
              height="24"
            />
          )}
          {!compact && !collapsedBar && globalBack}
        </div>
        {searchTrigger}
        {!collapsedBar && searchReturn}
        <div className="channels-bar-tools">
          {toolbar}
          <button
            ref={accountRef}
            aria-haspopup={accountRef ? "dialog" : undefined}
            className="channels-account"
            data-custom-status={customStatus ? "" : undefined}
            data-window-focus-target
            data-profile={accountReady ? "ready" : "pending"}
            type="button"
            onClick={onAccount}
            aria-label={labels.account}
            aria-description={
              hasStatusDescription ? undefined : accountDescription
            }
            aria-describedby={
              hasStatusDescription ? statusDescription : undefined
            }
            data-tooltip={[
              profileDescription,
              statusLabel,
              customStatus?.text,
              customStatus?.until,
            ]
              .filter(Boolean)
              .join(" · ")}
          >
            <CustomStatusMark status={customStatus} inControl />
            <AvatarPortrait
              className="channels-account-glyph"
              presence={status}
              aria-hidden="true"
            >
              <ProfileAvatar profile={accountProfile}>
                {Array.from(accountReady)[0]?.toLocaleUpperCase()}
              </ProfileAvatar>
            </AvatarPortrait>
            {hasStatusDescription && (
              <span id={statusDescription} hidden>
                {[accountDescription, statusLabel, customStatus?.description]
                  .filter(Boolean)
                  .join(". ")}
              </span>
            )}
          </button>
        </div>
      </header>
      <UpdateNotice
        searchLayout={
          searchDrawer && !interactionLock.inert
            ? screenSearch
              ? "screen"
              : "anchored"
            : undefined
        }
        saveDrafts={saveDrafts}
        anchor={
          compact || isAndroid
            ? {
                navigation: ".channels-sidebar > .channels-pane-body",
                conversation:
                  ".channels-conversation > .channels-conversation-body",
                thread: ".channels-thread:not([hidden]) > .channels-pane-body",
                details:
                  ".channels-panes > aside:not([hidden]) [data-update-content]",
              }[visiblePage]
            : undefined
        }
      />
      <div
        {...workspaceLock}
        className="channels-panes"
        data-page={visiblePage}
        data-mobile-route={
          isMobile
            ? JSON.stringify(
                searchDrawer
                  ? ["search", searchDrawer.queryKey]
                  : [routePending ? "pending" : visiblePage, routeId],
              )
            : undefined
        }
        data-drawer-open={drawerOpen || undefined}
        data-thread-single={
          singleThread ? (inboxSplit ? "inbox" : "channel") : undefined
        }
      >
        <nav
          ref={sidebar}
          id={navigationId}
          className="channels-sidebar"
          data-surface="navigation"
          aria-label={labels.navigation}
        >
          <button
            ref={team}
            className="channels-team"
            type="button"
            onKeyDown={(event) => guardButtonActivation(event)}
            onClick={(event) => onTeam(event.currentTarget)}
            aria-label={`${labels.chooseTeam}, ${teamName}`}
            aria-haspopup="dialog"
            data-tooltip={teamName}
          >
            <TeamSidebarIcon name={teamName} source={teamIcon} />
            <span className="channels-team__name">{teamName}</span>
            <Chevron direction="down" />
          </button>
          {dismissNavigation && (
            <button
              ref={dismissList}
              type="button"
              className="channels-icon-action close-conversation-dismiss-list"
              aria-label={dismissNavigation.label}
              onClick={dismissNavigation.run}
            >
              <svg
                viewBox="0 0 16 16"
                width="16"
                height="16"
                fill="none"
                stroke="currentColor"
                aria-hidden="true"
              >
                <path d="m3 3 10 10M13 3 3 13" />
              </svg>
            </button>
          )}
          {navigationHeader}
          <div className="channels-pane-body">
            <AvatarPresenceScope
              value={
                workspaceVisible && (!compact || visiblePage === "navigation")
                  ? uncoveredReadingAreas
                  : false
              }
            >
              {navigation}
            </AvatarPresenceScope>
          </div>
        </nav>
        {geometry && (
          <PaneResizer
            pane="navigation"
            range={geometry.navigation}
            language={language}
            preview={panes.setPreview}
            save={panes.save}
          />
        )}
        <PublishedMentionProfiles value={conversationVisible ? mentions : null}>
          <PaneVisible value={showConversation}>
            <main
              className="channels-conversation"
              data-surface="message"
              aria-labelledby={headingId}
              onFocusCapture={(event) => {
                if (event.currentTarget.contains(event.target))
                  lastConversationControl.current = event.target;
              }}
              onClickCapture={(event) => {
                if (event.target instanceof Element) {
                  const control = event.target.closest<HTMLElement>(
                    "button, a[href], [tabindex]",
                  );
                  // A dialog portaled from the feed bubbles here in React.
                  if (control && event.currentTarget.contains(control))
                    lastConversationControl.current = control;
                }
              }}
            >
              <header
                className="channels-pane-head"
                data-reading={showChannelProgress || undefined}
                data-directory={directoryOpen ? "" : undefined}
                data-inbox={inboxPlaceholder ? "" : undefined}
              >
                {(compact
                  ? visiblePage === "conversation"
                  : collapsedBar && conversationVisible) && globalBack}
                {!replaceList &&
                  listButton(
                    shortColumn ? visiblePage === "conversation" : pad,
                  )}
                {channelHeading ? (
                  channelHeading(headingId, heading)
                ) : (
                  <h1 id={headingId} ref={heading} tabIndex={-1}>
                    {channel?.title ?? emptyTitle}
                  </h1>
                )}
                {refreshStatus.indicator ??
                  (showChannelProgress && (
                    <ListRefresh
                      key={channel.id}
                      active={refreshingChannel}
                      language={language}
                      history
                    />
                  ))}
                {collapsedBar && visiblePage === "conversation" && searchReturn}
                {informationButton && (
                  <div className="pane-header-actions">{informationButton}</div>
                )}
              </header>
              <span className="list-announcement" role="status">
                {refreshStatus.announcement}
              </span>
              {refreshStatus.bar}
              {conversationNotice}
              {!returnInThread && resultReturn}
              <div className="channels-conversation-body">
                <AvatarPresenceScope
                  value={showConversation ? searchCoveredAreas : false}
                >
                  {children}
                </AvatarPresenceScope>
              </div>
              {composer}
            </main>
          </PaneVisible>
        </PublishedMentionProfiles>
        {adjustable &&
          !panes.expanded &&
          geometry.right.min !== geometry.right.max && (
            <PaneResizer
              key={panes.panelKey}
              pane={panes.panelKey}
              range={geometry.right}
              language={language}
              preview={panes.setPreview}
              save={panes.save}
            />
          )}
        <PaneExpansion.Provider
          value={
            canTogglePane
              ? {
                  language,
                  expanded: panes.expanded,
                  toggle: panes.toggleExpanded,
                }
              : null
          }
        >
          <PublishedMentionProfiles value={panelVisible ? mentions : null}>
            <AvatarPresenceScope value={showPanel ? searchCoveredAreas : false}>
              <PaneVisible value={showPanel}>{sidePanel}</PaneVisible>
            </AvatarPresenceScope>
          </PublishedMentionProfiles>
          {inboxPlaceholder && !showingPanel && !thread && (
            <aside
              className="channels-thread inbox-placeholder"
              aria-labelledby={threadId}
            >
              <header className="channels-pane-head">
                <ThreadMark />
                <h2 id={threadId}>{inboxPlaceholder.title}</h2>
              </header>
              <PanelState variant="empty" message={inboxPlaceholder.message} />
            </aside>
          )}
          {(!showingPanel || parked) && thread && (
            <aside
              className="channels-thread"
              hidden={parked}
              aria-labelledby={threadId}
            >
              <header className="channels-pane-head channels-thread-head">
                {(singleThread || leadingThreadBack) && threadClose}
                {shortColumn && listButton(visiblePage === "thread")}
                <div className="thread-heading">
                  <div className="thread-heading-title">
                    {!singleThread && <ThreadMark />}
                    <h2
                      id={threadId}
                      ref={threadHeading}
                      tabIndex={-1}
                      aria-describedby={threadContextId}
                    >
                      {thread.title}
                    </h2>
                  </div>
                  {threadContextId && (
                    <p
                      id={threadContextId}
                      className="thread-heading-context"
                      data-status={thread.status ? true : undefined}
                    >
                      {thread.status ? (
                        <bdi>{thread.status}</bdi>
                      ) : thread.openChannel ? (
                        <button
                          className="message-metadata-link"
                          type="button"
                          data-tooltip={thread.subtitle}
                          data-tooltip-overflow=""
                          onClick={(event) =>
                            thread.openChannel?.(event.currentTarget)
                          }
                        >
                          <bdi>{thread.subtitle}</bdi>
                        </button>
                      ) : (
                        <bdi>{thread.subtitle}</bdi>
                      )}
                    </p>
                  )}
                </div>
                {showThread &&
                  (threadStatus.indicator ?? (
                    <ThreadRefreshIndicator
                      key={thread.id}
                      language={language}
                      phase={threadPhase}
                      allowed={thread.refreshAllowed}
                    />
                  ))}
                {collapsedBar && visiblePage === "thread" && searchReturn}
                {thread.controlsRef && (
                  <div
                    className="thread-follow-slot"
                    ref={thread.controlsRef}
                  />
                )}
                <PaneSizeToggle />
                {!singleThread && !leadingThreadBack && threadClose}
              </header>
              <span className="list-announcement" role="status">
                {threadStatus.announcement}
              </span>
              {threadStatus.bar}
              {returnInThread && resultReturn}
              <div className="channels-pane-body">
                <PublishedMentionProfiles
                  value={threadVisible ? mentions : null}
                >
                  <AvatarPresenceScope
                    value={showThread ? searchCoveredAreas : false}
                  >
                    <PaneVisible value={showThread}>
                      <ThreadProgress value={setThreadPhase}>
                        <ThreadOpening
                          key={thread.id}
                          waiting={threadPhase === "opening"}
                        >
                          {thread.content}
                        </ThreadOpening>
                      </ThreadProgress>
                    </PaneVisible>
                  </AvatarPresenceScope>
                </PublishedMentionProfiles>
              </div>
            </aside>
          )}
        </PaneExpansion.Provider>
      </div>
      {searchDrawer && (
        <SearchDrawerLayer
          screen={screenSearch}
          interactionLock={interactionLock}
          onCovered={setSearchCoveredAreas}
          surface={
            showingPanel && standalonePanel
              ? "details"
              : !showingPanel &&
                  !parked &&
                  (thread || (singleThread && !conversationVisible))
                ? "thread"
                : "conversation"
          }
          collapse={searchDrawer.collapse}
        >
          <PublishedMentionProfiles value={mentions}>
            <AvatarPresenceScope
              value={readingObscured ? false : uncoveredReadingAreas}
            >
              {searchDrawer.content}
            </AvatarPresenceScope>
          </PublishedMentionProfiles>
        </SearchDrawerLayer>
      )}
      {accountMenu?.(presence?.ready ? status : undefined)}
    </div>
  );
}
