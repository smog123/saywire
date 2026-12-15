// Speech to text on this machine, so recordings never go to another service.
import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from "@huggingface/transformers";
import { OggOpusDecoder } from "ogg-opus-decoder";
import { UserError } from "./app.ts";
import { config } from "./config.ts";

export const SAMPLE_RATE = 16_000;
const MAX_SECONDS = 30; // the model's own window
export const MAX_PCM_BYTES = MAX_SECONDS * SAMPLE_RATE * 2;

env.cacheDir = config.modelCache;

let model: Promise<AutomaticSpeechRecognitionPipeline> | undefined;

/** Loads the model, downloading it the first time. */
export function loadVoice() {
  model ??= (pipeline("automatic-speech-recognition", config.voiceModel, { dtype: "q8" }) as Promise<AutomaticSpeechRecognitionPipeline>)
    .catch((error) => {
      model = undefined; // let the next voice note try again
      throw error;
    });
  return model;
}

let queue: Promise<unknown> = Promise.resolve(); // one at a time, to bound memory

export function transcribe(audio: Float32Array): Promise<string> {
  if (audio.length > MAX_SECONDS * SAMPLE_RATE) {
    throw new UserError(`Please keep voice notes under ${MAX_SECONDS} seconds.`);
  }
  const run = queue.then(async () => {
    const peak = audio.reduce((max, sample) => Math.max(max, Math.abs(sample)), 0);
    if (audio.length < SAMPLE_RATE / 4 || peak < 0.01) throw new UserError("I couldn't hear anything. Please try again.");
    const output = await (await loadVoice())(audio);
    const text = (Array.isArray(output) ? output[0]! : output).text
      .replace(/\[[^\]]*\]|\([^)]*\)/g, "").trim(); // drops tags like [BLANK_AUDIO]
    if (!/\w/.test(text)) throw new UserError("I couldn't make out any words. Please try again.");
    return text;
  });
  queue = run.catch(() => {});
  return run;
}

/** 16-bit mono PCM at 16 kHz, as recorded by the web chat. */
export function fromPcm16(data: Buffer): Float32Array {
  const audio = new Float32Array(Math.floor(data.length / 2));
  for (let i = 0; i < audio.length; i++) audio[i] = data.readInt16LE(i * 2) / 32768;
  return audio;
}

/** Ogg Opus, the voice note format of Telegram and WhatsApp. */
export async function fromOggOpus(data: Uint8Array): Promise<Float32Array> {
  const decoder = new OggOpusDecoder();
  try {
    await decoder.ready;
    const { channelData, sampleRate } = await decoder.decodeFile(data);
    const input = channelData[0];
    if (!input?.length) throw new UserError("I couldn't play that voice note. Please try again.");
    const step = sampleRate / SAMPLE_RATE; // 48 kHz to 16 kHz, averaging to limit aliasing
    return Float32Array.from({ length: Math.floor(input.length / step) }, (_, i) => {
      const slice = input.subarray(i * step, (i + 1) * step);
      return slice.reduce((sum, sample) => sum + sample, 0) / slice.length;
    });
  } finally {
    decoder.free();
  }
}
