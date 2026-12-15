// Runs the escrow on Stellar testnet with throwaway accounts.
// Usage: ESCROW_CONTRACT_ID=C... npm run e2e
import assert from "node:assert/strict";
import { Keypair, Networks, contract, rpc } from "@stellar/stellar-sdk";

const contractId = process.env.ESCROW_CONTRACT_ID;
if (!contractId) throw new Error("Set ESCROW_CONTRACT_ID");
const rpcUrl = "https://soroban-testnet.stellar.org";
const networkPassphrase = Networks.TESTNET;
const server = new rpc.Server(rpcUrl);

async function fundedAccount() {
  const keypair = Keypair.random();
  const res = await fetch(`https://friendbot.stellar.org?addr=${keypair.publicKey()}`);
  if (!res.ok) throw new Error(`Friendbot: ${res.status} ${await res.text()}`);
  return keypair;
}

function connect(id, keypair) {
  return contract.Client.from({
    contractId: id, rpcUrl, networkPassphrase,
    publicKey: keypair.publicKey(),
    ...contract.basicNodeSigner(keypair, networkPassphrase),
  });
}

async function submit(label, tx) {
  const sent = await tx.signAndSend();
  const hash = sent.sendTransactionResponse.hash;
  console.log(`${label}\n  https://stellar.expert/explorer/testnet/tx/${hash}`);
  return sent.result;
}

const now = async () => {
  const { sequence } = await server.getLatestLedger();
  const { ledgers } = await server.getLedgers({ startLedger: sequence, pagination: { limit: 1 } });
  return Number(ledgers[0].ledgerCloseTime);
};

const [sender, mum, thief, relayer] = await Promise.all([1, 2, 3, 4].map(fundedAccount));
const senderEscrow = await connect(contractId, sender);
const relayerEscrow = await connect(contractId, relayer);
const token = await connect((await senderEscrow.token()).result, relayer);
const balance = async (id) => (await token.balance({ id })).result;

const amount = 20_0000000n;
const send = async (claimKey, lifetime) =>
  (await submit("Sent 20 XLM into escrow", await senderEscrow.send({
    sender: sender.publicKey(), amount,
    claim_key: claimKey.rawPublicKey(),
    expires_at: BigInt((await now()) + lifetime),
  }))).unwrap();

// 1. Send, then claim through a relayer so the recipient pays no fee.
const claimKey = Keypair.random();
const id = await send(claimKey, 3600);
const payload = (await relayerEscrow.claim_payload({ id, to: mum.publicKey() })).result;
const signature = claimKey.sign(payload);

// 2. A thief copies the signature and tries to redirect the money.
const attack = await relayerEscrow.claim({ id, to: thief.publicKey(), signature })
  .then((tx) => rpc.Api.isSimulationError(tx.simulation), () => true);
assert.ok(attack, "redirected claim must be rejected");
console.log("Redirected claim rejected (simulation, never submitted)");

const before = await balance(mum.publicKey());
(await submit("Recipient claimed", await relayerEscrow.claim({ id, to: mum.publicKey(), signature }))).unwrap();
assert.equal(await balance(mum.publicKey()), before + amount);
assert.equal((await relayerEscrow.get_transfer({ id })).result.unwrap().status, 1);

// 3. An unclaimed transfer goes back to the sender.
const expiring = await send(Keypair.random(), 45);
const { expires_at } = (await relayerEscrow.get_transfer({ id: expiring })).result.unwrap();
while ((await now()) < Number(expires_at)) await new Promise((r) => setTimeout(r, 3000));
const beforeRefund = await balance(sender.publicKey());
(await submit("Expired transfer refunded", await relayerEscrow.refund({ id: expiring }))).unwrap();
assert.equal(await balance(sender.publicKey()), beforeRefund + amount);

console.log("\nAll testnet checks passed");
