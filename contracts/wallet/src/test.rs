extern crate std;

use super::*;
use p256::ecdsa::{signature::Signer, Signature, SigningKey};
use sha2::{Digest, Sha256};
use soroban_sdk::{vec, Address, IntoVal, Val};
use std::{format, string::String, vec::Vec as StdVec};

const RP_ID: &str = "localhost";

struct Setup {
    env: Env,
    wallet: Address,
    key: SigningKey,
}

fn setup() -> Setup {
    let env = Env::default();
    let key = SigningKey::from_slice(&[9; 32]).unwrap();
    let point = key.verifying_key().to_encoded_point(false);
    let public_key: BytesN<65> =
        BytesN::from_array(&env, point.as_bytes().try_into().unwrap());
    let rp: [u8; 32] = Sha256::digest(RP_ID).into();
    let wallet = env.register(PasskeyWallet, (public_key, BytesN::from_array(&env, &rp)));
    Setup { env, wallet, key }
}

fn client_data(kind: &str, payload: &[u8; 32]) -> String {
    let challenge = String::from_utf8(base64url(payload).to_vec()).unwrap();
    format!(r#"{{"type":"{kind}","challenge":"{challenge}","origin":"http://localhost"}}"#)
}

fn auth_data(rp_id: &str, flags: u8) -> StdVec<u8> {
    let mut data = Sha256::digest(rp_id).to_vec();
    data.push(flags);
    data.extend([0; 4]);
    data
}

impl Setup {
    fn check(
        &self,
        key: &SigningKey,
        payload: &[u8; 32],
        auth_data: &[u8],
        client_data: &str,
    ) -> Result<(), Option<Error>> {
        let mut signed = auth_data.to_vec();
        signed.extend(Sha256::digest(client_data));
        let signature: Signature = key.sign(&signed);
        let signature = signature.normalize_s().unwrap_or(signature);
        let assertion: Val = Assertion {
            authenticator_data: Bytes::from_slice(&self.env, auth_data),
            client_data_json: Bytes::from_slice(&self.env, client_data.as_bytes()),
            signature: BytesN::from_array(&self.env, &signature.to_bytes().into()),
        }
        .into_val(&self.env);
        self.env
            .try_invoke_contract_check_auth::<Error>(
                &self.wallet,
                &BytesN::from_array(&self.env, payload),
                assertion,
                &vec![&self.env],
            )
            .map_err(|e| e.ok())
    }
}

const PAYLOAD: [u8; 32] = [0xfb; 32];

#[test]
fn base64url_matches_known_values() {
    assert_eq!(&base64url(&[0; 32]), &[b'A'; 43]);
    let counting: [u8; 32] = core::array::from_fn(|i| i as u8);
    assert_eq!(
        &base64url(&counting),
        b"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
    );
    assert_eq!(&base64url(&[255; 32]), b"__________________________________________8");
}

#[test]
fn accepts_a_verified_passkey() {
    let s = setup();
    let data = client_data("webauthn.get", &PAYLOAD);
    assert_eq!(s.check(&s.key, &PAYLOAD, &auth_data(RP_ID, 0x05), &data), Ok(()));
}

#[test]
fn rejects_another_passkey() {
    let s = setup();
    let other = SigningKey::from_slice(&[10; 32]).unwrap();
    let data = client_data("webauthn.get", &PAYLOAD);
    assert!(s.check(&other, &PAYLOAD, &auth_data(RP_ID, 0x05), &data).is_err());
}

#[test]
fn rejects_approval_of_a_different_transaction() {
    let s = setup();
    let data = client_data("webauthn.get", &[1; 32]);
    assert_eq!(
        s.check(&s.key, &PAYLOAD, &auth_data(RP_ID, 0x05), &data),
        Err(Some(Error::WrongChallenge))
    );
}

#[test]
fn rejects_a_registration_response() {
    let s = setup();
    let data = client_data("webauthn.create", &PAYLOAD);
    assert_eq!(
        s.check(&s.key, &PAYLOAD, &auth_data(RP_ID, 0x05), &data),
        Err(Some(Error::WrongChallenge))
    );
}

#[test]
fn rejects_another_site() {
    let s = setup();
    let data = client_data("webauthn.get", &PAYLOAD);
    assert_eq!(
        s.check(&s.key, &PAYLOAD, &auth_data("evil.example", 0x05), &data),
        Err(Some(Error::WrongSite))
    );
}

#[test]
fn requires_fingerprint_or_pin_not_just_a_tap() {
    let s = setup();
    let data = client_data("webauthn.get", &PAYLOAD);
    assert_eq!(
        s.check(&s.key, &PAYLOAD, &auth_data(RP_ID, 0x01), &data),
        Err(Some(Error::UserNotVerified))
    );
}

#[test]
fn rejects_short_authenticator_data() {
    let s = setup();
    let data = client_data("webauthn.get", &PAYLOAD);
    assert_eq!(
        s.check(&s.key, &PAYLOAD, &[0; 36], &data),
        Err(Some(Error::InvalidAuthenticatorData))
    );
}
