// The product: what the assistant says and how a transfer moves between states.
// Chat channels and the web pages both call into this.
import { createHash, createPublicKey, randomInt, verify } from "node:crypto";
import { config } from "./config.ts";
import { parseMessage } from "./parse.ts";
import * as stellar from "./stellar.ts";
import { nowSecs, type Store, type Transfer } from "./store.ts";
import { publicKeyFromSpki, signatureFromDer } from "./webauthn.ts";

export interface Reply {
  text: string;
  link?: { label: string; url: string };
}

/** A problem worth showing to the person, as opposed to a bug. */
export class UserError extends Error {}

const WELCOME_CENTS = 10_000;
const MAX_CENTS = 100_000;
const DRAFT_LIFETIME_SECS = 15 * 60;
const TRANSFER_LIFETIME_SECS = 7 * 24 * 60 * 60;
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export const dollars = (cents: number) =>
  (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

const STATUS_TEXT: Partial<Record<Transfer["status"], string>> = {
  sending: "being sent",
  pending: "waiting to be collected",
  claiming: "being collected",
  claimed: "collected",
  refunding: "being returned to you",
  refunded: "returned to you",
};

export class App {
  store: Store;
  notify: (userId: string, reply: Reply) => Promise<void>;
  #creatingWallet = new Set<string>();

  constructor(store: Store, notify: App["notify"]) {
    this.store = store;
    this.notify = notify;
  }

  // ---- Chat ----

  async handleMessage(userId: string, name: string, text: string): Promise<Reply> {
    const user = await this.store.user(userId, name);
    if (!user.wallet) {
      return {
        text: `Hi ${user.name}! I send money home when you tell me to.\n\nFirst, set up your wallet with your fingerprint, face or PIN. You'll get ${dollars(WELCOME_CENTS)} in test dollars to try it.`,
        link: { label: "Set up my wallet", url: `${config.publicUrl}/setup/${user.setup_token}` },
      };
    }
    if (/^\/?cancel\b/i.test(text.trim())) {
      return { text: await this.store.cancelDrafts(userId) ? "Cancelled. Nothing was sent." : "There's nothing waiting to cancel." };
    }

    const intent = await parseMessage(text.slice(0, 500));
    switch (intent.kind) {
      case "balance":
        return { text: `You have ${dollars(await stellar.balanceCents(user.wallet))} in test dollars.` };
      case "history": {
        const lines = (await this.store.recentTransfers(userId))
          .map((t) => `${dollars(t.cents)} to ${t.recipient}: ${STATUS_TEXT[t.status] ?? t.status}`);
        return { text: lines.length ? lines.join("\n") : "You haven't sent anything yet." };
      }
      case "send_incomplete":
        return { text: {
          amount: "How much should I send? For example: “Send 20 dollars to Mum”.",
          recipient: "Who is it for? For example: “Send 20 dollars to Mum”.",
          currency: "I can only send US dollars for now. How many dollars should I send?",
        }[intent.missing] };
      case "send":
        return this.#draft(userId, user.wallet, intent);
      case "help":
        return { text: "Tell me who to pay and how much, like “Send 20 dollars to Mum for medicine”.\n\nYou can also ask for your balance or your history." };
      default:
        return { text: "I didn't catch that. Try “Send 20 dollars to Mum”, “balance” or “history”." };
    }
  }

  async #draft(userId: string, wallet: string, send: { cents: number; recipient: string; note: string }): Promise<Reply> {
    if (!Number.isSafeInteger(send.cents) || send.cents < 1) return { text: "That amount is too small to send." };
    if (send.cents > MAX_CENTS) return { text: `The most you can send at once is ${dollars(MAX_CENTS)}.` };
    const balance = await stellar.balanceCents(wallet);
    if (send.cents > balance) {
      return { text: `You have ${dollars(balance)}, which isn't enough to send ${dollars(send.cents)}.` };
    }
    await this.store.cancelDrafts(userId); // only the latest request can be approved
    const transfer = await this.store.createTransfer(userId, send.cents, send.recipient, send.note);
    const local = await localEstimate(send.cents);
    return {
      text: [
        `Send ${dollars(send.cents)} to ${send.recipient}${send.note ? ` for ${send.note}` : ""}?`,
        local && `They get about ${local}.`,
        "Fee: $0.00",
        "\nCheck the details, then approve it yourself. Nothing moves until you do.",
      ].filter(Boolean).join("\n"),
      link: { label: "Review and approve", url: `${config.publicUrl}/approve/${transfer.id}` },
    };
  }

  // ---- Wallet setup ----

  async setupDetails(token: string) {
    const user = await this.store.userBySetupToken(token);
    if (!user) throw new UserError("This setup link isn't valid. Ask the assistant for a new one.");
    return { name: user.name, rpId: config.rpId, ready: Boolean(user.wallet) };
  }

  async createWallet(token: string, credentialId: string, spki: Buffer) {
    if ((await this.setupDetails(token)).ready) throw new UserError("Your wallet is already set up.");
    const user = (await this.store.userBySetupToken(token))!;
    let publicKey: Buffer;
    try {
      publicKey = publicKeyFromSpki(spki);
    } catch (error) {
      throw new UserError((error as Error).message);
    }
    if (this.#creatingWallet.has(user.id)) throw new UserError("Your wallet is being created. One moment.");
    this.#creatingWallet.add(user.id);
    try {
      const wallet = await stellar.createWallet(publicKey, createHash("sha256").update(config.rpId).digest());
      await stellar.mintTestDollars(wallet, WELCOME_CENTS);
      await this.store.setWallet(user.id, credentialId, wallet);
    } finally {
      this.#creatingWallet.delete(user.id);
    }
    this.#notify(user.id, {
      text: `Your wallet is ready, with ${dollars(WELCOME_CENTS)} in test dollars.\n\nTry: “Send 20 dollars to Mum for medicine”`,
    });
  }

  // ---- Approval ----

  async #openDraft(id: string): Promise<Transfer> {
    const transfer = await this.store.transfer(id);
    if (!transfer) throw new UserError("This approval link isn't valid.");
    if (transfer.status === "draft" && transfer.created_at + DRAFT_LIFETIME_SECS < nowSecs()) {
      await this.store.advance(id, "draft", "cancelled");
      transfer.status = "cancelled";
    }
    if (transfer.status === "cancelled") throw new UserError("This request has expired. Ask the assistant again.");
    return transfer;
  }

  async approvalDetails(id: string) {
    const t = await this.#openDraft(id);
    const user = (await this.store.userById(t.user_id))!;
    return {
      cents: t.cents, recipient: t.recipient, note: t.note, sender: user.name,
      open: t.status === "draft", status: STATUS_TEXT[t.status] ?? t.status,
      claimUrl: `${config.publicUrl}/claim/${t.claim_id}`, sendHash: t.send_hash,
    };
  }

  async prepareApproval(id: string, claimKey: Buffer) {
    const transfer = await this.#openDraft(id);
    if (transfer.status !== "draft") throw new UserError("This transfer was already approved.");
    if (claimKey.length !== 32) throw new UserError("Invalid claim key.");
    const user = (await this.store.userById(transfer.user_id))!;
    const prepared = await stellar.prepareSend({
      wallet: user.wallet!, cents: transfer.cents, claimKey,
      expiresAt: nowSecs() + TRANSFER_LIFETIME_SECS,
    });
    const saved = JSON.stringify({ ...prepared,
      claimKey: claimKey.toString("base64"), challenge: prepared.challenge.toString("base64") });
    if (!await this.store.advance(id, "draft", "draft", { prepared: saved })) {
      throw new UserError("This transfer was already approved.");
    }
    return {
      challenge: prepared.challenge.toString("base64url"),
      credentialId: user.credential_id!, rpId: config.rpId,
    };
  }

  async submitApproval(id: string, assertion: { authenticatorData: Buffer; clientDataJSON: Buffer; signature: Buffer }) {
    const transfer = await this.#openDraft(id);
    if (!transfer.prepared) throw new UserError("Please approve again.");
    const raw = JSON.parse(transfer.prepared);
    const prepared: stellar.PreparedSend = { ...raw,
      claimKey: Buffer.from(raw.claimKey, "base64"), challenge: Buffer.from(raw.challenge, "base64") };
    let signature: Buffer;
    try {
      signature = signatureFromDer(assertion.signature);
    } catch (error) {
      throw new UserError((error as Error).message);
    }
    if (!await this.store.advance(id, "draft", "sending")) throw new UserError("This transfer was already approved.");
    let sent: { hash: string; escrowId: number };
    try {
      sent = await stellar.submitSend(prepared, { ...assertion, signature });
    } catch (error) {
      // submit() only fails once the transaction can no longer land.
      await this.store.advance(id, "sending", "draft");
      throw error;
    }
    // The money has moved, so from here the transfer must never go back to draft.
    await retry(() => this.store.advance(id, "sending", "pending",
      { send_hash: sent.hash, escrow_id: sent.escrowId, expires_at: prepared.expiresAt }));
    this.#notify(transfer.user_id, {
      text: `Sent ${dollars(transfer.cents)} to ${transfer.recipient}. Share the claim link from the approval page. I'll tell you when they collect it.`,
    });
  }

  // ---- Claim ----

  async #claimable(claimId: string): Promise<Transfer> {
    const transfer = await this.store.transferByClaimId(claimId);
    if (!transfer?.send_hash) throw new UserError("This claim link isn't valid.");
    return transfer;
  }

  async claimDetails(claimId: string) {
    const t = await this.#claimable(claimId);
    return {
      cents: t.cents, recipient: t.recipient, note: t.note,
      sender: (await this.store.userById(t.user_id))!.name, status: t.status, expiresAt: t.expires_at,
      local: await localEstimate(t.cents),
      payload: (await stellar.claimPayload(t.escrow_id!)).toString("base64url"),
    };
  }

  async claim(claimId: string, signature: Buffer) {
    const t = await this.#claimable(claimId);
    // Check the signature here too, so a wrong link can't hold up the real one.
    const claimKey = Buffer.from(JSON.parse(t.prepared!).claimKey, "base64");
    const key = createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, claimKey]), format: "der", type: "spki" });
    if (!verify(null, await stellar.claimPayload(t.escrow_id!), key, signature)) {
      throw new UserError("This claim link is incomplete. Ask the sender to share it again.");
    }
    if (t.status === "claimed") return { pickupCode: t.pickup_code!, hash: t.settle_hash };
    if (t.status === "pending" && t.expires_at! <= nowSecs()) {
      throw new UserError("This transfer has expired and is going back to the sender.");
    }
    if (!await this.store.advance(t.id, "pending", "claiming")) {
      throw new UserError(t.status === "claiming"
        ? "This transfer is being collected. Try again in a moment."
        : "This transfer was returned to the sender.");
    }
    try {
      const hash = await settled(t.escrow_id!, "Claimed", () => stellar.submitClaim(t.escrow_id!, signature));
      const pickupCode = `${randomInt(1000, 10000)}-${randomInt(1000, 10000)}`;
      await this.store.advance(t.id, "claiming", "claimed", { settle_hash: hash, pickup_code: pickupCode });
      this.#notify(t.user_id, { text: `${t.recipient} collected your ${dollars(t.cents)}.` });
      return { pickupCode, hash };
    } catch (error) {
      await this.store.advance(t.id, "claiming", "pending");
      throw error;
    }
  }

  // ---- Refunds ----

  async refundExpired() {
    for (const t of await this.store.expiredTransfers()) {
      if (!await this.store.advance(t.id, "pending", "refunding")) continue;
      try {
        const hash = await settled(t.escrow_id!, "Refunded", () => stellar.submitRefund(t.escrow_id!));
        await this.store.advance(t.id, "refunding", "refunded", { settle_hash: hash });
        this.#notify(t.user_id, { text: `${t.recipient} didn't collect ${dollars(t.cents)} in time, so it's back in your wallet.` });
      } catch (error) {
        await this.store.advance(t.id, "refunding", "pending");
        console.error("Refund failed, will retry:", (error as Error).message);
      }
    }
  }

  #notify(userId: string, reply: Reply) {
    this.notify(userId, reply).catch((error) => console.error("Could not notify:", error.message));
  }
}

async function retry<T>(action: () => Promise<T>, attempts = 5): Promise<T> {
  for (let left = attempts - 1; ; left--) {
    try {
      return await action();
    } catch (error) {
      if (left === 0) throw error;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

/** Submits a claim or refund. If a restart hid an earlier success, accepts that instead. */
async function settled(escrowId: number, goal: "Claimed" | "Refunded", submit: () => Promise<{ hash: string }>) {
  try {
    return (await submit()).hash;
  } catch (error) {
    if (await stellar.escrowStatus(escrowId).catch(() => undefined) === goal) return null;
    throw error;
  }
}

let rate: { value: number; at: number } | undefined;

/** An estimate in the payout currency, or null when it's dollars or unavailable. */
async function localEstimate(cents: number): Promise<string | null> {
  if (config.payoutCurrency === "USD") return null;
  try {
    if (!rate || Date.now() - rate.at > 3_600_000) {
      const res = await fetch("https://open.er-api.com/v6/latest/USD", { signal: AbortSignal.timeout(5000) });
      const value = ((await res.json()) as { rates?: Record<string, number> }).rates?.[config.payoutCurrency];
      if (!value) return null;
      rate = { value, at: Date.now() };
    }
    return new Intl.NumberFormat("en", { style: "currency", currency: config.payoutCurrency, maximumFractionDigits: 0 })
      .format((cents / 100) * rate.value);
  } catch {
    return null;
  }
}
