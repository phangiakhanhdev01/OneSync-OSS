use std::ffi::c_void;
use std::io::{self, Read};
use std::path::Path;
use std::ptr;
use std::sync::OnceLock;

type AlgorithmHandle = *mut c_void;
type HashHandle = *mut c_void;

const SHA256_ALGORITHM: [u16; 7] = [83, 72, 65, 50, 53, 54, 0];
const OBJECT_LENGTH_PROPERTY: [u16; 13] =
    [79, 98, 106, 101, 99, 116, 76, 101, 110, 103, 116, 104, 0];

#[link(name = "bcrypt")]
unsafe extern "system" {
    fn BCryptOpenAlgorithmProvider(
        algorithm: *mut AlgorithmHandle,
        algorithm_id: *const u16,
        implementation: *const u16,
        flags: u32,
    ) -> i32;
    fn BCryptGetProperty(
        object: *mut c_void,
        property: *const u16,
        output: *mut u8,
        output_length: u32,
        result_length: *mut u32,
        flags: u32,
    ) -> i32;
    fn BCryptCloseAlgorithmProvider(algorithm: AlgorithmHandle, flags: u32) -> i32;
    fn BCryptCreateHash(
        algorithm: AlgorithmHandle,
        hash: *mut HashHandle,
        hash_object: *mut u8,
        hash_object_length: u32,
        secret: *mut u8,
        secret_length: u32,
        flags: u32,
    ) -> i32;
    fn BCryptHashData(hash: HashHandle, input: *mut u8, input_length: u32, flags: u32) -> i32;
    fn BCryptFinishHash(hash: HashHandle, output: *mut u8, output_length: u32, flags: u32) -> i32;
    fn BCryptDestroyHash(hash: HashHandle) -> i32;
}

struct HashObject(HashHandle);

impl Drop for HashObject {
    fn drop(&mut self) {
        unsafe {
            let _ = BCryptDestroyHash(self.0);
        }
    }
}

fn check_status(status: i32, operation: &str) -> io::Result<()> {
    if status >= 0 {
        Ok(())
    } else {
        Err(io::Error::other(format!(
            "{operation} failed with NTSTATUS 0x{:08X}",
            status as u32
        )))
    }
}

fn sha256_algorithm_provider() -> io::Result<(AlgorithmHandle, u32)> {
    // Provider setup and its immutable workspace-size property are shared by every file hash.
    static PROVIDER: OnceLock<Result<(usize, u32), String>> = OnceLock::new();
    match PROVIDER.get_or_init(|| {
        let mut algorithm_handle = ptr::null_mut();
        let status = unsafe {
            BCryptOpenAlgorithmProvider(
                &mut algorithm_handle,
                SHA256_ALGORITHM.as_ptr(),
                ptr::null(),
                0,
            )
        };
        if status < 0 {
            return Err(format!(
                "BCryptOpenAlgorithmProvider failed with NTSTATUS 0x{:08X}",
                status as u32
            ));
        }
        let mut hash_object_length = 0_u32;
        let mut property_result_length = 0_u32;
        let property_status = unsafe {
            BCryptGetProperty(
                algorithm_handle,
                OBJECT_LENGTH_PROPERTY.as_ptr(),
                (&mut hash_object_length as *mut u32).cast(),
                std::mem::size_of::<u32>() as u32,
                &mut property_result_length,
                0,
            )
        };
        if property_status < 0 {
            let _ = unsafe { BCryptCloseAlgorithmProvider(algorithm_handle, 0) };
            return Err(format!(
                "BCryptGetProperty(BCRYPT_OBJECT_LENGTH) failed with NTSTATUS 0x{:08X}",
                property_status as u32
            ));
        }
        if property_result_length != std::mem::size_of::<u32>() as u32 {
            let _ = unsafe { BCryptCloseAlgorithmProvider(algorithm_handle, 0) };
            return Err("BCryptGetProperty returned an invalid object length".to_owned());
        }

        Ok((algorithm_handle as usize, hash_object_length))
    }) {
        Ok((handle, object_length)) => Ok((*handle as AlgorithmHandle, *object_length)),
        Err(message) => Err(io::Error::other(message.clone())),
    }
}

pub(super) fn hash_file(path: impl AsRef<Path>) -> io::Result<[u8; 32]> {
    let path = std::path::absolute(path)?;
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::from(io::ErrorKind::InvalidInput))?;
    let _guard = crate::file_boundary::guard_directory(parent, None)?;
    let mut file = crate::file_boundary::open_plain_file(&path, false)?;
    let (algorithm, hash_object_length) = sha256_algorithm_provider()?;
    let mut hash_storage = vec![0_u8; hash_object_length as usize];
    let mut hash_handle = ptr::null_mut();
    check_status(
        unsafe {
            BCryptCreateHash(
                algorithm,
                &mut hash_handle,
                hash_storage.as_mut_ptr(),
                hash_object_length,
                ptr::null_mut(),
                0,
                0,
            )
        },
        "BCryptCreateHash",
    )?;
    let hash = HashObject(hash_handle);

    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let bytes_read = file.read(&mut buffer)?;
        if bytes_read == 0 {
            break;
        }
        check_status(
            unsafe { BCryptHashData(hash.0, buffer.as_mut_ptr(), bytes_read as u32, 0) },
            "BCryptHashData",
        )?;
    }

    let mut digest = [0_u8; 32];
    check_status(
        unsafe { BCryptFinishHash(hash.0, digest.as_mut_ptr(), digest.len() as u32, 0) },
        "BCryptFinishHash",
    )?;
    Ok(digest)
}
