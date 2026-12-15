use std::collections::HashMap;
use std::ffi::c_void;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

type Handle = *mut c_void;

const DRIVE_REMOVABLE: u32 = 2;
const DRIVE_FIXED: u32 = 3;
const DRIVE_REMOTE: u32 = 4;
const DRIVE_CDROM: u32 = 5;
const DRIVE_RAMDISK: u32 = 6;
const FILE_SHARE_READ: u32 = 0x0000_0001;
const FILE_SHARE_WRITE: u32 = 0x0000_0002;
const FILE_SHARE_DELETE: u32 = 0x0000_0004;
const OPEN_EXISTING: u32 = 3;
const FILE_ATTRIBUTE_NORMAL: u32 = 0x0000_0080;
const IOCTL_STORAGE_QUERY_PROPERTY: u32 = 0x002D_1400;
const IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS: u32 = 0x0056_0000;
const STORAGE_DEVICE_PROPERTY: u32 = 0;
const PROPERTY_STANDARD_QUERY: u32 = 0;
const STORAGE_DEVICE_DESCRIPTOR_BUS_TYPE_OFFSET: usize = 28;
const STORAGE_DEVICE_DESCRIPTOR_REMOVABLE_OFFSET: usize = 10;
const BUS_TYPE_1394: u32 = 4;
const BUS_TYPE_USB: u32 = 7;
const BUS_TYPE_SD: u32 = 12;
const BUS_TYPE_MMC: u32 = 13;
const VOLUME_PATH_BUFFER_LENGTH: u32 = 32_768;
const VOLUME_NAME_BUFFER_LENGTH: u32 = 64;
const STORAGE_DESCRIPTOR_BUFFER_LENGTH: usize = 4_096;
const POLICY_CACHE_LIFETIME: Duration = Duration::from_secs(10);

#[repr(C)]
struct StoragePropertyQuery {
    property_id: u32,
    query_type: u32,
    additional_parameters: [u8; 1],
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetVolumePathNameW(file_name: *const u16, volume_path_name: *mut u16, length: u32) -> i32;
    fn GetVolumeNameForVolumeMountPointW(
        volume_mount_point: *const u16,
        volume_name: *mut u16,
        length: u32,
    ) -> i32;
    fn GetDriveTypeW(root_path_name: *const u16) -> u32;
    fn CreateFileW(
        file_name: *const u16,
        desired_access: u32,
        share_mode: u32,
        security_attributes: *mut c_void,
        creation_disposition: u32,
        flags_and_attributes: u32,
        template_file: Handle,
    ) -> Handle;
    fn DeviceIoControl(
        device: Handle,
        control_code: u32,
        input_buffer: *mut c_void,
        input_buffer_length: u32,
        output_buffer: *mut c_void,
        output_buffer_length: u32,
        bytes_returned: *mut u32,
        overlapped: *mut c_void,
    ) -> i32;
    fn CloseHandle(handle: Handle) -> i32;
}

struct VolumeHandle(Handle);

impl Drop for VolumeHandle {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

fn nul_terminated_wide(value: &std::ffi::OsStr) -> Vec<u16> {
    value.encode_wide().chain(std::iter::once(0)).collect()
}

fn nul_terminated_length(value: &[u16]) -> usize {
    value
        .iter()
        .position(|character| *character == 0)
        .unwrap_or(value.len())
}

fn volume_root(path: &Path) -> Option<Vec<u16>> {
    let file_name = nul_terminated_wide(path.as_os_str());
    let mut volume_path = vec![0_u16; VOLUME_PATH_BUFFER_LENGTH as usize];
    let success = unsafe {
        GetVolumePathNameW(
            file_name.as_ptr(),
            volume_path.as_mut_ptr(),
            VOLUME_PATH_BUFFER_LENGTH,
        )
    };
    (success != 0).then_some(volume_path)
}

fn volume_device_path(volume_path: &[u16]) -> Option<Vec<u16>> {
    let length = nul_terminated_length(volume_path);
    let volume_path_text = String::from_utf16_lossy(&volume_path[..length]);
    let device_path = if volume_path_text.as_bytes().get(1) == Some(&b':') {
        format!("\\\\.\\{}", &volume_path_text[..2])
    } else {
        let mut volume_name = vec![0_u16; VOLUME_NAME_BUFFER_LENGTH as usize];
        let success = unsafe {
            GetVolumeNameForVolumeMountPointW(
                volume_path.as_ptr(),
                volume_name.as_mut_ptr(),
                VOLUME_NAME_BUFFER_LENGTH,
            )
        };
        if success == 0 {
            return None;
        }
        let length = nul_terminated_length(&volume_name);
        let volume_name = String::from_utf16_lossy(&volume_name[..length]);
        let volume_name = volume_name.strip_prefix("\\\\?\\")?.trim_end_matches('\\');
        format!("\\\\.\\{volume_name}")
    };
    Some(nul_terminated_wide(std::ffi::OsStr::new(&device_path)))
}

fn query_storage_device_type(device: Handle) -> Option<(bool, u32)> {
    let query = StoragePropertyQuery {
        property_id: STORAGE_DEVICE_PROPERTY,
        query_type: PROPERTY_STANDARD_QUERY,
        additional_parameters: [0],
    };
    let mut descriptor = vec![0_u8; STORAGE_DESCRIPTOR_BUFFER_LENGTH];
    let mut bytes_returned = 0_u32;
    let success = unsafe {
        DeviceIoControl(
            device,
            IOCTL_STORAGE_QUERY_PROPERTY,
            (&query as *const StoragePropertyQuery).cast_mut().cast(),
            std::mem::size_of::<StoragePropertyQuery>() as u32,
            descriptor.as_mut_ptr().cast(),
            descriptor.len() as u32,
            &mut bytes_returned,
            std::ptr::null_mut(),
        )
    };
    if success == 0 || (bytes_returned as usize) < STORAGE_DEVICE_DESCRIPTOR_BUS_TYPE_OFFSET + 4 {
        return None;
    }
    let removable = descriptor[STORAGE_DEVICE_DESCRIPTOR_REMOVABLE_OFFSET] != 0;
    let bus_type = u32::from_le_bytes(
        descriptor[STORAGE_DEVICE_DESCRIPTOR_BUS_TYPE_OFFSET
            ..STORAGE_DEVICE_DESCRIPTOR_BUS_TYPE_OFFSET + 4]
            .try_into()
            .ok()?,
    );
    Some((removable, bus_type))
}

fn storage_device_types_for_volume(volume_path: &[u16]) -> Option<Vec<(bool, u32)>> {
    let device_path = volume_device_path(volume_path)?;
    let volume_handle = unsafe {
        CreateFileW(
            device_path.as_ptr(),
            0,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            std::ptr::null_mut(),
            OPEN_EXISTING,
            FILE_ATTRIBUTE_NORMAL,
            std::ptr::null_mut(),
        )
    };
    if volume_handle as isize == -1 {
        return None;
    }
    let _volume_handle = VolumeHandle(volume_handle);
    let mut extents = vec![0_u8; STORAGE_DESCRIPTOR_BUFFER_LENGTH];
    let mut bytes_returned = 0_u32;
    let success = unsafe {
        DeviceIoControl(
            volume_handle,
            IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS,
            std::ptr::null_mut(),
            0,
            extents.as_mut_ptr().cast(),
            extents.len() as u32,
            &mut bytes_returned,
            std::ptr::null_mut(),
        )
    };
    if success == 0 || bytes_returned < 8 {
        return None;
    }

    let extent_count = u32::from_le_bytes(extents[0..4].try_into().ok()?) as usize;
    let mut device_types = Vec::with_capacity(extent_count);
    for index in 0..extent_count {
        let disk_number_offset = 8 + index * 24;
        if disk_number_offset + 4 > bytes_returned as usize {
            return None;
        }
        let disk_number = u32::from_le_bytes(
            extents[disk_number_offset..disk_number_offset + 4]
                .try_into()
                .ok()?,
        );
        let path = std::ffi::OsString::from(format!("\\\\.\\PhysicalDrive{disk_number}"));
        let disk_path = nul_terminated_wide(&path);
        let disk_handle = unsafe {
            CreateFileW(
                disk_path.as_ptr(),
                0,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                std::ptr::null_mut(),
                OPEN_EXISTING,
                FILE_ATTRIBUTE_NORMAL,
                std::ptr::null_mut(),
            )
        };
        if disk_handle as isize == -1 {
            return None;
        }
        let _disk_handle = VolumeHandle(disk_handle);
        device_types.push(query_storage_device_type(disk_handle)?);
    }
    (!device_types.is_empty()).then_some(device_types)
}

fn should_flush_for_volume(drive_type: u32, storage_type: Option<(bool, u32)>) -> bool {
    match drive_type {
        DRIVE_REMOVABLE | DRIVE_REMOTE => true,
        DRIVE_FIXED => match storage_type {
            Some((true, _)) => true,
            Some((false, bus_type)) => matches!(
                bus_type,
                BUS_TYPE_1394 | BUS_TYPE_USB | BUS_TYPE_SD | BUS_TYPE_MMC
            ),
            None => true,
        },
        DRIVE_RAMDISK | DRIVE_CDROM => false,
        _ => true,
    }
}

pub(super) fn should_flush_data(destination: &Path) -> bool {
    static CACHE: OnceLock<Mutex<HashMap<String, (bool, Instant)>>> = OnceLock::new();
    static DIRECTORY_CACHE: OnceLock<Mutex<HashMap<PathBuf, (bool, Instant)>>> = OnceLock::new();
    let now = Instant::now();
    let directory_cache = DIRECTORY_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some((should_flush, _)) = directory_cache
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .get(destination)
        .copied()
        .filter(|(_, expires_at)| *expires_at > now)
    {
        return should_flush;
    }

    let Some(volume_path) = volume_root(destination) else {
        return true;
    };
    let length = nul_terminated_length(&volume_path);
    let volume_key = String::from_utf16_lossy(&volume_path[..length]).to_ascii_lowercase();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some((should_flush, _)) = cache
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .get(&volume_key)
        .copied()
        .filter(|(_, expires_at)| *expires_at > now)
    {
        return should_flush;
    }

    let drive_type = unsafe { GetDriveTypeW(volume_path.as_ptr()) };
    let storage_types = (drive_type == DRIVE_FIXED)
        .then(|| storage_device_types_for_volume(&volume_path))
        .flatten();
    let should_flush = match storage_types {
        Some(types) => types
            .iter()
            .any(|storage_type| should_flush_for_volume(DRIVE_FIXED, Some(*storage_type))),
        None => should_flush_for_volume(drive_type, None),
    };
    let mut cache = cache
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if cache.len() > 64 {
        cache.retain(|_, (_, expires_at)| *expires_at > now);
    }
    cache.insert(volume_key, (should_flush, now + POLICY_CACHE_LIFETIME));
    let mut directory_cache = directory_cache
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if directory_cache.len() > 4096 {
        directory_cache.retain(|_, (_, expires_at)| *expires_at > now);
    }
    directory_cache.insert(
        destination.to_path_buf(),
        (should_flush, now + POLICY_CACHE_LIFETIME),
    );
    should_flush
}

#[cfg(test)]
mod tests {
    use super::{
        BUS_TYPE_1394, BUS_TYPE_MMC, BUS_TYPE_SD, BUS_TYPE_USB, DRIVE_CDROM, DRIVE_FIXED,
        DRIVE_RAMDISK, DRIVE_REMOTE, DRIVE_REMOVABLE, should_flush_for_volume,
    };

    #[test]
    fn flushes_on_removable_remote_and_usb_backed_volumes() {
        assert!(should_flush_for_volume(DRIVE_REMOVABLE, None));
        assert!(should_flush_for_volume(DRIVE_REMOTE, None));
        assert!(should_flush_for_volume(
            DRIVE_FIXED,
            Some((false, BUS_TYPE_USB))
        ));
        assert!(should_flush_for_volume(
            DRIVE_FIXED,
            Some((false, BUS_TYPE_1394))
        ));
        assert!(should_flush_for_volume(
            DRIVE_FIXED,
            Some((false, BUS_TYPE_SD))
        ));
        assert!(should_flush_for_volume(
            DRIVE_FIXED,
            Some((false, BUS_TYPE_MMC))
        ));
    }

    #[test]
    fn skips_per_file_flush_on_known_internal_volumes() {
        assert!(!should_flush_for_volume(DRIVE_FIXED, Some((false, 17))));
        assert!(!should_flush_for_volume(DRIVE_RAMDISK, None));
        assert!(!should_flush_for_volume(DRIVE_CDROM, None));
    }

    #[test]
    fn flushes_when_volume_type_cannot_be_determined() {
        assert!(should_flush_for_volume(DRIVE_FIXED, None));
        assert!(should_flush_for_volume(0, None));
    }
}
