// Runs the whole money flow on testnet with a software passkey.
// Needs the .env written by "npm run setup".
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { Address, Contract, Keypair, nativeToScVal } from "@stellar/stellar-sdk";
import { config } from "../src/config.ts";
import {
  balanceCents, claimPayload, createWallet, mintTestDollars, payoutAddress, prepareSend, server,
  submit, submitClaim, submitRefund, submitSend, type Assertion,
} from "../src/stellar.ts";
import { publicKeyFromSpki, signatureFromDer } from "../src/webauthn.ts";

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest();
const show = (label: string, hash: string) =>
  console.log(`${label}\n  https://stellar.expert/explorer/testnet/tx/${hash}`);
const nowSecs = async () => {
  const { sequence } = await server.getLatestLedger();
  const { ledgers } = await server.getLedgers({ startLedger: sequence, pagination: { limit: 1 } });
  return Number(ledgers[0]!.ledgerCloseTime);
};

function approve(key: KeyObject, challenge: Buffer): Assertion {
  const clientDataJSON = Buffer.from(
    `{"type":"webauthn.get","challenge":"${challenge.toString("base64url")}","origin":"${config.publicUrl}","crossOrigin":false}`);
  const authenticatorData = Buffer.concat([sha256(config.rpId), Buffer.from([0x05, 0, 0, 0, 0])]);
  const der = sign("sha256", Buffer.concat([authenticatorData, sha256(clientDataJSON)]), key);
  return { authenticatorData, clientDataJSON, signature: signatureFromDer(der) };
}

const passkey = generateKeyPairSync("ec", { namedCurve: "P-256" });
const thief = generateKeyPairSync("ec", { namedCurve: "P-256" });
const spki = passkey.publicKey.export({ type: "spki", format: "der" });
const wallet = await createWallet(publicKeyFromSpki(spki), sha256(config.rpId));
show(`Wallet ${wallet} funded with $100`, (await mintTestDollars(wallet, 10_000)).hash);
assert.equal(await balanceCents(wallet), 10_000);

const claimKey = Keypair.random();
const request = async (lifetime: number) => ({
  wallet, cents: 2_000, claimKey: Buffer.from(claimKey.rawPublicKey()),
  expiresAt: (await nowSecs()) + lifetime,
});

const prepared = await prepareSend(await request(3600));
await assert.rejects(submitSend(prepared, approve(thief.privateKey, prepared.challenge)));
console.log("Another passkey cannot approve the transfer");
await assert.rejects(submitSend({ ...prepared, cents: 9_000 }, approve(passkey.privateKey, prepared.challenge)));
console.log("The amount cannot be changed after approval");
assert.equal(await balanceCents(wallet), 10_000);

const sent = await submitSend(prepared, approve(passkey.privateKey, prepared.challenge));
show("Sent $20 with a passkey", sent.hash);
assert.equal(await balanceCents(wallet), 8_000);

const signature = Buffer.from(claimKey.sign(await claimPayload(sent.escrowId)));
await assert.rejects(submit(new Contract(config.stellar.escrow).call("claim",
  nativeToScVal(BigInt(sent.escrowId), { type: "u64" }), new Address(wallet).toScVal(),
  nativeToScVal(signature, { type: "bytes" }))));
console.log("A copied claim cannot be redirected");

const before = await balanceCents(payoutAddress());
show("Recipient claimed", (await submitClaim(sent.escrowId, signature)).hash);
assert.equal(await balanceCents(payoutAddress()), before + 2_000);

const expiring = await prepareSend(await request(45));
const second = await submitSend(expiring, approve(passkey.privateKey, expiring.challenge));
assert.equal(await balanceCents(wallet), 6_000);
while ((await nowSecs()) < expiring.expiresAt) await new Promise((r) => setTimeout(r, 3000));
show("Unclaimed transfer refunded", (await submitRefund(second.escrowId)).hash);
assert.equal(await balanceCents(wallet), 8_000);

console.log("\nAll testnet checks passed");
