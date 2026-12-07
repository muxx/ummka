use std::{fs, io, path::PathBuf};
use tempfile::{NamedTempFile, TempPath};

pub(in crate::rest_ipc::file_export) struct PickedFile {
    path: PathBuf,
    replace: bool,
}

impl PickedFile {
    pub(in crate::rest_ipc::file_export) fn selected(path: PathBuf) -> io::Result<Self> {
        let replace = match fs::symlink_metadata(&path) {
            Ok(metadata) if metadata.is_file() => true,
            Ok(_) => return Err(io::Error::other("File destination unavailable")),
            Err(error) if error.kind() == io::ErrorKind::NotFound => false,
            Err(error) => return Err(error),
        };
        Ok(Self { path, replace })
    }

    pub(in crate::rest_ipc::file_export) fn requires_replacement(&self) -> bool {
        self.replace
    }
    pub(in crate::rest_ipc::file_export) fn display_name(&self) -> std::borrow::Cow<'_, str> {
        self.path.file_name().unwrap_or_default().to_string_lossy()
    }

    #[cfg(test)]
    pub(in crate::rest_ipc::file_export) fn path(&self) -> &std::path::Path {
        &self.path
    }
    #[cfg(test)]
    pub(in crate::rest_ipc::file_export) fn for_test(path: &std::path::Path) -> io::Result<Self> {
        Self::selected(path.to_owned())
    }
}

pub(in crate::rest_ipc::file_export) struct Destination {
    stream: tokio::fs::File,
    partial: TempPath,
    target: PickedFile,
}

impl Destination {
    pub(in crate::rest_ipc::file_export) fn open(target: PickedFile) -> io::Result<Self> {
        let parent = target
            .path
            .parent()
            .ok_or_else(|| io::Error::other("Missing destination directory"))?;
        let (file, partial) = NamedTempFile::new_in(parent)?.into_parts();
        Ok(Self {
            stream: tokio::fs::File::from_std(file),
            partial,
            target,
        })
    }

    #[cfg(test)]
    pub(super) fn staging_path(&self) -> PathBuf {
        self.partial.to_path_buf()
    }

    pub(in crate::rest_ipc::file_export) fn staging_stream(&mut self) -> &mut tokio::fs::File {
        &mut self.stream
    }

    pub(in crate::rest_ipc::file_export) fn publish(mut self) -> io::Result<()> {
        let flags = if self.target.replace {
            rustix::fs::RenameFlags::empty()
        } else {
            rustix::fs::RenameFlags::NOREPLACE
        };
        rustix::fs::renameat_with(
            rustix::fs::CWD,
            &*self.partial,
            rustix::fs::CWD,
            &self.target.path,
            flags,
        )?;
        self.partial.disable_cleanup(true);
        Ok(())
    }
}
