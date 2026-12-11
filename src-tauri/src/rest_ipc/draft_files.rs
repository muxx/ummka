//! Native sources scoped to one open workspace and its account connection.
use super::{Session, exchange::ExchangeError, session};
use crate::{
    device_document::{DocumentInfo, DocumentUnavailable, SelectedDocument},
    history::{DraftMembership, adopted_file_ids, draft_membership},
    rest::{TransportError, is_mattermost_id},
    sessions::AccountSessions,
};
use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{Resource, ResourceId, Runtime, Webview};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

pub(crate) mod bridge;
pub(crate) mod collection;
pub(crate) mod schedule_attempt;
mod stage;
mod transfer;
pub(crate) mod working;
pub use stage::stage_post;
use transfer::EntryState;
pub(crate) use transfer::start_upload;
pub use transfer::{
    ChannelUploadDenial, UploadFailure, UploadPolicy, UploadState, channel_upload_denial,
    confirm_channel_upload,
};

const MAX_FILES: usize = 10;

#[derive(Clone, Eq, Hash, PartialEq)]
pub struct DraftAddress {
    channel_id: String,
    root_id: Option<String>,
    edit: Option<EditAddress>,
}

impl DraftAddress {
    pub fn new(channel_id: String, root_id: Option<String>) -> Result<Self, DraftFilesError> {
        if !is_mattermost_id(&channel_id)
            || root_id.as_deref().is_some_and(|id| !is_mattermost_id(id))
        {
            return Err(DraftFilesError::InvalidDraft);
        }
        Ok(Self {
            channel_id,
            root_id,
            edit: None,
        })
    }

    fn for_edit(channel_id: String, edit: EditAddress) -> Result<Self, DraftFilesError> {
        if !is_mattermost_id(&edit.post_id) {
            return Err(DraftFilesError::InvalidDraft);
        }
        Ok(Self {
            edit: Some(edit),
            ..Self::new(channel_id, None)?
        })
    }
}

#[derive(Clone, Eq, Hash, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EditAddress {
    post_id: String,
    owner: Uuid,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DraftFile {
    pub id: Uuid,
    pub document: DocumentInfo,
    pub upload: UploadState,
}

/// Information for a native draft-list row, without an openable document identity.
#[derive(Debug, Eq, PartialEq)]
pub struct SelectedDraftFiles {
    pub channel_id: String,
    pub root_id: Option<String>,
    pub edited_at: i64,
    pub files: Vec<SelectedFileSummary>,
}

#[derive(Debug, Eq, PartialEq)]
pub struct SelectedFileSummary {
    pub name: String,
    pub size: Option<u64>,
}

#[derive(Debug, Eq, PartialEq)]
pub enum AddResult {
    Added(DraftFile),
    Full,
    Unavailable,
    Empty(DocumentInfo),
    TooLarge(DocumentInfo),
    LimitReached(DocumentInfo),
}

#[derive(Debug, Eq, PartialEq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DraftFilesError {
    AccountUnavailable,
    UnknownWorkspace,
    UnknownEditOwner,
    InvalidDraft,
    UnknownFile,
    SourceUnavailable,
    InvalidUploadPolicy,
    PermissionDenied,
    PolicyUnavailable,
    FilesChanged,
    FilesNotReady,
    HistoryUnavailable,
    Cancelled,
}

impl From<ExchangeError> for DraftFilesError {
    fn from(error: ExchangeError) -> Self {
        match error {
            ExchangeError::Cancelled => Self::Cancelled,
            ExchangeError::UnknownConnection
            | ExchangeError::Transport(TransportError::SessionUnavailable) => {
                Self::AccountUnavailable
            }
            ExchangeError::InvalidHistoryRequest => Self::InvalidDraft,
            _ => Self::HistoryUnavailable,
        }
    }
}

struct Entry {
    id: Uuid,
    lifetime: CancellationToken,
    document: DocumentInfo,
    state: EntryState,
}

impl Drop for Entry {
    fn drop(&mut self) {
        self.lifetime.cancel();
    }
}

impl Entry {
    fn info(&self) -> DraftFile {
        DraftFile {
            id: self.id,
            document: self.document.clone(),
            upload: self.state.snapshot(),
        }
    }
}

#[derive(Default)]
struct DraftSelection {
    entries: Vec<Entry>,
    edited_at: i64,
    membership_revision: Option<String>,
}

impl DraftSelection {
    fn is_current(&self, membership: &DraftMembership) -> bool {
        matches!(membership, DraftMembership::Active(revision) if revision == &self.membership_revision)
    }

    fn cancel(&self) {
        for entry in &self.entries {
            entry.state.cancel();
        }
    }

    fn summary(&self, draft: &DraftAddress) -> SelectedDraftFiles {
        SelectedDraftFiles {
            channel_id: draft.channel_id.clone(),
            root_id: draft.root_id.clone(),
            edited_at: self.edited_at,
            files: self
                .entries
                .iter()
                .map(|entry| SelectedFileSummary {
                    name: entry.document.name.clone(),
                    size: entry.document.size,
                })
                .collect(),
        }
    }
}

fn edit_time() -> i64 {
    let millis = |duration: Duration| {
        i64::try_from(duration.as_millis()).expect("system time fits in i64 milliseconds")
    };
    match SystemTime::now().duration_since(UNIX_EPOCH) {
        Ok(after) => millis(after),
        Err(before) => -millis(before.duration()),
    }
}

type Drafts = HashMap<DraftAddress, DraftSelection>;

#[derive(Default)]
struct WorkspaceState {
    drafts: Drafts,
    edits: HashMap<DraftAddress, EditOwner>,
    channel_denials: HashMap<String, ChannelUploadDenial>,
}

struct EditOwner {
    lifetime: CancellationToken,
    retained: Vec<String>,
}

impl WorkspaceState {
    fn edit(&self, draft: &DraftAddress) -> Result<Option<&EditOwner>, DraftFilesError> {
        draft
            .edit
            .as_ref()
            .map(|_| {
                self.edits
                    .get(draft)
                    .ok_or(DraftFilesError::UnknownEditOwner)
            })
            .transpose()
    }

    fn remaining_slots(&self, draft: &DraftAddress, retained: &[String]) -> usize {
        let selected = self.drafts.get(draft).into_iter().flat_map(|selection| &selection.entries)
            .filter(|entry| !matches!(&entry.state, EntryState::Ready(file) if retained.contains(&file.id))).count();
        MAX_FILES.saturating_sub(retained.len() + selected)
    }

    fn edit_or_empty_slots(&self, draft: &DraftAddress) -> Result<usize, DraftFilesError> {
        Ok(self.remaining_slots(
            draft,
            self.edit(draft)?
                .map_or(&[], |edit| edit.retained.as_slice()),
        ))
    }

    fn files(&self, draft: &DraftAddress) -> Vec<DraftFile> {
        self.drafts
            .get(draft)
            .into_iter()
            .flat_map(|selection| &selection.entries)
            .map(Entry::info)
            .collect()
    }

    fn discard_stale_selection(&mut self, draft: &DraftAddress, membership: &DraftMembership) {
        if self
            .drafts
            .get(draft)
            .is_some_and(|selection| !selection.is_current(membership))
        {
            self.drafts.remove(draft).unwrap().cancel();
        }
    }
}

struct Workspace {
    lifetime: CancellationToken,
    state: Mutex<WorkspaceState>,
}

impl Resource for Workspace {}

impl Workspace {
    fn file_lifetime(
        &self,
        state: &WorkspaceState,
        draft: &DraftAddress,
    ) -> Result<CancellationToken, DraftFilesError> {
        Ok(state
            .edit(draft)?
            .map_or(&self.lifetime, |edit| &edit.lifetime)
            .clone())
    }
}

impl Drop for Workspace {
    fn drop(&mut self) {
        self.lifetime.cancel();
    }
}

fn account<R: Runtime>(
    view: &Webview<R>,
    rid: ResourceId,
) -> Result<Arc<Session>, DraftFilesError> {
    session(view, rid).map_err(|_| DraftFilesError::AccountUnavailable)
}

pub fn open<R: Runtime>(view: &Webview<R>, rid: ResourceId) -> Result<ResourceId, DraftFilesError> {
    let account = account(view, rid)?;
    open_workspace(&account)
}

fn open_workspace(account: &Session) -> Result<ResourceId, DraftFilesError> {
    if !account.http.has_account() {
        return Err(DraftFilesError::AccountUnavailable);
    }
    let mut resources = account
        .open_resources()
        .map_err(|_| DraftFilesError::AccountUnavailable)?;
    let lifetime = account.lifetime.child_token();
    let workspace = Arc::new(Workspace {
        lifetime: lifetime.clone(),
        state: Mutex::default(),
    });
    let weak = Arc::downgrade(&workspace);
    // Retiring a login releases its sources even if the WebView keeps the old connection ID.
    tauri::async_runtime::spawn(async move {
        lifetime.cancelled().await;
        if let Some(workspace) = weak.upgrade() {
            *workspace.state.lock().unwrap() = WorkspaceState::default();
        }
    });
    Ok(resources.add_arc(workspace))
}

pub fn close<R: Runtime>(
    view: &Webview<R>,
    rid: ResourceId,
    workspace: ResourceId,
) -> Result<(), DraftFilesError> {
    let account = account(view, rid)?;
    close_workspace(&account, workspace)
}

fn close_workspace(account: &Session, workspace: ResourceId) -> Result<(), DraftFilesError> {
    let mut resources = account
        .open_resources()
        .map_err(|_| DraftFilesError::AccountUnavailable)?;
    let owner = resources
        .take::<Workspace>(workspace)
        .map_err(|_| DraftFilesError::UnknownWorkspace)?;
    drop(resources);
    // Closing and staging compete only for this workspace's state.
    let mut state = owner.state.lock().unwrap();
    owner.lifetime.cancel();
    *state = WorkspaceState::default();
    Ok(())
}

fn with_workspace<T>(
    account: &Session,
    workspace: ResourceId,
    operation: impl FnOnce(&Arc<Workspace>) -> T,
) -> Result<T, DraftFilesError> {
    let resources = account
        .open_resources()
        .map_err(|_| DraftFilesError::AccountUnavailable)?;
    let owner = resources
        .get::<Workspace>(workspace)
        .map_err(|_| DraftFilesError::UnknownWorkspace)?;
    drop(resources);
    let result = operation(&owner);
    if owner.lifetime.is_cancelled() {
        Err(DraftFilesError::AccountUnavailable)
    } else {
        Ok(result)
    }
}

#[derive(Clone, serde::Deserialize)]
pub(crate) struct PasteReceiver {
    revision: Option<String>,
}

async fn with_current_draft<T: Send + 'static>(
    account: &Arc<Session>,
    sessions: &AccountSessions,
    workspace: ResourceId,
    draft: DraftAddress,
    receiver: Option<PasteReceiver>,
    operation: impl FnOnce(
        &Arc<Workspace>,
        &mut WorkspaceState,
        &DraftAddress,
        DraftMembership,
        usize,
    ) -> Result<T, DraftFilesError>
    + Send
    + 'static,
) -> Result<T, DraftFilesError> {
    if draft.edit.is_some() {
        return with_workspace(account, workspace, |owner| {
            let mut state = owner.state.lock().unwrap();
            let slots = state.edit_or_empty_slots(&draft)?;
            operation(
                owner,
                &mut state,
                &draft,
                DraftMembership::Active(None),
                slots,
            )
        })?;
    }
    let connection = account.clone();
    account
        .with_history(sessions, move |history| {
            match with_workspace(&connection, workspace, |owner| {
                let mut state = owner.state.lock().unwrap();
                let check = |tx: &rusqlite::Transaction<'_>| {
                    if let Some(expected) = &receiver {
                        let current = crate::history::read_composer_draft(
                            tx,
                            &draft.channel_id,
                            draft.root_id.as_deref().unwrap_or(""),
                        )?;
                        if current.revision != expected.revision {
                            return Ok(Err(DraftFilesError::Cancelled));
                        }
                    }
                    let membership = draft_membership(tx, &draft.channel_id)?;
                    state.discard_stale_selection(&draft, &membership);
                    let retained = adopted_file_ids(
                        tx,
                        &draft.channel_id,
                        draft.root_id.as_deref().unwrap_or(""),
                    )?;
                    let slots = state.remaining_slots(&draft, &retained);
                    Ok(operation(owner, &mut state, &draft, membership, slots))
                };
                if receiver.is_some() {
                    // Serialize the short publication with a draft write in another window.
                    history.write(check)
                } else {
                    history.read(check)
                }
            }) {
                Ok(result) => result,
                Err(error) => Ok(Err(error)),
            }
        })
        .await
        .map_err(DraftFilesError::from)?
}

fn open_edit(
    account: &Session,
    workspace: ResourceId,
    channel_id: String,
    post_id: String,
    retained: Vec<String>,
) -> Result<Uuid, DraftFilesError> {
    let owner = Uuid::new_v4();
    let draft = DraftAddress::for_edit(channel_id, EditAddress { post_id, owner })?;
    let mut seen = HashSet::new();
    if retained
        .iter()
        .any(|id| !is_mattermost_id(id) || !seen.insert(id))
    {
        return Err(DraftFilesError::InvalidDraft);
    }
    with_workspace(account, workspace, |workspace| {
        let mut state = workspace.state.lock().unwrap();
        if workspace.lifetime.is_cancelled() {
            return Err(DraftFilesError::Cancelled);
        }
        state.edits.insert(
            draft,
            EditOwner {
                lifetime: workspace.lifetime.child_token(),
                retained,
            },
        );
        Ok(owner)
    })?
}

fn close_edit(
    account: &Session,
    workspace: ResourceId,
    draft: &DraftAddress,
) -> Result<(), DraftFilesError> {
    with_workspace(account, workspace, |workspace| {
        let mut state = workspace.state.lock().unwrap();
        let edit = state
            .edits
            .remove(draft)
            .ok_or(DraftFilesError::UnknownEditOwner)?;
        edit.lifetime.cancel();
        state.drafts.remove(draft);
        Ok(())
    })?
}

fn remove_retained(
    account: &Session,
    workspace: ResourceId,
    draft: &DraftAddress,
    file: &str,
) -> Result<(), DraftFilesError> {
    with_workspace(account, workspace, |workspace| {
        let mut state = workspace.state.lock().unwrap();
        let edit = state
            .edits
            .get_mut(draft)
            .ok_or(DraftFilesError::UnknownEditOwner)?;
        let index = edit
            .retained
            .iter()
            .position(|id| id == file)
            .ok_or(DraftFilesError::UnknownFile)?;
        edit.retained.remove(index);
        Ok(())
    })?
}

/// Resolve the selected documents in chooser order, then publish them as one batch.
pub async fn add<R: Runtime>(
    view: &Webview<R>,
    rid: ResourceId,
    workspace: ResourceId,
    draft: &DraftAddress,
    max_size: u64,
    documents: impl IntoIterator<
        Item = impl Future<Output = Result<Arc<SelectedDocument>, DocumentUnavailable>>,
    >,
) -> Result<Vec<AddResult>, DraftFilesError> {
    let account = account(view, rid)?;
    add_to_workspace(&account, workspace, draft, max_size, documents).await
}

async fn add_to_workspace(
    account: &Session,
    workspace: ResourceId,
    draft: &DraftAddress,
    max_size: u64,
    documents: impl IntoIterator<
        Item = impl Future<Output = Result<Arc<SelectedDocument>, DocumentUnavailable>>,
    >,
) -> Result<Vec<AddResult>, DraftFilesError> {
    let lifetime = with_workspace(account, workspace, |owner| {
        owner.file_lifetime(&owner.state.lock().unwrap(), draft)
    })??;
    let prepared = prepare_files(&lifetime, max_size, documents).await?;
    let result = with_workspace(account, workspace, |owner| {
        let mut state = owner.state.lock().unwrap();
        let slots = state.edit_or_empty_slots(draft)?;
        publish_files(&mut state, draft, &lifetime, None, slots, prepared)
    });
    if lifetime.is_cancelled() {
        return Err(DraftFilesError::Cancelled);
    }
    result?
}

type PreparedFile = Result<Arc<SelectedDocument>, AddResult>;

async fn prepare_files(
    lifetime: &CancellationToken,
    max_size: u64,
    documents: impl IntoIterator<
        Item = impl Future<Output = Result<Arc<SelectedDocument>, DocumentUnavailable>>,
    >,
) -> Result<Vec<PreparedFile>, DraftFilesError> {
    let prepare = async {
        let mut prepared = Vec::new();
        let mut usable = 0;
        for source in documents {
            prepared.push(match source.await {
                Err(_) => Err(AddResult::Unavailable),
                Ok(source) => match source.info().size {
                    Some(0) => Err(AddResult::Empty(source.info().clone())),
                    Some(size) if size > max_size => {
                        Err(AddResult::TooLarge(source.info().clone()))
                    }
                    // No more than ten sources in one batch can be published.
                    _ if usable == MAX_FILES => Err(AddResult::LimitReached(source.info().clone())),
                    _ => {
                        usable += 1;
                        Ok(source)
                    }
                },
            });
        }
        prepared
    };
    tokio::select! {
        biased;
        _ = lifetime.cancelled() => Err(DraftFilesError::Cancelled),
        prepared = prepare => Ok(prepared),
    }
}

fn publish_files(
    state: &mut WorkspaceState,
    draft: &DraftAddress,
    lifetime: &CancellationToken,
    membership_revision: Option<String>,
    mut slots: usize,
    prepared: Vec<PreparedFile>,
) -> Result<Vec<AddResult>, DraftFilesError> {
    if lifetime.is_cancelled() {
        return Err(DraftFilesError::Cancelled);
    }
    if state.channel_denials.contains_key(&draft.channel_id) {
        return Err(DraftFilesError::PermissionDenied);
    }
    let edited_at = edit_time();
    Ok(prepared
        .into_iter()
        .map(|source| {
            let source = match source {
                Ok(source) => source,
                Err(result) => return result,
            };
            if slots == 0 {
                return AddResult::LimitReached(source.info().clone());
            }
            slots -= 1;
            let selection = state.drafts.entry(draft.clone()).or_default();
            let entry = Entry {
                lifetime: lifetime.child_token(),
                id: Uuid::new_v4(),
                document: source.info().clone(),
                state: EntryState::Selected(source),
            };
            let info = entry.info();
            selection.entries.push(entry);
            selection.edited_at = edited_at;
            selection
                .membership_revision
                .clone_from(&membership_revision);
            AddResult::Added(info)
        })
        .collect())
}

pub fn list<R: Runtime>(
    view: &Webview<R>,
    rid: ResourceId,
    workspace: ResourceId,
    draft: &DraftAddress,
) -> Result<Vec<DraftFile>, DraftFilesError> {
    list_workspace(account(view, rid)?.as_ref(), workspace, draft)
}

fn list_workspace(
    account: &Session,
    workspace: ResourceId,
    draft: &DraftAddress,
) -> Result<Vec<DraftFile>, DraftFilesError> {
    with_workspace(account, workspace, |owner| {
        let state = owner.state.lock().unwrap();
        state.edit(draft)?;
        Ok(state.files(draft))
    })?
}

/// Read all selected files for new drafts in this workspace in one snapshot.
pub fn snapshot<R: Runtime>(
    view: &Webview<R>,
    rid: ResourceId,
    workspace: ResourceId,
) -> Result<Vec<SelectedDraftFiles>, DraftFilesError> {
    snapshot_workspace(account(view, rid)?.as_ref(), workspace)
}

fn snapshot_workspace(
    account: &Session,
    workspace: ResourceId,
) -> Result<Vec<SelectedDraftFiles>, DraftFilesError> {
    with_workspace(account, workspace, |owner| {
        let state = owner.state.lock().unwrap();
        state
            .drafts
            .iter()
            .filter(|(draft, _)| draft.edit.is_none())
            .map(|(draft, selection)| selection.summary(draft))
            .collect()
    })
}

pub(super) enum PreviewSelection {
    Local(Arc<SelectedDocument>, CancellationToken),
    Uploaded(String),
}

pub(super) fn preview_selection(
    account: &Session,
    workspace: ResourceId,
    file: Uuid,
) -> Result<PreviewSelection, DraftFilesError> {
    with_workspace(account, workspace, |owner| {
        let state = owner.state.lock().unwrap();
        let entry = state
            .drafts
            .values()
            .flat_map(|draft| &draft.entries)
            .find(|entry| entry.id == file)
            .ok_or(DraftFilesError::UnknownFile)?;
        if let EntryState::Ready(receipt) = &entry.state {
            return Ok(PreviewSelection::Uploaded(receipt.id.clone()));
        }
        let source = entry
            .state
            .source()
            .ok_or(DraftFilesError::SourceUnavailable)?;
        Ok(PreviewSelection::Local(
            source.clone(),
            entry.lifetime.child_token(),
        ))
    })?
}

pub(super) fn image_selection(
    account: &Session,
    workspace: ResourceId,
    file: Uuid,
) -> Result<(Arc<SelectedDocument>, CancellationToken), DraftFilesError> {
    match preview_selection(account, workspace, file)? {
        PreviewSelection::Local(doc, grant) => Ok((doc, grant)),
        PreviewSelection::Uploaded(_) => Err(DraftFilesError::SourceUnavailable),
    }
}

pub fn source<R: Runtime>(
    view: &Webview<R>,
    rid: ResourceId,
    workspace: ResourceId,
    draft: &DraftAddress,
    file: Uuid,
) -> Result<Arc<SelectedDocument>, DraftFilesError> {
    with_workspace(account(view, rid)?.as_ref(), workspace, |owner| {
        owner
            .state
            .lock()
            .unwrap()
            .drafts
            .get(draft)
            .into_iter()
            .flat_map(|selection| &selection.entries)
            .find(|entry| entry.id == file)
            .ok_or(DraftFilesError::UnknownFile)?
            .state
            .source()
            .cloned()
            .ok_or(DraftFilesError::SourceUnavailable)
    })?
}

pub fn remove<R: Runtime>(
    view: &Webview<R>,
    rid: ResourceId,
    workspace: ResourceId,
    draft: &DraftAddress,
    file: Uuid,
) -> Result<(), DraftFilesError> {
    remove_from_workspace(account(view, rid)?.as_ref(), workspace, draft, file)
}

fn remove_from_workspace(
    account: &Session,
    workspace: ResourceId,
    draft: &DraftAddress,
    file: Uuid,
) -> Result<(), DraftFilesError> {
    let removed = with_workspace(account, workspace, |owner| {
        let mut state = owner.state.lock().unwrap();
        state.edit(draft)?;
        let drafts = &mut state.drafts;
        let selection = drafts.get_mut(draft).ok_or(DraftFilesError::UnknownFile)?;
        let index = selection
            .entries
            .iter()
            .position(|entry| entry.id == file)
            .ok_or(DraftFilesError::UnknownFile)?;
        let removed = selection.entries.remove(index);
        removed.state.cancel();
        if selection.entries.is_empty() {
            drafts.remove(draft);
        } else {
            selection.edited_at = edit_time();
        }
        Ok::<_, DraftFilesError>(removed)
    })??;
    drop(removed);
    Ok(())
}

#[cfg(all(test, desktop))]
mod tests;

#[cfg(all(
    feature = "native-http-check",
    any(all(test, target_os = "macos"), target_os = "android")
))]
pub(crate) mod checks;

#[cfg(feature = "webview-check")]
pub(crate) async fn fixture_connection<R: Runtime>(
    view: &Webview<R>,
) -> Result<ResourceId, &'static str> {
    use crate::{
        rest::RestConnection,
        sessions::fixture::{TestVault, using},
    };
    use tauri::Manager;
    let accounts = using(Arc::new(TestVault::default()));
    let installation = "https://draft-files.example.invalid";
    let user = "a".repeat(26);
    accounts
        .activate(installation, &user, "draft-files-fixture")
        .await
        .map_err(|_| "draft account")?;
    let connection = RestConnection::new(installation)
        .map_err(|_| "draft installation")?
        .for_account(&accounts, &user)
        .await
        .map_err(|_| "draft connection")?;
    Ok(view.resources_table().add(Session::new(connection)))
}
