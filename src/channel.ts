import { UserError, type App, type Reply } from "./app.ts";
import { fromOggOpus, transcribe } from "./voice.ts";

export interface Incoming {
  userId: string;
  name: string;
  text?: string | undefined;
  /** Downloads an Ogg Opus voice note. */
  voice?: (() => Promise<Uint8Array>) | undefined;
}

/** Answers a message from any chat service. Never throws, so people always get a reply. */
export async function respond(app: App, message: Incoming): Promise<Reply> {
  try {
    if (message.text) return await app.handleMessage(message.userId, message.name, message.text);
    if (!message.voice) return { text: "Please type your request or send a voice note." };
    const heard = await transcribe(await fromOggOpus(await message.voice()));
    const reply = await app.handleMessage(message.userId, message.name, heard);
    return { ...reply, text: `I heard: “${heard}”\n\n${reply.text}` };
  } catch (error) {
    if (error instanceof UserError) return { text: error.message };
    console.error("Message failed:", (error as Error).message);
    return { text: "Something went wrong on my side. Please try again." };
  }
}
