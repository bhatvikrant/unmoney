/**
 * Links to receipt photos that stop working. Convex's own file links open for anyone who has one, for as long
 * as the file exists, so the app is never given those. It gets /photo/<id> on the Convex site, signed for one
 * user and an hour; http.ts checks the signature, the hour and that the photo is still that user's.
 *
 * Signed with JWT_PRIVATE_KEY, which every deployment that can sign anyone in has. What is signed starts with
 * its own label, so a signature made here means nothing anywhere else.
 */
export const LINK_TTL_MS = 60 * 60 * 1000;

const enc = new TextEncoder();
const b64url = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function signature(storageId: string, userId: string, exp: number): Promise<string> {
  const secret = process.env.JWT_PRIVATE_KEY;
  if (!secret) throw new Error("JWT_PRIVATE_KEY is not set");
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", key, enc.encode(`unmoney-photo-link|${storageId}|${userId}|${exp}`)));
}

export async function photoLink(storageId: string, userId: string, now = Date.now()): Promise<string> {
  const exp = now + LINK_TTL_MS;
  const q = new URLSearchParams({ u: userId, exp: String(exp), sig: await signature(storageId, userId, exp) });
  return `${process.env.CONVEX_SITE_URL}/photo/${storageId}?${q}`;
}

/** The photo and the user a link was made for, or null when it is made up, altered or too old. */
export async function readPhotoLink(link: string, now = Date.now()): Promise<{ storageId: string; userId: string } | null> {
  const url = new URL(link);
  const storageId = url.pathname.split("/")[2] ?? "";
  const userId = url.searchParams.get("u") ?? "";
  const exp = Number(url.searchParams.get("exp"));
  const sig = url.searchParams.get("sig") ?? "";
  if (!storageId || !userId || !Number.isSafeInteger(exp) || exp <= now) return null;
  const expected = await signature(storageId, userId, exp);
  if (expected.length !== sig.length) return null;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ sig.charCodeAt(i);
  return diff === 0 ? { storageId, userId } : null;
}
