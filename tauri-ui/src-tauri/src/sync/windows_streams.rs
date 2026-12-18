//! The copy engine transfers only the unnamed data stream. Reject files with
//! other streams (or an unverifiable stream list) rather than losing metadata.
use std::fs::File;
use std::io;
use std::os::windows::io::AsRawHandle;
use std::ptr::null_mut;
use windows_sys::Win32::Storage::FileSystem::{
    FileStreamInfo, GetFileInformationByHandleEx, GetVolumeInformationByHandleW,
};

// FILE_STREAM_INFO with inline name storage, aligned as required by Win32.
// We need only the first entry: more than one is already unsupported.
#[repr(C, align(8))]
#[derive(Default)]
struct StreamInfo {
    next: u32,
    name_bytes: u32,
    size: i64,
    allocation: i64,
    name: [u16; 32],
}

#[derive(Debug)]
pub(super) struct UnverifiedFileStreams;

impl std::fmt::Display for UnverifiedFileStreams {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("sync requires a verified unnamed data stream with no additional streams")
    }
}

impl std::error::Error for UnverifiedFileStreams {}

pub(super) fn require_unnamed_stream_only(file: &File) -> io::Result<()> {
    let mut stream = StreamInfo::default();
    let handle = file.as_raw_handle();
    // SAFETY: handle remains open; the buffer is aligned and exactly the provided size.
    let ok = unsafe {
        GetFileInformationByHandleEx(
            handle,
            FileStreamInfo,
            (&raw mut stream).cast(),
            size_of::<StreamInfo>() as u32,
        )
    };
    if ok != 0 {
        if stream.next == 0
            && stream.name_bytes == 14
            && stream.name[..7]
                .iter()
                .copied()
                .eq("::$DATA".encode_utf16())
        {
            return Ok(());
        }
    } else {
        // A FAT-style filesystem cannot have named streams. A failed query
        // alone does not establish that, so ask about this handle's volume.
        const FILE_NAMED_STREAMS: u32 = 0x0004_0000;
        let mut flags = 0;
        // SAFETY: only the flags output is requested; all other buffers are absent.
        let volume_ok = unsafe {
            GetVolumeInformationByHandleW(
                handle,
                null_mut(),
                0,
                null_mut(),
                null_mut(),
                &mut flags,
                null_mut(),
                0,
            )
        };
        if volume_ok != 0 && flags & FILE_NAMED_STREAMS == 0 {
            return Ok(());
        }
    }
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        UnverifiedFileStreams,
    ))
}
