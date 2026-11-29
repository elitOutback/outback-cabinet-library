const text = new TextEncoder();
const textOut = new TextDecoder();

function bytesToB64(bytes) {
  let bin = "";
  for (const byte of bytes) bin += String.fromCharCode(byte);
  return btoa(bin);
}

function b64ToBytes(value) {
  const bin = atob(value);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

async function importKey(secret) {
  const raw = text.encode(secret);
  const digest = await crypto.subtle.digest("SHA-256", raw);
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** AES-GCM, key derived by SHA-256 so any high-entropy secret string works. */
export async function encryptString(secret, value) {
  if (!secret) throw new Error("TOKEN_ENCRYPTION_KEY is not set.");
  const key = await importKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, text.encode(value)),
  );
  const packed = new Uint8Array(iv.length + cipher.length);
  packed.set(iv, 0);
  packed.set(cipher, iv.length);
  return bytesToB64(packed);
}

export async function decryptString(secret, packed) {
  if (!secret) throw new Error("TOKEN_ENCRYPTION_KEY is not set.");
  const bytes = b64ToBytes(packed);
  const iv = bytes.slice(0, 12);
  const cipher = bytes.slice(12);
  const key = await importKey(secret);
  const clear = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, cipher);
  return textOut.decode(clear);
}

export async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", text.encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomToken(bytes = 32) {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  return bytesToB64(buf).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export function randomFeatureId() {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const buf = crypto.getRandomValues(new Uint8Array(16));
  let out = "F";
  for (const byte of buf) out += alphabet[byte % alphabet.length];
  return out;
}
