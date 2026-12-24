type Action = () => void;
type Button = { label: string; run: Action };

interface WorkspaceBack {
  settings?: Action | null;
  menu?: Action | null;
  search?: { back: Action | null } | null;
  drawer?: Action | null;
  edit?: Action | null;
  drafts?: Action | null;
  directory?: Action | null;
  info?: Action | null;
  files?: Button;
  pinsFromInfo?: Action | null;
  inboxThread?: Action | null;
  inboxList?: Action | null;
  section?: Action | null;
  visit?: Action | null;
  reading?: Action | null;
  pending?: Button | null;
  draft?: Action | null;
  manualThread?: boolean;
  saved?: Button | null;
  results?: Button | null;
  collection?: Button | null;
  collectionList?: Action | null;
  thread?: Action | null;
}

function target(view: WorkspaceBack, followHistory: boolean) {
  if (view.settings) return view.settings;
  if (view.menu) return view.menu;
  // A visible search owns this step even if it has no action.
  if (view.search) return view.search.back;
  const panel =
    view.drawer ??
    view.edit ??
    (followHistory ? view.section : null) ??
    view.drafts ??
    view.directory ??
    view.info ??
    view.files;
  if (panel) return panel;
  if (view.pinsFromInfo && !view.collection) return view.pinsFromInfo;
  // The target of a link can itself be a thread. Only a new manual thread covers it.
  if (followHistory && !view.manualThread && view.reading && !view.pinsFromInfo)
    return view.reading;
  if (view.inboxThread) return view.inboxThread;
  if (view.inboxList) return view.inboxList;
  // Escape can close a thread but never follows reading history.
  if (view.reading) return view.thread ?? null;
  if (view.pending) return view.pending;
  if (view.draft) return view.draft;
  if (view.manualThread) return view.thread ?? null;
  return (
    view.saved ??
    view.results ??
    view.collection ??
    view.collectionList ??
    view.thread ??
    (followHistory ? view.visit : null) ??
    null
  );
}

function action(value: ReturnType<typeof target>) {
  return typeof value === "function" ? value : (value?.run ?? null);
}

export function workspaceBack(view: WorkspaceBack) {
  const local = target(view, false);
  return {
    escape: action(local),
    button: local && typeof local !== "function" ? local : undefined,
    global: action(target(view, true)),
  };
}
