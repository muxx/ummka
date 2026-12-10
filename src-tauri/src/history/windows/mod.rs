use super::{HistoryError, PostChange, StoredPost};
use crate::rest::is_mattermost_id;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

mod order;
pub(super) mod read;
mod write;
pub(super) use order::move_post_time;
pub(super) use write::{forget_posts, record};

#[derive(Debug, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum WindowSource {
    Latest,
    Unread,
    Before {
        post_id: String,
    },
    After {
        post_id: String,
    },
    Focused {
        post_id: String,
        thread_root_id: Option<String>,
        #[serde(default)]
        thread_cutoff: i64,
    },
    Since {
        since: i64,
    },
    Thread {
        root_id: String,
        page: Option<super::thread_windows::PageBounds>,
    },
}

/// A normalized page from the channel reader. Extra posts can be absent from the visible order.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelHistoryPage {
    pub channel_id: String,
    pub collapsed_threads: bool,
    pub source: WindowSource,
    pub order: Vec<String>,
    pub changes: Vec<PostChange>,
    pub prev_post_id: Option<String>,
    #[serde(default)]
    pub older_end_unverified: bool,
    pub next_post_id: Option<String>,
    pub first_inaccessible_post_time: Option<i64>,
}

impl ChannelHistoryPage {
    /// The channel limit includes every thread, including a focused response with both limits.
    pub(super) fn restricted_scope(&self) -> Option<(&str, Option<&str>)> {
        if self.first_inaccessible_post_time.unwrap_or(0) > 0 {
            return Some((
                &self.channel_id,
                match &self.source {
                    WindowSource::Thread { root_id, .. } => Some(root_id),
                    _ => None,
                },
            ));
        }
        match &self.source {
            WindowSource::Focused {
                thread_root_id: Some(id),
                thread_cutoff,
                ..
            } if *thread_cutoff > 0 => Some((&self.channel_id, Some(id))),
            _ => None,
        }
    }

    pub(super) fn includes_thread_summaries(&self) -> bool {
        match &self.source {
            WindowSource::Thread { page, .. } => {
                page.as_ref().is_some_and(|bounds| bounds.collapsed)
            }
            _ => self.collapsed_threads,
        }
    }

    pub(super) fn validate(&self, channel: &str) -> Result<(), HistoryError> {
        if self.channel_id != channel
            || self
                .first_inaccessible_post_time
                .is_some_and(|time| time < 0)
            || [&self.next_post_id, &self.prev_post_id]
                .into_iter()
                .flatten()
                .any(|id| !id.is_empty() && !is_mattermost_id(id))
        {
            return Err(HistoryError::InvalidPost);
        }
        let entries: HashSet<&str> = self
            .changes
            .iter()
            .map(|c| match c {
                PostChange::Save(p) => p.id.as_str(),
                PostChange::Remove { id, .. } => id.as_str(),
            })
            .collect();
        let mut seen = HashSet::with_capacity(self.order.len());
        if self
            .order
            .iter()
            .any(|id| !entries.contains(id.as_str()) || !seen.insert(id))
        {
            return Err(HistoryError::InvalidPost);
        }
        let nonempty = |id: &Option<String>| id.as_deref().is_some_and(|value| !value.is_empty());
        if self.order.is_empty() {
            // The server echoes the anchor on the near side of an empty neighbor response.
            let invalid_edge = match self.source {
                WindowSource::Latest => {
                    nonempty(&self.prev_post_id) || nonempty(&self.next_post_id)
                }
                WindowSource::Before { .. } => nonempty(&self.prev_post_id),
                WindowSource::After { .. } => nonempty(&self.next_post_id),
                _ => false,
            };
            if invalid_edge {
                return Err(HistoryError::InvalidPost);
            }
        }
        match &self.source {
            WindowSource::Before { post_id }
                if self
                    .next_post_id
                    .as_ref()
                    .is_some_and(|next| next != post_id) =>
            {
                Err(HistoryError::InvalidPost)
            }
            WindowSource::After { post_id }
                if self
                    .prev_post_id
                    .as_ref()
                    .is_some_and(|previous| previous != post_id) =>
            {
                Err(HistoryError::InvalidPost)
            }
            WindowSource::Since { since } if *since <= 0 => Err(HistoryError::InvalidPost),
            WindowSource::Before { post_id } | WindowSource::After { post_id }
                if !is_mattermost_id(post_id) || seen.contains(post_id) =>
            {
                Err(HistoryError::InvalidPost)
            }
            WindowSource::Focused {
                post_id,
                thread_cutoff,
                thread_root_id,
            } if (*thread_cutoff > 0
                && (!thread_root_id.as_deref().is_some_and(is_mattermost_id)
                || self.changes.iter().any(|change| matches!(change, PostChange::Save(post) if &post.id == post_id && thread_root_id.as_ref() != Some(post.root_id.as_ref().unwrap_or(&post.id))))))
                || *thread_cutoff < 0
                || !is_mattermost_id(post_id)
                || !(seen.contains(post_id)
                    || (self.order.is_empty()
                        && (*thread_cutoff > 0
                            || self.first_inaccessible_post_time.unwrap_or(0) > 0))) =>
            {
                Err(HistoryError::InvalidPost)
            }
            WindowSource::Thread { root_id, page } => {
                self.validate_thread(root_id)?;
                if let Some(bounds) = page {
                    bounds.validate(self)?;
                }
                Ok(())
            }
            _ => Ok(()),
        }
    }

    fn validate_thread(&self, root_id: &str) -> Result<(), HistoryError> {
        if let Some(cutoff) = self.first_inaccessible_post_time {
            return if cutoff > 0
                && is_mattermost_id(root_id)
                && self.changes.is_empty()
                && self.order.is_empty()
                && !self.collapsed_threads
                && self.next_post_id.is_none()
                && self.prev_post_id.is_none()
            {
                Ok(())
            } else {
                Err(HistoryError::InvalidPost)
            };
        }
        if self.collapsed_threads
            || !self.order.is_empty()
            || self.prev_post_id.is_some()
            || self.next_post_id.is_some()
            || !matches!(self.changes.first(), Some(PostChange::Save(post)) if post.id == root_id && post.root_id.is_none())
            || self.changes[1..].iter().any(|change| {
                !matches!(change, PostChange::Save(post) if post.root_id.as_deref() == Some(root_id))
            })
        {
            return Err(HistoryError::InvalidPost);
        }
        Ok(())
    }
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", content = "postId", rename_all = "camelCase")]
pub enum WindowEdge {
    Unknown,
    End,
    More(String),
}

impl From<Option<String>> for WindowEdge {
    fn from(id: Option<String>) -> Self {
        match id {
            None => Self::Unknown,
            Some(id) if id.is_empty() => Self::End,
            Some(id) => Self::More(id),
        }
    }
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowSlice {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub gaps_before: Vec<String>,
    pub posts: Vec<StoredPost>,
    pub newer: WindowEdge,
    pub older: WindowEdge,
    pub first_inaccessible_post_time: i64,
}
