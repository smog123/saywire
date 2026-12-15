export const $ = (id) => document.getElementById(id);
export const show = (id, visible = true) => { $(id).hidden = !visible; };
export const dollars = (cents) => (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
export const explorer = (hash) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
export const token = location.pathname.split("/")[2];

export const toBase64url = (data) => btoa(String.fromCharCode(...new Uint8Array(data)))
  .replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
export const fromBase64url = (text) =>
  Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));

/** An error whose message is written for the person reading it. */
export class Problem extends Error {}

export async function api(path, body) {
  let res;
  try {
    const binary = ArrayBuffer.isView(body);
    res = await fetch(`/api/${path}`, body && {
      method: "POST",
      headers: { "content-type": binary ? "application/octet-stream" : "application/json" },
      body: binary ? body : JSON.stringify(body),
    });
  } catch {
    throw new Problem("You seem to be offline. Check your connection and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Problem(data.error ?? "Something went wrong. Please try again.");
  return data;
}

export function fail(error) {
  if (!(error instanceof Problem)) console.error(error);
  $("error").textContent = error instanceof Problem ? error.message
    : error?.name === "NotAllowedError" ? "That was cancelled. Nothing happened. You can try again."
    : "Something went wrong. Please try again.";
  show("error");
}

/** Runs a button's action once at a time, showing progress and errors. */
export function onPress(id, busyText, action) {
  const button = $(id);
  const label = button.textContent;
  button.addEventListener("click", async () => {
    show("error", false);
    button.disabled = true;
    button.textContent = busyText;
    try {
      await action();
    } catch (error) {
      fail(error);
    } finally {
      button.disabled = false;
      button.textContent = label;
    }
  });
}

export function requirePasskeys() {
  if (!window.PublicKeyCredential) {
    throw new Problem("This browser can't use passkeys. Open this link in Chrome or Safari.");
  }
}
