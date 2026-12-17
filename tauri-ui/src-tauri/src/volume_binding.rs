//! Pin profile roots to the local volume, not a reusable drive letter. Network
//! shares use their canonical UNC root in the absence of a Windows volume GUID.
use std::{io, path::Path};

pub(super) fn read(path: &Path) -> io::Result<String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        GetDriveTypeW, GetVolumeNameForVolumeMountPointW, GetVolumePathNameW,
    };
    let wide: Vec<_> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut root = vec![0u16; 32768];
    // SAFETY: input is terminated and each output length is in UTF-16 units.
    if unsafe { GetVolumePathNameW(wide.as_ptr(), root.as_mut_ptr(), root.len() as u32) } == 0 {
        return Err(io::Error::last_os_error());
    }
    if unsafe { GetDriveTypeW(root.as_ptr()) } == 4 {
        let canonical = path
            .ancestors()
            .find_map(|candidate| candidate.canonicalize().ok())
            .ok_or_else(|| io::Error::from(io::ErrorKind::NotConnected))?;
        let mut parts = canonical.components();
        if let Some(std::path::Component::Prefix(prefix)) = parts.next() {
            use std::path::Prefix;
            if let Prefix::UNC(server, share) | Prefix::VerbatimUNC(server, share) = prefix.kind() {
                return Ok(format!(
                    "unc:{}\\{}",
                    server.to_string_lossy(),
                    share.to_string_lossy()
                )
                .to_lowercase());
            }
        }
        return Err(io::Error::new(
            io::ErrorKind::NotConnected,
            "cannot verify network volume",
        ));
    }
    let mut volume = [0u16; 64];
    if unsafe {
        GetVolumeNameForVolumeMountPointW(root.as_ptr(), volume.as_mut_ptr(), volume.len() as u32)
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    let end = volume
        .iter()
        .position(|&v| v == 0)
        .filter(|&v| v != 0)
        .ok_or_else(|| io::Error::other("empty volume identifier"))?;
    Ok(String::from_utf16_lossy(&volume[..end]).to_ascii_lowercase())
}
#[derive(Debug)]
pub(super) struct VolumeChanged;
impl std::fmt::Display for VolumeChanged {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("profile volume changed; confirm the original drive before syncing")
    }
}
impl std::error::Error for VolumeChanged {}
pub(super) fn validate(actual: &str, expected: Option<&str>) -> io::Result<()> {
    if expected.is_some_and(|id| id != actual) {
        Err(io::Error::new(io::ErrorKind::InvalidInput, VolumeChanged))
    } else {
        Ok(())
    }
}
fn same_root(old: &Path, next: &Path) -> bool {
    if super::path_key(old) == super::path_key(next) {
        return true;
    }
    // Edits of existing folders may use "..", a short name, or a drive alias.
    let (Ok(old), Ok(next)) = (old.canonicalize(), next.canonicalize()) else {
        return false;
    };
    if super::path_key(&old) == super::path_key(&next) {
        return true;
    }
    let physical = |p: &Path| {
        crate::file_boundary::guard_directory(p, None)
            .ok()?
            .volume_relative_path()
            .ok()
            .flatten()
    };
    matches!((physical(&old),physical(&next)),(Some(a),Some(b)) if super::path_key(&a)==super::path_key(&b))
}

pub(super) fn bind(
    profile: &mut serde_json::Value,
    previous: Option<&serde_json::Value>,
) -> io::Result<()> {
    for (path_key, id_key) in [
        ("source", "sourceVolumeId"),
        ("destination", "destinationVolumeId"),
    ] {
        let raw = profile[path_key]
            .as_str()
            .ok_or_else(|| io::Error::from(io::ErrorKind::InvalidInput))?;
        let identity = read(Path::new(raw))?;
        // Never rebind an unchanged path just because mode or the other root changed.
        if let Some(prev) = previous.filter(|p| {
            p[path_key]
                .as_str()
                .is_some_and(|old| same_root(Path::new(old), Path::new(raw)))
        }) {
            if !prev[id_key].is_null() && !prev[id_key].is_string() {
                return Err(io::ErrorKind::InvalidData.into());
            }
            validate(&identity, prev[id_key].as_str())?;
        }
        profile[id_key] = serde_json::Value::String(identity);
    }
    Ok(())
}
