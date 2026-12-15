import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { UserError, type App } from "./app.ts";
import { config } from "./config.ts";
import { newToken } from "./store.ts";
import type { WhatsApp } from "./whatsapp.ts";
import { fromPcm16, MAX_PCM_BYTES, transcribe } from "./voice.ts";

const asset = (path: string, type: string) => ({ type, body: readFileSync(new URL(path, import.meta.url)) });
const html = (name: string) => asset(`../public/${name}.html`, "text/html; charset=utf-8");
const script = (path: string) => asset(path, "text/javascript; charset=utf-8");

const PAGES = { "": html("index"), setup: html("setup"), approve: html("approve"), claim: html("claim") };
const ASSETS: Record<string, { type: string; body: Buffer }> = {
  "/style.css": asset("../public/style.css", "text/css; charset=utf-8"),
  "/common.js": script("../public/common.js"),
  "/index.js": script("../public/index.js"),
  "/setup.js": script("../public/setup.js"),
  "/approve.js": script("../public/approve.js"),
  "/claim.js": script("../public/claim.js"),
  "/vendor/ed25519.js": script("../node_modules/@noble/ed25519/index.js"),
  "/favicon.svg": asset("../public/favicon.svg", "image/svg+xml"),
};

const HEADERS = {
  "content-security-policy":
    "default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "cache-control": "no-store",
};

function reply(res: ServerResponse, status: number, type: string, body: string | Buffer, extra = {}) {
  res.writeHead(status, { ...HEADERS, "content-type": type, ...extra }).end(body);
}
const json = (res: ServerResponse, status: number, body: unknown, extra = {}) =>
  reply(res, status, "application/json", JSON.stringify(body), extra);

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new UserError("Request too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!req.headers["content-type"]?.startsWith("application/json")) throw new UserError("Expected JSON.");
  const body = (await readBody(req, 20_000)).toString();
  try {
    const value = JSON.parse(body);
    if (value && typeof value === "object") return value;
  } catch { /* handled below */ }
  throw new UserError("Invalid request.");
}

function readAudio(req: IncomingMessage): Promise<Buffer> {
  if (req.headers["content-type"] !== "application/octet-stream") throw new UserError("Expected audio.");
  return readBody(req, MAX_PCM_BYTES);
}

function text(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== "string" || !value) throw new UserError("Invalid request.");
  return value;
}
const decode = (body: Record<string, unknown>, key: string) => Buffer.from(text(body, key), "base64url");

/** Each browser gets its own chat, identified by a private cookie. */
function webUser(req: IncomingMessage) {
  const existing = /(?:^|;\s*)sid=([\w-]{22})(?:;|$)/.exec(req.headers.cookie ?? "")?.[1];
  const sid = existing ?? newToken();
  const secure = config.publicUrl.startsWith("https://") ? "; Secure" : "";
  return {
    id: `web:${createHash("sha256").update(sid).digest("hex").slice(0, 32)}`,
    cookie: existing ? {} : { "set-cookie": `sid=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}` },
  };
}

export function startWeb(app: App, whatsapp?: WhatsApp) {
  const chat = async (userId: string, shown: string, message: string) => {
    app.store.addMessage(userId, "user", shown);
    const answer = await app.handleMessage(userId, "there", message);
    app.store.addMessage(userId, "bot", answer.text, answer.link);
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", config.publicUrl);
    const [first = "", second = "", third = "", fourth = ""] = url.pathname.split("/").slice(1);
    const get = req.method === "GET";
    const post = req.method === "POST";

    if (get && ASSETS[url.pathname]) return reply(res, 200, ASSETS[url.pathname]!.type, ASSETS[url.pathname]!.body);
    if (get && first in PAGES && !third) {
      const page = PAGES[first as keyof typeof PAGES];
      return reply(res, 200, page.type, page.body);
    }

    if (post && whatsapp && url.pathname === "/webhooks/whatsapp") {
      const params = new URLSearchParams((await readBody(req, 20_000)).toString());
      const signature = req.headers["x-twilio-signature"];
      if (typeof signature !== "string" || !whatsapp.isGenuine(params, signature)) {
        return json(res, 403, { error: "Invalid signature." });
      }
      reply(res, 200, "text/xml", "<Response/>"); // answer now; Twilio gives up after 15 seconds
      whatsapp.handle(app, params).catch((error) => console.error(error.message));
      return;
    }

    const route = `${req.method} ${second}${fourth ? `/${fourth}` : ""}`;
    if (first === "api" && second === "chat" && !third) {
      const user = webUser(req);
      if (get) {
        return json(res, 200, app.store.messages(user.id, Number(url.searchParams.get("after")) || 0), user.cookie);
      }
      if (post) {
        const message = text(await readJson(req), "text").slice(0, 500);
        await chat(user.id, message, message);
        return json(res, 200, {}, user.cookie);
      }
    }
    if (post && first === "api" && second === "voice" && !third) {
      const user = webUser(req);
      const heard = (await transcribe(fromPcm16(await readAudio(req)))).slice(0, 500);
      await chat(user.id, `🎤 ${heard}`, heard);
      return json(res, 200, {}, user.cookie);
    }
    if (first === "api" && third) {
      switch (route) {
        case "GET setup": return json(res, 200, app.setupDetails(third));
        case "POST setup": {
          const body = await readJson(req);
          await app.createWallet(third, text(body, "credentialId"), decode(body, "publicKey"));
          return json(res, 200, {});
        }
        case "GET approve": return json(res, 200, app.approvalDetails(third));
        case "POST approve/prepare":
          return json(res, 200, await app.prepareApproval(third, decode(await readJson(req), "claimKey")));
        case "POST approve/submit": {
          const body = await readJson(req);
          await app.submitApproval(third, {
            authenticatorData: decode(body, "authenticatorData"),
            clientDataJSON: decode(body, "clientDataJSON"),
            signature: decode(body, "signature"),
          });
          return json(res, 200, app.approvalDetails(third));
        }
        case "GET claim": return json(res, 200, await app.claimDetails(third));
        case "POST claim":
          return json(res, 200, await app.claim(third, decode(await readJson(req), "signature")));
      }
    }
    json(res, 404, { error: "Not found." });
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (error instanceof UserError) return json(res, 400, { error: error.message });
      console.error(`${req.method} failed:`, error);
      json(res, 500, { error: "Something went wrong on our side. Please try again." });
    });
  });
  return new Promise<typeof server>((resolve) => server.listen(config.port, () => resolve(server)));
}
