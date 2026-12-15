import {
  Account, Address, BASE_FEE, Contract, Keypair, Networks, Operation, TransactionBuilder,
  authorizeEntry, nativeToScVal, rpc, scValToNative, xdr,
} from "@stellar/stellar-sdk";
import { config } from "./config.ts";

export const RPC_URL = "https://soroban-testnet.stellar.org";
export const NETWORK = Networks.TESTNET;
export const server = new rpc.Server(RPC_URL);

const UNITS_PER_CENT = 100_000n; // the token has 7 decimals
const TX_TIMEOUT_SECS = 60;
const APPROVAL_LEDGERS = 60; // about 5 minutes

export const centsToUnits = (cents: number) => BigInt(cents) * UNITS_PER_CENT;
export const unitsToCents = (units: bigint) => Number(units / UNITS_PER_CENT);

export interface Assertion {
  authenticatorData: Buffer;
  clientDataJSON: Buffer;
  signature: Buffer;
}

export interface SendRequest {
  wallet: string;
  cents: number;
  claimKey: Buffer;
  expiresAt: number;
}

/** A send waiting for the passkey. `entry` is the unsigned Soroban authorization. */
export interface PreparedSend extends SendRequest {
  entry: string;
  validUntil: number;
  challenge: Buffer;
}

type Op = xdr.Operation;
const relayer = () => Keypair.fromSecret(config.stellar.relayerSecret);
const address = (id: string) => new Address(id).toScVal();
const bytes = (value: Uint8Array) => nativeToScVal(value, { type: "bytes" });
const u64 = (value: number | bigint) => nativeToScVal(BigInt(value), { type: "u64" });
const i128 = (value: bigint) => nativeToScVal(value, { type: "i128" });

function buildTx(account: Account, op: Op) {
  return new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK })
    .addOperation(op)
    .setTimeout(TX_TIMEOUT_SECS)
    .build();
}

async function simulate(op: Op) {
  const account = new Account(relayer().publicKey(), "0");
  const sim = await server.simulateTransaction(buildTx(account, op));
  if (rpc.Api.isSimulationError(sim)) throw new Error(`Simulation failed: ${sim.error}`);
  return sim;
}

async function read<T>(contract: string, method: string, ...args: xdr.ScVal[]): Promise<T> {
  const sim = await simulate(new Contract(contract).call(method, ...args));
  return scValToNative(sim.result!.retval) as T;
}

// One source account means one sequence number, so submissions go one at a time.
let queue: Promise<unknown> = Promise.resolve();

export function submit(op: Op, signer: Keypair = relayer()): Promise<{ hash: string; value: any }> {
  const run = queue.then(() => submitNow(op, signer));
  queue = run.catch(() => {});
  return run;
}

async function submitNow(op: Op, signer: Keypair) {
  const tx = buildTx(await server.getAccount(signer.publicKey()), op);
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(signer);
  const sent = await server.sendTransaction(prepared);
  if (sent.status !== "PENDING" && sent.status !== "DUPLICATE") {
    throw new Error(`Transaction not accepted: ${sent.status}`);
  }
  // Wait past the transaction's own deadline, after which it can never land.
  const deadline = Date.now() + (TX_TIMEOUT_SECS + 15) * 1000;
  while (Date.now() < deadline) {
    const result = await server.getTransaction(sent.hash).catch(() => null);
    if (result?.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return { hash: sent.hash, value: result.returnValue && scValToNative(result.returnValue) };
    }
    if (result?.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`Transaction failed: ${sent.hash}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`Transaction timed out: ${sent.hash}`);
}

/** Deploys a wallet only `publicKey` can spend from. */
export async function createWallet(publicKey: Buffer, rpIdHash: Buffer): Promise<string> {
  const { value } = await submit(Operation.createCustomContract({
    address: new Address(relayer().publicKey()),
    wasmHash: Buffer.from(config.stellar.walletWasmHash, "hex"),
    constructorArgs: [bytes(publicKey), bytes(rpIdHash)],
    salt: crypto.getRandomValues(new Uint8Array(32)),
  }));
  return value as string;
}

export function mintTestDollars(to: string, cents: number) {
  return submit(
    new Contract(config.stellar.token).call("mint", address(to), i128(centsToUnits(cents))),
    Keypair.fromSecret(config.stellar.issuerSecret),
  );
}

export async function balanceCents(wallet: string): Promise<number> {
  return unitsToCents(await read<bigint>(config.stellar.token, "balance", address(wallet)));
}

function sendOp(request: SendRequest, auth?: xdr.SorobanAuthorizationEntry[]) {
  return Operation.invokeContractFunction({
    contract: config.stellar.escrow,
    function: "send",
    args: [
      address(request.wallet),
      i128(centsToUnits(request.cents)),
      bytes(request.claimKey),
      u64(request.expiresAt),
    ],
    auth,
  });
}

function assertionToScVal(a: Assertion): xdr.ScVal {
  return nativeToScVal({
    authenticator_data: a.authenticatorData,
    client_data_json: a.clientDataJSON,
    signature: a.signature,
  }, { type: {
    authenticator_data: ["symbol", "bytes"],
    client_data_json: ["symbol", "bytes"],
    signature: ["symbol", "bytes"],
  } });
}

/** Builds the transfer and returns the challenge the sender's passkey must sign. */
export async function prepareSend(request: SendRequest): Promise<PreparedSend> {
  const sim = await simulate(sendOp(request));
  const entries = sim.result!.auth;
  if (entries.length !== 1) throw new Error("Expected exactly one authorization");
  const validUntil = sim.latestLedger + APPROVAL_LEDGERS;
  let challenge: Buffer | undefined;
  await authorizeEntry(entries[0]!, async (_preimage, payload) => {
    challenge = Buffer.from(payload);
    return { signatureScVal: xdr.ScVal.scvVoid() };
  }, validUntil, NETWORK);
  return { ...request, entry: entries[0]!.toXdr("base64"), validUntil, challenge: challenge! };
}

export async function submitSend(prepared: PreparedSend, assertion: Assertion) {
  const entry = xdr.SorobanAuthorizationEntry.fromXdr(prepared.entry, "base64");
  const signed = await authorizeEntry(
    entry,
    async () => ({ signatureScVal: assertionToScVal(assertion) }),
    prepared.validUntil,
    NETWORK,
  );
  const { hash, value } = await submit(sendOp(prepared, [signed]));
  return { hash, escrowId: Number(value) };
}

/** Claimed money goes to the cash-out partner, which hands over local cash. */
export const payoutAddress = () => relayer().publicKey();

export async function claimPayload(escrowId: number): Promise<Buffer> {
  return Buffer.from(await read<Uint8Array>(
    config.stellar.escrow, "claim_payload", u64(escrowId), address(payoutAddress())));
}

export async function escrowStatus(escrowId: number): Promise<"Pending" | "Claimed" | "Refunded"> {
  const { status } = await read<{ status: number }>(config.stellar.escrow, "get_transfer", u64(escrowId));
  return (["Pending", "Claimed", "Refunded"] as const)[status]!;
}

export function submitClaim(escrowId: number, signature: Buffer) {
  return submit(new Contract(config.stellar.escrow)
    .call("claim", u64(escrowId), address(payoutAddress()), bytes(signature)));
}

export function submitRefund(escrowId: number) {
  return submit(new Contract(config.stellar.escrow).call("refund", u64(escrowId)));
}
