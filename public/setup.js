import { $, api, fail, onPress, Problem, requirePasskeys, show, toBase64url, token } from "/common.js";

function finish() {
  $("title").textContent = "You're all set";
  show("start", false);
  show("done");
}

try {
  const details = await api(`setup/${token}`);
  if (details.ready) finish();
  else {
    requirePasskeys();
    show("start");
    let credential; // kept, so a retry doesn't create a second passkey
    onPress("create", "Creating your wallet…", async () => {
      credential ??= await navigator.credentials.create({ publicKey: {
        rp: { id: details.rpId, name: "Saywire" },
        user: { id: crypto.getRandomValues(new Uint8Array(16)), name: details.name, displayName: details.name },
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        pubKeyCredParams: [{ type: "public-key", alg: -7 }],
        authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
      } });
      const publicKey = credential.response.getPublicKey?.();
      if (!publicKey) throw new Problem("This passkey type isn't supported. Try another browser.");
      await api(`setup/${token}`, { credentialId: credential.id, publicKey: toBase64url(publicKey) });
      finish();
    });
  }
} catch (error) {
  fail(error);
}
