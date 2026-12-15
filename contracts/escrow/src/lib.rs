#![no_std]
//! Remittance escrow: send money to someone who has no wallet yet.
//!
//! The sender locks tokens against a one-time ed25519 public key. The matching
//! private key travels in the claim link. To claim, the recipient signs
//! (contract, transfer id, destination) with it, so a claim seen in flight
//! cannot be redirected to another address. Unclaimed money goes back to the
//! sender after expiry.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, xdr::ToXdr, Address,
    Bytes, BytesN, Env,
};

const DAY_IN_LEDGERS: u32 = 17_280; // at 5 seconds per ledger
const MAX_LIFETIME_SECS: u64 = 30 * 24 * 60 * 60;
const TTL_THRESHOLD: u32 = 45 * DAY_IN_LEDGERS;
const TTL_EXTEND: u32 = 60 * DAY_IN_LEDGERS;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    InvalidAmount = 1,
    InvalidExpiry = 2,
    NotFound = 3,
    AlreadySettled = 4,
    Expired = 5,
    NotExpired = 6,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Status {
    Pending = 0,
    Claimed = 1,
    Refunded = 2,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Transfer {
    pub sender: Address,
    pub amount: i128,
    pub claim_key: BytesN<32>,
    pub expires_at: u64,
    pub status: Status,
}

#[contracttype]
enum DataKey {
    Token,
    NextId,
    Transfer(u64),
}

#[contractevent]
pub struct Sent {
    #[topic]
    pub id: u64,
    pub sender: Address,
    pub amount: i128,
    pub expires_at: u64,
}

#[contractevent]
pub struct Claimed {
    #[topic]
    pub id: u64,
    pub to: Address,
    pub amount: i128,
}

#[contractevent]
pub struct Refunded {
    #[topic]
    pub id: u64,
    pub sender: Address,
    pub amount: i128,
}

#[contract]
pub struct RemitEscrow;

#[contractimpl]
impl RemitEscrow {
    pub fn __constructor(env: Env, token: Address) {
        env.storage().instance().set(&DataKey::Token, &token);
        env.storage().instance().set(&DataKey::NextId, &1u64);
    }

    /// Lock `amount` until it is claimed or `expires_at` (unix seconds) passes.
    pub fn send(
        env: Env,
        sender: Address,
        amount: i128,
        claim_key: BytesN<32>,
        expires_at: u64,
    ) -> Result<u64, Error> {
        sender.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let now = env.ledger().timestamp();
        if expires_at <= now || expires_at > now + MAX_LIFETIME_SECS {
            return Err(Error::InvalidExpiry);
        }

        let store = env.storage().instance();
        let id: u64 = store.get(&DataKey::NextId).unwrap();
        store.set(&DataKey::NextId, &(id + 1));
        store.extend_ttl(TTL_THRESHOLD, TTL_EXTEND);

        let transfer = Transfer {
            sender: sender.clone(),
            amount,
            claim_key,
            expires_at,
            status: Status::Pending,
        };
        save(&env, id, &transfer);
        token_client(&env).transfer(&sender, env.current_contract_address(), &amount);

        Sent { id, sender, amount, expires_at }.publish(&env);
        Ok(id)
    }

    /// Release a transfer to `to`. Anyone may submit this, so a relayer can pay
    /// the fee; only the claim key's signature decides where the money goes.
    pub fn claim(env: Env, id: u64, to: Address, signature: BytesN<64>) -> Result<(), Error> {
        let mut transfer = pending(&env, id)?;
        if env.ledger().timestamp() >= transfer.expires_at {
            return Err(Error::Expired);
        }
        let payload = Self::claim_payload(env.clone(), id, to.clone());
        env.crypto()
            .ed25519_verify(&transfer.claim_key, &payload, &signature);

        transfer.status = Status::Claimed;
        save(&env, id, &transfer);
        token_client(&env).transfer(&env.current_contract_address(), &to, &transfer.amount);

        Claimed { id, to, amount: transfer.amount }.publish(&env);
        Ok(())
    }

    /// Return an expired transfer to its sender. Anyone may submit this.
    pub fn refund(env: Env, id: u64) -> Result<(), Error> {
        let mut transfer = pending(&env, id)?;
        if env.ledger().timestamp() < transfer.expires_at {
            return Err(Error::NotExpired);
        }
        transfer.status = Status::Refunded;
        save(&env, id, &transfer);
        token_client(&env).transfer(
            &env.current_contract_address(),
            &transfer.sender,
            &transfer.amount,
        );

        Refunded { id, sender: transfer.sender, amount: transfer.amount }.publish(&env);
        Ok(())
    }

    /// The exact bytes the claim key must sign.
    pub fn claim_payload(env: Env, id: u64, to: Address) -> Bytes {
        (env.current_contract_address(), id, to).to_xdr(&env)
    }

    pub fn get_transfer(env: Env, id: u64) -> Result<Transfer, Error> {
        load(&env, id)
    }

    pub fn token(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Token).unwrap()
    }
}

fn token_client(env: &Env) -> token::TokenClient<'_> {
    token::TokenClient::new(env, &RemitEscrow::token(env.clone()))
}

fn load(env: &Env, id: u64) -> Result<Transfer, Error> {
    env.storage()
        .persistent()
        .get(&DataKey::Transfer(id))
        .ok_or(Error::NotFound)
}

fn pending(env: &Env, id: u64) -> Result<Transfer, Error> {
    let transfer = load(env, id)?;
    if transfer.status != Status::Pending {
        return Err(Error::AlreadySettled);
    }
    Ok(transfer)
}

fn save(env: &Env, id: u64, transfer: &Transfer) {
    let key = DataKey::Transfer(id);
    let store = env.storage().persistent();
    store.set(&key, transfer);
    store.extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
}

#[cfg(test)]
mod test;
