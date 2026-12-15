import { signAsync } from "/vendor/ed25519.js";
import { $, api, dollars, explorer, fail, fromBase64url, onPress, Problem, show, toBase64url, token } from "/common.js";

// Everything after # stays in the browser, so the server never sees this secret.
const secret = location.hash.slice(1);

async function collect(details) {
  let signature;
  try {
    signature = await signAsync(fromBase64url(details.payload), fromBase64url(secret));
  } catch {
    throw new Problem("This claim link is incomplete. Ask the sender to share it again.");
  }
  const result = await api(`claim/${token}`, { signature: toBase64url(signature) });
  $("title").textContent = "Your cash is ready";
  $("code").textContent = result.pickupCode;
  if (result.hash) $("receipt").href = explorer(result.hash);
  show("receipt", Boolean(result.hash));
  show("collect", false);
  show("done");
}

try {
  const details = await api(`claim/${token}`);
  if (!secret) throw new Problem("This claim link is incomplete. Ask the sender to share it again.");
  $("title").textContent = details.sender === "there" ? "Someone sent you money" : `${details.sender} sent you money`;
  $("amount").textContent = dollars(details.cents);
  if (details.local) {
    $("local").textContent = `About ${details.local}`;
    show("local");
  }
  if (details.note) {
    $("note").textContent = `For ${details.note}`;
    show("note");
  }
  show("details");
  if (details.status === "claimed") await collect(details); // shows the same code again
  else if (details.status.startsWith("refund")) throw new Problem("This money was not collected in time and went back to the sender.");
  else {
    $("expiry").textContent = `Collect by ${new Date(details.expiresAt * 1000).toLocaleDateString("en", { dateStyle: "long" })}.`;
    show("collect");
    onPress("claim", "Collecting…", () => collect(details));
  }
} catch (error) {
  fail(error);
}
