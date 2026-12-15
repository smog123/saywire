import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import type { App } from "../src/app.ts";
import { Telegram } from "../src/telegram.ts";
import { WhatsApp } from "../src/whatsapp.ts";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const app = (handle: (id: string, name: string, text: string) => Promise<{ text: string; link?: { label: string; url: string } }>) =>
  ({ handleMessage: handle }) as unknown as App;
const whatsapp = new WhatsApp({ sid: "AC1", token: "12345", from: "+1000", webhookUrl: "https://mycompany.com/myapp.php?foo=1&bar=2" });
const message = (fields: Record<string, string>) =>
  new URLSearchParams({ From: "whatsapp:+4477", ProfileName: "Ada", ...fields });

test("checks Twilio signatures against Twilio's published example", () => {
  const params = new URLSearchParams({ Digits: "1234", To: "+18005551212", From: "+14158675309", Caller: "+14158675309", CallSid: "CA1234567890ABCDE" });
  assert.ok(whatsapp.isGenuine(params, "RSOYDt4T1cUTdK1PDd93/VVr8B8="));
  params.set("Digits", "9999");
  assert.ok(!whatsapp.isGenuine(params, "RSOYDt4T1cUTdK1PDd93/VVr8B8="));
  assert.ok(!whatsapp.isGenuine(params, ""));
});

test("replies on WhatsApp with the link", async () => {
  let sent: URLSearchParams | undefined;
  globalThis.fetch = async (_url, init) => { sent = init!.body as URLSearchParams; return new Response("{}"); };
  await whatsapp.handle(app(async (id, name, text) => {
    assert.deepEqual([id, name, text], ["whatsapp:+4477", "Ada", "hi"]);
    return { text: "Hello", link: { label: "Open", url: "https://x.test/a" } };
  }), message({ Body: "hi" }));
  assert.deepEqual(Object.fromEntries(sent!), { From: "whatsapp:+1000", To: "whatsapp:+4477", Body: "Hello\n\nOpen: https://x.test/a" });
});

test("never sends Twilio credentials to another site", async () => {
  const urls: string[] = [];
  globalThis.fetch = async (url) => { urls.push(String(url)); return new Response("{}"); };
  await whatsapp.handle(app(async () => ({ text: "" })),
    message({ MediaUrl0: "https://evil.test/a.ogg", MediaContentType0: "audio/ogg" }));
  assert.ok(urls.every((url) => url.startsWith("https://api.twilio.com/")));
});

test("understands a WhatsApp voice note", { skip: Boolean(process.env.CI) }, async () => {
  let body = "";
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith("/voice")) return new Response(readFileSync(new URL("fixtures/send-fifty.ogg", import.meta.url)));
    if (String(url).startsWith("https://api.twilio.com/")) { body = (init!.body as URLSearchParams).get("Body")!; return new Response("{}"); }
    return realFetch(url, init);
  };
  await whatsapp.handle(app(async (_id, _name, text) => ({ text: `Got ${text}` })),
    message({ MediaUrl0: "https://api.twilio.com/voice", MediaContentType0: "audio/ogg" }));
  assert.match(body, /I heard: “Please send \$50 to Uncle Ben\.”/);
});

test("Telegram uses buttons only for https links", async () => {
  const bodies: any[] = [];
  globalThis.fetch = async (_url, init) => {
    bodies.push(JSON.parse(init!.body as string));
    return Response.json({ ok: true, result: {} });
  };
  const telegram = new Telegram("T");
  await telegram.send("1", { text: "Hi", link: { label: "Open", url: "https://x.test/a" } });
  await telegram.send("1", { text: "Hi", link: { label: "Open", url: "http://localhost:3000/a" } });
  assert.equal(bodies[0].reply_markup.inline_keyboard[0][0].url, "https://x.test/a");
  assert.equal(bodies[1].reply_markup, undefined);
  assert.match(bodies[1].text, /localhost/);
});

test("Telegram errors never contain the bot token", async () => {
  globalThis.fetch = async (url) => { throw new Error(`failed ${url}`); };
  await assert.rejects(new Telegram("SECRET").send("1", { text: "Hi" }), (e: Error) => !e.message.includes("SECRET"));
});

