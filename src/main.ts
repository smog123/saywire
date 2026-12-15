import { App } from "./app.ts";
import { config } from "./config.ts";
import { Store } from "./store.ts";
import { Telegram } from "./telegram.ts";
import { loadVoice } from "./voice.ts";
import { startWeb } from "./web.ts";
import { WhatsApp } from "./whatsapp.ts";

for (const key of ["relayerSecret", "issuerSecret", "token", "escrow", "walletWasmHash"] as const) {
  void config.stellar[key]; // fail now, not on the first transfer
}

const store = new Store(config.databasePath);
const telegram = config.telegramToken ? new Telegram(config.telegramToken) : undefined;
const whatsapp = config.twilio.sid && config.twilio.token ? new WhatsApp(config.twilio) : undefined;

const app = new App(store, async (userId, reply) => {
  const [channel, id] = userId.split(":") as [string, string];
  if (channel === "telegram") await telegram?.send(id, reply);
  else if (channel === "whatsapp") await whatsapp?.send(id, reply);
  else store.addMessage(userId, "bot", reply.text, reply.link);
});

await startWeb(app, whatsapp);
console.log(`Saywire is running at ${config.publicUrl}`);
console.log(`Telegram: ${telegram ? "on" : "off"}. WhatsApp: ${whatsapp ? "on" : "off"}. Claude: ${config.useClaude ? "on" : "off, using built-in rules"}.`);
void telegram?.run(app);
loadVoice().then(() => console.log("Voice notes: ready"),
  (error) => console.error("Voice notes unavailable for now:", error.message));

const sweep = () => app.refundExpired().catch((error) => console.error("Refund check failed:", error.message))
  .finally(() => setTimeout(sweep, 60_000));
void sweep();
