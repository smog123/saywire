// Creates accounts, a test dollar and the contracts on testnet, then fills in .env.
// Safe to run again: it stops if .env is already set up.
import { appendFileSync, chmodSync, existsSync, readFileSync } from "node:fs";
import { Address, Asset, BASE_FEE, Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { NETWORK, server, submit } from "../src/stellar.ts";

const existing = existsSync(".env") ? readFileSync(".env", "utf8") : "";
if (/^RELAYER_SECRET=.+/m.test(existing)) {
  console.log(".env is already set up. Remove its Stellar lines to start over.");
  process.exit(0);
}

const relayer = Keypair.random();
const issuer = Keypair.random();
for (const account of [relayer, issuer]) {
  const res = await fetch(`https://friendbot.stellar.org?addr=${account.publicKey()}`);
  if (!res.ok) throw new Error(`Friendbot failed: ${res.status}`);
}
console.log("Funded relayer and issuer accounts");

const dollar = new Asset("TUSD", issuer.publicKey());
const trust = new TransactionBuilder(await server.getAccount(relayer.publicKey()), {
  fee: BASE_FEE, networkPassphrase: NETWORK,
}).addOperation(Operation.changeTrust({ asset: dollar })).setTimeout(60).build();
trust.sign(relayer);
const { hash } = await server.sendTransaction(trust);
if ((await server.pollTransaction(hash)).status !== "SUCCESS") throw new Error("Trustline failed");

await submit(Operation.createStellarAssetContract({ asset: dollar }), relayer);
const token = dollar.contractId(NETWORK);
console.log(`Test dollar: ${token}`);

const upload = async (name: string) => {
  const wasm = readFileSync(new URL(`../contracts/wasm/${name}.wasm`, import.meta.url));
  const { value } = await submit(Operation.uploadContractWasm({ wasm }), relayer);
  return Buffer.from(value as Uint8Array);
};
const walletWasmHash = await upload("passkey_wallet");
const { value: escrow } = await submit(Operation.createCustomContract({
  address: new Address(relayer.publicKey()),
  wasmHash: await upload("remit_escrow"),
  constructorArgs: [new Address(token).toScVal()],
  salt: crypto.getRandomValues(new Uint8Array(32)),
}), relayer);
console.log(`Escrow: ${escrow}`);

appendFileSync(".env", `${existing && !existing.endsWith("\n") ? "\n" : ""}
# Stellar testnet, written by npm run setup
RELAYER_SECRET=${relayer.secret()}
ISSUER_SECRET=${issuer.secret()}
TOKEN_CONTRACT_ID=${token}
ESCROW_CONTRACT_ID=${escrow}
WALLET_WASM_HASH=${walletWasmHash.toString("hex")}
`);
chmodSync(".env", 0o600);
console.log("Saved to .env. Start the app with: npm start");
