import { UserError, type App, type Reply } from "./app.ts";
import { fromOggOpus, transcribe } from "./voice.ts";

interface Update {
  update_id: number;
  message?: {
    chat: { id: number; type: string };
    from?: { first_name: string };
    text?: string;
    voice?: { file_id: string; duration: number };
  };
}

/** Long polling, so it works from a laptop without a public address. */
export class Telegram {
  #token: string;

  constructor(token: string) {
    this.#token = token;
  }

  async #call<T>(method: string, body: object, timeoutMs = 15_000): Promise<T> {
    let data: { ok: boolean; result: T; description?: string };
    try {
      const res = await fetch(`https://api.telegram.org/bot${this.#token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      data = await res.json() as typeof data;
    } catch (error) {
      throw new Error(`Telegram ${method}: ${(error as Error).name}`); // never log the URL, it holds the token
    }
    if (!data.ok) throw new Error(`Telegram ${method}: ${data.description}`);
    return data.result;
  }

  async send(chatId: string, reply: Reply) {
    // Telegram only allows public https addresses on buttons.
    const button = reply.link?.url.startsWith("https://");
    await this.#call("sendMessage", {
      chat_id: chatId,
      text: reply.link && !button ? `${reply.text}\n\n${reply.link.label}: ${reply.link.url}` : reply.text,
      link_preview_options: { is_disabled: true },
      ...(button && { reply_markup: { inline_keyboard: [[{ text: reply.link!.label, url: reply.link!.url }]] } }),
    });
  }

  async run(app: App) {
    let offset = 0;
    for (;;) {
      try {
        const updates = await this.#call<Update[]>("getUpdates",
          { offset, timeout: 30, allowed_updates: ["message"] }, 45_000);
        for (const update of updates) {
          offset = update.update_id + 1;
          this.#handle(app, update).catch((error) => console.error(error.message));
        }
      } catch (error) {
        console.error((error as Error).message);
        await new Promise((resolve) => setTimeout(resolve, 5000));
      }
    }
  }

  async #listen(voice: { file_id: string; duration: number }): Promise<string> {
    if (voice.duration > 30) throw new UserError("Please keep voice notes under 30 seconds.");
    const { file_path } = await this.#call<{ file_path: string }>("getFile", { file_id: voice.file_id });
    const res = await fetch(`https://api.telegram.org/file/bot${this.#token}/${file_path}`,
      { signal: AbortSignal.timeout(20_000) }).catch(() => undefined); // the error would include the token
    if (!res?.ok) throw new Error("Telegram voice download failed");
    return transcribe(await fromOggOpus(new Uint8Array(await res.arrayBuffer())));
  }

  async #handle(app: App, { message }: Update) {
    if (!message || message.chat.type !== "private") return; // links must never land in a group
    const chatId = String(message.chat.id);
    if (!message.text && !message.voice) return this.send(chatId, { text: "Please type your request or send a voice note." });
    let reply: Reply;
    try {
      const text = message.text ?? await this.#listen(message.voice!);
      reply = await app.handleMessage(`telegram:${chatId}`, message.from?.first_name ?? "there", text);
      if (message.voice) reply.text = `I heard: “${text}”\n\n${reply.text}`;
    } catch (error) {
      if (error instanceof UserError) reply = { text: error.message };
      else {
        console.error("Message failed:", (error as Error).message);
        reply = { text: "Something went wrong on my side. Please try again." };
      }
    }
    await this.send(chatId, reply);
  }
}
