import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync, timingSafeEqual } from "crypto";
import { OpError } from "@/lib/errors";

function requireSecret() {
  const secret = process.env.AUTH_SECRET || "";
  if (secret.length < 16) {
    throw new OpError("AUTH_SECRET is missing or too short. Add a long random value to .env.local.");
  }
  return secret;
}

let cachedKey: { secret: string; key: Buffer } | null = null;

function encryptionKey() {
  const secret = requireSecret();
  if (!cachedKey || cachedKey.secret !== secret) {
    cachedKey = { secret, key: scryptSync(secret, "clampease-token-v1", 32) };
  }
  return cachedKey.key;
}

export function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function sameValue(left: string, right: string) {
  const a = createHash("sha256").update(left).digest();
  const b = createHash("sha256").update(right).digest();
  return timingSafeEqual(a, b);
}

export function newToken() {
  return randomBytes(32).toString("base64url");
}

export function encryptToken(token: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString("base64url");
}

export function decryptToken(payload: string) {
  try {
    const buffer = Buffer.from(payload, "base64url");
    const iv = buffer.subarray(0, 12);
    const tag = buffer.subarray(12, 28);
    const data = buffer.subarray(28);
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

export function safeEqual(left: string, right: string) {
  const a = createHash("sha256").update(left).digest();
  const b = createHash("sha256").update(right).digest();
  return timingSafeEqual(a, b);
}
