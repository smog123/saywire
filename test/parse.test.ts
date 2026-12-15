import assert from "node:assert/strict";
import { test } from "node:test";
import { parseWithRules } from "../src/parse.ts";

const send = (cents: number, recipient: string, note = "") => ({ kind: "send", cents, recipient, note });

const cases: [string, object][] = [
  ["Send 20 dollars to Mum for medicine", send(2000, "Mum", "medicine")],
  ["send twenty dollars to my mum.", send(2000, "Mum")],
  ["Please send Mum $20 for school fees", send(2000, "Mum", "school fees")],
  ["pay Uncle Ben one hundred and fifty dollars", send(15000, "Uncle Ben")],
  ["transfer $1,250.50 to Grace", send(125050, "Grace")],
  ["send twenty-five bucks to Ada", send(2500, "Ada")],
  ["give $5 to Sam please", send(500, "Sam")],
  ["send money to Mum", { kind: "send_incomplete", missing: "amount" }],
  ["send 20 dollars", { kind: "send_incomplete", missing: "recipient" }],
  ["send 20 pounds to Mum", { kind: "send_incomplete", missing: "currency" }],
  ["send £20 to Mum", { kind: "send_incomplete", missing: "currency" }],
  ["send 5000 naira to Mum", { kind: "send_incomplete", missing: "currency" }],
  ["send -20 to Mum", { kind: "send_incomplete", missing: "amount" }],
  ["send 1.234 to Mum", { kind: "send_incomplete", missing: "amount" }],
  ["what's my balance?", { kind: "balance" }],
  ["/start", { kind: "help" }],
  ["hello there", { kind: "unknown" }],
];

for (const [text, expected] of cases) {
  test(text, () => assert.deepEqual(parseWithRules(text), expected));
}
