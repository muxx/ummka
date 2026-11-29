use super::{
    AccountHistory, HistoryError, HistoryOwner,
    file_reservation::{directory, private_file, try_exclusive},
    hex,
};
use rusqlite::{Transaction, params};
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
}

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SavedComposerPreferences {
    formatting_bar_hidden: FormattingBarHidden<Option<bool>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    emoji_tone: Option<ObservedTone>,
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
}

impl ComposerPreferenceChange {
    fn row(self) -> (i64, i64) {
        match self {
            Self::FormattingBar { context, hidden } => (context as i64, i64::from(hidden)),
            Self::EmojiTone { tone } => (EMOJI_TONE, tone as i64),
        }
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

pub(crate) struct ComposerPreferencesLoad {
    owner: HistoryOwner,
    revision: i64,
}

pub(super) fn next_revision(tx: &Transaction<'_>) -> rusqlite::Result<i64> {
    // Four existing rows are enough to start above the preserved revisions on upgrade.
    tx.query_row(NEXT_REVISION, [], |row| row.get(0))
}

impl ObservedComposerPreferences {
    pub(super) fn publish(&self, tx: &Transaction<'_>, revision: i64) -> rusqlite::Result<()> {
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
        Ok(())
    }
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
    Ok(data)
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
            preferences.publish(tx, load.revision)?;
            read_preferences(tx)
        })
    }

    pub(crate) fn reserve_composer_preference(
        &mut self,
        change: ComposerPreferenceChange,
    ) -> Result<Option<File>, HistoryError> {
        self.read(|_| Ok(()))?;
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
        identity.update(change.row().0.to_le_bytes());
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
        let (key, value) = change.row();
        self.write(|tx| {
            let revision = next_revision(tx)?;
            tx.prepare_cached(STORE)?
                .execute(params![key, value, revision])?;
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests;
