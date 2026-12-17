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
    Foundation::{ERROR_ALREADY_EXISTS, ERROR_FILE_NOT_FOUND, GetLastError, SetLastError},
    System::Threading::{CreateEventExW, OpenEventW},
};
const SYNCHRONIZE_ONLY: u32 = 0x0010_0000;

#[derive(Debug)]
pub(super) struct RootClaim {
    _handles: Vec<OwnedHandle>,
}

fn account_scope() -> io::Result<&'static str> {
    use std::os::windows::io::AsRawHandle;
    use std::sync::OnceLock;
    use windows_sys::Win32::{
        Security::{
            GetLengthSid, GetTokenInformation, IsValidSid, TOKEN_QUERY, TOKEN_USER, TokenUser,
        },
        System::Threading::{GetCurrentProcess, OpenProcessToken},
    };
    static SCOPE: OnceLock<String> = OnceLock::new();
    if let Some(scope) = SCOPE.get() {
        return Ok(scope);
    }
    let mut token = std::ptr::null_mut();
    // SAFETY: read-only query of our own process primary token. No impersonation or ACL changes.
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let token = unsafe { OwnedHandle::from_raw_handle(token) };
    // TOKEN_USER and its SID (maximum 68 bytes) fit. Pointer-aligned storage
    // remains borrowed until the OS-supplied SID has been copied.
    let mut data = [0usize; 64];
    let mut used = 0;
    if unsafe {
        GetTokenInformation(
            token.as_raw_handle(),
            TokenUser,
            data.as_mut_ptr().cast(),
            std::mem::size_of_val(&data) as u32,
            &mut used,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    let sid = unsafe { (*(data.as_ptr().cast::<TOKEN_USER>())).User.Sid };
    if sid.is_null() || unsafe { IsValidSid(sid) } == 0 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let bytes = unsafe { std::slice::from_raw_parts(sid.cast::<u8>(), GetLengthSid(sid) as usize) };
    let owned = hex_digest(bytes);
    Ok(SCOPE.get_or_init(|| owned))
}
fn hex_digest(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut out = String::with_capacity(64);
    for byte in Sha256::digest(bytes) {
        write!(out, "{byte:02x}").expect("a String write cannot fail");
    }
    out
}

fn name(scope: &str, key: &str, marker: &str) -> Vec<u16> {
    format!(
        r"Global\OneSync.RootClaim.v1.{scope}.{marker}.{}",
        hex_digest(key.as_bytes())
    )
    .encode_utf16()
    .chain(Some(0))
    .collect()
}
fn conflict() -> io::Error {
    io::Error::new(
        io::ErrorKind::AlreadyExists,
        "another OneSync instance is using an overlapping directory",
    )
}
fn create(scope: &str, key: &str, marker: &str, exclusive: bool) -> io::Result<OwnedHandle> {
    let name = name(scope, key, marker);
    // SAFETY: the name is NUL terminated; null requests default security and non-inheritance.
    unsafe { SetLastError(0) };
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
fn require_absent(scope: &str, key: &str, marker: &str) -> io::Result<()> {
    let name = name(scope, key, marker);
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
        Self::acquire_in_scope(path, write, account_scope()?)
    }
    fn acquire_in_scope(path: &Path, write: bool, scope: &str) -> io::Result<Self> {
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
        let mut exact: BTreeSet<String> = keys[0].iter().cloned().collect();
        let mut parents: BTreeSet<String> = keys.iter().skip(1).flatten().cloned().collect();
        // A drive alias can start below the physical volume root; include those
        // unseen physical ancestors as well as path and directory-object keys.
        if let Some(physical) = guard.volume_relative_path()? {
            for (i, path) in physical.ancestors().enumerate() {
                let key = format!("physical:{}", super::path_key(path));
                if i == 0 {
                    exact.insert(key);
                } else {
                    parents.insert(key);
                }
            }
        }
        let mut handles = Vec::new();
        // Publish all intent FIRST. If two conflicting attempts overlap, at least one
        // sees the other's held marker; both declining is safe. No waiting / deadlock.
        for key in &exact {
            handles.push(create(scope, key, if write { "W" } else { "R" }, write)?);
        }
        for key in &parents {
            handles.push(create(scope, key, if write { "DW" } else { "DR" }, false)?);
        }
        for key in &exact {
            for &kind in if write {
                &["R", "DR", "DW"][..]
            } else {
                &["W", "DW"][..]
            } {
                require_absent(scope, key, kind)?;
            }
        }
        for key in &parents {
            require_absent(scope, key, "W")?;
            if write {
                require_absent(scope, key, "R")?;
            }
        }
        Ok(Self { _handles: handles })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn win32_namespace_has_exactly_one_separator_and_is_nul_terminated() {
        let encoded = name("account", "directory", "DW");
        assert_eq!(encoded.last(), Some(&0));
        let value = String::from_utf16(&encoded[..encoded.len() - 1]).unwrap();
        assert!(value.starts_with(r"Global\OneSync.RootClaim."));
        assert_eq!(value.matches('\\').count(), 1);
    }
    #[test]
    fn separate_account_scopes_do_not_share_ancestor_markers() {
        let path =
            std::env::temp_dir().join(format!("onesync-claim-scope-{}", uuid::Uuid::new_v4()));
        let child = path.join("child");
        std::fs::create_dir_all(&child).unwrap();
        let a = RootClaim::acquire_in_scope(&path, true, "synthetic-account-a").unwrap();
        assert!(RootClaim::acquire_in_scope(&child, true, "synthetic-account-a").is_err());
        let b = RootClaim::acquire_in_scope(&child, true, "synthetic-account-b").unwrap();
        drop((a, b));
        std::fs::remove_dir_all(path).unwrap();
    }
}
