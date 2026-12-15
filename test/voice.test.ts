import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fromOggOpus, fromPcm16, SAMPLE_RATE, transcribe } from "../src/voice.ts";
import { parseWithRules } from "../src/parse.ts";

const fixture = (name: string) => readFileSync(new URL(`fixtures/${name}`, import.meta.url));
const pcm = fromPcm16(fixture("send-fifty.wav").subarray(44));

test("decodes chat voice notes to 16 kHz", async () => {
  const audio = await fromOggOpus(fixture("send-fifty.ogg"));
  assert.ok(Math.abs(audio.length - pcm.length) < SAMPLE_RATE / 10);
});

test("refuses silence without loading the model", async () => {
  await assert.rejects(transcribe(new Float32Array(SAMPLE_RATE)), /couldn't hear/);
});

// Downloads the speech model the first time, so CI skips it.
test("understands a spoken request", { skip: Boolean(process.env.CI) }, async () => {
  for (const audio of [pcm, await fromOggOpus(fixture("send-fifty.ogg"))]) {
    assert.deepEqual(parseWithRules(await transcribe(audio)),
      { kind: "send", cents: 5000, recipient: "Uncle Ben", note: "" });
  }
});
