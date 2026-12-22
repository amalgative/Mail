//! Local encrypted vault fallback for headless Linux sessions without a
//! Secret Service (`org.freedesktop.secrets`).
//!
//! Stores credential records encrypted with AES-256-GCM using a key derived
//! via PBKDF2-HMAC-SHA256 (210,000 iterations) from the user's vault
//! passphrase at `<data_dir>/vault.enc` (mode `0o600`, atomic rename).

use std::collections::BTreeMap;
use std::num::NonZeroU32;
use std::path::{Path, PathBuf};
use std::sync::{OnceLock, RwLock};

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM};
use ring::pbkdf2::{self, PBKDF2_HMAC_SHA256};
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::record::{decode as decode_record, encode as encode_record, SecretRecord};
use crate::store::StoreError;

type Result<T> = std::result::Result<T, StoreError>;

const KDF_ITERATIONS: u32 = 210_000;
const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 12;
const KEY_LEN: usize = 32;
const VAULT_AAD: &[u8] = b"amalgative-mail-local-vault:v1";
const VAULT_FILE: &str = "vault.enc";
pub const VAULT_PASSPHRASE_ENV: &str = "LM_MAIL_VAULT_PASSPHRASE";

static UNLOCKED_PASSPHRASE: OnceLock<RwLock<Option<Zeroizing<String>>>> = OnceLock::new();
static VAULT_DIR_OVERRIDE: OnceLock<RwLock<Option<PathBuf>>> = OnceLock::new();

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultStatus {
    pub native_keyring_available: bool,
    pub vault_exists: bool,
    pub vault_unlocked: bool,
    pub vault_path: String,
}

#[derive(Serialize, Deserialize)]
struct VaultEnvelope {
    version: u32,
    salt_b64: String,
    nonce_b64: String,
    ciphertext_b64: String,
}

fn passphrase_slot() -> &'static RwLock<Option<Zeroizing<String>>> {
    UNLOCKED_PASSPHRASE.get_or_init(|| {
        let env_pw = std::env::var(VAULT_PASSPHRASE_ENV)
            .ok()
            .filter(|s| !s.is_empty())
            .map(Zeroizing::new);
        RwLock::new(env_pw)
    })
}

fn dir_slot() -> &'static RwLock<Option<PathBuf>> {
    VAULT_DIR_OVERRIDE.get_or_init(|| RwLock::new(None))
}

/// Optional override called by `lm-app` at startup to place `vault.enc` inside
/// the application's resolved data directory.
pub fn set_data_dir(dir: PathBuf) {
    if let Ok(mut g) = dir_slot().write() {
        *g = Some(dir);
    }
}

pub fn vault_path() -> PathBuf {
    if let Ok(g) = dir_slot().read() {
        if let Some(ref p) = *g {
            return p.join(VAULT_FILE);
        }
    }
    if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
        if !xdg.trim().is_empty() {
            return PathBuf::from(xdg).join("amalgative-mail").join(VAULT_FILE);
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        if !home.trim().is_empty() {
            return PathBuf::from(home)
                .join(".local")
                .join("share")
                .join("amalgative-mail")
                .join(VAULT_FILE);
        }
    }
    PathBuf::from(VAULT_FILE)
}

pub fn is_unlocked() -> bool {
    passphrase_slot()
        .read()
        .map(|g| g.is_some())
        .unwrap_or(false)
}

fn current_passphrase() -> Result<Zeroizing<String>> {
    passphrase_slot()
        .read()
        .map_err(|_| StoreError::Bus("vault lock poisoned".into()))?
        .clone()
        .ok_or_else(|| StoreError::Bus("local encrypted vault is locked".into()))
}

pub fn vault_status() -> VaultStatus {
    let path = vault_path();
    let native_keyring_available = crate::probe_keyring().is_available();
    VaultStatus {
        native_keyring_available,
        vault_exists: path.is_file(),
        vault_unlocked: is_unlocked(),
        vault_path: path.display().to_string(),
    }
}

pub fn lock_vault() {
    if let Ok(mut g) = passphrase_slot().write() {
        *g = None;
    }
}

pub fn unlock_vault(passphrase: &str, create_if_missing: bool) -> Result<VaultStatus> {
    if passphrase.len() < 6 {
        return Err(StoreError::Bus(
            "vault passphrase must be at least 6 characters".into(),
        ));
    }
    let path = vault_path();
    if path.is_file() {
        // Verify passphrase by decrypting existing vault before unlocking.
        let _ = load_map_at(&path, passphrase)?;
    } else if create_if_missing {
        save_map_at(&path, passphrase, &BTreeMap::new())?;
    } else {
        return Err(StoreError::Bus("no local vault file exists yet".into()));
    }
    let mut g = passphrase_slot()
        .write()
        .map_err(|_| StoreError::Bus("vault lock poisoned".into()))?;
    *g = Some(Zeroizing::new(passphrase.to_owned()));
    drop(g);
    Ok(vault_status())
}

pub fn change_passphrase(current_passphrase: &str, new_passphrase: &str) -> Result<VaultStatus> {
    let path = vault_path();
    change_passphrase_at(&path, current_passphrase, new_passphrase)?;
    let mut g = passphrase_slot()
        .write()
        .map_err(|_| StoreError::Bus("vault lock poisoned".into()))?;
    *g = Some(Zeroizing::new(new_passphrase.to_owned()));
    drop(g);
    Ok(vault_status())
}

pub fn change_passphrase_at(
    path: &Path,
    current_passphrase: &str,
    new_passphrase: &str,
) -> Result<()> {
    if new_passphrase.len() < 6 {
        return Err(StoreError::Bus(
            "new vault passphrase must be at least 6 characters".into(),
        ));
    }
    if !path.is_file() {
        return Err(StoreError::Bus("no local vault file exists yet".into()));
    }
    let map = load_map_at(path, current_passphrase)?;
    save_map_at(path, new_passphrase, &map)
}

fn derive_key(passphrase: &str, salt: &[u8]) -> Zeroizing<[u8; KEY_LEN]> {
    let mut key = Zeroizing::new([0u8; KEY_LEN]);
    let iters = NonZeroU32::new(KDF_ITERATIONS).expect("non-zero iterations");
    pbkdf2::derive(
        PBKDF2_HMAC_SHA256,
        iters,
        salt,
        passphrase.as_bytes(),
        &mut *key,
    );
    key
}

fn load_map_at(path: &Path, passphrase: &str) -> Result<BTreeMap<String, String>> {
    let raw = std::fs::read_to_string(path)
        .map_err(|e| StoreError::Bus(format!("failed reading local vault: {e}")))?;
    let env: VaultEnvelope = serde_json::from_str(&raw)
        .map_err(|e| StoreError::Bus(format!("corrupt local vault header: {e}")))?;
    if env.version != 1 {
        return Err(StoreError::Bus(format!(
            "unsupported local vault version: {}",
            env.version
        )));
    }
    let salt = B64
        .decode(env.salt_b64.as_bytes())
        .map_err(|e| StoreError::Bus(format!("invalid vault salt: {e}")))?;
    let nonce_bytes = B64
        .decode(env.nonce_b64.as_bytes())
        .map_err(|e| StoreError::Bus(format!("invalid vault nonce: {e}")))?;
    let mut ciphertext = B64
        .decode(env.ciphertext_b64.as_bytes())
        .map_err(|e| StoreError::Bus(format!("invalid vault ciphertext: {e}")))?;
    if nonce_bytes.len() != NONCE_LEN {
        return Err(StoreError::Bus("invalid vault nonce length".into()));
    }
    let key_bytes = derive_key(passphrase, &salt);
    let unbound = UnboundKey::new(&AES_256_GCM, &*key_bytes)
        .map_err(|_| StoreError::Bus("failed to initialize AES-256-GCM key".into()))?;
    let key = LessSafeKey::new(unbound);
    let nonce = Nonce::assume_unique_for_key(
        nonce_bytes
            .try_into()
            .map_err(|_| StoreError::Bus("invalid vault nonce".into()))?,
    );
    let plain = key
        .open_in_place(nonce, Aad::from(VAULT_AAD), &mut ciphertext)
        .map_err(|_| StoreError::Bus("incorrect vault passphrase or tampered vault".into()))?;
    let map: BTreeMap<String, String> = serde_json::from_slice(plain)
        .map_err(|e| StoreError::Bus(format!("corrupt vault entries: {e}")))?;
    Ok(map)
}

fn save_map_at(path: &Path, passphrase: &str, map: &BTreeMap<String, String>) -> Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| StoreError::Bus(format!("failed creating vault directory: {e}")))?;
    }
    let rng = SystemRandom::new();
    let mut salt = [0u8; SALT_LEN];
    let mut nonce_bytes = [0u8; NONCE_LEN];
    rng.fill(&mut salt)
        .map_err(|_| StoreError::Bus("RNG failed generating vault salt".into()))?;
    rng.fill(&mut nonce_bytes)
        .map_err(|_| StoreError::Bus("RNG failed generating vault nonce".into()))?;

    let key_bytes = derive_key(passphrase, &salt);
    let unbound = UnboundKey::new(&AES_256_GCM, &*key_bytes)
        .map_err(|_| StoreError::Bus("failed to initialize AES-256-GCM key".into()))?;
    let key = LessSafeKey::new(unbound);
    let nonce = Nonce::assume_unique_for_key(nonce_bytes);

    let mut in_out = Zeroizing::new(
        serde_json::to_vec(map)
            .map_err(|e| StoreError::Bus(format!("failed encoding vault entries: {e}")))?,
    );
    key.seal_in_place_append_tag(nonce, Aad::from(VAULT_AAD), &mut *in_out)
        .map_err(|_| StoreError::Bus("failed encrypting vault".into()))?;

    let env = VaultEnvelope {
        version: 1,
        salt_b64: B64.encode(salt),
        nonce_b64: B64.encode(nonce_bytes),
        ciphertext_b64: B64.encode(&*in_out),
    };
    let json_bytes = serde_json::to_vec_pretty(&env)
        .map_err(|e| StoreError::Bus(format!("failed serializing vault envelope: {e}")))?;

    let tmp_path = path.with_extension("enc.tmp");
    write_private_file(&tmp_path, &json_bytes)?;
    std::fs::rename(&tmp_path, path)
        .map_err(|e| StoreError::Bus(format!("failed atomically writing vault: {e}")))?;
    Ok(())
}

fn write_private_file(path: &Path, bytes: &[u8]) -> Result<()> {
    #[cfg(unix)]
    {
        use std::io::Write as _;
        use std::os::unix::fs::OpenOptionsExt as _;
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(path)
            .map_err(|e| StoreError::Bus(format!("failed opening vault temp file: {e}")))?;
        f.write_all(bytes)
            .map_err(|e| StoreError::Bus(format!("failed writing vault temp file: {e}")))?;
        f.sync_all()
            .map_err(|e| StoreError::Bus(format!("failed syncing vault temp file: {e}")))?;
    }
    #[cfg(not(unix))]
    {
        std::fs::write(path, bytes)
            .map_err(|e| StoreError::Bus(format!("failed writing vault temp file: {e}")))?;
    }
    Ok(())
}

pub fn vault_get(handle: &str) -> Result<Option<SecretRecord>> {
    let pw = current_passphrase()?;
    get_at(&vault_path(), &pw, handle)
}

pub fn vault_put(handle: &str, record: &SecretRecord) -> Result<()> {
    let pw = current_passphrase()?;
    put_at(&vault_path(), &pw, handle, record)
}

pub fn vault_delete(handle: &str) -> Result<()> {
    let pw = current_passphrase()?;
    delete_at(&vault_path(), &pw, handle)
}

pub fn get_at(path: &Path, passphrase: &str, handle: &str) -> Result<Option<SecretRecord>> {
    if !path.is_file() {
        return Ok(None);
    }
    let map = load_map_at(path, passphrase)?;
    let Some(b64) = map.get(handle) else {
        return Ok(None);
    };
    let raw = Zeroizing::new(
        B64.decode(b64.as_bytes())
            .map_err(|e| StoreError::Bus(format!("invalid vault record encoding: {e}")))?,
    );
    let rec = decode_record(&raw)?;
    Ok(Some(rec))
}

pub fn put_at(path: &Path, passphrase: &str, handle: &str, record: &SecretRecord) -> Result<()> {
    let mut map = if path.is_file() {
        load_map_at(path, passphrase)?
    } else {
        BTreeMap::new()
    };
    let encoded = encode_record(record).map_err(|e| StoreError::Bus(e.to_string()))?;
    map.insert(handle.to_owned(), B64.encode(encoded.expose()));
    save_map_at(path, passphrase, &map)
}

pub fn delete_at(path: &Path, passphrase: &str, handle: &str) -> Result<()> {
    if !path.is_file() {
        return Ok(());
    }
    let mut map = load_map_at(path, passphrase)?;
    if map.remove(handle).is_some() {
        save_map_at(path, passphrase, &map)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Secret;

    #[test]
    fn roundtrips_records_and_enforces_0600_mode() {
        let dir = std::env::temp_dir().join(format!(
            "lm-vault-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("vault.enc");
        let pw = "correct-horse-battery-staple";
        let rec = SecretRecord::Password {
            password: Secret::new(b"app-password-123".to_vec()),
        };

        put_at(&path, pw, "acct-1", &rec).expect("put");
        assert!(path.is_file());

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600, "vault file must be mode 0600");
        }

        let got = get_at(&path, pw, "acct-1")
            .expect("get")
            .expect("record exists");
        match got {
            SecretRecord::Password { password: s } => {
                assert_eq!(s.expose(), b"app-password-123")
            }
            other => panic!("unexpected record variant: {other:?}"),
        }

        let wrong = get_at(&path, "wrong-passphrase", "acct-1");
        assert!(wrong.is_err(), "wrong passphrase must fail decryption");

        delete_at(&path, pw, "acct-1").expect("delete");
        assert!(get_at(&path, pw, "acct-1")
            .expect("get after del")
            .is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn changes_vault_passphrase_atomically() {
        let dir = std::env::temp_dir().join(format!(
            "lm-vault-rekey-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("vault.enc");
        let rec = SecretRecord::Password {
            password: Secret::new(b"secret-token-xyz".to_vec()),
        };
        put_at(&path, "old-passphrase", "acct-9", &rec).expect("put");
        assert!(change_passphrase_at(&path, "bad-old", "new-passphrase").is_err());
        change_passphrase_at(&path, "old-passphrase", "new-passphrase").expect("rekey");
        assert!(get_at(&path, "old-passphrase", "acct-9").is_err());
        let got = get_at(&path, "new-passphrase", "acct-9")
            .expect("get")
            .expect("exists");
        match got {
            SecretRecord::Password { password: s } => {
                assert_eq!(s.expose(), b"secret-token-xyz")
            }
            other => panic!("unexpected record variant: {other:?}"),
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
