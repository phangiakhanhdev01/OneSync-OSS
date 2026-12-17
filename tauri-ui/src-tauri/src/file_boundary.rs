//! File opens that keep the path boundary tied to the operation.
use std::fs::File;
use std::io;
use std::path::Path;

#[cfg(windows)]
mod windows_access;
#[cfg(windows)]
pub(crate) use windows_access::{FileAccessPolicy, read_file_access_policy};

#[cfg(windows)]
pub(crate) struct DirectoryGuard {
    // Holding the ancestors open without write/delete sharing prevents them from
    // being renamed or turned into reparse points during the operation.
    _directories: Vec<File>,
}

#[cfg(windows)]
impl DirectoryGuard {
    pub(crate) fn volume_relative_path(&self) -> io::Result<Option<std::path::PathBuf>> {
        use std::os::windows::{ffi::OsStringExt, io::AsRawHandle};
        use windows_sys::Win32::Storage::FileSystem::{
            GetFinalPathNameByHandleW, VOLUME_NAME_GUID,
        };
        let leaf = self
            ._directories
            .last()
            .ok_or(io::ErrorKind::InvalidInput)?;
        let mut path = vec![0u16; 32768];
        // SAFETY: leaf is a live directory; size is the writable UTF-16 buffer capacity.
        let len = unsafe {
            GetFinalPathNameByHandleW(
                leaf.as_raw_handle(),
                path.as_mut_ptr(),
                path.len() as u32,
                VOLUME_NAME_GUID,
            )
        };
        if len == 0 {
            let err = io::Error::last_os_error();
            // Network shares have no local volume GUID. Retain their UNC and file identity claims.
            return match err.raw_os_error() {
                Some(1 | 2 | 3 | 50 | 87) => Ok(None),
                _ => Err(err),
            };
        }
        if len as usize >= path.len() {
            return Err(io::Error::other("volume-relative profile root too long"));
        }
        Ok(Some(
            std::ffi::OsString::from_wide(&path[..len as usize]).into(),
        ))
    }
    pub(crate) fn claim_ids(&self) -> io::Result<Vec<Option<String>>> {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle,
        };
        self._directories
            .iter()
            .map(|file| {
                let mut info = BY_HANDLE_FILE_INFORMATION::default();
                // SAFETY: queried through an already-open live directory handle.
                if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
                    return Err(io::Error::last_os_error());
                }
                let index = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
                Ok((index != 0).then(|| format!("dir-id:{}:{index}", info.dwVolumeSerialNumber)))
            })
            .collect()
    }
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

    #[derive(Clone, Debug, Eq, PartialEq)]
    pub(crate) struct FileVersion {
        volume: u32,
        index: u64,
        changed: i64,
    }

    pub(crate) fn open_for_snapshot(path: &Path) -> io::Result<File> {
        if !path.file_name().is_some_and(plain_component) {
            return Err(blocked_path());
        }
        // Open the entry itself, including directories so the caller can
        // consistently reject non-files without following reparse points.
        OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
            .open(path)
    }

    pub(crate) fn file_version(file: &File) -> io::Result<FileVersion> {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            BY_HANDLE_FILE_INFORMATION, FILE_BASIC_INFO, FileBasicInfo, GetFileInformationByHandle,
            GetFileInformationByHandleEx,
        };
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        let mut basic = FILE_BASIC_INFO::default();
        // SAFETY: both calls borrow a live handle and write to their own
        // correctly sized, aligned Win32 output structures.
        let success = unsafe {
            GetFileInformationByHandle(file.as_raw_handle(), &mut info) != 0
                && GetFileInformationByHandleEx(
                    file.as_raw_handle(),
                    FileBasicInfo,
                    (&raw mut basic).cast(),
                    std::mem::size_of::<FILE_BASIC_INFO>() as u32,
                ) != 0
        };
        if !success {
            return Err(io::Error::last_os_error());
        }
        if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(blocked_path());
        }
        Ok(FileVersion {
            volume: info.dwVolumeSerialNumber,
            index: (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow),
            changed: basic.ChangeTime,
        })
    }

    pub(crate) fn open_replacement_for_access_check(path: &Path) -> io::Result<File> {
        use windows_sys::Win32::Storage::FileSystem::{FILE_SHARE_DELETE, READ_CONTROL};
        open_replacement_target(
            path,
            FILE_READ_ATTRIBUTES | READ_CONTROL,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
        )
    }

    pub(crate) fn lock_for_replacement(path: &Path) -> io::Result<File> {
        use windows_sys::Win32::Storage::FileSystem::{DELETE, READ_CONTROL};
        // Deny ordinary writers and renames while operating on this entry.
        open_replacement_target(
            path,
            FILE_READ_ATTRIBUTES | READ_CONTROL | DELETE,
            FILE_SHARE_READ,
        )
    }

    fn open_replacement_target(path: &Path, access: u32, share: u32) -> io::Result<File> {
        if !path.file_name().is_some_and(plain_component) {
            return Err(blocked_path());
        }
        let file = OpenOptions::new()
            .access_mode(access)
            .share_mode(share)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)?;
        let metadata = file.metadata()?;
        if !metadata.is_file() || is_reparse(&metadata) {
            return Err(blocked_path());
        }
        if metadata.permissions().readonly() {
            return Err(io::Error::from(io::ErrorKind::PermissionDenied));
        }
        Ok(file)
    }

    pub(crate) fn rename_no_replace(
        file: &File,
        _guard: &DirectoryGuard,
        destination: &Path,
    ) -> io::Result<()> {
        use std::mem::{offset_of, size_of};
        use std::os::windows::{ffi::OsStrExt, io::AsRawHandle};
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_RENAME_INFO, FileRenameInfo, SetFileInformationByHandle,
        };

        if !destination.is_absolute() || !destination.file_name().is_some_and(plain_component) {
            return Err(blocked_path());
        }
        let mut name = destination.as_os_str().encode_wide().collect::<Vec<_>>();
        // Unlike std::fs, FileRenameInfo doesn't automatically opt in to long
        // paths. Keep the guarded absolute path, including its original UTF-16.
        if name.len() >= windows_sys::Win32::Foundation::MAX_PATH as usize {
            let Some(Component::Prefix(prefix)) = destination.components().next() else {
                return Err(blocked_path());
            };
            match prefix.kind() {
                Prefix::Disk(_) => {
                    name.splice(..0, r"\\?\".encode_utf16());
                }
                Prefix::UNC(..) => {
                    name.splice(..2, r"\\?\UNC\".encode_utf16());
                }
                Prefix::VerbatimDisk(_) | Prefix::VerbatimUNC(..) => {}
                _ => return Err(blocked_path()),
            }
        }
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
            (*input).Anonymous.ReplaceIfExists = 0;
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

    pub(crate) fn delete_by_handle(file: &File) -> io::Result<()> {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_DISPOSITION_INFO, FileDispositionInfo, SetFileInformationByHandle,
        };
        let disposition = FILE_DISPOSITION_INFO { DeleteFile: 1 };
        // SAFETY: file and the fixed-size input structure remain live for the call.
        let success = unsafe {
            SetFileInformationByHandle(
                file.as_raw_handle(),
                FileDispositionInfo,
                (&raw const disposition).cast(),
                std::mem::size_of::<FILE_DISPOSITION_INFO>() as u32,
            )
        };
        if success == 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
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
    FileVersion, create_staged_file, delete_by_handle, file_version, guard_directory,
    lock_for_replacement, open_for_snapshot, open_plain_file, open_replacement_for_access_check,
    plain_component, rename_no_replace,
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
