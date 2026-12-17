//! Read-only proof of the destination's Windows access policy.
use std::fs::File;
use std::io;
use std::os::windows::{fs::MetadataExt, io::AsRawHandle};
use std::ptr;
use windows_sys::Win32::{
    Foundation::ERROR_INSUFFICIENT_BUFFER,
    Security::{
        ATTRIBUTE_SECURITY_INFORMATION, DACL_SECURITY_INFORMATION, GROUP_SECURITY_INFORMATION,
        GetKernelObjectSecurity, GetSecurityDescriptorControl, GetSecurityDescriptorDacl,
        IsValidSecurityDescriptor, LABEL_SECURITY_INFORMATION, OWNER_SECURITY_INFORMATION,
        SCOPE_SECURITY_INFORMATION, SE_DACL_PRESENT, SE_SELF_RELATIVE,
    },
    Storage::FileSystem::FILE_ATTRIBUTE_ENCRYPTED,
};

// Additional access-related SECURITY_INFORMATION values from the Windows SDK's
// winnt.h. Never request ACCESS_SYSTEM_SECURITY, enable privileges, or copy an
// audit SACL. Failure to read this policy makes a replacement ineligible.
const PROCESS_TRUST_LABEL_INFORMATION: u32 = 0x80;
const ACCESS_FILTER_INFORMATION: u32 = 0x100;
const ACCESS_POLICY_INFORMATION: u32 = OWNER_SECURITY_INFORMATION
    | GROUP_SECURITY_INFORMATION
    | DACL_SECURITY_INFORMATION
    | LABEL_SECURITY_INFORMATION
    | ATTRIBUTE_SECURITY_INFORMATION
    | SCOPE_SECURITY_INFORMATION
    | PROCESS_TRUST_LABEL_INFORMATION
    | ACCESS_FILTER_INFORMATION;
const MAX_DESCRIPTOR_BYTES: u32 = 65_536;
const MIN_DESCRIPTOR_BYTES: u32 = 20;

#[derive(PartialEq, Eq)]
pub(crate) struct FileAccessPolicy(Vec<u8>);

fn unverifiable_policy() -> io::Error {
    io::Error::new(
        io::ErrorKind::Unsupported,
        "cannot verify Windows file access policy",
    )
}

pub(crate) fn read_file_access_policy(file: &File) -> io::Result<FileAccessPolicy> {
    if file.metadata()?.file_attributes() & FILE_ATTRIBUTE_ENCRYPTED != 0 {
        // EFS protects bytes beyond the file descriptor; equal ACLs are not
        // proof of equal encryption access. Leave the original in place.
        return Err(unverifiable_policy());
    }
    let mut required = 0;
    // SAFETY: a sizing call with a live file and writable size output;
    // Windows does not write a descriptor into this empty buffer.
    let sized = unsafe {
        GetKernelObjectSecurity(
            file.as_raw_handle(),
            ACCESS_POLICY_INFORMATION,
            ptr::null_mut(),
            0,
            &mut required,
        )
    };
    if sized != 0 {
        return Err(unverifiable_policy());
    }
    let size_error = io::Error::last_os_error();
    if size_error.raw_os_error() != Some(ERROR_INSUFFICIENT_BUFFER as i32) {
        return Err(size_error);
    }
    if !(MIN_DESCRIPTOR_BYTES..=MAX_DESCRIPTOR_BYTES).contains(&required) {
        return Err(unverifiable_policy());
    }

    // DWORD-aligned storage; only the returned self-relative descriptor bytes
    // are compared. Zero initialization also excludes uninitialized padding.
    let size = required;
    let mut storage = vec![0_u32; (size as usize).div_ceil(size_of::<u32>())];
    let descriptor = storage.as_mut_ptr().cast();
    // SAFETY: storage is aligned and at least `size` bytes, and the API
    // borrows the original, still-open handle.
    if unsafe {
        GetKernelObjectSecurity(
            file.as_raw_handle(),
            ACCESS_POLICY_INFORMATION,
            descriptor,
            size,
            &mut required,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    if !(MIN_DESCRIPTOR_BYTES..=size).contains(&required) {
        return Err(unverifiable_policy());
    }

    let mut control = 0;
    let mut revision = 0;
    let mut dacl_present = 0;
    let mut dacl_defaulted = 0;
    let mut dacl = ptr::null_mut();
    // SAFETY: the bounded buffer contains a descriptor returned by the OS.
    // The accessor outputs are writable local variables; dacl is not read.
    let valid = unsafe {
        IsValidSecurityDescriptor(descriptor) != 0
            && GetSecurityDescriptorControl(descriptor, &mut control, &mut revision) != 0
            && GetSecurityDescriptorDacl(
                descriptor,
                &mut dacl_present,
                &mut dacl,
                &mut dacl_defaulted,
            ) != 0
    };
    if !valid
        || control & SE_SELF_RELATIVE == 0
        || control & SE_DACL_PRESENT == 0
        || dacl_present == 0
        || dacl.is_null()
    {
        return Err(unverifiable_policy());
    }
    // SAFETY: the validated byte count is within the initialized allocation.
    let bytes =
        unsafe { std::slice::from_raw_parts(storage.as_ptr().cast::<u8>(), required as usize) };
    Ok(FileAccessPolicy(bytes.to_vec()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn sibling_files_have_verifiable_matching_default_access_policies() {
        let root = crate::tests::temp_settings_dir();
        let first = root.join("first-fixture.txt");
        let second = root.join("second-fixture.txt");
        fs::write(&first, b"first").unwrap();
        fs::write(&second, b"second").unwrap();
        let first_policy = read_file_access_policy(&File::open(first).unwrap()).unwrap();
        let second_policy = read_file_access_policy(&File::open(second).unwrap()).unwrap();
        assert!(first_policy == second_policy);
        fs::remove_dir_all(root).unwrap();
    }
}
