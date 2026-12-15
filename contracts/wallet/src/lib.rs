#![no_std]
//! A smart wallet controlled by one passkey.
//!
//! Every spend needs a WebAuthn assertion whose challenge is the exact Soroban
//! authorization being approved. No server key can move the money.

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractimpl, contracttype,
    crypto::Hash,
    Bytes, BytesN, Env, Vec,
};

const DAY_IN_LEDGERS: u32 = 17_280; // at 5 seconds per ledger
const TTL_THRESHOLD: u32 = 45 * DAY_IN_LEDGERS;
const TTL_EXTEND: u32 = 60 * DAY_IN_LEDGERS;

// WebAuthn fixes the order of these fields, so comparing the prefix checks both
// the type and the challenge without a JSON parser:
// https://www.w3.org/TR/webauthn-3/#clientdatajson-serialization
const CLIENT_DATA_START: &[u8] = b"{\"type\":\"webauthn.get\",\"challenge\":\"";
const CLIENT_DATA_AFTER_CHALLENGE: &[u8] = b"\",";

const USER_PRESENT: u8 = 0x01;
const USER_VERIFIED: u8 = 0x04;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    InvalidAuthenticatorData = 1,
    WrongSite = 2,
    UserNotVerified = 3,
    WrongChallenge = 4,
}

#[contracttype]
pub enum DataKey {
    PublicKey,
    RpIdHash,
}

#[contracttype]
#[derive(Clone)]
pub struct Assertion {
    pub authenticator_data: Bytes,
    pub client_data_json: Bytes,
    pub signature: BytesN<64>,
}

#[contract]
pub struct PasskeyWallet;

#[contractimpl]
impl PasskeyWallet {
    /// `public_key` is the uncompressed P-256 point. `rp_id_hash` is the SHA-256
    /// of the site's domain, so assertions made for other sites are refused.
    pub fn __constructor(env: Env, public_key: BytesN<65>, rp_id_hash: BytesN<32>) {
        let store = env.storage().instance();
        store.set(&DataKey::PublicKey, &public_key);
        store.set(&DataKey::RpIdHash, &rp_id_hash);
        store.extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
    }

    pub fn public_key(env: Env) -> BytesN<65> {
        env.storage().instance().get(&DataKey::PublicKey).unwrap()
    }
}

#[contractimpl]
impl CustomAccountInterface for PasskeyWallet {
    type Signature = Assertion;
    type Error = Error;

    #[allow(non_snake_case)]
    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        assertion: Assertion,
        _auth_contexts: Vec<Context>,
    ) -> Result<(), Error> {
        let store = env.storage().instance();
        let auth_data = &assertion.authenticator_data;
        if auth_data.len() < 37 {
            return Err(Error::InvalidAuthenticatorData);
        }
        let rp_id_hash: BytesN<32> = store.get(&DataKey::RpIdHash).unwrap();
        if auth_data.slice(0..32) != Bytes::from(rp_id_hash) {
            return Err(Error::WrongSite);
        }
        let required = USER_PRESENT | USER_VERIFIED;
        if auth_data.get_unchecked(32) & required != required {
            return Err(Error::UserNotVerified);
        }

        let mut expected = Bytes::from_slice(&env, CLIENT_DATA_START);
        expected.extend_from_array(&base64url(&signature_payload.to_array()));
        expected.extend_from_slice(CLIENT_DATA_AFTER_CHALLENGE);
        let client_data = &assertion.client_data_json;
        if client_data.len() < expected.len() || client_data.slice(0..expected.len()) != expected {
            return Err(Error::WrongChallenge);
        }

        let mut signed = auth_data.clone();
        signed.append(&Bytes::from(env.crypto().sha256(client_data).to_bytes()));
        env.crypto().secp256r1_verify(
            &Self::public_key(env.clone()),
            &env.crypto().sha256(&signed),
            &assertion.signature,
        );
        store.extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
        Ok(())
    }
}

/// Unpadded base64url of 32 bytes: ten full groups, then two bytes as three chars.
fn base64url(input: &[u8; 32]) -> [u8; 43] {
    const ALPHABET: &[u8; 64] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = [0u8; 43];
    for (i, slot) in out.iter_mut().enumerate() {
        let bit = i * 6;
        let hi = input[bit / 8] as u16;
        let lo = *input.get(bit / 8 + 1).unwrap_or(&0) as u16;
        let sextet = ((hi << 8 | lo) >> (10 - bit % 8)) & 0x3f;
        *slot = ALPHABET[sextet as usize];
    }
    out
}

#[cfg(test)]
mod test;
