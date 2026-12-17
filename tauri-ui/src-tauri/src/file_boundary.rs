//! File opens that keep the path boundary tied to the operation.
use std::fs::File;
use std::io;
use std::path::Path;

#[cfg(windows)]
pub(crate) struct DirectoryGuard {
    // Holding the ancestors open without write/delete sharing prevents them from
    // being renamed or turned into reparse points during the operation.
    _directories: Vec<File>,
}

#[cfg(windows)]
mod windows {
    use super::{DirectoryGuard, File, Path, io};
    use std::fs::{self, OpenOptions};
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use std::path::{Component, PathBuf, Prefix};

    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
    const FILE_READ_ATTRIBUTES: u32 = 0x80;
    const FILE_SHARE_READ: u32 = 1;
    const FILE_SHARE_WRITE: u32 = 2;

    pub(crate) fn plain_component(name: &std::ffi::OsStr) -> bool {
        use std::os::windows::ffi::OsStrExt;
        !name.encode_wide().any(|unit| unit == u16::from(b':'))
    }

    fn is_reparse(metadata: &fs::Metadata) -> bool {
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }

    fn blocked_path() -> io::Error {
        io::Error::new(
            io::ErrorKind::PermissionDenied,
            "sync path must not traverse a reparse point or device",
        )
    }

    pub(crate) fn guard_directory(
        path: &Path,
        create_below: Option<&Path>,
    ) -> io::Result<DirectoryGuard> {
        let path = std::path::absolute(path)?;
        let mut components = path.components();
        let Some(Component::Prefix(prefix)) = components.next() else {
            return Err(blocked_path());
        };
        if !matches!(
            prefix.kind(),
            Prefix::Disk(_) | Prefix::VerbatimDisk(_) | Prefix::UNC(..) | Prefix::VerbatimUNC(..)
        ) || components.next() != Some(Component::RootDir)
        {
            return Err(blocked_path());
        }
        let mut cursor = PathBuf::from(prefix.as_os_str());
        cursor.push(r"\");
        let normalized_base = create_below.map(std::path::absolute).transpose()?;
        let open_directory = |path: &Path| {
            OpenOptions::new()
                .access_mode(FILE_READ_ATTRIBUTES)
                .share_mode(FILE_SHARE_READ)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
                .open(path)
        };
        let mut directories = Vec::new();
        let root = open_directory(&cursor)?;
        let root_metadata = root.metadata()?;
        if !root_metadata.is_dir() || is_reparse(&root_metadata) {
            return Err(blocked_path());
        }
        directories.push(root);
        for component in components {
            let Component::Normal(name) = component else {
                return Err(blocked_path());
            };
            if !plain_component(name) {
                return Err(blocked_path());
            }
            cursor.push(name);
            let directory = match open_directory(&cursor) {
                Ok(directory) => directory,
                Err(error)
                    if error.kind() == io::ErrorKind::NotFound
                        && normalized_base
                            .as_ref()
                            .is_some_and(|base| cursor != *base && cursor.starts_with(base)) =>
                {
                    match fs::create_dir(&cursor) {
                        Ok(()) => {}
                        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                        Err(error) => return Err(error),
                    }
                    open_directory(&cursor)?
                }
                Err(error) => return Err(error),
            };
            let metadata = directory.metadata()?;
            if !metadata.is_dir() || is_reparse(&metadata) {
                return Err(blocked_path());
            }
            directories.push(directory);
        }
        Ok(DirectoryGuard {
            _directories: directories,
        })
    }

    pub(crate) fn create_staged_file(path: &Path) -> io::Result<File> {
        use windows_sys::Win32::Foundation::{GENERIC_READ, GENERIC_WRITE};
        use windows_sys::Win32::Storage::FileSystem::DELETE;
        // No sharing: hold the verified bytes until rename or delete by handle.
        OpenOptions::new()
            // Rust 1.94 checks write intent separately from the Win32 access mask.
            .write(true)
            .access_mode(GENERIC_READ | GENERIC_WRITE | DELETE)
            .share_mode(0)
            .create_new(true)
            .open(path)
    }

    pub(crate) fn publish_staged_file(
        file: &File,
        _guard: &DirectoryGuard,
        destination: &Path,
        replace: bool,
    ) -> io::Result<()> {
        use std::mem::{offset_of, size_of};
        use std::os::windows::{ffi::OsStrExt, io::AsRawHandle};
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_RENAME_INFO, FileRenameInfo, SetFileInformationByHandle,
        };

        if !destination.is_absolute() || !destination.file_name().is_some_and(plain_component) {
            return Err(blocked_path());
        }
        let name = destination.as_os_str().encode_wide().collect::<Vec<_>>();
        let name_bytes = u32::try_from(name.len() * size_of::<u16>())
            .map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
        let offset = offset_of!(FILE_RENAME_INFO, FileName);
        let total =
            (offset + name_bytes as usize + size_of::<u16>()).max(size_of::<FILE_RENAME_INFO>());
        let mut buffer = vec![0_usize; total.div_ceil(size_of::<usize>())];
        let input = buffer.as_mut_ptr().cast::<FILE_RENAME_INFO>();
        // SAFETY: the buffer is aligned for the Win32 header and includes the
        // trailing UTF-16 name and a NUL. The file and its protected directory chain remain live.
        let success = unsafe {
            (*input).Anonymous.ReplaceIfExists = u8::from(replace);
            (*input).RootDirectory = std::ptr::null_mut();
            (*input).FileNameLength = name_bytes;
            let destination = buffer.as_mut_ptr().cast::<u8>().add(offset).cast::<u16>();
            std::ptr::copy_nonoverlapping(name.as_ptr(), destination, name.len());
            SetFileInformationByHandle(
                file.as_raw_handle(),
                FileRenameInfo,
                input.cast(),
                total as u32,
            )
        };
        if success == 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        }
    }

    pub(crate) fn discard_staged_file(file: &File) {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_DISPOSITION_INFO, FileDispositionInfo, SetFileInformationByHandle,
        };
        let disposition = FILE_DISPOSITION_INFO { DeleteFile: 1 };
        // SAFETY: file and the fixed-size input structure remain live for the call.
        unsafe {
            SetFileInformationByHandle(
                file.as_raw_handle(),
                FileDispositionInfo,
                (&raw const disposition).cast(),
                std::mem::size_of::<FILE_DISPOSITION_INFO>() as u32,
            );
        }
    }

    pub(crate) fn open_plain_file(path: &Path, write: bool) -> io::Result<File> {
        if !path.file_name().is_some_and(plain_component) {
            return Err(blocked_path());
        }
        let file = OpenOptions::new()
            .read(!write)
            .write(write)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)?;
        let metadata = file.metadata()?;
        if !metadata.is_file() || is_reparse(&metadata) {
            return Err(blocked_path());
        }
        Ok(file)
    }
}
#[cfg(windows)]
pub(crate) use windows::{
    create_staged_file, discard_staged_file, guard_directory, open_plain_file, plain_component,
    publish_staged_file,
};

#[cfg(windows)]
pub(crate) fn open_file_in_root(root: &Path, relative: &Path) -> io::Result<File> {
    use std::path::Component;
    if relative.as_os_str().is_empty()
        || relative
            .components()
            .any(|part| !matches!(part, Component::Normal(name) if windows::plain_component(name)))
    {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "file path is not relative to its profile",
        ));
    }
    let path = root.join(relative);
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::from(io::ErrorKind::InvalidInput))?;
    let _guard = guard_directory(parent, None)?;
    open_plain_file(&path, false)
}

#[cfg(unix)]
pub(crate) fn open_file_in_root(root: &Path, relative: &Path) -> io::Result<File> {
    use rustix::fs::{Mode, OFlags, open, openat};
    use std::path::Component;
    let invalid = || {
        io::Error::new(
            io::ErrorKind::PermissionDenied,
            "file path is not inside a regular directory",
        )
    };
    let root = std::path::absolute(root)?;
    let dirs = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    let mut dir = open("/", dirs, Mode::empty())?;
    for part in root.components().skip(1) {
        let Component::Normal(name) = part else {
            return Err(invalid());
        };
        dir = openat(&dir, name, dirs, Mode::empty())?;
    }
    let mut parts = relative.components().peekable();
    while let Some(part) = parts.next() {
        let Component::Normal(name) = part else {
            return Err(invalid());
        };
        if parts.peek().is_some() {
            dir = openat(&dir, name, dirs, Mode::empty())?;
        } else {
            let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::NONBLOCK;
            let file = File::from(openat(&dir, name, flags, Mode::empty())?);
            return if file.metadata()?.is_file() {
                Ok(file)
            } else {
                Err(invalid())
            };
        }
    }
    Err(invalid())
}

#[cfg(not(any(unix, windows)))]
pub(crate) fn open_file_in_root(_: &Path, _: &Path) -> io::Result<File> {
    Err(io::Error::from(io::ErrorKind::Unsupported))
}
