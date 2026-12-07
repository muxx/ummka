use std::{
    fs,
    io::{self, Write},
    path::Path,
};
use tauri::{AppHandle, Manager, Runtime};
use uuid::Uuid;

// Android backup rules exclude this entire directory, including files being written.
const ID_DIRECTORY: &str = "update-statistics-identity";

#[derive(serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IdentityAction {
    GetOrCreate,
    Forget,
}

#[tauri::command]
pub async fn update_statistics_identity<R: Runtime>(
    app: AppHandle<R>,
    action: IdentityAction,
) -> Result<Option<String>, String> {
    let root = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    identity(&root, action).map_err(|e| e.to_string())
}

fn identity(root: &Path, action: IdentityAction) -> io::Result<Option<String>> {
    let dir = root.join(ID_DIRECTORY);
    let path = dir.join("uuid");
    if matches!(action, IdentityAction::Forget) {
        return match fs::remove_file(path) {
            Ok(()) => Ok(None),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e),
        };
    }
    let read = || -> io::Result<String> {
        let bytes = fs::read(&path)?;
        let id = Uuid::from_slice(&bytes).map_err(io::Error::other)?;
        Ok(id.to_string())
    };
    match read() {
        Ok(id) => return Ok(Some(id)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e),
    }
    fs::create_dir_all(&dir)?;
    let id = Uuid::new_v4();
    let mut file = tempfile::NamedTempFile::new_in(&dir)?;
    file.write_all(id.as_bytes())?;
    match file.persist_noclobber(&path) {
        Ok(_) => Ok(Some(id.to_string())),
        Err(e) if e.error.kind() == io::ErrorKind::AlreadyExists => read().map(Some),
        Err(e) => Err(e.error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keeps_an_installation_across_updates_and_rotates_after_removal_or_restore() {
        let first = tempfile::tempdir().unwrap();
        let restored = tempfile::tempdir().unwrap();
        let get = |root: &Path| {
            identity(root, IdentityAction::GetOrCreate)
                .unwrap()
                .unwrap()
        };
        let id = get(first.path());
        assert_eq!(Uuid::parse_str(&id).unwrap().get_version_num(), 4);
        assert_eq!(get(first.path()), id);
        // Only application data outside ID_DIRECTORY participates in Android restore.
        assert_ne!(get(restored.path()), id);
        identity(first.path(), IdentityAction::Forget).unwrap();
        identity(first.path(), IdentityAction::Forget).unwrap();
        assert_ne!(get(first.path()), id);
    }
}
