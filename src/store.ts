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

type Value = string | number | null;
type Query = (sql: string, params?: Value[]) => Promise<{ rows: unknown[] }>;

export const newToken = () => randomBytes(16).toString("base64url");
export const nowSecs = () => Math.floor(Date.now() / 1000);

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, setup_token TEXT NOT NULL UNIQUE,
    credential_id TEXT, wallet TEXT)`,
  `CREATE TABLE IF NOT EXISTS transfers (
    id TEXT PRIMARY KEY, claim_id TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL REFERENCES users(id),
    cents INTEGER NOT NULL, recipient TEXT NOT NULL, note TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft', created_at INTEGER NOT NULL, expires_at INTEGER,
    prepared TEXT, escrow_id INTEGER, pickup_code TEXT, send_hash TEXT, settle_hash TEXT)`,
  "CREATE INDEX IF NOT EXISTS transfers_by_user ON transfers (user_id, created_at)",
  `CREATE TABLE IF NOT EXISTS messages (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY, user_id TEXT NOT NULL, author TEXT NOT NULL,
    text TEXT NOT NULL, link_label TEXT, link_url TEXT)`,
  "CREATE INDEX IF NOT EXISTS messages_by_user ON messages (user_id, id)",
  // The escrow refuses double claims and refunds, so retrying interrupted ones is safe.
  "UPDATE transfers SET status = 'pending' WHERE status IN ('claiming', 'refunding')",
];

export class Store {
  #query: Query;

  private constructor(query: Query) {
    this.#query = query;
  }

  /** Uses the Postgres server at `url`, or an embedded one saved in `folder`. */
  static async open(url: string, folder: string): Promise<Store> {
    let query: Query;
    if (url) {
      const { default: pg } = await import("pg");
      const pool = new pg.Pool({ connectionString: url, max: 5, connectionTimeoutMillis: 15_000 });
      pool.on("error", (error) => console.error("Idle database connection lost:", error.message));
      query = (sql, params) => pool.query(sql, params);
    } else {
      const { PGlite } = await import("@electric-sql/pglite");
      const db = new PGlite(folder);
      query = (sql, params) => db.query(sql, params);
    }
    for (const statement of SCHEMA) await query(statement);
    return new Store(query);
  }

  async #all<T>(sql: string, ...params: Value[]) {
    return (await this.#query(sql, params)).rows as T[];
  }
  async #one<T>(sql: string, ...params: Value[]) {
    return (await this.#all<T>(sql, ...params))[0];
  }

  async user(id: string, name: string): Promise<User> {
    await this.#query("INSERT INTO users (id, name, setup_token) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING",
      [id, name.slice(0, 40), newToken()]);
    return (await this.userById(id))!;
  }
  userById = (id: string) => this.#one<User>("SELECT * FROM users WHERE id = $1", id);
  userBySetupToken = (token: string) => this.#one<User>("SELECT * FROM users WHERE setup_token = $1", token);

  async setWallet(id: string, credentialId: string, wallet: string) {
    await this.#query("UPDATE users SET credential_id = $1, wallet = $2 WHERE id = $3", [credentialId, wallet, id]);
  }

  async createTransfer(userId: string, cents: number, recipient: string, note: string): Promise<Transfer> {
    return (await this.#one<Transfer>(`INSERT INTO transfers (id, claim_id, user_id, cents, recipient, note, created_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      newToken(), newToken(), userId, cents, recipient, note, nowSecs()))!;
  }
  transfer = (id: string) => this.#one<Transfer>("SELECT * FROM transfers WHERE id = $1", id);
  transferByClaimId = (id: string) => this.#one<Transfer>("SELECT * FROM transfers WHERE claim_id = $1", id);

  recentTransfers = (userId: string) => this.#all<Transfer>(
    "SELECT * FROM transfers WHERE user_id = $1 AND send_hash IS NOT NULL ORDER BY created_at DESC LIMIT 5", userId);
  expiredTransfers = () => this.#all<Transfer>(
    "SELECT * FROM transfers WHERE status = 'pending' AND expires_at < $1", nowSecs() - 10);

  async cancelDrafts(userId: string): Promise<boolean> {
    return (await this.#all(
      "UPDATE transfers SET status = 'cancelled' WHERE user_id = $1 AND status = 'draft' RETURNING id", userId)).length > 0;
  }

  /** Moves a transfer between states, or returns false if something else got there first. */
  async advance(id: string, from: TransferStatus, to: TransferStatus,
    fields: Partial<Omit<Transfer, "id" | "status">> = {}): Promise<boolean> {
    const keys = Object.keys(fields) as (keyof typeof fields)[];
    const sets = ["status = $1", ...keys.map((key, i) => `${key} = $${i + 4}`)].join(", ");
    const rows = await this.#all(`UPDATE transfers SET ${sets} WHERE id = $2 AND status = $3 RETURNING id`,
      to, id, from, ...keys.map((key) => fields[key]!));
    return rows.length === 1;
  }

  async addMessage(userId: string, author: Message["author"], text: string, link?: { label: string; url: string }) {
    await this.#query("INSERT INTO messages (user_id, author, text, link_label, link_url) VALUES ($1, $2, $3, $4, $5)",
      [userId, author, text, link?.label ?? null, link?.url ?? null]);
  }
  messages = (userId: string, after: number) => this.#all<Message>(
    "SELECT id, author, text, link_label, link_url FROM messages WHERE user_id = $1 AND id > $2 ORDER BY id LIMIT 200",
    userId, after);
}
