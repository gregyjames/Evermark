use std::fs::{self, File, OpenOptions};
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use flate2::Compression;
use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use rusqlite::{Connection, MAIN_DB};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::db;
use crate::error::AppError;
use crate::memlock::LockedKey;

const MAGIC_V1: &[u8; 8] = b"BMKENC01";
const MAGIC_V2: &[u8; 8] = b"BMKENC02";
const MAGIC_V3: &[u8; 8] = b"BMKENC03";
const MAGIC_V4: &[u8; 8] = b"BMKENC04";
const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 24;
const LEGACY_HEADER_LEN: usize = MAGIC_V3.len() + SALT_LEN + NONCE_LEN;
const V4_PARAMS_LEN: usize = 4 + 4 + 4;
const V4_HEADER_LEN: usize = MAGIC_V4.len() + V4_PARAMS_LEN + SALT_LEN + NONCE_LEN;
const PADDING_BLOCK_BYTES: usize = 4096;
const MAX_KEYFILE_BYTES: u64 = 1024 * 1024;
pub const MIN_NEW_PASSPHRASE_LEN: usize = 12;

const MIN_ARGON2_M_COST_KIB: u32 = 8 * 1024;
const MAX_ARGON2_M_COST_KIB: u32 = 512 * 1024;
const MIN_ARGON2_T_COST: u32 = 1;
const MAX_ARGON2_T_COST: u32 = 20;
const MIN_ARGON2_P_COST: u32 = 1;
const MAX_ARGON2_P_COST: u32 = 16;
const KEY_LEN: usize = 32;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct KdfParams {
    pub m_cost_kib: u32,
    pub t_cost: u32,
    pub p_cost: u32,
}

impl KdfParams {
    /// Pinned to argon2 0.6's defaults so legacy v1/v2/v3 vaults remain decryptable.
    pub const LEGACY: Self = Self {
        m_cost_kib: 19 * 1024,
        t_cost: 2,
        p_cost: 1,
    };

    /// Stronger default parameters for new BMKENC04 vaults.
    pub const V4_DEFAULT: Self = Self {
        m_cost_kib: 64 * 1024,
        t_cost: 3,
        p_cost: 1,
    };

    pub fn validate(&self) -> Result<(), AppError> {
        if !(MIN_ARGON2_M_COST_KIB..=MAX_ARGON2_M_COST_KIB).contains(&self.m_cost_kib) {
            return Err(AppError::InvalidInput(format!(
                "Invalid KDF memory cost: {} KiB.",
                self.m_cost_kib
            )));
        }
        if !(MIN_ARGON2_T_COST..=MAX_ARGON2_T_COST).contains(&self.t_cost) {
            return Err(AppError::InvalidInput(format!(
                "Invalid KDF time cost: {}.",
                self.t_cost
            )));
        }
        if !(MIN_ARGON2_P_COST..=MAX_ARGON2_P_COST).contains(&self.p_cost) {
            return Err(AppError::InvalidInput(format!(
                "Invalid KDF parallelism: {}.",
                self.p_cost
            )));
        }
        Ok(())
    }
}

fn argon2_kdf(params: KdfParams) -> Result<Argon2<'static>, AppError> {
    params.validate()?;
    let argon2_params = Params::new(
        params.m_cost_kib,
        params.t_cost,
        params.p_cost,
        Some(KEY_LEN),
    )
    .map_err(|e| AppError::InvalidInput(format!("Invalid KDF parameters: {e}")))?;
    Ok(Argon2::new(
        Algorithm::Argon2id,
        Version::V0x13,
        argon2_params,
    ))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum FormatVersion {
    V1,
    V2,
    V3,
    V4,
}

#[derive(Clone, Copy, Debug)]
pub struct DecryptOptions {
    pub allow_legacy_unauthenticated: bool,
}

impl Default for DecryptOptions {
    fn default() -> Self {
        Self {
            allow_legacy_unauthenticated: true,
        }
    }
}

pub fn validate_new_passphrase(passphrase: &str) -> Result<(), AppError> {
    if passphrase.is_empty() {
        return Err(AppError::InvalidInput(
            "Passphrase cannot be empty.".to_string(),
        ));
    }
    if passphrase.chars().count() < MIN_NEW_PASSPHRASE_LEN {
        return Err(AppError::InvalidInput(format!(
            "Passphrase must be at least {MIN_NEW_PASSPHRASE_LEN} characters long."
        )));
    }
    Ok(())
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    std::hint::black_box(diff) == 0
}

pub fn load_keyfile_hash(path: &Path) -> Result<Zeroizing<[u8; 32]>, AppError> {
    let meta = fs::metadata(path)
        .map_err(|e| AppError::InvalidInput(format!("Could not read keyfile: {e}")))?;
    if meta.len() == 0 {
        return Err(AppError::InvalidInput(
            "Keyfile cannot be empty.".to_string(),
        ));
    }
    if meta.len() > MAX_KEYFILE_BYTES {
        return Err(AppError::InvalidInput(
            "Keyfile must be 1 MB or smaller.".to_string(),
        ));
    }
    let bytes = Zeroizing::new(fs::read(path)?);
    let digest: [u8; 32] = Sha256::digest(bytes.as_slice()).into();
    Ok(Zeroizing::new(digest))
}

pub fn generate_keyfile(path: &Path) -> Result<(), AppError> {
    let mut bytes = Zeroizing::new([0u8; 64]);
    getrandom::fill(bytes.as_mut())
        .map_err(|e| AppError::InvalidInput(format!("Random generation failed: {e}")))?;

    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }

    let mut file = match opts.open(path) {
        Ok(file) => file,
        Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
            return Err(AppError::InvalidInput(
                "Keyfile already exists. Choose a new file path to avoid overwriting an existing keyfile."
                    .to_string(),
            ));
        }
        Err(err) => return Err(err.into()),
    };

    let write_res = file
        .write_all(bytes.as_slice())
        .and_then(|()| file.sync_all());
    drop(file);
    if let Err(err) = write_res {
        let _ = fs::remove_file(path);
        return Err(err.into());
    }
    Ok(())
}

fn combine_secret(passphrase: &str, keyfile_hash: Option<&[u8; 32]>) -> Zeroizing<Vec<u8>> {
    match keyfile_hash {
        None => Zeroizing::new(passphrase.as_bytes().to_vec()),
        Some(kf) => {
            let mut hasher = Sha256::new();
            hasher.update(b"evermark-kdf-v4-keyfile\0");
            hasher.update((passphrase.len() as u64).to_le_bytes());
            hasher.update(passphrase.as_bytes());
            hasher.update(kf);
            let digest = Zeroizing::new(<[u8; 32]>::from(hasher.finalize()));
            Zeroizing::new(digest.to_vec())
        }
    }
}

pub fn is_encrypted_file(path: &Path) -> Result<bool, AppError> {
    if !path.exists() {
        return Ok(false);
    }
    let mut file = File::open(path)?;
    let mut buf = [0u8; 8];
    let n = file.read(&mut buf)?;
    Ok(n == MAGIC_V4.len()
        && (&buf == MAGIC_V4 || &buf == MAGIC_V3 || &buf == MAGIC_V2 || &buf == MAGIC_V1))
}

const AUTO_VACUUM_MIN_FREELIST_PAGES: i64 = 64;

#[derive(Clone)]
pub struct DerivedKey {
    params: KdfParams,
    salt: Zeroizing<[u8; SALT_LEN]>,
    key: LockedKey,
}

impl std::fmt::Debug for DerivedKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DerivedKey")
            .field("params", &self.params)
            .field("salt", &"[REDACTED]")
            .field("key", &self.key)
            .finish()
    }
}

impl DerivedKey {
    #[cfg(test)]
    pub fn derive_new(passphrase: &str) -> Result<Self, AppError> {
        Self::derive_new_with_keyfile(passphrase, None)
    }

    pub fn derive_new_with_keyfile(
        passphrase: &str,
        keyfile_hash: Option<&[u8; 32]>,
    ) -> Result<Self, AppError> {
        if passphrase.is_empty() {
            return Err(AppError::InvalidInput(
                "Passphrase cannot be empty.".to_string(),
            ));
        }
        let mut salt = [0u8; SALT_LEN];
        getrandom::fill(&mut salt)
            .map_err(|e| AppError::InvalidInput(format!("Random generation failed: {e}")))?;
        Self::derive_with_params(passphrase, keyfile_hash, salt, KdfParams::V4_DEFAULT)
    }

    #[cfg(test)]
    pub fn derive_with_salt(passphrase: &str, salt: [u8; SALT_LEN]) -> Result<Self, AppError> {
        Self::derive_with_params(passphrase, None, salt, KdfParams::LEGACY)
    }

    pub fn derive_with_params(
        passphrase: &str,
        keyfile_hash: Option<&[u8; 32]>,
        salt: [u8; SALT_LEN],
        params: KdfParams,
    ) -> Result<Self, AppError> {
        let secret = combine_secret(passphrase, keyfile_hash);
        let mut key = LockedKey::zeroed();
        argon2_kdf(params)?
            .hash_password_into(secret.as_slice(), &salt, key.as_mut())
            .map_err(|e| AppError::InvalidInput(format!("Key derivation failed: {e}")))?;
        Ok(Self {
            params,
            salt: Zeroizing::new(salt),
            key,
        })
    }

    pub fn verify_credentials(
        &self,
        passphrase: &str,
        keyfile_hash: Option<&[u8; 32]>,
    ) -> Result<bool, AppError> {
        if passphrase.is_empty() {
            return Ok(false);
        }
        let candidate =
            Self::derive_with_params(passphrase, keyfile_hash, *self.salt, self.params)?;
        Ok(constant_time_eq(
            candidate.key.as_slice(),
            self.key.as_slice(),
        ))
    }

    #[cfg(test)]
    pub fn params(&self) -> KdfParams {
        self.params
    }

    #[cfg(test)]
    pub fn salt(&self) -> &[u8; SALT_LEN] {
        &self.salt
    }
}

pub fn encrypt_bytes_with_key(plaintext: &[u8], derived: &DerivedKey) -> Result<Vec<u8>, AppError> {
    let mut nonce_bytes = [0u8; NONCE_LEN];
    getrandom::fill(&mut nonce_bytes)
        .map_err(|e| AppError::InvalidInput(format!("Random generation failed: {e}")))?;

    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
    encoder
        .write_all(plaintext)
        .map_err(|e| AppError::InvalidInput(format!("Compression failed: {e}")))?;
    let compressed = Zeroizing::new(
        encoder
            .finish()
            .map_err(|e| AppError::InvalidInput(format!("Compression failed: {e}")))?,
    );
    let compressed_len = u32::try_from(compressed.len())
        .map_err(|_| AppError::InvalidInput("Encrypted payload is too large.".to_string()))?;

    let unpadded_len = 4usize
        .checked_add(compressed.len())
        .ok_or_else(|| AppError::InvalidInput("Encrypted payload is too large.".to_string()))?;
    let padded_len = unpadded_len
        .div_ceil(PADDING_BLOCK_BYTES)
        .max(1)
        .checked_mul(PADDING_BLOCK_BYTES)
        .ok_or_else(|| AppError::InvalidInput("Encrypted payload is too large.".to_string()))?;

    let mut padded = Zeroizing::new(vec![0u8; padded_len]);
    padded[..4].copy_from_slice(&compressed_len.to_le_bytes());
    padded[4..4 + compressed.len()].copy_from_slice(compressed.as_slice());

    let mut header = [0u8; V4_HEADER_LEN];
    header[..8].copy_from_slice(MAGIC_V4);
    header[8..12].copy_from_slice(&derived.params.m_cost_kib.to_le_bytes());
    header[12..16].copy_from_slice(&derived.params.t_cost.to_le_bytes());
    header[16..20].copy_from_slice(&derived.params.p_cost.to_le_bytes());
    header[20..20 + SALT_LEN].copy_from_slice(derived.salt.as_slice());
    header[20 + SALT_LEN..V4_HEADER_LEN].copy_from_slice(&nonce_bytes);

    let cipher = XChaCha20Poly1305::new(derived.key.as_bytes().into());
    let nonce = XNonce::from(nonce_bytes);
    let ciphertext = cipher
        .encrypt(
            &nonce,
            Payload {
                msg: padded.as_slice(),
                aad: &header,
            },
        )
        .map_err(|_| AppError::InvalidInput("Encryption failed.".to_string()))?;

    let mut out = Vec::with_capacity(V4_HEADER_LEN + ciphertext.len());
    out.extend_from_slice(&header);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

#[cfg(test)]
pub fn encrypt_bytes(plaintext: &[u8], passphrase: &str) -> Result<Vec<u8>, AppError> {
    let derived = DerivedKey::derive_new(passphrase)?;
    encrypt_bytes_with_key(plaintext, &derived)
}

fn read_u32_le(bytes: &[u8]) -> u32 {
    u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
}

pub fn decrypt_bytes_with_options(
    data: &[u8],
    passphrase: &str,
    keyfile_hash: Option<&[u8; 32]>,
    options: DecryptOptions,
) -> Result<(Zeroizing<Vec<u8>>, DerivedKey, bool), AppError> {
    if data.len() < LEGACY_HEADER_LEN {
        return Err(AppError::InvalidInput(
            "File is not a valid encrypted bookmarks database.".to_string(),
        ));
    }
    let magic = &data[..8];
    let version = if magic == MAGIC_V4 {
        FormatVersion::V4
    } else if magic == MAGIC_V3 {
        FormatVersion::V3
    } else if magic == MAGIC_V2 {
        FormatVersion::V2
    } else if magic == MAGIC_V1 {
        FormatVersion::V1
    } else {
        return Err(AppError::InvalidInput(
            "File is not a valid encrypted bookmarks database.".to_string(),
        ));
    };

    if matches!(version, FormatVersion::V1 | FormatVersion::V2)
        && !options.allow_legacy_unauthenticated
    {
        return Err(AppError::InvalidInput(
            "This vault uses a legacy unauthenticated format (v1/v2). Disable 'Strict vault format' in Settings to unlock and upgrade it."
                .to_string(),
        ));
    }

    if version == FormatVersion::V4 {
        if data.len() < V4_HEADER_LEN {
            return Err(AppError::InvalidInput(
                "File is not a valid encrypted bookmarks database.".to_string(),
            ));
        }
        let header = &data[..V4_HEADER_LEN];
        let params = KdfParams {
            m_cost_kib: read_u32_le(&header[8..12]),
            t_cost: read_u32_le(&header[12..16]),
            p_cost: read_u32_le(&header[16..20]),
        };
        params.validate()?;
        let mut salt = [0u8; SALT_LEN];
        salt.copy_from_slice(&header[20..20 + SALT_LEN]);
        let nonce = XNonce::try_from(&header[20 + SALT_LEN..V4_HEADER_LEN])
            .map_err(|_| AppError::InvalidInput("Invalid nonce length.".to_string()))?;
        let ciphertext = &data[V4_HEADER_LEN..];

        let derived = DerivedKey::derive_with_params(passphrase, keyfile_hash, salt, params)?;
        let cipher = XChaCha20Poly1305::new(derived.key.as_bytes().into());
        let decrypted = Zeroizing::new(
            cipher
                .decrypt(
                    &nonce,
                    Payload {
                        msg: ciphertext,
                        aad: header,
                    },
                )
                .map_err(|_| {
                    AppError::InvalidInput("Incorrect passphrase or keyfile.".to_string())
                })?,
        );
        if decrypted.len() < 4 {
            return Err(AppError::InvalidInput(
                "Encrypted payload is corrupted.".to_string(),
            ));
        }
        let compressed_len = read_u32_le(&decrypted[..4]) as usize;
        let payload_end = 4usize
            .checked_add(compressed_len)
            .ok_or_else(|| AppError::InvalidInput("Encrypted payload is corrupted.".to_string()))?;
        if payload_end > decrypted.len() {
            return Err(AppError::InvalidInput(
                "Encrypted payload is corrupted.".to_string(),
            ));
        }
        let mut decoder = ZlibDecoder::new(Cursor::new(&decrypted[4..payload_end]));
        let mut plaintext = Zeroizing::new(Vec::new());
        decoder
            .read_to_end(&mut plaintext)
            .map_err(|e| AppError::InvalidInput(format!("Decompression failed: {e}")))?;
        return Ok((plaintext, derived, false));
    }

    if keyfile_hash.is_some() {
        return Err(AppError::InvalidInput(
            "Legacy vaults do not use a keyfile. Clear the keyfile to unlock and upgrade."
                .to_string(),
        ));
    }

    let header = &data[..LEGACY_HEADER_LEN];
    let mut salt = [0u8; SALT_LEN];
    let salt_start = MAGIC_V3.len();
    let nonce_start = salt_start + SALT_LEN;
    salt.copy_from_slice(&header[salt_start..nonce_start]);
    let nonce = XNonce::try_from(&header[nonce_start..LEGACY_HEADER_LEN])
        .map_err(|_| AppError::InvalidInput("Invalid nonce length.".to_string()))?;
    let ciphertext = &data[LEGACY_HEADER_LEN..];

    let derived_legacy = DerivedKey::derive_with_params(passphrase, None, salt, KdfParams::LEGACY)?;
    let cipher = XChaCha20Poly1305::new(derived_legacy.key.as_bytes().into());
    let decrypted_bytes = match version {
        FormatVersion::V3 => cipher.decrypt(
            &nonce,
            Payload {
                msg: ciphertext,
                aad: header,
            },
        ),
        FormatVersion::V2 | FormatVersion::V1 => cipher.decrypt(&nonce, ciphertext),
        FormatVersion::V4 => unreachable!(),
    }
    .map_err(|_| AppError::InvalidInput("Incorrect passphrase.".to_string()))?;
    let decrypted = Zeroizing::new(decrypted_bytes);

    let plaintext = match version {
        FormatVersion::V3 | FormatVersion::V2 => {
            let mut decoder = ZlibDecoder::new(Cursor::new(decrypted.as_slice()));
            let mut out = Zeroizing::new(Vec::new());
            decoder
                .read_to_end(&mut out)
                .map_err(|e| AppError::InvalidInput(format!("Decompression failed: {e}")))?;
            out
        }
        FormatVersion::V1 => decrypted,
        FormatVersion::V4 => unreachable!(),
    };

    let upgraded_key = DerivedKey::derive_new_with_keyfile(passphrase, None)?;
    Ok((plaintext, upgraded_key, true))
}

#[cfg(test)]
pub fn decrypt_bytes_with_key(
    data: &[u8],
    passphrase: &str,
) -> Result<(Zeroizing<Vec<u8>>, DerivedKey), AppError> {
    let (plaintext, derived, _) =
        decrypt_bytes_with_options(data, passphrase, None, DecryptOptions::default())?;
    Ok((plaintext, derived))
}

#[cfg(test)]
pub fn decrypt_bytes(data: &[u8], passphrase: &str) -> Result<Vec<u8>, AppError> {
    let (plaintext, _) = decrypt_bytes_with_key(data, passphrase)?;
    Ok(plaintext.to_vec())
}

pub fn atomic_write(path: &Path, data: &[u8]) -> Result<(), AppError> {
    const MAX_ATTEMPTS: usize = 32;
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("bookmarks.db");

    let (tmp_path, mut file) = {
        let mut attempt = 0;
        loop {
            let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
            let candidate = parent.join(format!(".{file_name}.{}.{}.tmp", std::process::id(), seq));
            let mut opts = OpenOptions::new();
            opts.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600);
            }
            match opts.open(&candidate) {
                Ok(file) => break (candidate, file),
                Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                    attempt += 1;
                    if attempt >= MAX_ATTEMPTS {
                        return Err(err.into());
                    }
                }
                Err(err) => return Err(err.into()),
            }
        }
    };

    let write_res = file.write_all(data).and_then(|()| file.sync_all());
    drop(file);
    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err.into());
    }
    if let Err(err) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err.into());
    }
    Ok(())
}

pub fn sqlite_sidecar_paths(db_path: &Path) -> [PathBuf; 3] {
    ["-wal", "-shm", "-journal"].map(|suffix| {
        let mut os = db_path.as_os_str().to_os_string();
        os.push(suffix);
        PathBuf::from(os)
    })
}

pub fn remove_sqlite_sidecars(db_path: &Path) {
    for sidecar in sqlite_sidecar_paths(db_path) {
        if sidecar.symlink_metadata().is_ok() {
            let _ = fs::remove_file(&sidecar);
        }
    }
}

pub fn load_sqlite_from_bytes(plaintext: &[u8]) -> Result<Connection, AppError> {
    load_sqlite_from_bytes_with_dirty(plaintext).map(|(conn, _)| conn)
}

pub fn load_sqlite_from_bytes_with_dirty(plaintext: &[u8]) -> Result<(Connection, bool), AppError> {
    let mut conn = Connection::open_in_memory()?;
    conn.deserialize_read_exact(MAIN_DB, Cursor::new(plaintext), plaintext.len(), false)?;
    let dirty = db::init_db_with_dirty(&conn)?;
    Ok((conn, dirty))
}

pub fn serialize_sqlite_bytes(conn: &mut Connection) -> Result<Zeroizing<Vec<u8>>, AppError> {
    let freelist: i64 = conn
        .query_row("PRAGMA freelist_count;", [], |r| r.get(0))
        .unwrap_or(0);
    if freelist >= AUTO_VACUUM_MIN_FREELIST_PAGES {
        let page_count: i64 = conn
            .query_row("PRAGMA page_count;", [], |r| r.get(0))
            .unwrap_or(0);
        if page_count > 0 && freelist * 4 >= page_count {
            let _ = conn.execute_batch("VACUUM;");
        }
    }
    let data = conn.serialize(MAIN_DB)?;
    Ok(Zeroizing::new(data.to_vec()))
}

pub fn open_encrypted_connection_with_options(
    path: &Path,
    passphrase: &str,
    keyfile_hash: Option<&[u8; 32]>,
    options: DecryptOptions,
) -> Result<(Connection, DerivedKey, bool), AppError> {
    let raw = fs::read(path)?;
    let (plaintext, derived, needs_upgrade) =
        decrypt_bytes_with_options(&raw, passphrase, keyfile_hash, options)?;
    let (conn, dirty) = load_sqlite_from_bytes_with_dirty(plaintext.as_slice())?;
    Ok((conn, derived, needs_upgrade || dirty))
}

#[cfg(test)]
pub fn open_encrypted_connection_with_key(
    path: &Path,
    passphrase: &str,
) -> Result<(Connection, DerivedKey, bool), AppError> {
    open_encrypted_connection_with_options(path, passphrase, None, DecryptOptions::default())
}

#[cfg(test)]
pub fn open_encrypted_connection(path: &Path, passphrase: &str) -> Result<Connection, AppError> {
    let (conn, _, _) = open_encrypted_connection_with_key(path, passphrase)?;
    Ok(conn)
}

#[cfg(test)]
pub fn save_encrypted_connection_with_key(
    conn: &mut Connection,
    path: &Path,
    derived: &DerivedKey,
) -> Result<(), AppError> {
    let plaintext = serialize_sqlite_bytes(conn)?;
    let encrypted = encrypt_bytes_with_key(plaintext.as_slice(), derived)?;
    atomic_write(path, &encrypted)
}

#[cfg(test)]
pub fn save_encrypted_connection(
    conn: &mut Connection,
    path: &Path,
    passphrase: &str,
) -> Result<(), AppError> {
    let derived = DerivedKey::derive_new(passphrase)?;
    save_encrypted_connection_with_key(conn, path, &derived)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{self, CreateBookmarkInput};

    #[test]
    fn encrypt_and_decrypt_roundtrip() {
        let msg = b"hello bookmarks secret";
        let enc = encrypt_bytes(msg, "correct horse battery staple").unwrap();
        assert_eq!(&enc[..MAGIC_V4.len()], MAGIC_V4);
        assert_ne!(&enc[V4_HEADER_LEN..], msg);
        let dec = decrypt_bytes(&enc, "correct horse battery staple").unwrap();
        assert_eq!(dec, msg);
    }

    #[test]
    fn decrypt_supports_legacy_v2_compressed_without_aad() {
        let msg = b"legacy v2 compressed bookmarks payload";
        let passphrase = "legacy-v2-password";
        let salt = [9u8; SALT_LEN];
        let nonce_bytes = [5u8; NONCE_LEN];
        let derived = DerivedKey::derive_with_salt(passphrase, salt).unwrap();

        let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(msg).unwrap();
        let compressed = encoder.finish().unwrap();

        let cipher = XChaCha20Poly1305::new(derived.key.as_bytes().into());
        let ct = cipher
            .encrypt(&XNonce::from(nonce_bytes), compressed.as_slice())
            .unwrap();
        let mut legacy = Vec::with_capacity(LEGACY_HEADER_LEN + ct.len());
        legacy.extend_from_slice(MAGIC_V2);
        legacy.extend_from_slice(&salt);
        legacy.extend_from_slice(&nonce_bytes);
        legacy.extend_from_slice(&ct);

        let dec = decrypt_bytes(&legacy, passphrase).unwrap();
        assert_eq!(dec, msg);

        let strict = decrypt_bytes_with_options(
            &legacy,
            passphrase,
            None,
            DecryptOptions {
                allow_legacy_unauthenticated: false,
            },
        );
        assert!(strict.is_err());
    }

    #[test]
    fn decrypt_v3_rejects_header_downgrade_or_tampering() {
        let passphrase = "header-aad-password";
        let salt = [11u8; SALT_LEN];
        let nonce_bytes = [7u8; NONCE_LEN];
        let derived = DerivedKey::derive_with_salt(passphrase, salt).unwrap();
        let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(b"secret payload").unwrap();
        let compressed = encoder.finish().unwrap();

        let mut header = [0u8; LEGACY_HEADER_LEN];
        header[..MAGIC_V3.len()].copy_from_slice(MAGIC_V3);
        header[MAGIC_V3.len()..MAGIC_V3.len() + SALT_LEN].copy_from_slice(&salt);
        header[MAGIC_V3.len() + SALT_LEN..LEGACY_HEADER_LEN].copy_from_slice(&nonce_bytes);

        let cipher = XChaCha20Poly1305::new(derived.key.as_bytes().into());
        let ct = cipher
            .encrypt(
                &XNonce::from(nonce_bytes),
                Payload {
                    msg: compressed.as_slice(),
                    aad: &header,
                },
            )
            .unwrap();
        let mut enc = Vec::with_capacity(LEGACY_HEADER_LEN + ct.len());
        enc.extend_from_slice(&header);
        enc.extend_from_slice(&ct);

        // Downgrading the magic header from BMKENC03 to BMKENC02 must fail.
        let mut downgraded = enc.clone();
        downgraded[..MAGIC_V2.len()].copy_from_slice(MAGIC_V2);
        assert!(decrypt_bytes(&downgraded, passphrase).is_err());

        // Flipping a salt byte in the header must fail AEAD verification.
        let mut tampered_salt = enc.clone();
        tampered_salt[MAGIC_V3.len()] ^= 0x01;
        assert!(decrypt_bytes(&tampered_salt, passphrase).is_err());

        // Legacy v3 vaults must reject an attached keyfile rather than binding upgrade to it.
        let dummy_kf = [0xAAu8; 32];
        assert!(
            decrypt_bytes_with_options(
                &enc,
                passphrase,
                Some(&dummy_kf),
                DecryptOptions::default()
            )
            .is_err()
        );

        // Valid v3 decrypts even in strict mode and flags upgrade to v4.
        let (pt, upgraded_key, needs_upgrade) = decrypt_bytes_with_options(
            &enc,
            passphrase,
            None,
            DecryptOptions {
                allow_legacy_unauthenticated: false,
            },
        )
        .unwrap();
        assert_eq!(pt.as_slice(), b"secret payload");
        assert!(needs_upgrade);
        assert_eq!(upgraded_key.params(), KdfParams::V4_DEFAULT);
    }

    #[test]
    fn pinned_argon2_matches_current_default() {
        let passphrase = "compat-check-passphrase";
        let salt = [42u8; SALT_LEN];
        let pinned = DerivedKey::derive_with_salt(passphrase, salt).unwrap();
        let mut default_key = [0u8; KEY_LEN];
        Argon2::default()
            .hash_password_into(passphrase.as_bytes(), &salt, &mut default_key)
            .unwrap();
        assert_eq!(pinned.key.as_bytes(), &default_key);
    }

    #[test]
    fn decrypt_supports_legacy_v1_uncompressed_format() {
        let msg = b"legacy v1 bookmarks payload";
        let passphrase = "legacy-password";
        let salt = [7u8; SALT_LEN];
        let nonce_bytes = [3u8; NONCE_LEN];
        let derived = DerivedKey::derive_with_salt(passphrase, salt).unwrap();
        let cipher = XChaCha20Poly1305::new(derived.key.as_bytes().into());
        let ct = cipher
            .encrypt(&XNonce::from(nonce_bytes), msg.as_ref())
            .unwrap();
        let mut legacy = Vec::with_capacity(LEGACY_HEADER_LEN + ct.len());
        legacy.extend_from_slice(MAGIC_V1);
        legacy.extend_from_slice(&salt);
        legacy.extend_from_slice(&nonce_bytes);
        legacy.extend_from_slice(&ct);

        let dec = decrypt_bytes(&legacy, passphrase).unwrap();
        assert_eq!(dec, msg);

        let strict = decrypt_bytes_with_options(
            &legacy,
            passphrase,
            None,
            DecryptOptions {
                allow_legacy_unauthenticated: false,
            },
        );
        assert!(strict.is_err());
    }

    #[test]
    fn encrypted_sqlite_is_compressed_and_vacuums_freelist() {
        let mut conn = Connection::open_in_memory().unwrap();
        db::init_db(&conn).unwrap();
        let mut ids = Vec::new();
        for i in 0..50 {
            let id = db::create_bookmark(
                &conn,
                &CreateBookmarkInput {
                    title: format!("Bookmark Entry Number {i} with repeated descriptive text"),
                    url: format!("https://example.com/articles/page-{i}"),
                    folder_id: None,
                    notes: None,
                    icon_uri: None,
                    thumbnail_uri: None,
                    tags: vec!["reading".to_string(), "reference".to_string()],
                },
            )
            .unwrap();
            ids.push(id);
        }
        for id in ids.into_iter().take(25) {
            db::permanently_delete_bookmark(&conn, id).unwrap();
        }
        let raw_sqlite = serialize_sqlite_bytes(&mut conn).unwrap();
        let encrypted = encrypt_bytes(&raw_sqlite, "compress-pass").unwrap();
        assert!(
            encrypted.len() < raw_sqlite.len(),
            "expected compressed encrypted size ({}) < raw SQLite ({})",
            encrypted.len(),
            raw_sqlite.len()
        );
        let decrypted = decrypt_bytes(&encrypted, "compress-pass").unwrap();
        assert_eq!(decrypted.as_slice(), raw_sqlite.as_slice());
    }

    #[test]
    fn decrypt_rejects_wrong_passphrase_and_tampered_bytes() {
        let mut enc = encrypt_bytes(b"secret", "pass123").unwrap();
        assert!(decrypt_bytes(&enc, "wrong").is_err());
        let last = enc.len() - 1;
        enc[last] ^= 0x01;
        assert!(decrypt_bytes(&enc, "pass123").is_err());
    }

    #[test]
    fn encrypted_sqlite_connection_roundtrip() {
        let tmp =
            std::env::temp_dir().join(format!("bookmarks_crypto_test_{}.db", std::process::id()));
        let mut conn = Connection::open_in_memory().unwrap();
        db::init_db(&conn).unwrap();
        db::create_bookmark(
            &conn,
            &CreateBookmarkInput {
                title: "Secret Link".to_string(),
                url: "https://example.com/secret".to_string(),
                folder_id: None,
                notes: None,
                icon_uri: None,
                thumbnail_uri: None,
                tags: vec!["private".to_string()],
            },
        )
        .unwrap();

        save_encrypted_connection(&mut conn, &tmp, "vault-pass").unwrap();
        assert!(is_encrypted_file(&tmp).unwrap());
        assert!(open_encrypted_connection(&tmp, "bad-pass").is_err());

        let reopened = open_encrypted_connection(&tmp, "vault-pass").unwrap();
        let (total, _) = db::count_bookmarks(&reopened).unwrap();
        assert_eq!(total, 1);

        let _ = fs::remove_file(&tmp);
    }

    #[test]
    fn reencrypt_with_new_passphrase_invalidates_old_passphrase() {
        let mut conn = Connection::open_in_memory().unwrap();
        db::init_db(&conn).unwrap();
        db::create_bookmark(
            &conn,
            &CreateBookmarkInput {
                title: "Rotated".to_string(),
                url: "https://example.com/rotated".to_string(),
                folder_id: None,
                notes: None,
                icon_uri: None,
                thumbnail_uri: None,
                tags: vec![],
            },
        )
        .unwrap();

        let plaintext = serialize_sqlite_bytes(&mut conn).unwrap();
        let enc_old = encrypt_bytes(&plaintext, "old-pass").unwrap();
        let dec = decrypt_bytes(&enc_old, "old-pass").unwrap();
        let enc_new = encrypt_bytes(&dec, "new-pass").unwrap();

        assert!(decrypt_bytes(&enc_new, "old-pass").is_err());
        let reopened =
            load_sqlite_from_bytes(&decrypt_bytes(&enc_new, "new-pass").unwrap()).unwrap();
        let (total, _) = db::count_bookmarks(&reopened).unwrap();
        assert_eq!(total, 1);
    }

    #[test]
    fn cached_derived_key_reuses_salt_rotates_nonce_and_roundtrips() {
        let tmp = std::env::temp_dir().join(format!(
            "bookmarks_cached_key_test_{}.db",
            std::process::id()
        ));
        let mut conn = Connection::open_in_memory().unwrap();
        db::init_db(&conn).unwrap();
        db::create_bookmark(
            &conn,
            &CreateBookmarkInput {
                title: "First".to_string(),
                url: "https://example.com/first".to_string(),
                folder_id: None,
                notes: None,
                icon_uri: None,
                thumbnail_uri: None,
                tags: vec![],
            },
        )
        .unwrap();

        let derived = DerivedKey::derive_new("cached-pass").unwrap();
        save_encrypted_connection_with_key(&mut conn, &tmp, &derived).unwrap();
        let first_bytes = fs::read(&tmp).unwrap();

        db::create_bookmark(
            &conn,
            &CreateBookmarkInput {
                title: "Second".to_string(),
                url: "https://example.com/second".to_string(),
                folder_id: None,
                notes: None,
                icon_uri: None,
                thumbnail_uri: None,
                tags: vec![],
            },
        )
        .unwrap();
        save_encrypted_connection_with_key(&mut conn, &tmp, &derived).unwrap();
        let second_bytes = fs::read(&tmp).unwrap();

        let salt_start = MAGIC_V4.len() + V4_PARAMS_LEN;
        let nonce_start = salt_start + SALT_LEN;
        assert_eq!(
            &first_bytes[salt_start..nonce_start],
            &second_bytes[salt_start..nonce_start],
            "cached key should reuse salt across saves"
        );
        assert_eq!(&first_bytes[salt_start..nonce_start], derived.salt());
        assert_ne!(
            &first_bytes[nonce_start..V4_HEADER_LEN],
            &second_bytes[nonce_start..V4_HEADER_LEN],
            "each save must use a fresh random nonce"
        );

        let reopened = open_encrypted_connection(&tmp, "cached-pass").unwrap();
        let (total, _) = db::count_bookmarks(&reopened).unwrap();
        assert_eq!(total, 2);

        let _ = fs::remove_file(&tmp);
    }

    #[test]
    fn serialize_sqlite_bytes_skips_vacuum_for_small_freelist() {
        let mut conn = Connection::open_in_memory().unwrap();
        db::init_db(&conn).unwrap();
        let padding = "x".repeat(500);
        let mut ids = Vec::new();
        for i in 0..40 {
            let id = db::create_bookmark(
                &conn,
                &CreateBookmarkInput {
                    title: format!("Item {i} {padding}"),
                    url: format!("https://example.com/small-freelist/{i}"),
                    folder_id: None,
                    notes: None,
                    icon_uri: None,
                    thumbnail_uri: None,
                    tags: vec!["tag".to_string()],
                },
            )
            .unwrap();
            ids.push(id);
        }
        // Delete rows directly so incremental_vacuum does not clear the freelist before our check.
        for id in ids.into_iter().take(30) {
            conn.execute("DELETE FROM bookmarks WHERE id = ?1", [id])
                .unwrap();
        }
        let freelist_before: i64 = conn
            .query_row("PRAGMA freelist_count;", [], |r| r.get(0))
            .unwrap();
        assert!(
            freelist_before > 0 && freelist_before < AUTO_VACUUM_MIN_FREELIST_PAGES,
            "expected small non-zero freelist, got {freelist_before}"
        );

        let _ = serialize_sqlite_bytes(&mut conn).unwrap();
        let freelist_after: i64 = conn
            .query_row("PRAGMA freelist_count;", [], |r| r.get(0))
            .unwrap();
        assert!(
            freelist_after > 0,
            "routine serialize_sqlite_bytes should skip VACUUM for small freelist"
        );

        db::compact_db(&conn).unwrap();
        let freelist_compacted: i64 = conn
            .query_row("PRAGMA freelist_count;", [], |r| r.get(0))
            .unwrap();
        assert_eq!(freelist_compacted, 0);
    }

    #[test]
    fn atomic_write_replaces_file_with_0o600_and_cleans_up_on_error() {
        let dir = std::env::temp_dir().join(format!(
            "bookmarks_atomic_write_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let target = dir.join("vault.db");
        atomic_write(&target, b"first").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"first");
        atomic_write(&target, b"second").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"second");

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&target).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        // Rename fails when target is an existing directory; no .tmp should remain.
        let bad_target = dir.join("dir_target");
        fs::create_dir_all(&bad_target).unwrap();
        assert!(atomic_write(&bad_target, b"data").is_err());

        let leftovers: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "leftover tmp files: {leftovers:?}");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn v4_header_aad_rejects_kdf_param_tampering_and_out_of_bounds() {
        let passphrase = "strong-v4-passphrase";
        let enc = encrypt_bytes(b"secret v4 payload", passphrase).unwrap();
        assert_eq!(&enc[..MAGIC_V4.len()], MAGIC_V4);

        // Tampering with KDF m_cost in header must fail AEAD verification.
        let mut tampered_m = enc.clone();
        tampered_m[8] ^= 0x01;
        assert!(decrypt_bytes(&tampered_m, passphrase).is_err());

        // Downgrading magic must fail.
        let mut downgraded = enc.clone();
        downgraded[..MAGIC_V3.len()].copy_from_slice(MAGIC_V3);
        assert!(decrypt_bytes(&downgraded, passphrase).is_err());

        // Out-of-bounds KDF params must be rejected before allocation.
        let mut huge_m = enc;
        huge_m[8..12].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(decrypt_bytes(&huge_m, passphrase).is_err());
    }

    #[test]
    fn v4_pads_ciphertext_to_4kib_buckets() {
        let derived = DerivedKey::derive_new("padding-bucket-pass").unwrap();
        let small = encrypt_bytes_with_key(b"a", &derived).unwrap();
        let medium = encrypt_bytes_with_key(&[0x42u8; 500], &derived).unwrap();
        let overhead = V4_HEADER_LEN + 16;
        assert_eq!((small.len() - overhead) % PADDING_BLOCK_BYTES, 0);
        assert_eq!(small.len(), medium.len());
    }

    #[test]
    fn keyfile_2fa_roundtrip_and_credential_verification() {
        let dir =
            std::env::temp_dir().join(format!("bookmarks_keyfile_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let kf_path = dir.join("evermark.key");
        let wrong_kf_path = dir.join("wrong.key");

        generate_keyfile(&kf_path).unwrap();
        generate_keyfile(&wrong_kf_path).unwrap();
        let original = fs::read(&kf_path).unwrap();
        assert_eq!(original.len(), 64);
        assert!(generate_keyfile(&kf_path).is_err());
        assert_eq!(fs::read(&kf_path).unwrap(), original);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&kf_path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        let kf_hash = load_keyfile_hash(&kf_path).unwrap();
        let wrong_hash = load_keyfile_hash(&wrong_kf_path).unwrap();
        let passphrase = "correct-horse-battery";

        let derived = DerivedKey::derive_new_with_keyfile(passphrase, Some(&kf_hash)).unwrap();
        assert!(
            derived
                .verify_credentials(passphrase, Some(&kf_hash))
                .unwrap()
        );
        assert!(!derived.verify_credentials(passphrase, None).unwrap());
        assert!(
            !derived
                .verify_credentials(passphrase, Some(&wrong_hash))
                .unwrap()
        );
        assert!(
            !derived
                .verify_credentials("wrong-passphrase", Some(&kf_hash))
                .unwrap()
        );

        let enc = encrypt_bytes_with_key(b"2fa payload", &derived).unwrap();
        let (pt, _, needs_upgrade) = decrypt_bytes_with_options(
            &enc,
            passphrase,
            Some(&kf_hash),
            DecryptOptions {
                allow_legacy_unauthenticated: false,
            },
        )
        .unwrap();
        assert_eq!(pt.as_slice(), b"2fa payload");
        assert!(!needs_upgrade);

        assert!(
            decrypt_bytes_with_options(&enc, passphrase, None, DecryptOptions::default()).is_err()
        );
        assert!(
            decrypt_bytes_with_options(
                &enc,
                passphrase,
                Some(&wrong_hash),
                DecryptOptions::default()
            )
            .is_err()
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn validate_new_passphrase_enforces_min_length() {
        assert!(validate_new_passphrase("").is_err());
        assert!(validate_new_passphrase("short").is_err());
        assert!(validate_new_passphrase("11charslong").is_err());
        assert!(validate_new_passphrase("12charslong!").is_ok());
    }

    #[test]
    fn remove_sqlite_sidecars_deletes_wal_shm_and_journal_only() {
        let dir = std::env::temp_dir().join(format!("evermark_sidecars_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let db_path = dir.join("bookmarks.db");
        let wal = dir.join("bookmarks.db-wal");
        let shm = dir.join("bookmarks.db-shm");
        let journal = dir.join("bookmarks.db-journal");
        let other = dir.join("unrelated.txt");

        for p in [&db_path, &wal, &shm, &journal, &other] {
            fs::write(p, b"test").unwrap();
        }

        remove_sqlite_sidecars(&db_path);

        assert!(db_path.exists());
        assert!(other.exists());
        assert!(!wal.exists());
        assert!(!shm.exists());
        assert!(!journal.exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn serialize_sqlite_bytes_does_not_retain_permanently_deleted_data() {
        let canary = "CANARY_SECRET_TOKEN_987654321";
        let mut conn = Connection::open_in_memory().unwrap();
        db::init_db(&conn).unwrap();

        let id = db::create_bookmark(
            &conn,
            &CreateBookmarkInput {
                title: canary.to_string(),
                url: format!("https://example.com/{canary}"),
                folder_id: None,
                notes: Some(canary.to_string()),
                icon_uri: None,
                thumbnail_uri: None,
                tags: Vec::new(),
            },
        )
        .unwrap();

        db::permanently_delete_bookmark(&conn, id).unwrap();
        let bytes = serialize_sqlite_bytes(&mut conn).unwrap();
        let needle = canary.as_bytes();
        assert!(
            !bytes.windows(needle.len()).any(|w| w == needle),
            "deleted bookmark canary should be zeroed from serialized SQLite bytes"
        );
    }
}
