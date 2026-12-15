function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is missing. Run "npm run setup" first.`);
  return value;
}

const publicUrl = new URL(process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || "http://localhost:3000");

export const config = {
  port: Number(process.env.PORT || 3000),
  publicUrl: publicUrl.origin,
  /** Passkeys are bound to this domain, so changing it orphans existing wallets. */
  rpId: publicUrl.hostname,
  /** A Postgres address. Without one, data is saved in databasePath. */
  databaseUrl: process.env.DATABASE_URL || "",
  databasePath: process.env.DATABASE_PATH || "saywire-data",
  telegramToken: process.env.TELEGRAM_BOT_TOKEN || "",
  twilio: {
    sid: process.env.TWILIO_ACCOUNT_SID || "",
    token: process.env.TWILIO_AUTH_TOKEN || "",
    from: process.env.TWILIO_WHATSAPP_FROM || "+14155238886", // Twilio's shared sandbox number
    webhookUrl: `${publicUrl.origin}/webhooks/whatsapp`,
  },
  useClaude: Boolean(process.env.ANTHROPIC_API_KEY) || process.env.USE_CLAUDE === "1",
  /** Telegram and WhatsApp voice notes need about 1 GB of memory. The web chat uses the browser instead. */
  serverVoice: process.env.SERVER_VOICE !== "0",
  voiceModel: process.env.VOICE_MODEL || "onnx-community/whisper-base.en",
  modelCache: process.env.MODEL_CACHE || ".models",
  payoutCurrency: (process.env.PAYOUT_CURRENCY || "USD").toUpperCase(),
  stellar: {
    get relayerSecret() { return required("RELAYER_SECRET"); },
    get issuerSecret() { return required("ISSUER_SECRET"); },
    get token() { return required("TOKEN_CONTRACT_ID"); },
    get escrow() { return required("ESCROW_CONTRACT_ID"); },
    get walletWasmHash() { return required("WALLET_WASM_HASH"); },
  },
};
