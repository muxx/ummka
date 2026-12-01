use super::{
    AccountHistory, HistoryError, HistoryOwner,
    file_reservation::{directory, private_file, try_exclusive},
    hex,
};
use rusqlite::{OptionalExtension, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::File;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[repr(i64)]
#[serde(rename_all = "lowercase")]
pub(crate) enum EmojiTone {
    Default = 0,
    #[serde(rename = "1F3FB")]
    Light = 1,
    #[serde(rename = "1F3FC")]
    MediumLight = 2,
    #[serde(rename = "1F3FD")]
    Medium = 3,
    #[serde(rename = "1F3FE")]
    MediumDark = 4,
    #[serde(rename = "1F3FF")]
    Dark = 5,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(untagged)]
enum ObservedTone {
    Known(EmojiTone),
    Unknown,
}

impl ObservedTone {
    fn from_stored(value: i64) -> rusqlite::Result<Self> {
        let tone = match value {
            0 => EmojiTone::Default,
            1 => EmojiTone::Light,
            2 => EmojiTone::MediumLight,
            3 => EmojiTone::Medium,
            4 => EmojiTone::MediumDark,
            5 => EmojiTone::Dark,
            6 => return Ok(Self::Unknown),
            _ => return Err(rusqlite::Error::IntegralValueOutOfRange(1, value)),
        };
        Ok(Self::Known(tone))
    }

    fn stored(self) -> i64 {
        match self {
            Self::Known(tone) => tone as i64,
            Self::Unknown => 6,
        }
    }
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[repr(i64)]
#[serde(rename_all = "lowercase")]
pub(crate) enum FormattingContext {
    Post = 1,
    Comment = 2,
    Edit = 3,
}

const EMOJI_TONE: i64 = 4;
const RECENT_SCHEDULE: i64 = 5;
const MAX_TIMESTAMP: i64 = (1 << 53) - 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct RecentSchedule {
    pub(crate) scheduled_at: i64,
    pub(crate) updated_at: i64,
}

impl RecentSchedule {
    pub(super) fn new(scheduled_at: i64, updated_at: i64) -> Self {
        Self {
            scheduled_at,
            updated_at,
        }
    }

    pub(super) fn valid(self) -> bool {
        [self.scheduled_at, self.updated_at]
            .into_iter()
            .all(|time| (1..=MAX_TIMESTAMP).contains(&time))
    }
}

#[derive(Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct FormattingBarHidden<T> {
    post: T,
    comment: T,
    edit: T,
}

#[derive(Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ObservedComposerPreferences {
    formatting_bar_hidden: FormattingBarHidden<bool>,
    emoji_tone: ObservedTone,
    recent_schedule: Option<RecentSchedule>,
}

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SavedComposerPreferences {
    formatting_bar_hidden: FormattingBarHidden<Option<bool>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    emoji_tone: Option<ObservedTone>,
    #[serde(skip_serializing_if = "Option::is_none")]
    recent_schedule: Option<RecentSchedule>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum ComposerPreferenceChange {
    FormattingBar {
        context: FormattingContext,
        hidden: bool,
    },
    EmojiTone {
        tone: EmojiTone,
    },
    RecentSchedule {
        choice: RecentSchedule,
    },
    RecoverRecentSchedule,
}

impl ComposerPreferenceChange {
    fn key(self) -> i64 {
        match self {
            Self::FormattingBar { context, .. } => context as i64,
            Self::EmojiTone { .. } => EMOJI_TONE,
            Self::RecentSchedule { .. } | Self::RecoverRecentSchedule => RECENT_SCHEDULE,
        }
    }

    fn store(self, tx: &Transaction<'_>, revision: i64) -> rusqlite::Result<()> {
        let value = match self {
            Self::FormattingBar { hidden, .. } => i64::from(hidden),
            Self::EmojiTone { tone } => tone as i64,
            Self::RecentSchedule { choice } => {
                return publish_recent_schedule(tx, Some(choice), revision).map(drop);
            }
            Self::RecoverRecentSchedule => {
                unreachable!("a recovery always stores its resolved choice")
            }
        };
        tx.prepare_cached(STORE)?
            .execute(params![self.key(), value, revision])?;
        Ok(())
    }
}

const READ: &str = "SELECT preference, value FROM composer_preference ORDER BY preference";
const NEXT_REVISION: &str = "INSERT INTO composer_preference_clock(owner, revision)
    VALUES (1, (SELECT coalesce(max(write_revision), 0) + 1 FROM composer_preference))
    ON CONFLICT(owner) DO UPDATE SET revision = max(composer_preference_clock.revision + 1, excluded.revision)
    RETURNING revision";
const STORE: &str = "INSERT INTO composer_preference(preference, value, write_revision) VALUES (?1, ?2, ?3)
    ON CONFLICT(preference) DO UPDATE SET value = excluded.value, write_revision = excluded.write_revision";
const PUBLISH: &str = "INSERT INTO composer_preference(preference, value, write_revision) VALUES (?1, ?2, ?3)
    ON CONFLICT(preference) DO UPDATE SET value = excluded.value, write_revision = excluded.write_revision
    WHERE composer_preference.write_revision < excluded.write_revision";

const READ_RECENT_SCHEDULE: &str =
    "SELECT scheduled_at, updated_at FROM composer_recent_schedule WHERE owner=1";
const PUT_RECENT_SCHEDULE: &str =
    "INSERT INTO composer_recent_schedule (owner, scheduled_at, updated_at, write_revision, latest_selection_at)
     VALUES (1, ?1, ?2, ?3, ?2)
     ON CONFLICT(owner) DO UPDATE SET scheduled_at=excluded.scheduled_at,
       updated_at=excluded.updated_at, write_revision=excluded.write_revision,
       latest_selection_at=coalesce(
           max(composer_recent_schedule.latest_selection_at, excluded.latest_selection_at),
           composer_recent_schedule.latest_selection_at, excluded.latest_selection_at
       )
     WHERE composer_recent_schedule.write_revision < excluded.write_revision;";

fn publish_recent_schedule(
    tx: &Transaction<'_>,
    choice: Option<RecentSchedule>,
    revision: i64,
) -> rusqlite::Result<bool> {
    let rows = tx.prepare_cached(PUT_RECENT_SCHEDULE)?.execute(params![
        choice.map(|value| value.scheduled_at),
        choice.map(|value| value.updated_at),
        revision,
    ])?;
    Ok(rows != 0)
}

pub(crate) struct ComposerPreferencesLoad {
    owner: HistoryOwner,
    revision: i64,
    pub(crate) recovery_check: Option<RecentSchedule>,
}

pub(super) fn next_revision(tx: &Transaction<'_>) -> rusqlite::Result<i64> {
    // The scalar rows predate the clock. New preference rows always have a clock.
    tx.query_row(NEXT_REVISION, [], |row| row.get(0))
}

impl ObservedComposerPreferences {
    pub(super) fn publish(
        &self,
        tx: &Transaction<'_>,
        revision: i64,
        recovery_check: Option<RecentSchedule>,
    ) -> rusqlite::Result<()> {
        let hidden = &self.formatting_bar_hidden;
        let values = [
            (FormattingContext::Post as i64, i64::from(hidden.post)),
            (FormattingContext::Comment as i64, i64::from(hidden.comment)),
            (FormattingContext::Edit as i64, i64::from(hidden.edit)),
            (EMOJI_TONE, self.emoji_tone.stored()),
        ];
        let mut put = tx.prepare_cached(PUBLISH)?;
        for (key, value) in values {
            put.execute(params![key, value, revision])?;
        }
        let publication = publish_observed_recent_schedule(
            tx,
            self.recent_schedule.filter(|value| value.valid()),
            revision,
        )?;
        if let Some(choice) = recovery_check {
            settle_checked_recent_schedule(tx, choice, publication)?;
        }
        Ok(())
    }
}

#[derive(PartialEq, Eq)]
enum RecentSchedulePublication {
    StaleRead,
    RetainedChoice,
    ObservedChoice,
}

fn publish_observed_recent_schedule(
    tx: &Transaction<'_>,
    observed: Option<RecentSchedule>,
    revision: i64,
) -> rusqlite::Result<RecentSchedulePublication> {
    // A delayed PUT can overwrite the server's scalar preference with an
    // older choice. Record the signed read's revision but keep the accepted value.
    let older = match observed {
        Some(choice) => {
            latest_recent_schedule_selection(tx)?.is_some_and(|latest| choice.updated_at < latest)
        }
        None => false,
    };
    let choice = if older {
        stored_recent_schedule(tx)?
    } else {
        observed
    };
    let published = publish_recent_schedule(tx, choice, revision)?;
    if published {
        tx.prepare_cached(
            "DELETE FROM pending_recent_schedule WHERE owner=1 AND (
                 updated_at < (SELECT latest_selection_at FROM composer_recent_schedule WHERE owner=1)
                 OR (updated_at = ?2 AND scheduled_at = ?1)
             )",
        )?
        .execute(params![
            observed.map(|value| value.scheduled_at),
            observed.map(|value| value.updated_at),
        ])?;
    }
    Ok(match (published, older) {
        (false, _) => RecentSchedulePublication::StaleRead,
        (true, true) => RecentSchedulePublication::RetainedChoice,
        (true, false) => RecentSchedulePublication::ObservedChoice,
    })
}

fn read_preferences(tx: &Transaction<'_>) -> rusqlite::Result<SavedComposerPreferences> {
    let mut data = SavedComposerPreferences::default();
    let mut query = tx.prepare_cached(READ)?;
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        let key: i64 = row.get(0)?;
        match key {
            1 => data.formatting_bar_hidden.post = Some(row.get(1)?),
            2 => data.formatting_bar_hidden.comment = Some(row.get(1)?),
            3 => data.formatting_bar_hidden.edit = Some(row.get(1)?),
            EMOJI_TONE => data.emoji_tone = Some(ObservedTone::from_stored(row.get(1)?)?),
            _ => return Err(rusqlite::Error::IntegralValueOutOfRange(0, key)),
        }
    }
    let received = stored_recent_schedule(tx)?;
    let pending = pending_recent_schedule(tx)?.map(|(choice, _)| choice);
    data.recent_schedule = match (received, pending) {
        (Some(received), Some(pending)) if received.updated_at > pending.updated_at => {
            Some(received)
        }
        (_, Some(pending)) => Some(pending),
        (received, None) => received,
    };
    Ok(data)
}

fn stored_recent_schedule(tx: &Transaction<'_>) -> rusqlite::Result<Option<RecentSchedule>> {
    tx.prepare_cached(READ_RECENT_SCHEDULE)?
        .query_row([], |row| {
            let at: Option<i64> = row.get(0)?;
            let updated: Option<i64> = row.get(1)?;
            Ok(at
                .zip(updated)
                .map(|(at, updated)| RecentSchedule::new(at, updated)))
        })
        .optional()
        .map(Option::flatten)
}

const UNSENT: i64 = 0;
const UNCERTAIN: i64 = 1;
const CHECKED_OLDER: i64 = 2;

fn pending_recent_schedule(
    tx: &Transaction<'_>,
) -> rusqlite::Result<Option<(RecentSchedule, i64)>> {
    // Legacy databases can still hold an older pending row, even after the
    // newer committed choice has been deleted. Keep it out of reads and recovery.
    tx.prepare_cached(
        "SELECT pending.scheduled_at, pending.updated_at, pending.phase
         FROM pending_recent_schedule AS pending
         LEFT JOIN composer_recent_schedule AS accepted USING (owner)
         WHERE pending.owner=1 AND pending.updated_at >= coalesce(accepted.latest_selection_at, 0)",
    )?
    .query_row([], |row| {
        Ok((RecentSchedule::new(row.get(0)?, row.get(1)?), row.get(2)?))
    })
    .optional()
}

fn latest_recent_schedule_selection(tx: &Transaction<'_>) -> rusqlite::Result<Option<i64>> {
    tx.prepare_cached("SELECT latest_selection_at FROM composer_recent_schedule WHERE owner=1")?
        .query_row([], |row| row.get::<_, Option<i64>>(0))
        .optional()
        .map(Option::flatten)
}

pub(super) fn stage_recent_schedule(
    tx: &Transaction<'_>,
    choice: RecentSchedule,
) -> rusqlite::Result<()> {
    // Clearing the visible preference does not reopen an earlier choice.
    if latest_recent_schedule_selection(tx)?
        .is_some_and(|updated_at| updated_at >= choice.updated_at)
    {
        return Ok(());
    }
    tx.prepare_cached(
        "INSERT INTO pending_recent_schedule(owner, scheduled_at, updated_at, phase)
         VALUES (1, ?1, ?2, ?3)
         ON CONFLICT(owner) DO UPDATE SET scheduled_at=excluded.scheduled_at,
           updated_at=excluded.updated_at, phase=excluded.phase
         WHERE pending_recent_schedule.updated_at < excluded.updated_at",
    )?
    .execute(params![choice.scheduled_at, choice.updated_at, UNSENT])?;
    Ok(())
}

fn retire_recent_schedule(tx: &Transaction<'_>, choice: RecentSchedule) -> rusqlite::Result<()> {
    tx.prepare_cached(
        "DELETE FROM pending_recent_schedule WHERE owner=1 AND scheduled_at=?1 AND updated_at=?2",
    )?
    .execute(params![choice.scheduled_at, choice.updated_at])?;
    Ok(())
}

fn set_recent_schedule_phase(
    tx: &Transaction<'_>,
    choice: RecentSchedule,
    phase: i64,
) -> rusqlite::Result<()> {
    tx.prepare_cached(
        "UPDATE pending_recent_schedule SET phase=?3
         WHERE owner=1 AND scheduled_at=?1 AND updated_at=?2",
    )?
    .execute(params![choice.scheduled_at, choice.updated_at, phase])?;
    Ok(())
}

fn settle_checked_recent_schedule(
    tx: &Transaction<'_>,
    choice: RecentSchedule,
    publication: RecentSchedulePublication,
) -> rusqlite::Result<()> {
    if publication != RecentSchedulePublication::StaleRead
        && pending_recent_schedule(tx)? == Some((choice, UNCERTAIN))
    {
        set_recent_schedule_phase(tx, choice, CHECKED_OLDER)?;
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum RecentScheduleAction {
    Write,
    Check,
    ReadBeforeWrite,
}

impl AccountHistory {
    pub(crate) fn read_composer_preferences(
        &mut self,
    ) -> Result<SavedComposerPreferences, HistoryError> {
        self.read(read_preferences)
    }

    pub(crate) fn begin_composer_preferences_read(
        &mut self,
    ) -> Result<ComposerPreferencesLoad, HistoryError> {
        let revision = self.write(next_revision)?;
        Ok(ComposerPreferencesLoad {
            owner: self.owner.clone(),
            revision,
            recovery_check: None,
        })
    }

    pub(crate) fn store_composer_preferences_read(
        &mut self,
        load: ComposerPreferencesLoad,
        preferences: &ObservedComposerPreferences,
    ) -> Result<SavedComposerPreferences, HistoryError> {
        if load.owner != self.owner {
            return Err(HistoryError::StaleOwner);
        }
        self.write(|tx| {
            preferences.publish(tx, load.revision, load.recovery_check)?;
            read_preferences(tx)
        })
    }

    pub(crate) fn reserve_composer_preference(
        &mut self,
        change: ComposerPreferenceChange,
    ) -> Result<Option<File>, HistoryError> {
        self.read(|_| Ok(()))?;
        if matches!(change, ComposerPreferenceChange::RecentSchedule { choice } if !choice.valid())
        {
            return Err(HistoryError::InvalidDirectory);
        }
        let root = self.database.directory.join("composer-preference-writers");
        directory(&root).map_err(|_| HistoryError::Storage)?;
        let mut identity = Sha256::new();
        for part in [
            self.owner.account.installation(),
            self.owner.account.user_id(),
        ] {
            identity.update(part.as_bytes());
            identity.update([0]);
        }
        identity.update(change.key().to_le_bytes());
        // Keep a stable inode for this account and key across processes and logins.
        let file = private_file()
            .create(true)
            .truncate(false)
            .open(root.join(hex(&identity.finalize())))
            .map_err(|_| HistoryError::Storage)?;
        let reserved = try_exclusive(&file).map_err(|_| HistoryError::Storage)?;
        Ok(reserved.then_some(file))
    }

    pub(crate) fn store_composer_preference(
        &mut self,
        change: ComposerPreferenceChange,
    ) -> Result<(), HistoryError> {
        self.write(|tx| {
            let revision = next_revision(tx)?;
            change.store(tx, revision)
        })
    }

    /// The caller holds the existing account/key reservation across this operation and HTTP.
    pub(crate) fn prepare_recent_schedule(
        &mut self,
        wanted: Option<RecentSchedule>,
    ) -> Result<Option<(RecentSchedule, RecentScheduleAction)>, HistoryError> {
        if wanted.is_none() && self.read(pending_recent_schedule)?.is_none() {
            return Ok(None);
        }
        self.write(|tx| {
            if let Some(wanted) = wanted {
                stage_recent_schedule(tx, wanted)?;
            }
            let Some((choice, phase)) = pending_recent_schedule(tx)? else {
                return Ok(None);
            };
            if phase != UNCERTAIN
                && stored_recent_schedule(tx)?
                    .is_some_and(|stored| stored == choice || stored.updated_at > choice.updated_at)
            {
                retire_recent_schedule(tx, choice)?;
                return Ok(None);
            }
            match phase {
                UNCERTAIN => Ok(Some((choice, RecentScheduleAction::Check))),
                UNSENT if wanted.is_none() => {
                    Ok(Some((choice, RecentScheduleAction::ReadBeforeWrite)))
                }
                UNSENT if wanted == Some(choice) => Ok(Some((choice, RecentScheduleAction::Write))),
                _ => Ok(None),
            }
        })
    }

    /// The signed catalog has already published under this recovery reservation.
    pub(crate) fn authorize_recent_schedule_recovery(
        &mut self,
        choice: RecentSchedule,
        action: RecentScheduleAction,
        observed: Option<RecentSchedule>,
    ) -> Result<bool, HistoryError> {
        if observed.is_some_and(|value| !value.valid()) {
            return Err(HistoryError::InvalidDirectory);
        }
        self.write(|tx| {
            let Some((pending, phase)) = pending_recent_schedule(tx)? else {
                return Ok(false);
            };
            if pending != choice
                || phase != UNSENT
                || action != RecentScheduleAction::ReadBeforeWrite
            {
                return Ok(false);
            }
            // A newer catalog revision can win publication while this signed observation
            // is still decisive evidence against sending the older choice.
            if [observed, stored_recent_schedule(tx)?]
                .into_iter()
                .flatten()
                .any(|value| value == choice || value.updated_at > choice.updated_at)
            {
                return Ok(false);
            }
            Ok(true)
        })
    }

    /// Validated native dispatch claims a write once, after all renderer handoffs.
    pub(crate) fn claim_recent_schedule_write(
        &mut self,
        choice: RecentSchedule,
        cancelled: impl Fn() -> bool,
    ) -> Result<Option<ComposerPreferencesLoad>, HistoryError> {
        let revision = self
            .database
            .access(&self.owner, TransactionBehavior::Immediate, |tx| {
                if pending_recent_schedule(tx)? != Some((choice, UNSENT)) {
                    return Ok(None);
                }
                // BEGIN IMMEDIATE can outlive the renderer's cancelled wait.
                if cancelled() {
                    return Err(HistoryError::Cancelled);
                }
                set_recent_schedule_phase(tx, choice, UNCERTAIN)?;
                let revision = next_revision(tx)?;
                if cancelled() {
                    return Err(HistoryError::Cancelled);
                }
                Ok(Some(revision))
            })?;
        Ok(revision.map(|revision| ComposerPreferencesLoad {
            owner: self.owner.clone(),
            revision,
            recovery_check: None,
        }))
    }

    pub(crate) fn confirm_recent_schedule_write(
        &mut self,
        choice: RecentSchedule,
        dispatch: &ComposerPreferencesLoad,
    ) -> Result<bool, HistoryError> {
        if dispatch.owner != self.owner {
            return Err(HistoryError::StaleOwner);
        }
        self.write(|tx| {
            // Catalogs issued before the ACK can carry pre-write values. Fence their
            // schedule field and let one new signed read settle any overlap.
            let acknowledged = next_revision(tx)?;
            if pending_recent_schedule(tx)? == Some((choice, UNCERTAIN)) {
                // The ACK proves this choice even if the overlap cannot yet be reconciled.
                publish_observed_recent_schedule(tx, Some(choice), acknowledged)?;
            } else {
                // A catalog may already have retired the choice. Fence older reads
                // without replacing the committed value or touching another pending choice.
                publish_recent_schedule(tx, stored_recent_schedule(tx)?, acknowledged)?;
            }
            Ok(
                acknowledged == dispatch.revision + 1
                    && stored_recent_schedule(tx)? == Some(choice),
            )
        })
    }

    pub(crate) fn settle_recent_schedule_check(
        &mut self,
        choice: RecentSchedule,
        load: &ComposerPreferencesLoad,
        observed: Option<RecentSchedule>,
    ) -> Result<bool, HistoryError> {
        if load.owner != self.owner {
            return Err(HistoryError::StaleOwner);
        }
        if observed.is_some_and(|value| !value.valid()) {
            return Err(HistoryError::InvalidDirectory);
        }
        self.write(|tx| {
            let result = publish_observed_recent_schedule(tx, observed, load.revision)?;
            let confirmed = result == RecentSchedulePublication::ObservedChoice;
            settle_checked_recent_schedule(tx, choice, result)?;
            Ok(confirmed)
        })
    }
}

#[cfg(test)]
mod tests;
