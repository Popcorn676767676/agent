// Password revision binds sessions to the current password. Changing it revokes old sessions.
export async function adminRevision(password: string, origin: string) {
  const encode = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encode.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bytes = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", salt: encode.encode(`LOOPI admin:${origin}`), iterations: 100000, hash: "SHA-256" }, key, 256));
  return "admin:" + Array.from(bytes, n => n.toString(16).padStart(2, "0")).join("");
}
export function equalRevision(a: string, b: string) {
  let difference = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) difference |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return difference === 0;
}
