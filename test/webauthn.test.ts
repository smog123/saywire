import assert from "node:assert/strict";
import { generateKeyPairSync, sign, verify } from "node:crypto";
import { test } from "node:test";
import { publicKeyFromSpki, signatureFromDer } from "../src/webauthn.ts";

test("converts browser keys and signatures", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  assert.equal(publicKeyFromSpki(publicKey.export({ type: "spki", format: "der" })).length, 65);
  const half = 0x7fffffff800000007fffffffffffffffde737d56d38bcf4279dce5617e3192a8n;
  for (let i = 0; i < 50; i++) {
    const data = Buffer.from(`message ${i}`);
    const raw = signatureFromDer(sign("sha256", data, privateKey));
    assert.equal(raw.length, 64);
    assert.ok(BigInt("0x" + raw.subarray(32).toString("hex")) <= half);
    assert.ok(verify("sha256", data, { key: publicKey, dsaEncoding: "ieee-p1363" }, raw));
  }
});

test("rejects other key types and malformed signatures", () => {
  const { publicKey } = generateKeyPairSync("ed25519");
  assert.throws(() => publicKeyFromSpki(publicKey.export({ type: "spki", format: "der" })));
  for (const hex of ["", "30", "3006020101020100", "300602010102010200"]) {
    assert.throws(() => signatureFromDer(Buffer.from(hex, "hex")));
  }
});
