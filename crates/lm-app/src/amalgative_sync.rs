//! Zero-knowledge end-to-end encrypted multi-device config sync payload helpers.
//!
//! Uses `ring` (already locked in `Cargo.lock` via `rustls`):
//! - Key derivation: PBKDF2-HMAC-SHA256, 210,000 iterations, random 16-byte salt.
//! - AEAD: AES-256-GCM, random 12-byte nonce, AAD `"amalgative-mail-config-sync:v1"`.
//!
//! Only non-secret configuration is encrypted and uploaded (signatures, templates,
//! triage rules, smart mailboxes, VIP lists, UI prefs). Accounts, passwords, OAuth
//! tokens, keyring handles, and raw messages are strictly excluded.

use std::num::NonZeroU32;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM, NONCE_LEN};
use ring::pbkdf2;
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};

pub const KDF_ITERATIONS: u32 = 210_000;
const SALT_LEN: usize = 16;
const AAD_BYTES: &[u8] = b"amalgative-mail-config-sync:v1";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncryptedSyncEnvelope {
    pub ciphertext_b64: String,
    pub nonce_b64: String,
    pub salt_b64: String,
    pub kdf_iterations: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SyncPayload {
    pub version: u32,
    pub exported_at: i64,
    pub ui_prefs_json: String,
    pub rules_json: String,
    pub smart_mailboxes_json: String,
    pub vip_emails: Vec<String>,
}

fn derive_key(passphrase: &str, salt: &[u8], iterations: u32) -> Result<LessSafeKey, String> {
    let iters = NonZeroU32::new(iterations).ok_or("kdf iterations must be > 0")?;
    let mut key_bytes = [0u8; 32];
    pbkdf2::derive(
        pbkdf2::PBKDF2_HMAC_SHA256,
        iters,
        salt,
        passphrase.as_bytes(),
        &mut key_bytes,
    );
    let unbound = UnboundKey::new(&AES_256_GCM, &key_bytes)
        .map_err(|_| "failed to construct AES-256-GCM key".to_string())?;
    Ok(LessSafeKey::new(unbound))
}

pub fn encrypt_payload(
    passphrase: &str,
    plaintext: &[u8],
) -> Result<EncryptedSyncEnvelope, String> {
    if passphrase.len() < 8 {
        return Err("Sync passphrase must be at least 8 characters.".into());
    }
    let rng = SystemRandom::new();
    let mut salt = [0u8; SALT_LEN];
    rng.fill(&mut salt)
        .map_err(|_| "CSPRNG failure generating salt".to_string())?;
    let mut nonce_bytes = [0u8; NONCE_LEN];
    rng.fill(&mut nonce_bytes)
        .map_err(|_| "CSPRNG failure generating nonce".to_string())?;

    let key = derive_key(passphrase, &salt, KDF_ITERATIONS)?;
    let nonce = Nonce::assume_unique_for_key(nonce_bytes);
    let mut in_out = plaintext.to_vec();
    key.seal_in_place_append_tag(nonce, Aad::from(AAD_BYTES), &mut in_out)
        .map_err(|_| "AES-256-GCM encryption failed".to_string())?;

    Ok(EncryptedSyncEnvelope {
        ciphertext_b64: B64.encode(&in_out),
        nonce_b64: B64.encode(nonce_bytes),
        salt_b64: B64.encode(salt),
        kdf_iterations: KDF_ITERATIONS,
    })
}

pub fn decrypt_payload(passphrase: &str, env: &EncryptedSyncEnvelope) -> Result<Vec<u8>, String> {
    if env.kdf_iterations < 10_000 {
        return Err("Refusing sync blob with dangerously low KDF iterations.".into());
    }
    let salt = B64
        .decode(&env.salt_b64)
        .map_err(|_| "invalid base64 salt".to_string())?;
    let nonce_raw = B64
        .decode(&env.nonce_b64)
        .map_err(|_| "invalid base64 nonce".to_string())?;
    if nonce_raw.len() != NONCE_LEN {
        return Err("invalid AES-GCM nonce length".into());
    }
    let mut ciphertext = B64
        .decode(&env.ciphertext_b64)
        .map_err(|_| "invalid base64 ciphertext".to_string())?;

    let mut nonce_bytes = [0u8; NONCE_LEN];
    nonce_bytes.copy_from_slice(&nonce_raw);
    let key = derive_key(passphrase, &salt, env.kdf_iterations)?;
    let plaintext = key
        .open_in_place(
            Nonce::assume_unique_for_key(nonce_bytes),
            Aad::from(AAD_BYTES),
            &mut ciphertext,
        )
        .map_err(|_| {
            "Decryption failed — wrong sync passphrase or tampered sync blob.".to_string()
        })?;
    Ok(plaintext.to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_encrypt_decrypt_and_reject_wrong_key_or_tamper() {
        let msg = br#"{"uiPrefs":"{\"accent\":\"orange\"}","vipEmails":["boss@firm.example"]}"#;
        let env = encrypt_payload("correct-horse-battery", msg).expect("encrypt");
        let dec = decrypt_payload("correct-horse-battery", &env).expect("decrypt");
        assert_eq!(dec, msg);

        assert!(decrypt_payload("wrong-passphrase-123", &env).is_err());

        let mut tampered = env.clone();
        let mut bytes = B64.decode(&tampered.ciphertext_b64).unwrap();
        bytes[0] ^= 0xFF;
        tampered.ciphertext_b64 = B64.encode(bytes);
        assert!(decrypt_payload("correct-horse-battery", &tampered).is_err());
    }

    #[test]
    fn refuses_short_passphrase_and_low_kdf_iterations() {
        assert!(encrypt_payload("short", b"data").is_err());
        let env = EncryptedSyncEnvelope {
            ciphertext_b64: B64.encode(b"01234567890123456"),
            nonce_b64: B64.encode([0u8; 12]),
            salt_b64: B64.encode([0u8; 16]),
            kdf_iterations: 100,
        };
        assert!(decrypt_payload("valid-passphrase", &env).is_err());
    }
}
