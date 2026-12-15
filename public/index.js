import { $, api, fail, show } from "/common.js";

let last = 0;
let loading;

function refresh() {
  return loading ??= load().finally(() => { loading = undefined; });
}

async function load() {
  for (const message of await api(`chat?after=${last}`)) {
    last = message.id;
    const bubble = document.createElement("div");
    bubble.className = `message ${message.author}`;
    bubble.textContent = message.text;
    if (message.link_url) {
      const link = document.createElement("a");
      Object.assign(link, { className: "button", href: message.link_url, target: "_blank", rel: "noopener", textContent: message.link_label });
      bubble.append(link);
    }
    $("log").append(bubble);
    $("log").scrollTop = $("log").scrollHeight;
  }
}

async function say(text) {
  await api("chat", { text });
  await loading; // a poll already running may have missed the answer
  await refresh();
}

document.querySelector("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = $("text").value.trim();
  const button = document.querySelector("form button");
  if (!text || button.disabled) return;
  show("error", false);
  button.disabled = true;
  $("text").value = "";
  try {
    await say(text);
  } catch (error) {
    $("text").value = text;
    fail(error);
  } finally {
    button.disabled = false;
    $("text").focus();
  }
});

try {
  await refresh();
  if (last === 0) await say("Hello");
} catch (error) {
  fail(error);
}
setInterval(() => refresh().catch(() => {}), 2000);
