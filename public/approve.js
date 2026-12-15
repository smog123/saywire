import { getPublicKeyAsync, utils } from "/vendor/ed25519.js";
import { $, api, dollars, explorer, fail, fromBase64url, onPress, requirePasskeys, show, toBase64url, token } from "/common.js";

// The claim secret is made here and never sent to the server. It's saved on this
// device so the link can be shared again later.
const storageKey = `claim:${token}`;
const savedSecret = () => { try { return localStorage.getItem(storageKey); } catch { return null; } };
let secret = savedSecret();

function render(t) {
  $("amount").textContent = dollars(t.cents);
  $("recipient").textContent = t.recipient;
  $("note").textContent = t.note;
  show("note-label", Boolean(t.note));
  show("note", Boolean(t.note));
  show("details");
  show("review", t.open);
  if (t.open) return;

  if (t.sendHash) {
    $("receipt").href = explorer(t.sendHash);
    show("receipt");
  }
  if (t.status === "waiting to be collected" && secret) {
    const link = `${t.claimUrl}#${secret}`;
    const message = `${t.sender === "there" ? "I" : t.sender} sent you ${dollars(t.cents)}. Open this private link to collect it: ${link}`;
    $("title").textContent = "Sent. Now share the link";
    $("share-name").textContent = t.recipient;
    $("whatsapp").href = `https://wa.me/?text=${encodeURIComponent(message)}`;
    $("copy").dataset.link = link;
    show("share");
  } else {
    $("title").textContent = "Already approved";
    $("finished").textContent = `This transfer is ${t.status}.`;
    show("finished");
  }
}

onPress("approve", "Waiting for your approval…", async () => {
  requirePasskeys();
  if (!secret) {
    secret = toBase64url(utils.randomSecretKey());
    try { localStorage.setItem(storageKey, secret); } catch { /* the link still works on this page */ }
  }
  const claimKey = toBase64url(await getPublicKeyAsync(fromBase64url(secret)));
  const request = await api(`approve/${token}/prepare`, { claimKey });
  const { response } = await navigator.credentials.get({ publicKey: {
    challenge: fromBase64url(request.challenge),
    rpId: request.rpId,
    allowCredentials: [{ type: "public-key", id: fromBase64url(request.credentialId) }],
    userVerification: "required",
  } });
  $("approve").textContent = "Sending…";
  render(await api(`approve/${token}/submit`, {
    authenticatorData: toBase64url(response.authenticatorData),
    clientDataJSON: toBase64url(response.clientDataJSON),
    signature: toBase64url(response.signature),
  }));
});

$("copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("copy").dataset.link);
    $("copy").textContent = "Copied";
  } catch {
    prompt("Copy this link:", $("copy").dataset.link);
  }
});

try {
  render(await api(`approve/${token}`));
} catch (error) {
  fail(error);
}
