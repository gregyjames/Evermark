use std::fmt;

use zeroize::Zeroize;

pub const KEY_LEN: usize = 32;

/// Best-effort process hardening against core dumps and debugger attachment.
pub fn harden_process() {
    #[cfg(unix)]
    unsafe {
        let zero = libc::rlimit {
            rlim_cur: 0,
            rlim_max: 0,
        };
        let _ = libc::setrlimit(libc::RLIMIT_CORE, &zero);

        #[cfg(all(target_os = "macos", not(debug_assertions)))]
        {
            let _ = libc::ptrace(libc::PT_DENY_ATTACH, 0, std::ptr::null_mut(), 0);
        }

        #[cfg(all(target_os = "linux", not(debug_assertions)))]
        {
            let _ = libc::prctl(libc::PR_SET_DUMPABLE, 0, 0, 0, 0);
        }
    }
}

#[cfg(windows)]
#[link(name = "kernel32")]
unsafe extern "system" {
    fn VirtualAlloc(
        lp_address: *mut std::ffi::c_void,
        dw_size: usize,
        fl_allocation_type: u32,
        fl_protect: u32,
    ) -> *mut std::ffi::c_void;
    fn VirtualFree(lp_address: *mut std::ffi::c_void, dw_size: usize, dw_free_type: u32) -> i32;
    fn VirtualLock(lp_address: *const std::ffi::c_void, dw_size: usize) -> i32;
    fn VirtualUnlock(lp_address: *const std::ffi::c_void, dw_size: usize) -> i32;
}

enum Backing {
    #[cfg(any(unix, windows))]
    Mapped {
        ptr: *mut u8,
        len: usize,
        locked: bool,
    },
    Heap(Box<[u8; KEY_LEN]>),
}

/// 32-byte key stored in a dedicated OS-mapped, memory-locked page when possible,
/// falling back to a zeroized heap buffer if OS mapping fails.
pub struct LockedKey {
    backing: Backing,
}

// SAFETY: `LockedKey` uniquely owns its mapped page or heap buffer, and exposes
// only `&self`/`&mut self` access matching normal Rust aliasing rules.
unsafe impl Send for LockedKey {}
unsafe impl Sync for LockedKey {}

impl LockedKey {
    pub fn zeroed() -> Self {
        #[cfg(unix)]
        {
            let raw_page = unsafe { libc::sysconf(libc::_SC_PAGESIZE) };
            let page_size = if raw_page > 0 {
                (raw_page as usize).max(4096)
            } else {
                4096
            };
            let ptr = unsafe {
                libc::mmap(
                    std::ptr::null_mut(),
                    page_size,
                    libc::PROT_READ | libc::PROT_WRITE,
                    libc::MAP_PRIVATE | libc::MAP_ANON,
                    -1,
                    0,
                )
            };
            if ptr != libc::MAP_FAILED {
                let locked = unsafe { libc::mlock(ptr, page_size) } == 0;
                #[cfg(target_os = "linux")]
                unsafe {
                    let _ = libc::madvise(ptr, page_size, libc::MADV_DONTDUMP);
                }
                return Self {
                    backing: Backing::Mapped {
                        ptr: ptr.cast::<u8>(),
                        len: page_size,
                        locked,
                    },
                };
            }
        }

        #[cfg(windows)]
        {
            const MEM_COMMIT_RESERVE: u32 = 0x3000;
            const PAGE_READWRITE: u32 = 0x04;
            let len = 4096usize;
            let ptr = unsafe {
                VirtualAlloc(
                    std::ptr::null_mut(),
                    len,
                    MEM_COMMIT_RESERVE,
                    PAGE_READWRITE,
                )
            };
            if !ptr.is_null() {
                let locked = unsafe { VirtualLock(ptr, len) } != 0;
                return Self {
                    backing: Backing::Mapped {
                        ptr: ptr.cast::<u8>(),
                        len,
                        locked,
                    },
                };
            }
        }

        Self {
            backing: Backing::Heap(Box::new([0u8; KEY_LEN])),
        }
    }

    pub fn as_bytes(&self) -> &[u8; KEY_LEN] {
        match &self.backing {
            #[cfg(any(unix, windows))]
            Backing::Mapped { ptr, .. } => unsafe { &*(*ptr).cast::<[u8; KEY_LEN]>() },
            Backing::Heap(buf) => buf,
        }
    }

    pub fn as_slice(&self) -> &[u8] {
        self.as_bytes().as_slice()
    }

    pub fn as_mut(&mut self) -> &mut [u8; KEY_LEN] {
        match &mut self.backing {
            #[cfg(any(unix, windows))]
            Backing::Mapped { ptr, .. } => unsafe { &mut *(*ptr).cast::<[u8; KEY_LEN]>() },
            Backing::Heap(buf) => buf,
        }
    }
}

impl Clone for LockedKey {
    fn clone(&self) -> Self {
        let mut copy = Self::zeroed();
        copy.as_mut().copy_from_slice(self.as_bytes());
        copy
    }
}

impl Drop for LockedKey {
    fn drop(&mut self) {
        self.as_mut().zeroize();
        #[cfg(unix)]
        if let Backing::Mapped { ptr, len, locked } = self.backing {
            unsafe {
                if locked {
                    let _ = libc::munlock(ptr.cast::<libc::c_void>(), len);
                }
                let _ = libc::munmap(ptr.cast::<libc::c_void>(), len);
            }
        }
        #[cfg(windows)]
        if let Backing::Mapped { ptr, len, locked } = self.backing {
            const MEM_RELEASE: u32 = 0x8000;
            unsafe {
                if locked {
                    let _ = VirtualUnlock(ptr.cast::<std::ffi::c_void>(), len);
                }
                let _ = VirtualFree(ptr.cast::<std::ffi::c_void>(), 0, MEM_RELEASE);
            }
        }
    }
}

impl fmt::Debug for LockedKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("LockedKey([REDACTED])")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locked_key_write_read_clone_and_debug_redaction() {
        let mut key = LockedKey::zeroed();
        let secret = [0x5Au8; KEY_LEN];
        key.as_mut().copy_from_slice(&secret);
        assert_eq!(key.as_bytes(), &secret);
        assert_eq!(key.as_slice(), secret.as_slice());

        let mut cloned = key.clone();
        assert_eq!(cloned.as_bytes(), &secret);
        cloned.as_mut()[0] ^= 0xFF;
        assert_eq!(key.as_bytes()[0], 0x5A);
        assert_eq!(cloned.as_bytes()[0], 0xA5);

        let dbg = format!("{key:?}");
        assert_eq!(dbg, "LockedKey([REDACTED])");
        assert!(!dbg.contains("5a"));
        assert!(!dbg.contains("90"));
    }

    #[cfg(unix)]
    #[test]
    fn harden_process_disables_core_dumps_on_unix() {
        harden_process();
        let mut lim = libc::rlimit {
            rlim_cur: 1,
            rlim_max: 1,
        };
        let rc = unsafe { libc::getrlimit(libc::RLIMIT_CORE, &mut lim) };
        assert_eq!(rc, 0);
        assert_eq!(lim.rlim_cur, 0);
    }
}
