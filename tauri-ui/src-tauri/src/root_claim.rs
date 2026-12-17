//! Cooperative Windows leases. Kernel object references (not files/PIDs) own the claims:
//! the last handle closing, including on process termination, releases each marker.
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    io,
    os::windows::io::{FromRawHandle, OwnedHandle},
    path::Path,
};
use windows_sys::Win32::{
    Foundation::{ERROR_ALREADY_EXISTS, ERROR_FILE_NOT_FOUND, GetLastError},
    System::Threading::{CreateEventExW, OpenEventW},
};
const SYNCHRONIZE_ONLY: u32 = 0x0010_0000;

#[derive(Debug)]
pub(super) struct RootClaim {
    _handles: Vec<OwnedHandle>,
}

fn name(key: &str, marker: &str) -> Vec<u16> {
    use std::fmt::Write;
    let mut tagged = format!("Global\\OneSync.RootClaim.v1.{marker}.");
    for byte in Sha256::digest(key.as_bytes()) {
        write!(tagged, "{byte:02x}").expect("writing to a String cannot fail");
    }
    tagged.encode_utf16().chain(Some(0)).collect()
}
fn conflict() -> io::Error {
    io::Error::new(
        io::ErrorKind::AlreadyExists,
        "another OneSync instance is using an overlapping directory",
    )
}
fn create(key: &str, marker: &str, exclusive: bool) -> io::Result<OwnedHandle> {
    let name = name(key, marker);
    // SAFETY: the name is NUL terminated; null requests default security and non-inheritance.
    let raw = unsafe { CreateEventExW(std::ptr::null(), name.as_ptr(), 0, SYNCHRONIZE_ONLY) };
    let error = unsafe { GetLastError() };
    if raw.is_null() {
        return Err(io::Error::from_raw_os_error(error as i32));
    }
    // SAFETY: CreateEventExW returned ownership of one live kernel handle.
    let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
    if exclusive && error == ERROR_ALREADY_EXISTS {
        return Err(conflict());
    }
    Ok(handle)
}
fn require_absent(key: &str, marker: &str) -> io::Result<()> {
    let name = name(key, marker);
    // SAFETY: valid, terminated name; returns an owned handle only on success.
    let raw = unsafe { OpenEventW(SYNCHRONIZE_ONLY, 0, name.as_ptr()) };
    if !raw.is_null() {
        drop(unsafe { OwnedHandle::from_raw_handle(raw) });
        return Err(conflict());
    }
    let error = unsafe { GetLastError() };
    if error == ERROR_FILE_NOT_FOUND {
        Ok(())
    } else {
        Err(io::Error::from_raw_os_error(error as i32))
    }
}
impl RootClaim {
    pub(super) fn acquire(path: &Path, write: bool) -> io::Result<Self> {
        let path = std::fs::canonicalize(path)?;
        let guard = crate::file_boundary::guard_directory(&path, None)?;
        // Claim both normalized names and stable on-disk identities where available.
        // Names continue to protect a directory recreated at the original path.
        let mut keys: Vec<_> = path
            .ancestors()
            .map(|p| vec![format!("path:{}", super::path_key(p))])
            .collect();
        let ids = guard.claim_ids()?;
        if keys.len() != ids.len() {
            return Err(io::Error::other("cannot verify profile root ancestry"));
        }
        for (names, id) in keys.iter_mut().zip(ids.into_iter().rev()) {
            if let Some(id) = id {
                names.push(id);
            }
        }
        let exact = &keys[0];
        let parents: BTreeSet<_> = keys.iter().skip(1).flatten().collect();
        let mut handles = Vec::new();
        // Publish all intent FIRST. If two conflicting attempts overlap, at least one
        // sees the other's held marker; both declining is safe. No waiting / deadlock.
        for key in exact {
            handles.push(create(key, if write { "W" } else { "R" }, write)?);
        }
        for key in &parents {
            handles.push(create(key, if write { "DW" } else { "DR" }, false)?);
        }
        for key in exact {
            for &kind in if write {
                &["R", "DR", "DW"][..]
            } else {
                &["W", "DW"][..]
            } {
                require_absent(key, kind)?;
            }
        }
        for key in parents {
            require_absent(key, "W")?;
            if write {
                require_absent(key, "R")?;
            }
        }
        Ok(Self { _handles: handles })
    }
}
