# Saywire

Send money home by saying so. Built on Stellar for Stellar Hacks: Full Orbit.

**Status:** in development, testnet only. The escrow contract is live; the chat app is being built.

## How the escrow works

1. The sender locks tokens against a one-time public key.
2. The matching private key travels in a claim link, so the recipient needs no wallet.
3. The recipient's signature names the destination, so a claim seen in flight cannot be redirected.
4. Unclaimed money returns to the sender after expiry.

A claim link works like cash: whoever opens it first can claim the money.

## Try it

Needs Rust, Node 24+ and the [Stellar CLI](https://developers.stellar.org/docs/tools/cli).

```sh
npm install
cargo test
ESCROW_CONTRACT_ID=CD37SHL4PSFBUGPMHOPYKFJYHIFOWZGDZZJ7TUJPJTUOVYCWEQNHDUNE npm run e2e
```
