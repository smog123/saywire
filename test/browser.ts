// Drives the real app in Chromium with a virtual fingerprint reader, on testnet.
// Run it while the app is running: npm run test:browser
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { config } from "../src/config.ts";

const browser = await chromium.launch({ 
  executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
    `--use-file-for-fake-audio-capture=${fileURLToPath(new URL("fixtures/send-fifty.wav", import.meta.url))}%noloop`],
});
const shots = process.env.SCREENSHOT_DIR;
const viewport = { width: 390, height: 844 };

const sender = await browser.newContext({ viewport });
const problems: string[] = [];
sender.on("weberror", (e) => problems.push(e.error().message));
const snap = async (page: import("playwright-core").Page, name: string) => {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
};

try {
  const chat = await sender.newPage();
  const say = async (text: string, answer: RegExp) => {
    await chat.getByLabel("Message").fill(text);
    await chat.getByRole("button", { name: "Send" }).click();
    await chat.locator(".message").last().filter({ hasText: answer }).waitFor({ timeout: 60_000 });
  };
  await chat.goto(config.publicUrl);

  // A virtual authenticator belongs to one tab, so setup and approval share this one.
  const secure = await sender.newPage();
  const cdp = await sender.newCDPSession(secure);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: {
    protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true,
  } });
  const open = async (label: string) => {
    const href = await chat.getByRole("link", { name: label }).last().getAttribute("href", { timeout: 60_000 });
    await secure.goto(href!);
  };

  await open("Set up my wallet");
  await secure.getByRole("button", { name: "Create my wallet" }).click();
  await secure.getByText("You're all set").waitFor({ timeout: 120_000 });
  console.log("Wallet created with a passkey");
  await say("balance", /\$100\.00/);

  await chat.getByRole("button", { name: "Speak" }).click();
  await chat.waitForTimeout(5000);
  await chat.getByRole("button", { name: "Stop" }).click();
  await chat.getByText("Send $50.00 to Uncle Ben?").waitFor({ timeout: 120_000 });
  await snap(chat, "voice");
  console.log("Voice note understood");

  await say("Send twenty dollars to Mum for medicine", /Send \$20\.00 to Mum for medicine\?/);
  await snap(chat, "chat");
  assert.equal(await chat.evaluate("document.documentElement.scrollWidth"), viewport.width, "chat must fit a phone");
  await open("Review and approve");
  await secure.getByRole("button", { name: "Approve and send" }).waitFor();
  await snap(secure, "approve");
  await secure.getByRole("button", { name: "Approve and send" }).click();
  await secure.getByText("Now share the link").waitFor({ timeout: 120_000 });
  await snap(secure, "share");
  const claimLink = (await secure.locator("#copy").getAttribute("data-link"))!;
  await say("balance", /\$80\.00/);
  console.log("$20 sent");

  const mum = await (await browser.newContext({ viewport })).newPage(); // a different person
  mum.on("pageerror", (e) => problems.push(e.message));
  await mum.goto(claimLink.split("#")[0]!);
  await mum.getByText("claim link is incomplete").waitFor();
  const wrong = "A".repeat(43);
  await mum.goto(`${claimLink.split("#")[0]}?wrong#${wrong}`);
  await mum.getByRole("button", { name: "Collect as cash" }).click();
  await mum.getByText("claim link is incomplete").waitFor({ timeout: 30_000 });
  console.log("A link without the right secret is refused");

  await mum.goto(claimLink);
  await mum.getByRole("button", { name: "Collect as cash" }).waitFor();
  await snap(mum, "claim");
  await mum.getByRole("button", { name: "Collect as cash" }).click();
  await mum.getByText("Your cash is ready").waitFor({ timeout: 120_000 });
  const code = await mum.locator("#code").textContent();
  assert.match(code!, /^\d{4}-\d{4}$/);
  await snap(mum, "collected");
  await mum.reload();
  await mum.getByText(code!).waitFor({ timeout: 60_000 });
  await chat.getByText("Mum collected your $20.00.").waitFor({ timeout: 10_000 });
  await say("history", /\$20\.00 to Mum: collected/);
  assert.deepEqual(problems, []);
  console.log("Mum collected the money. All browser checks passed");
} finally {
  await browser.close();
}
