# 0005: Vault Cryptography Hardening (`BMKENC04`)

- **Status:** Accepted
- **Date:** 2026-12-31

## Context

ADR 0001 established pure-Rust whole-file encryption using `XChaCha20-Poly1305` and `BMKENC03` with pinned `Argon2id` parameters (`19 MiB`, `t = 2`, `p = 1`). While sound against casual inspection, offline vault files have no rate limit against GPU brute-forcing. In addition, the app previously:

1. Retained the plaintext passphrase in `DbMode::EncryptedUnlocked` memory alongside the derived key.
2. Hardcoded KDF parameters instead of storing them in the authenticated header.
3. Encrypted zlib-compressed payloads without fixed-bucket padding, leaking small edit sizes to observers of synced snapshots.
4. Accepted single-character passphrases and lacked a second unlock factor.
5. Always accepted legacy unauthenticated `BMKENC01`/`BMKENC02` headers.

## Decision

1. **`BMKENC04` header with AAD-authenticated KDF parameters (60 bytes):**
   ```text
   [ 8 bytes: "BMKENC04" ] [ 4 bytes: m_cost_kib LE ] [ 4 bytes: t_cost LE ] [ 4 bytes: p_cost LE ] [ 16 bytes: salt ] [ 24 bytes: XChaCha20 nonce ] [ ciphertext + 16-byte Poly1305 tag ]
   ```
   The full 60-byte header is passed as AEAD Associated Data (`aad`). Readers validate header parameters against safe bounds (`m_cost_kib` in `8..=512 MiB`, `t_cost` in `1..=20`, `p_cost` in `1..=16`) before allocating memory.
2. **Stronger default Argon2id parameters:** New and upgraded vaults default to `m_cost = 64 MiB`, `t_cost = 3`, `p_cost = 1`. Legacy `BMKENC01`/`02`/`03` vaults continue to decrypt using `KdfParams::LEGACY` (`19 MiB`, `t = 2`, `p = 1`) and transparently re-key/upgrade to `BMKENC04` on unlock.
3. **4 KiB plaintext padding:** Before encryption, payloads are framed as `[ 4 bytes: compressed_len LE ][ zlib bytes ][ zero padding ]` rounded up to a multiple of `4096` bytes.
4. **No plaintext passphrase in RAM:** `DbMode::EncryptedUnlocked` stores only `conn` and `derived_key`. Operations that must confirm credentials (`change_passphrase`, `decrypt_database`) re-derive using `(salt, params)` and compare with constant-time equality (`constant_time_eq`).
5. **Passphrase minimum length & optional Keyfile 2FA:** New passphrases require at least 12 characters (`MIN_NEW_PASSPHRASE_LEN`). Users can optionally attach or generate a 64-byte random keyfile (`0o600` on Unix) whose SHA-256 digest is domain-separated and hashed with the passphrase before Argon2id.
6. **Strict vault format setting:** `AppSettings::strict_vault_format` lets users reject legacy unauthenticated `BMKENC01`/`BMKENC02` headers when unlocking.

## Consequences

- **Positive:** Substantially higher offline brute-force cost, future-proof KDF agility, reduced size-leakage from ciphertext snapshots, smaller in-memory secret footprint, and optional two-factor vault unlock.
- **Compatibility:** Existing `BMKENC01`/`02`/`03` vaults remain readable by default and upgrade to `BMKENC04` on next flush.
