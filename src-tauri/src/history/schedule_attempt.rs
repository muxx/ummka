//! The current account's unanswered create for one composer address.
use super::{
    AccountHistory, ComposerDraft, HistoryError,
    composer_preferences::RecentSchedule,
    drafts::{self, DraftContentChange, DraftWrite},
    file_reservation::{directory, private_file, try_exclusive},
    pending::{self, PublicationFields},
    server_drafts::matching_fingerprint,
    working_drafts::working_address_visible,
};
use crate::{
    rest::{file_upload::UploadedFile, is_mattermost_id},
    sessions::Account,
};
use rusqlite::{OptionalExtension, Row, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

#[derive(Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ScheduleAttempt {
    pub id: String,
    pub team_id: String,
    pub channel_id: String,
    pub root_id: Option<String>,
    pub include_direct_channels: bool,
    pub scheduled_at: i64,
    pub manual_selected_at: Option<i64>,
    pub checked_missing: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ScheduleVerification {
    pub attempt: ScheduleAttempt,
    pub may_record_missing: bool,
}

struct StoredAttempt {
    attempt: ScheduleAttempt,
    revision: Option<String>,
    selected: Vec<Uuid>,
    file_ids: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum ScheduleReservation<R> {
    Ready {
        attempt: ScheduleAttempt,
        reservation: R,
        message: String,
        file_ids: Vec<String>,
        #[serde(flatten)]
        publication: PublicationFields,
    },
    Existing {
        attempt: ScheduleAttempt,
    },
    Changed,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum ScheduleConfirmation {
    Confirmed {
        draft: Option<ComposerDraft>,
        recent_manual_choice: Option<RecentSchedule>,
    },
    Changed,
}

pub(crate) struct ScheduleSource<'a> {
    pub team: &'a str,
    pub channel: &'a str,
    pub root: Option<&'a str>,
    pub revision: Option<&'a str>,
    pub scheduled_at: i64,
    pub manual_selected_at: Option<i64>,
    pub replace_missing_id: Option<&'a str>,
    pub selected: &'a [Uuid],
    pub files: &'a [UploadedFile],
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ScheduleReceipt {
    pub id: String,
    pub user_id: String,
    pub channel_id: String,
    pub root_id: String,
}

const READ: &str = "SELECT id, team_id, channel_id, NULLIF(root_id, ''), direct,
    scheduled_at, draft_revision, selected, file_ids, checked_missing, manual_selected_at
    FROM schedule_attempt WHERE channel_id=?1 AND root_id=?2";
const INSERT: &str = "INSERT INTO schedule_attempt(channel_id, root_id, id, team_id, direct,
    scheduled_at, draft_revision, selected, file_ids, manual_selected_at)
    VALUES (?1, ?2, lower(hex(randomblob(13))), ?3, ?4, ?5, ?6, ?7, ?8, ?9) RETURNING id";
const DIRECT_CHANNEL: &str = "SELECT EXISTS (
    SELECT 1 FROM sidebar_channel AS channel
    JOIN sidebar_team AS sidebar USING (team_id)
    JOIN joined_team AS team USING (team_id)
    WHERE channel.channel_id=?1 AND channel.kind IN ('D', 'G')
        AND channel.delete_at=0 AND sidebar.published=1
)";

fn read_attempt(
    tx: &Transaction<'_>,
    channel: &str,
    root: &str,
) -> rusqlite::Result<Option<StoredAttempt>> {
    fn json<T: DeserializeOwned>(row: &Row<'_>, column: usize) -> rusqlite::Result<T> {
        serde_json::from_str(&row.get::<_, String>(column)?).map_err(|error| {
            rusqlite::Error::FromSqlConversionFailure(
                column,
                rusqlite::types::Type::Text,
                Box::new(error),
            )
        })
    }
    tx.prepare_cached(READ)?
        .query_row([channel, root], |row| {
            Ok(StoredAttempt {
                attempt: ScheduleAttempt {
                    id: row.get(0)?,
                    team_id: row.get(1)?,
                    channel_id: row.get(2)?,
                    root_id: row.get(3)?,
                    include_direct_channels: row.get(4)?,
                    scheduled_at: row.get(5)?,
                    checked_missing: row.get(9)?,
                    manual_selected_at: row.get(10)?,
                },
                revision: row.get(6)?,
                selected: json(row, 7)?,
                file_ids: json(row, 8)?,
            })
        })
        .optional()
}

fn schedule_dispatch(
    history: &Path,
    account: &Account,
    channel: &str,
    root: &str,
) -> Result<Option<File>, HistoryError> {
    let lock_dir = history.join("schedule-dispatch");
    directory(&lock_dir).map_err(|_| HistoryError::Storage)?;
    let mut identity = Sha256::new();
    for item in [account.installation(), account.user_id(), channel, root] {
        identity.update(item.as_bytes());
        identity.update([0]);
    }
    // A stable inode lets every process compete for the same composer address.
    let file = private_file()
        .create(true)
        .truncate(false)
        .open(lock_dir.join(super::hex(&identity.finalize())))
        .map_err(|_| HistoryError::Storage)?;
    Ok(try_exclusive(&file)
        .map_err(|_| HistoryError::Storage)?
        .then_some(file))
}

impl AccountHistory {
    pub(crate) fn read_schedule_attempt(
        &mut self,
        team: &str,
        channel: &str,
        root: Option<&str>,
    ) -> Result<Option<ScheduleAttempt>, HistoryError> {
        let root = drafts::root_key(channel, root)?;
        if !is_mattermost_id(team) {
            return Err(HistoryError::InvalidDraft);
        }
        self.read(|tx| {
            if !working_address_visible(tx, team, channel)? {
                return Ok(None);
            }
            Ok(read_attempt(tx, channel, root)?.map(|pending| pending.attempt))
        })
    }

    pub(crate) fn reserve_schedule_attempt<G>(
        &mut self,
        source: ScheduleSource<'_>,
        claim: impl FnOnce() -> Result<G, HistoryError>,
    ) -> Result<ScheduleReservation<File>, HistoryError> {
        let root = drafts::root_key(source.channel, source.root)?;
        if !is_mattermost_id(source.team)
            || !(1..=(1_i64 << 53) - 1).contains(&source.scheduled_at)
            || source.manual_selected_at.is_some_and(|updated_at| {
                !RecentSchedule::new(source.scheduled_at, updated_at).valid()
            })
            || source.selected.len() != source.files.len()
            || source
                .replace_missing_id
                .is_some_and(|id| !is_mattermost_id(id))
        {
            return Err(HistoryError::InvalidDraft);
        }
        if let Some(revision) = source.revision {
            drafts::validate_revision(revision)?;
        }
        let selected_files = pending::selected_post_files(source.files)?;
        let history = self.database.directory.clone();
        let account = &self.owner.account;
        let (reservation, _claim) =
            self.database
                .access(&self.owner, TransactionBehavior::Immediate, |tx| {
                    let claim = claim()?;
                    if !working_address_visible(tx, source.team, source.channel)? {
                        return Ok((ScheduleReservation::Changed, claim));
                    }
                    let replace = match read_attempt(tx, source.channel, root)? {
                        Some(pending)
                            if pending.attempt.checked_missing
                                && Some(pending.attempt.id.as_str())
                                    == source.replace_missing_id =>
                        {
                            Some(pending.attempt.id)
                        }
                        Some(pending) => {
                            return Ok((
                                ScheduleReservation::Existing {
                                    attempt: pending.attempt,
                                },
                                claim,
                            ));
                        }
                        None if source.replace_missing_id.is_some() => {
                            return Ok((ScheduleReservation::Changed, claim));
                        }
                        None => None,
                    };
                    let draft = drafts::draft(tx, source.channel, root)?;
                    if draft.command_pending || draft.revision.as_deref() != source.revision {
                        return Ok((ScheduleReservation::Changed, claim));
                    }
                    let (retained, publication) = draft
                        .adopted
                        .map_or_else(Default::default, |content| (content.files, content.fields));
                    let file_ids: Vec<_> = pending::combine_post_files(retained, selected_files)?
                        .into_iter()
                        .map(|file| file.id)
                        .collect();
                    if file_ids.is_empty() && !pending::has_text(&draft.message) {
                        return Ok((ScheduleReservation::Changed, claim));
                    }
                    let Some(reservation) =
                        schedule_dispatch(&history, account, source.channel, root)?
                    else {
                        return Ok((ScheduleReservation::Changed, claim));
                    };
                    if replace.is_some()
                        && SystemTime::now()
                            .duration_since(UNIX_EPOCH)
                            .map_err(|_| HistoryError::Storage)?
                            .as_millis()
                            >= source.scheduled_at as u128
                    {
                        return Ok((ScheduleReservation::Changed, claim));
                    }
                    let include_direct_channels: bool = tx
                        .prepare_cached(DIRECT_CHANNEL)?
                        .query_row([source.channel], |row| row.get(0))?;
                    let selected = serde_json::to_string(source.selected)
                        .map_err(|_| HistoryError::Storage)?;
                    let stored_file_ids =
                        serde_json::to_string(&file_ids).map_err(|_| HistoryError::Storage)?;
                    if let Some(id) = replace {
                        tx.prepare_cached("DELETE FROM schedule_attempt WHERE id=?1")?
                            .execute([id])?;
                    }
                    let id = tx.prepare_cached(INSERT)?.query_row(
                        params![
                            source.channel,
                            root,
                            source.team,
                            include_direct_channels,
                            source.scheduled_at,
                            source.revision,
                            selected,
                            stored_file_ids,
                            source.manual_selected_at,
                        ],
                        |row| row.get(0),
                    )?;
                    let attempt = ScheduleAttempt {
                        id,
                        team_id: source.team.to_owned(),
                        channel_id: source.channel.to_owned(),
                        root_id: source.root.map(str::to_owned),
                        include_direct_channels,
                        scheduled_at: source.scheduled_at,
                        manual_selected_at: source.manual_selected_at,
                        checked_missing: false,
                    };
                    Ok((
                        ScheduleReservation::Ready {
                            attempt,
                            reservation,
                            message: draft.message,
                            file_ids,
                            publication,
                        },
                        claim,
                    ))
                })?;
        Ok(reservation)
    }

    pub(crate) fn begin_schedule_verification(
        &mut self,
        team: &str,
        channel: &str,
        root: Option<&str>,
        id: &str,
    ) -> Result<Option<ScheduleVerification>, HistoryError> {
        let Some(attempt) = self
            .read_schedule_attempt(team, channel, root)?
            .filter(|attempt| attempt.id == id)
        else {
            return Ok(None);
        };
        let may_record_missing = schedule_dispatch(
            &self.database.directory,
            &self.owner.account,
            channel,
            root.unwrap_or_default(),
        )?
        .is_some();
        Ok(Some(ScheduleVerification {
            attempt,
            may_record_missing,
        }))
    }

    pub(crate) fn record_schedule_attempt_missing<G>(
        &mut self,
        team: &str,
        channel: &str,
        root: Option<&str>,
        id: &str,
        may_record_missing: bool,
        claim: impl FnOnce() -> Result<G, HistoryError>,
    ) -> Result<Option<ScheduleAttempt>, HistoryError> {
        let root = drafts::root_key(channel, root)?;
        if !is_mattermost_id(team) || !is_mattermost_id(id) {
            return Err(HistoryError::InvalidDraft);
        }
        let history = self.database.directory.clone();
        let account = &self.owner.account;
        let (attempt, _claim, _dispatch) =
            self.database
                .access(&self.owner, TransactionBehavior::Immediate, |tx| {
                    let claim = claim()?;
                    if !working_address_visible(tx, team, channel)? {
                        return Ok((None, claim, None));
                    }
                    let Some(pending) = read_attempt(tx, channel, root)? else {
                        return Ok((None, claim, None));
                    };
                    let mut attempt = pending.attempt;
                    if attempt.id != id {
                        return Ok((None, claim, None));
                    }
                    let dispatch = if attempt.checked_missing || !may_record_missing {
                        None
                    } else {
                        schedule_dispatch(&history, account, channel, root)?
                    };
                    if dispatch.is_some() {
                        tx.prepare_cached(
                            "UPDATE schedule_attempt SET checked_missing=1 WHERE id=?1",
                        )?
                        .execute([id])?;
                        attempt.checked_missing = true;
                    }
                    Ok((Some(attempt), claim, dispatch))
                })?;
        Ok(attempt)
    }

    pub(crate) fn refuse_schedule_attempt<G>(
        &mut self,
        id: &str,
        claim: impl FnOnce() -> Result<G, HistoryError>,
    ) -> Result<(), HistoryError> {
        if !is_mattermost_id(id) {
            return Err(HistoryError::InvalidPost);
        }
        let _claim = self
            .database
            .access(&self.owner, TransactionBehavior::Immediate, |tx| {
                let claim = claim()?;
                tx.prepare_cached("DELETE FROM schedule_attempt WHERE id=?1")?
                    .execute([id])?;
                Ok(claim)
            })?;
        Ok(())
    }

    pub(crate) fn confirm_schedule_attempt<G>(
        &mut self,
        receipt: &ScheduleReceipt,
        selected_unchanged: impl FnOnce(&[Uuid]) -> bool,
        claim: impl FnOnce() -> Result<G, HistoryError>,
    ) -> Result<ScheduleConfirmation, HistoryError> {
        let root = drafts::root_key(
            &receipt.channel_id,
            (!receipt.root_id.is_empty()).then_some(receipt.root_id.as_str()),
        )?;
        if !is_mattermost_id(&receipt.id) || receipt.user_id != self.owner.account.user_id() {
            return Err(HistoryError::InvalidPost);
        }
        let (confirmation, _claim) =
            self.database
                .access(&self.owner, TransactionBehavior::Immediate, |tx| {
                    let claim = claim()?;
                    let Some(pending) = read_attempt(tx, &receipt.channel_id, root)? else {
                        return Ok((ScheduleConfirmation::Changed, claim));
                    };
                    if pending.attempt.id != receipt.id {
                        return Ok((ScheduleConfirmation::Changed, claim));
                    }
                    let current = drafts::draft(tx, &receipt.channel_id, root)?;
                    let mut cleared = None;
                    if current.revision == pending.revision && selected_unchanged(&pending.selected)
                    {
                        let publication = current.adopted.as_ref().map(|source| &source.fields);
                        let discarded = matching_fingerprint(
                            tx,
                            &receipt.channel_id,
                            root,
                            &current.message,
                            pending.file_ids.iter().map(String::as_str),
                            publication,
                        )?;
                        cleared = Some(drafts::write_draft(
                            tx,
                            &receipt.channel_id,
                            root,
                            DraftWrite {
                                cleared_by_submission: Some(true),
                                discarded,
                                content: DraftContentChange::Clear,
                                ..DraftWrite::default()
                            },
                        )?);
                    }
                    let recent_manual_choice =
                        pending.attempt.manual_selected_at.map(|updated_at| {
                            RecentSchedule::new(pending.attempt.scheduled_at, updated_at)
                        });
                    if let Some(choice) = recent_manual_choice {
                        super::composer_preferences::stage_recent_schedule(tx, choice)?;
                    }
                    tx.prepare_cached("DELETE FROM schedule_attempt WHERE id=?1")?
                        .execute([&receipt.id])?;
                    Ok((
                        ScheduleConfirmation::Confirmed {
                            draft: cleared,
                            recent_manual_choice,
                        },
                        claim,
                    ))
                })?;
        Ok(confirmation)
    }
}

#[cfg(test)]
mod tests;
