// Converts what browsers return into what the wallet contract expects.

const P256_SPKI_PREFIX = Buffer.from(
  "3059301306072a8648ce3d020106082a8648ce3d030107034200", "hex");
const CURVE_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

/** SPKI public key (from `getPublicKey()`) to the 65-byte uncompressed point. */
export function publicKeyFromSpki(spki: Buffer): Buffer {
  const point = spki.subarray(P256_SPKI_PREFIX.length);
  if (!spki.subarray(0, P256_SPKI_PREFIX.length).equals(P256_SPKI_PREFIX)
    || point.length !== 65 || point[0] !== 4) {
    throw new Error("This passkey type is not supported");
  }
  return point;
}

/** DER signature to 64-byte r||s with a low s, which Soroban requires. */
export function signatureFromDer(der: Buffer): Buffer {
  const invalid = () => new Error("Invalid passkey signature");
  let offset = 0;
  const byte = () => {
    if (offset >= der.length) throw invalid();
    return der[offset++]!;
  };
  const integer = (): bigint => {
    if (byte() !== 0x02) throw invalid();
    const length = byte();
    if (length === 0 || length > 33 || offset + length > der.length) throw invalid();
    const value = BigInt("0x" + der.subarray(offset, offset + length).toString("hex"));
    offset += length;
    if (value === 0n || value >= CURVE_ORDER) throw invalid();
    return value;
  };
  if (byte() !== 0x30 || byte() !== der.length - 2) throw invalid();
  const r = integer();
  let s = integer();
  if (offset !== der.length) throw invalid();
  if (s > CURVE_ORDER / 2n) s = CURVE_ORDER - s;
  const hex = (n: bigint) => n.toString(16).padStart(64, "0");
  return Buffer.from(hex(r) + hex(s), "hex");
}
