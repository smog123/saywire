import { App } from "./app.ts";
import { config } from "./config.ts";
import { Store } from "./store.ts";
import { Telegram } from "./telegram.ts";
import { startWeb } from "./web.ts";
import { WhatsApp } from "./whatsapp.ts";

for (const key of ["relayerSecret", "issuerSecret", "token", "escrow", "walletWasmHash"] as const) {
  void config.stellar[key]; // fail now, not on the first transfer
}

const store = await Store.open(config.databaseUrl, config.databasePath);
const telegram = config.telegramToken ? new Telegram(config.telegramToken) : undefined;
const whatsapp = config.twilio.sid && config.twilio.token ? new WhatsApp(config.twilio) : undefined;

const app = new App(store, async (userId, reply) => {
  const [channel, id] = userId.split(":") as [string, string];
  if (channel === "telegram") await telegram?.send(id, reply);
  else if (channel === "whatsapp") await whatsapp?.send(id, reply);
  else await store.addMessage(userId, "bot", reply.text, reply.link);
});

await startWeb(app, telegram, whatsapp);
console.log(`Saywire is running at ${config.publicUrl}`);
console.log(`Telegram: ${telegram ? "on" : "off"}. WhatsApp: ${whatsapp ? "on" : "off"}. Claude: ${config.useClaude ? "on" : "off, using built-in rules"}.`);

if (telegram) {
  if (config.publicUrl.startsWith("https://")) {
    telegram.useWebhook(config.publicUrl).catch((error) => console.error(error.message));
  } else void telegram.poll(app);
}
if (config.serverVoice && (telegram || whatsapp)) {
  const { loadVoice } = await import("./voice.ts");
  loadVoice().then(() => console.log("Voice notes: ready"),
    (error) => console.error("Voice notes unavailable for now:", error.message));
}

// Hourly, so a free database can sleep in between.
const sweep = () => app.refundExpired().catch((error) => console.error("Refund check failed:", error.message))
  .finally(() => setTimeout(sweep, 3_600_000));
void sweep();
