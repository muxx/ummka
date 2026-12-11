use super::{AccountHistory, HistoryError};
use crate::giphy::is_gif_id;

/// Favorites are kept on the device only. GIPHY offers third-party apps no account favorites.
pub(crate) const GIF_FAVORITE_LIMIT: i64 = 200;
const LIST: &str = "SELECT gif_id FROM gif_favorite ORDER BY position DESC LIMIT ?1";
// The UNIQUE constraint keeps the first position, so starring again changes nothing.
const ADD: &str = "INSERT INTO gif_favorite(gif_id, added_at)
    SELECT ?1, CAST(unixepoch('subsec') * 1000 AS INTEGER)
    WHERE (SELECT count(*) FROM gif_favorite) < ?2
    ON CONFLICT(gif_id) DO NOTHING";
const EXISTS: &str = "SELECT EXISTS(SELECT 1 FROM gif_favorite WHERE gif_id = ?1)";
const REMOVE: &str = "DELETE FROM gif_favorite WHERE gif_id = ?1";

impl AccountHistory {
    /// Favorite GIPHY IDs, most recently starred first.
    pub(crate) fn read_gif_favorites(&mut self) -> Result<Vec<String>, HistoryError> {
        self.read(|tx| {
            tx.prepare_cached(LIST)?
                .query_map([GIF_FAVORITE_LIMIT], |row| row.get(0))?
                .collect()
        })
    }

    /// Star a GIF. A full list refuses a new ID rather than dropping an older one.
    pub(crate) fn add_gif_favorite(&mut self, id: &str) -> Result<(), HistoryError> {
        if !is_gif_id(id) {
            return Err(HistoryError::InvalidGifFavorite);
        }
        self.write(|tx| {
            let added = tx
                .prepare_cached(ADD)?
                .execute(rusqlite::params![id, GIF_FAVORITE_LIMIT])?;
            if added == 0
                && !tx
                    .prepare_cached(EXISTS)?
                    .query_row([id], |row| row.get(0))?
            {
                return Ok(Err(HistoryError::GifFavoriteLimit));
            }
            Ok(Ok(()))
        })?
    }

    /// Remove a star. Removing an ID that is not starred succeeds.
    pub(crate) fn remove_gif_favorite(&mut self, id: &str) -> Result<(), HistoryError> {
        if !is_gif_id(id) {
            return Err(HistoryError::InvalidGifFavorite);
        }
        self.write(|tx| tx.prepare_cached(REMOVE)?.execute([id]).map(drop))
    }
}

#[cfg(test)]
mod tests;
