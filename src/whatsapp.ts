import { createHmac, timingSafeEqual } from "node:crypto";
import type { App, Reply } from "./app.ts";
import { respond } from "./channel.ts";

const API = "https://api.twilio.com";
const MAX_VOICE_BYTES = 2_000_000;

/** WhatsApp through Twilio. Twilio calls our webhook, and replies go out through its API. */
export class WhatsApp {
  #sid: string;
  #token: string;
  #from: string;
  #webhookUrl: string;

  constructor(options: { sid: string; token: string; from: string; webhookUrl: string }) {
    this.#sid = options.sid;
    this.#token = options.token;
    this.#from = `whatsapp:${options.from}`;
    this.#webhookUrl = options.webhookUrl;
  }

  get #authorization() {
    return `Basic ${Buffer.from(`${this.#sid}:${this.#token}`).toString("base64")}`;
  }

  /** Confirms a webhook call really came from Twilio. */
  isGenuine(params: URLSearchParams, signature: string): boolean {
    const signed = this.#webhookUrl + [...params].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, value]) => key + value).join("");
    const expected = createHmac("sha1", this.#token).update(signed).digest();
    const actual = Buffer.from(signature, "base64");
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  }

  async send(phone: string, reply: Reply) {
    const res = await fetch(`${API}/2010-04-01/Accounts/${this.#sid}/Messages.json`, {
      method: "POST",
      headers: { authorization: this.#authorization },
      body: new URLSearchParams({
        From: this.#from,
        To: `whatsapp:${phone}`,
        Body: reply.link ? `${reply.text}\n\n${reply.link.label}: ${reply.link.url}` : reply.text,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const { code, message } = await res.json().catch(() => ({})) as { code?: number; message?: string };
      throw new Error(`WhatsApp send failed (${code ?? res.status}): ${message ?? ""}`);
    }
  }

  async handle(app: App, params: URLSearchParams) {
    const phone = params.get("From")?.replace(/^whatsapp:/, "");
    if (!phone || !params.get("From")!.startsWith("whatsapp:")) return;
    const mediaUrl = params.get("MediaUrl0");
    const isVoice = mediaUrl && params.get("MediaContentType0")?.startsWith("audio/ogg");
    await this.send(phone, await respond(app, {
      userId: `whatsapp:${phone}`,
      name: params.get("ProfileName") || "there",
      text: params.get("Body")?.trim(),
      voice: isVoice ? () => this.#download(mediaUrl) : undefined,
    }));
  }

  async #download(url: string): Promise<Uint8Array> {
    if (new URL(url).origin !== API) throw new Error("Unexpected media address"); // we send credentials to it
    const res = await fetch(url, {
      headers: { authorization: this.#authorization }, signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`WhatsApp voice download failed: ${res.status}`);
    const data = new Uint8Array(await res.arrayBuffer());
    if (data.length > MAX_VOICE_BYTES) throw new Error("Voice note too large");
    return data;
  }
}
