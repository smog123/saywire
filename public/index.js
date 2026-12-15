import { $, api, fail, Problem, show } from "/common.js";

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
  const button = $("send");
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

// ---- Voice notes ----

const MAX_RECORDING_MS = 28_000;
let recorder;

$("record").addEventListener("click", async () => {
  if (recorder) return recorder.stop();
  show("error", false);
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const chunks = [];
    recorder = new MediaRecorder(stream);
    recorder.ondataavailable = (event) => chunks.push(event.data);
    recorder.onstop = async () => {
      clearTimeout(timer);
      recorder = undefined;
      stream.getTracks().forEach((track) => track.stop());
      $("record").disabled = true;
      $("record").textContent = "Listening…";
      try {
        await sendVoice(new Blob(chunks));
      } catch (error) {
        fail(error);
      } finally {
        $("record").disabled = false;
        $("record").textContent = "Speak";
      }
    };
    const timer = setTimeout(() => recorder?.stop(), MAX_RECORDING_MS);
    recorder.start();
    $("record").textContent = "Stop";
  } catch {
    fail(new Problem("I can't use your microphone. Allow it in your browser, or type instead."));
  }
});

async function sendVoice(blob) {
  const context = new OfflineAudioContext(1, 1, 16_000); // decoding also resamples to 16 kHz
  const samples = (await context.decodeAudioData(await blob.arrayBuffer())).getChannelData(0);
  const pcm = Int16Array.from(samples, (s) => Math.max(-1, Math.min(1, s)) * 32767);
  await api("voice", pcm);
  await loading;
  await refresh();
}

try {
  await refresh();
  if (last === 0) await say("Hello");
} catch (error) {
  fail(error);
}
setInterval(() => refresh().catch(() => {}), 2000);
