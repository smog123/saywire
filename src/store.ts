import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";

export type TransferStatus =
  | "draft" | "cancelled" | "sending" | "pending" | "claiming" | "claimed" | "refunding" | "refunded";

export interface User {
  id: string;
  name: string;
  setup_token: string;
  credential_id: string | null;
  wallet: string | null;
}

export interface Transfer {
  id: string;
  claim_id: string;
  user_id: string;
  cents: number;
  recipient: string;
  note: string;
  status: TransferStatus;
  created_at: number;
  expires_at: number | null;
  prepared: string | null;
  escrow_id: number | null;
  claim_signature: string | null;
  pickup_code: string | null;
  send_hash: string | null;
  settle_hash: string | null;
}

export interface Message {
  id: number;
  author: "user" | "bot";
  text: string;
  link_label: string | null;
  link_url: string | null;
}

export const newToken = () => randomBytes(16).toString("base64url");
export const nowSecs = () => Math.floor(Date.now() / 1000);

export class Store {
  #db: DatabaseSync;

  constructor(path: string) {
    this.#db = new DatabaseSync(path);
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, setup_token TEXT NOT NULL UNIQUE,
        credential_id TEXT, wallet TEXT);
      CREATE TABLE IF NOT EXISTS transfers (
        id TEXT PRIMARY KEY, claim_id TEXT NOT NULL UNIQUE,
        user_id TEXT NOT NULL REFERENCES users(id),
        cents INTEGER NOT NULL, recipient TEXT NOT NULL, note TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft', created_at INTEGER NOT NULL,
        expires_at INTEGER, prepared TEXT, escrow_id INTEGER, claim_signature TEXT,
        pickup_code TEXT, send_hash TEXT, settle_hash TEXT);
      CREATE INDEX IF NOT EXISTS transfers_by_user ON transfers (user_id, created_at);
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, author TEXT NOT NULL,
        text TEXT NOT NULL, link_label TEXT, link_url TEXT);
      CREATE INDEX IF NOT EXISTS messages_by_user ON messages (user_id, id);
      -- The escrow refuses double claims and refunds, so retrying these is safe.
      UPDATE transfers SET status = 'pending' WHERE status IN ('claiming', 'refunding');
    `);
  }

  #get<T>(sql: string, ...args: (string | number)[]) {
    return this.#db.prepare(sql).get(...args) as T | undefined;
  }

  user(id: string, name: string): User {
    this.#db.prepare("INSERT INTO users (id, name, setup_token) VALUES (?, ?, ?) ON CONFLICT DO NOTHING")
      .run(id, name.slice(0, 40), newToken());
    return this.userById(id)!;
  }
  userById = (id: string) => this.#get<User>("SELECT * FROM users WHERE id = ?", id);
  userBySetupToken = (token: string) => this.#get<User>("SELECT * FROM users WHERE setup_token = ?", token);

  setWallet(id: string, credentialId: string, wallet: string) {
    this.#db.prepare("UPDATE users SET credential_id = ?, wallet = ? WHERE id = ?")
      .run(credentialId, wallet, id);
  }

  createTransfer(userId: string, cents: number, recipient: string, note: string): Transfer {
    const id = newToken();
    this.#db.prepare(`INSERT INTO transfers (id, claim_id, user_id, cents, recipient, note, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, newToken(), userId, cents, recipient, note, nowSecs());
    return this.transfer(id)!;
  }
  transfer = (id: string) => this.#get<Transfer>("SELECT * FROM transfers WHERE id = ?", id);
  transferByClaimId = (id: string) => this.#get<Transfer>("SELECT * FROM transfers WHERE claim_id = ?", id);

  recentTransfers(userId: string) {
    return this.#db.prepare(`SELECT * FROM transfers WHERE user_id = ? AND send_hash IS NOT NULL
      ORDER BY created_at DESC, rowid DESC LIMIT 5`).all(userId) as unknown as Transfer[];
  }
  expiredTransfers() {
    return this.#db.prepare("SELECT * FROM transfers WHERE status = 'pending' AND expires_at < ?")
      .all(nowSecs() - 10) as unknown as Transfer[];
  }
  cancelDrafts(userId: string) {
    return Number(this.#db.prepare("UPDATE transfers SET status = 'cancelled' WHERE user_id = ? AND status = 'draft'")
      .run(userId).changes);
  }

  /** Moves a transfer between states, or returns false if something else got there first. */
  advance(id: string, from: TransferStatus, to: TransferStatus,
    fields: Partial<Omit<Transfer, "id" | "status">> = {}): boolean {
    const keys = Object.keys(fields) as (keyof typeof fields)[];
    const sets = ["status = ?", ...keys.map((key) => `${key} = ?`)].join(", ");
    return this.#db.prepare(`UPDATE transfers SET ${sets} WHERE id = ? AND status = ?`)
      .run(to, ...keys.map((key) => fields[key]!), id, from).changes === 1;
  }

  addMessage(userId: string, author: Message["author"], text: string, link?: { label: string; url: string }) {
    this.#db.prepare("INSERT INTO messages (user_id, author, text, link_label, link_url) VALUES (?, ?, ?, ?, ?)")
      .run(userId, author, text, link?.label ?? null, link?.url ?? null);
  }
  messages(userId: string, after: number) {
    return this.#db.prepare("SELECT id, author, text, link_label, link_url FROM messages WHERE user_id = ? AND id > ? ORDER BY id LIMIT 200")
      .all(userId, after) as unknown as Message[];
  }
}
