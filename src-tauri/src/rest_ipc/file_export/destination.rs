#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub(super) use macos::{Destination, PickedFile};

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
pub(super) use linux::{Destination, PickedFile};

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tokio::io::AsyncWriteExt;
    fn pick(path: &std::path::Path) -> PickedFile {
        PickedFile::for_test(path).unwrap()
    }
    #[tokio::test]
    async fn only_a_completed_export_changes_the_selected_file() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("Пример.pdf");
        fs::write(&path, b"keep").unwrap();
        let mut partial = Destination::open(pick(&path)).unwrap();
        let staging = partial.staging_path();
        partial
            .staging_stream()
            .write_all(b"incomplete")
            .await
            .unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"keep");
        drop(partial);
        assert_eq!(fs::read(&path).unwrap(), b"keep");
        assert!(!staging.exists());
        let mut exact = Destination::open(pick(&path)).unwrap();
        exact.staging_stream().write_all(b"new").await.unwrap();
        exact.staging_stream().flush().await.unwrap();
        exact.publish().unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
        let empty = folder.path().join("empty");
        let zero = Destination::open(pick(&empty)).unwrap();
        zero.publish().unwrap();
        assert!(fs::read(&empty).unwrap().is_empty());
        let raced = folder.path().join("raced");
        let mut first = Destination::open(pick(&raced)).unwrap();
        let stage = first.staging_path();
        first.staging_stream().write_all(b"loser").await.unwrap();
        first.staging_stream().flush().await.unwrap();
        fs::write(&raced, b"winner").unwrap();
        assert!(first.publish().is_err());
        assert_eq!(fs::read(&raced).unwrap(), b"winner");
        assert!(!stage.exists());
    }
}
