extern crate std;

use super::*;
use ed25519_dalek::{Signer, SigningKey};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
};

const START: u64 = 1_000_000;
const EXPIRY: u64 = START + 7 * 24 * 60 * 60;

struct Setup {
    env: Env,
    escrow: RemitEscrowClient<'static>,
    token: TokenClient<'static>,
    sender: Address,
    key: SigningKey,
}

fn setup() -> Setup {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(START);
    let asset = env.register_stellar_asset_contract_v2(Address::generate(&env));
    let sender = Address::generate(&env);
    StellarAssetClient::new(&env, &asset.address()).mint(&sender, &1_000);
    let id = env.register(RemitEscrow, (asset.address(),));
    Setup {
        escrow: RemitEscrowClient::new(&env, &id),
        token: TokenClient::new(&env, &asset.address()),
        sender,
        key: SigningKey::from_bytes(&[7; 32]),
        env,
    }
}

impl Setup {
    fn send(&self) -> u64 {
        self.escrow
            .send(&self.sender, &200, &self.public_key(), &EXPIRY)
    }
    fn public_key(&self) -> BytesN<32> {
        BytesN::from_array(&self.env, &self.key.verifying_key().to_bytes())
    }
    fn sign(&self, key: &SigningKey, id: u64, to: &Address) -> BytesN<64> {
        let payload: std::vec::Vec<u8> = self.escrow.claim_payload(&id, to).iter().collect();
        BytesN::from_array(&self.env, &key.sign(&payload).to_bytes())
    }
}

#[test]
fn recipient_claims() {
    let s = setup();
    let id = s.send();
    assert_eq!(s.token.balance(&s.sender), 800);
    assert_eq!(s.token.balance(&s.escrow.address), 200);

    let mum = Address::generate(&s.env);
    s.escrow.claim(&id, &mum, &s.sign(&s.key, id, &mum));
    assert_eq!(s.token.balance(&mum), 200);
    assert_eq!(s.token.balance(&s.escrow.address), 0);
    assert_eq!(s.escrow.get_transfer(&id).status, Status::Claimed);
}

#[test]
fn send_requires_the_senders_authorization() {
    let s = setup();
    s.env.set_auths(&[]);
    assert!(s
        .escrow
        .try_send(&s.sender, &200, &s.public_key(), &EXPIRY)
        .is_err());
    assert_eq!(s.token.balance(&s.sender), 1_000);
}

#[test]
fn stolen_signature_cannot_redirect_funds() {
    let s = setup();
    let id = s.send();
    let mum = Address::generate(&s.env);
    let thief = Address::generate(&s.env);
    let signature = s.sign(&s.key, id, &mum);
    assert!(s.escrow.try_claim(&id, &thief, &signature).is_err());
    assert_eq!(s.token.balance(&thief), 0);
    assert_eq!(s.escrow.get_transfer(&id).status, Status::Pending);
}

#[test]
fn wrong_key_is_rejected() {
    let s = setup();
    let id = s.send();
    let thief = Address::generate(&s.env);
    let signature = s.sign(&SigningKey::from_bytes(&[8; 32]), id, &thief);
    assert!(s.escrow.try_claim(&id, &thief, &signature).is_err());
}

#[test]
fn signature_cannot_be_replayed_on_another_transfer() {
    let s = setup();
    let first = s.send();
    let second = s.send();
    let mum = Address::generate(&s.env);
    let signature = s.sign(&s.key, first, &mum);
    s.escrow.claim(&first, &mum, &signature);
    assert!(s.escrow.try_claim(&second, &mum, &signature).is_err());
    assert_eq!(s.token.balance(&mum), 200);
}

#[test]
fn cannot_claim_twice_or_refund_after_claim() {
    let s = setup();
    let id = s.send();
    s.send(); // leaves other people's money in the contract
    let mum = Address::generate(&s.env);
    let signature = s.sign(&s.key, id, &mum);
    s.escrow.claim(&id, &mum, &signature);
    assert_eq!(
        s.escrow.try_claim(&id, &mum, &signature),
        Err(Ok(Error::AlreadySettled))
    );
    s.env.ledger().set_timestamp(EXPIRY);
    assert_eq!(s.escrow.try_refund(&id), Err(Ok(Error::AlreadySettled)));
}

#[test]
fn expiry_switches_from_claim_to_refund() {
    let s = setup();
    let id = s.send();
    let mum = Address::generate(&s.env);
    let signature = s.sign(&s.key, id, &mum);

    s.env.ledger().set_timestamp(EXPIRY - 1);
    assert_eq!(s.escrow.try_refund(&id), Err(Ok(Error::NotExpired)));

    s.env.ledger().set_timestamp(EXPIRY);
    assert_eq!(
        s.escrow.try_claim(&id, &mum, &signature),
        Err(Ok(Error::Expired))
    );
    s.escrow.refund(&id);
    assert_eq!(s.token.balance(&s.sender), 1_000);
    assert_eq!(s.escrow.try_refund(&id), Err(Ok(Error::AlreadySettled)));
}

#[test]
fn rejects_bad_input() {
    let s = setup();
    let key = s.public_key();
    for amount in [0, -5] {
        assert_eq!(
            s.escrow.try_send(&s.sender, &amount, &key, &EXPIRY),
            Err(Ok(Error::InvalidAmount))
        );
    }
    for expiry in [START, START + MAX_LIFETIME_SECS + 1] {
        assert_eq!(
            s.escrow.try_send(&s.sender, &200, &key, &expiry),
            Err(Ok(Error::InvalidExpiry))
        );
    }
    assert_eq!(s.escrow.try_get_transfer(&99), Err(Ok(Error::NotFound)));
}
