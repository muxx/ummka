import type { SavedCollectionOrigin } from "../entry/use-message-navigation.tsx";
import type { IntegrationCard } from "../mattermost/integration-cards.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { PostObservationSuperseded } from "../mattermost/message-anchors.ts";
import { inspectPostTarget } from "./inspect-post-target.ts";
import {
  publishedLinkHref,
  publishedLinkTarget,
} from "./published-link-target.ts";
import type {
  PublishedBlock,
  PublishedInline,
} from "./published-post-document.ts";
import type { integrationCardFields } from "./published-post-summary.ts";
import { isReadingLinkExpanded } from "./reading-disclosure.ts";
import { createReadingHistory } from "./reading-history.ts";
import type { savedLinkReturn } from "./saved-link-return.ts";
import type { ThreadInboxPlace } from "./thread-inbox.ts";
import { timelineZoom } from "./timeline-scroll-range.ts";
import { measureTimeline, type TimelinePlace } from "./timeline-viewport.ts";
import type {
  CollectionSource,
  RowOrigin,
} from "./use-workspace-collections.ts";
import { workspaceFailure } from "./workspace-data.ts";
import type { WorkspaceVisit } from "./workspace-visit.ts";

export type PublishedReadingOrigin = {
  teamId: string;
  channelId: string;
  rootId: string | null;
  postId: string;
  link: {
    href: string;
    occurrence: number;
    offsetInPost?: number;
    expanded?: true;
    card?: CardLinkOrigin;
  };
  reading: TimelinePlace;
  label?: string;
  inbox?: {
    channelId: string | null;
    reading: TimelinePlace | null;
    list: ThreadInboxPlace;
  };
  collection?:
    | { kind: "saved-team"; source: SavedCollectionOrigin; postId: string }
    | { kind: "workspace"; row: RowOrigin; source: CollectionSource };
};

// A live view also owns a model and a DOM opener. Neither belongs in link history.
function readingSource(view: CollectionSource): CollectionSource {
  const { kind } = view;
  switch (kind) {
    case "all":
      return { kind };
    case "pins":
      return { kind, channelId: view.channelId };
    case "reactions":
      return { kind, standalone: view.standalone, teamId: view.teamId };
    case "mentions":
      return {
        kind,
        standalone: view.standalone,
        archivedChannels: view.archivedChannels,
      };
  }
}

export function readingCollection(
  saved: SavedCollectionOrigin | undefined,
  postId: string | undefined,
  view: CollectionSource | null,
  origin: RowOrigin | null,
): PublishedReadingOrigin["collection"] {
  if (saved && postId) return { kind: "saved-team", postId, source: saved };
  if (!view || !origin) return;
  return {
    kind: "workspace",
    row: { ...origin, id: postId ?? origin.id },
    source: readingSource(view),
  };
}

type ReadingScope = Pick<
  PublishedReadingOrigin,
  "teamId" | "collection" | "inbox"
> & {
  channelId?: string;
  threadRootId: string | null;
  threadChannelId?: string;
  label?: string;
  threadLabel?: string;
};

type CardLinkOrigin = {
  signature: string;
  part: string;
  label: string;
  count: number;
  ambiguous: boolean;
  ordered?: { version: string; position: number; signatures: string[] };
};

type RenderedCard = {
  card: IntegrationCard;
  heading: PublishedInline[];
  introduction: PublishedBlock[];
  body: PublishedBlock[];
  fields: ReturnType<typeof integrationCardFields>;
  color?: string;
  serverUrl?: string;
};
const renderedCards = new WeakMap<HTMLElement, RenderedCard>();
const cardOriginSelector = "[data-published-card-origin]";

export function registerPublishedCard(node: HTMLElement, data: RenderedCard) {
  renderedCards.set(node, data);
}

function cardSignature({
  card,
  heading,
  introduction,
  body,
  fields,
  color,
  serverUrl,
}: RenderedCard) {
  const href = (value?: string) =>
    publishedLinkHref(publishedLinkTarget(value ?? ""), serverUrl);
  function visibleChildren(
    nodes: readonly PublishedInline[],
  ): PublishedInline[] {
    const visible: PublishedInline[] = [];
    function append(node: PublishedInline) {
      if (
        node.kind === "linkLabel" &&
        !publishedLinkHref(node.target, serverUrl)
      ) {
        node.children.forEach(append);
        return;
      }
      const last = visible.at(-1);
      if (node.kind === "text" && last?.kind === "text")
        visible[visible.length - 1] = {
          kind: "text",
          text: last.text + node.text,
        };
      else visible.push(node);
    }
    nodes.forEach(append);
    return visible;
  }
  return JSON.stringify(
    [
      visibleChildren(heading),
      card.authorName?.trim() || null,
      card.authorName?.trim() ? href(card.authorLink) : null,
      color?.toLowerCase(),
      introduction,
      body,
      fields.map((field) => [
        field.title.replace(/[ \t\n\r]+/gu, " ").replace(/^ | $/gu, ""),
        field.blocks,
        field.paired,
      ]),
      card.footer?.trim() || null,
      card.image?.url,
      card.thumbnail?.url,
      card.authorIcon?.url,
      card.footerIcon?.url,
    ],
    (key, value: unknown) => {
      if (key === "header")
        return (value as PublishedInline[][]).map(visibleChildren);
      if (key === "rows")
        return (value as PublishedInline[][][]).map((row) =>
          row.map(visibleChildren),
        );
      if (key === "children")
        return visibleChildren(value as PublishedInline[]);
      if (key === "target")
        return publishedLinkHref(
          value as ReturnType<typeof publishedLinkTarget>,
          serverUrl,
        );
      return value;
    },
  );
}

function cardNodes(row: HTMLElement) {
  return Array.from(row.querySelectorAll<HTMLElement>(cardOriginSelector));
}

function cardSignatures(nodes: readonly HTMLElement[]) {
  return nodes.map((node) => {
    const card = renderedCards.get(node);
    return card ? cardSignature(card) : "";
  });
}

function unchangedCard(
  row: HTMLElement,
  origin: NonNullable<CardLinkOrigin["ordered"]>,
) {
  if (row.dataset.postVersion !== origin.version) return;
  const nodes = cardNodes(row);
  const signatures = cardSignatures(nodes);
  if (
    signatures.length === origin.signatures.length &&
    signatures.every(
      (signature, index) => signature && signature === origin.signatures[index],
    )
  )
    return nodes[origin.position];
}

function cardMatches(row: HTMLElement, signature: string) {
  return cardNodes(row).filter((node) => {
    const card = renderedCards.get(node);
    return card && cardSignature(card) === signature;
  });
}

function cardLinkMatches(
  card: HTMLElement,
  address: Pick<CardLinkOrigin, "part" | "label">,
  href: string,
) {
  const section = card.querySelector(
    `[data-published-card-part="${CSS.escape(address.part)}"]`,
  );
  return section
    ? Array.from(
        section.querySelectorAll<HTMLAnchorElement>("a[data-published-link]"),
      ).filter(
        (link) =>
          link.href === href &&
          link.dataset.publishedLinkLabel?.trim() === address.label,
      )
    : [];
}

function postLinkMatches(row: HTMLElement, href: string) {
  return Array.from(
    row.querySelectorAll<HTMLAnchorElement>("a[data-published-link]"),
  ).filter((link) => link.href === href && !link.closest(cardOriginSelector));
}

export type PublishedLinkLanding = "edited" | "unmatchedLink" | "unavailable";

export function publishedOriginLink(
  row: HTMLElement,
  address: PublishedReadingOrigin["link"],
): { link: HTMLAnchorElement } | { notice: PublishedLinkLanding } {
  const { card, href, occurrence } = address;
  if (!card) {
    const link = postLinkMatches(row, href)[occurrence];
    return link ? { link } : { notice: "edited" };
  }
  function unconfirmed(): { notice: PublishedLinkLanding } {
    const sameLink = Array.from(
      row.querySelectorAll<HTMLAnchorElement>("a[data-published-link]"),
    ).some(
      (link) =>
        link.href === href &&
        link.dataset.publishedLinkLabel?.trim() === card?.label,
    );
    return { notice: sameLink ? "unmatchedLink" : "edited" };
  }
  const matches = cardMatches(row, card.signature);
  const matchedCard = card.ambiguous
    ? card.ordered && unchangedCard(row, card.ordered)
    : matches.length === 1
      ? matches[0]
      : undefined;
  if (!matchedCard) return unconfirmed();
  const links = cardLinkMatches(matchedCard, card, href);
  if (links.length !== card.count) return unconfirmed();
  return { link: links[occurrence] };
}

export function capturePublishedReadingOrigin(
  anchor: HTMLAnchorElement,
  scope: ReadingScope,
): PublishedReadingOrigin | null {
  const row = anchor.closest<HTMLElement>("[data-post-id]");
  const pane = row?.closest<HTMLElement>(".timeline-scroll");
  if (!row?.dataset.postId || !pane || anchor.closest("[hidden], [inert]"))
    return null;
  const inThread = pane.matches(".thread-feed");
  const rootId = inThread ? scope.threadRootId : null;
  const channelId = inThread ? scope.threadChannelId : scope.channelId;
  if (!channelId || (inThread && rootId === null)) return null;
  const link = anchor.getBoundingClientRect();
  const bounds = pane.getBoundingClientRect();
  if (
    link.bottom <= bounds.top ||
    link.top >= bounds.bottom ||
    link.right <= bounds.left ||
    link.left >= bounds.right
  )
    return null;
  const reading = measureTimeline(pane, false, row);
  if (reading.anchors.length !== 1 || !reading.anchors[0].published)
    return null;
  const href = anchor.href;
  const cardNode = anchor.closest<HTMLElement>(cardOriginSelector);
  const data = cardNode && renderedCards.get(cardNode);
  const part = anchor.closest<HTMLElement>("[data-published-card-part]")
    ?.dataset.publishedCardPart;
  let card: CardLinkOrigin | undefined;
  let occurrence: number;
  if (cardNode && data && part) {
    // The server provides no stable card ID. Retain the visible contents so a
    // later card with the same heading and link cannot take over the return.
    const signature = cardSignature(data);
    const label = anchor.dataset.publishedLinkLabel?.trim();
    if (label === undefined) return null;
    const links = cardLinkMatches(cardNode, { part, label }, href);
    const ambiguous = cardMatches(row, signature).length !== 1;
    const version = row.dataset.postVersion;
    const nodes = ambiguous && version ? cardNodes(row) : undefined;
    card = {
      signature,
      part,
      label,
      count: links.length,
      ambiguous,
      ...(nodes &&
        version && {
          ordered: {
            version,
            position: nodes.indexOf(cardNode),
            signatures: cardSignatures(nodes),
          },
        }),
    };
    occurrence = links.indexOf(anchor);
  } else {
    occurrence = postLinkMatches(row, href).indexOf(anchor);
  }
  if (occurrence < 0) return null;
  const label = inThread ? scope.threadLabel : scope.label;
  const description =
    label &&
    [
      label,
      [
        row.querySelector("header strong")?.textContent,
        row.querySelector("time")?.textContent,
      ]
        .filter(Boolean)
        .join(", "),
    ]
      .filter(Boolean)
      .join(" · ");
  return {
    teamId: scope.teamId,
    channelId,
    rootId,
    postId: row.dataset.postId,
    link: {
      href,
      occurrence,
      offsetInPost:
        (link.top - row.getBoundingClientRect().top) / timelineZoom(pane),
      ...(card && { card }),
      ...(isReadingLinkExpanded(anchor) && { expanded: true }),
    },
    reading,
    ...(description && { label: description }),
    collection: scope.collection,
    ...(inThread && scope.inbox && { inbox: scope.inbox }),
  };
}

type Account = Parameters<typeof inspectPostTarget>[0];
export type InboxLink = {
  teamName: string;
  rootId: string;
  channelId: string;
  open: (
    request: import("../entry/use-system-permalink.tsx").SystemPostRequest,
    post?: LocalPost,
  ) => Promise<boolean>;
};

export type PublishedReadingProposal = {
  inbox?: InboxLink;
  serverUrl: string;
  userId: string;
  sourceTeam: string;
  signal: AbortSignal;
  shown: () => void;
};

export function createPublishedReadingHistory(account: Account) {
  const history = createReadingHistory<
    PublishedReadingOrigin | WorkspaceVisit
  >();
  let source: (() => WorkspaceVisit | undefined) | undefined;
  function sectionOpener(section: WorkspaceVisit["coveredBy"]) {
    // Dismiss the replaced panel together with its own opener.
    const top = history.getSnapshot();
    return (origin: PublishedReadingOrigin | WorkspaceVisit) => {
      if (!("coveredBy" in origin) || origin.coveredBy !== section)
        return false;
      if (section === "activity") return origin === top;
      if (typeof origin.surface === "object") section = "info";
      else if (section === "saved" && origin.surface) section = origin.surface;
      return true;
    };
  }
  function getSnapshot() {
    const place = history.getSnapshot();
    return place && "link" in place ? place : undefined;
  }
  return {
    subscribe: history.subscribe,
    getSnapshot,
    currentPlace: history.getSnapshot,
    registerSource(read: () => WorkspaceVisit | undefined) {
      source = read;
      return () => {
        if (source === read) source = undefined;
      };
    },
    leave(
      coveredBy?: WorkspaceVisit["coveredBy"],
      address?: { teamId: string; channelId: string; postId?: string },
      visit = source?.(),
    ) {
      if (
        !visit ||
        (address &&
          !visit.surface &&
          visit.teamId === address.teamId &&
          visit.channelId === address.channelId &&
          (address.postId
            ? visit.focusId === address.postId
            : !visit.rootId && !visit.focusId)) ||
        (coveredBy && visit.surface === coveredBy)
      )
        return;
      return history.capture({ ...visit, coveredBy });
    },
    changeBehindCollection(visit: WorkspaceVisit) {
      // The visible list owns one local close above the newly chosen channel.
      // Replace its old opener only once the channel write has succeeded.
      return history.capture(
        { ...visit, surface: undefined, saved: undefined },
        sectionOpener("saved"),
      );
    },
    beginVisit(caller: AbortSignal) {
      const step = history.beginReturn(caller);
      if (step && !("link" in step.origin))
        return { ...step, origin: step.origin };
    },
    capture(
      origin: PublishedReadingOrigin,
      owner: Pick<PublishedReadingProposal, "serverUrl" | "userId">,
    ): PublishedReadingProposal {
      return {
        ...owner,
        sourceTeam: origin.teamId,
        ...history.capture(origin),
      };
    },
    prepareRetry: (origin: PublishedReadingOrigin) =>
      history.capture(origin).shown,
    interrupt: history.interrupt,
    leaveInboxThread() {
      history.interrupt();
      history.discardWhile(
        (origin) => "link" in origin && Boolean(origin.inbox),
      );
    },
    closeSection(section: WorkspaceVisit["coveredBy"]) {
      history.discardWhile(sectionOpener(section));
    },
    hasPrevious: () => Boolean(getSnapshot()),
    close: history.close,
    async prepareReturn(
      caller: AbortSignal,
      mounted?: {
        root: LocalPost;
        post?: LocalPost;
        restoreSaved?: (
          id: string,
          signal: AbortSignal,
        ) => Promise<boolean | "missing" | "unavailable" | "offline">;
      },
      readerSignal?: AbortSignal,
      readChannel?: (
        origin: PublishedReadingOrigin,
        signal: AbortSignal,
        commit: () => boolean,
      ) => Promise<
        Awaited<ReturnType<typeof savedLinkReturn>> | { kind: "offline" }
      >,
    ) {
      const step = history.beginReturn(caller);
      if (!step || !("link" in step.origin)) return { kind: "empty" } as const;
      // A confirmed refusal stops the reader itself. Only a newer
      // navigation or a cancelled caller can invalidate that history step.
      const { origin, commit } = step;
      const signal = readerSignal
        ? AbortSignal.any([step.signal, readerSignal])
        : step.signal;
      const current = () => !signal.aborted && step.current();
      const unavailable = () =>
        commit()
          ? ({ kind: "unavailable" } as const)
          : ({ kind: "cancelled" } as const);
      try {
        if (readChannel) {
          const cached = await readChannel(origin, signal, commit);
          if (!current()) return { kind: "cancelled" } as const;
          if (cached.kind === "unavailable") return unavailable();
          if (cached.kind === "ready")
            return {
              kind: "ready",
              origin,
              post: cached.post,
              threadRoot: cached.seed?.root,
              cached,
              signal,
              commit,
            } as const;
          if (cached.kind === "offline") return cached;
          if (cached.kind === "failed")
            return { kind: "failed", reason: "storage" } as const;
        }
        if (mounted?.restoreSaved && !mounted.post) {
          const restored = await mounted.restoreSaved(
            origin.postId,
            step.signal,
          );
          if (restored === "unavailable") return unavailable();
          if (!current()) return { kind: "cancelled" } as const;
          if (restored === "offline") return { kind: "offline" } as const;
          if (restored === false)
            return { kind: "failed", reason: "storage" } as const;
          if (restored === true)
            return { kind: "restored", origin, signal, commit } as const;
        }
        const target = mounted?.post
          ? ({
              kind: "ready",
              post: mounted.post,
              channelId: mounted.post.channelId,
              teamId: origin.teamId,
            } as const)
          : await inspectPostTarget(
              account,
              { kind: "post", id: origin.postId },
              origin.teamId,
              signal,
            );
        if (!current()) return { kind: "cancelled" } as const;
        if (
          target.kind !== "ready" ||
          target.post.id !== origin.postId ||
          target.teamId !== origin.teamId ||
          target.channelId !== origin.channelId ||
          (origin.rootId !== null &&
            (target.post.rootId ?? target.post.id) !== origin.rootId)
        )
          return unavailable();
        let threadRoot = mounted?.root;
        if (origin.rootId === origin.postId) threadRoot = target.post;
        else if (origin.rootId && !threadRoot) {
          const root = await account.readPostAnchor(origin.rootId, signal);
          if (!current()) return { kind: "cancelled" } as const;
          if (
            !root.post ||
            root.post.id !== origin.rootId ||
            root.post.channelId !== origin.channelId ||
            root.post.rootId
          )
            return unavailable();
          threadRoot = root.post;
        }
        return {
          kind: "ready",
          origin,
          post: target.post,
          threadRoot,
          signal,
          commit,
        } as const;
      } catch (error) {
        if (!current()) return { kind: "cancelled" } as const;
        if (error instanceof PostObservationSuperseded)
          return { kind: "superseded" } as const;
        const reason = workspaceFailure(error, "network");
        if (reason === "session") return { kind: "cancelled" } as const;
        return reason === "forbidden"
          ? unavailable()
          : ({ kind: "failed", reason } as const);
      }
    },
  };
}
