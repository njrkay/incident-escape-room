/**
 * Game codes: the only key to a game. They are random, long and unguessable, so a code works like
 * a shared link and no accounts are needed.
 */

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
export const CODE_LENGTH = 22;

/** 22 base62 characters from a CSPRNG: about 131 bits, not guessable. */
export function newGameCode(): string {
  const out: string[] = [];
  const buf = new Uint8Array(1);
  while (out.length < CODE_LENGTH) {
    crypto.getRandomValues(buf);
    const b = buf[0]!;
    if (b < 248) out.push(ALPHABET[b % 62]!); // reject 248-255 to avoid modulo bias
  }
  return out.join("");
}

export function isGameCode(value: string): boolean {
  return /^[A-Za-z0-9]{22}$/.test(value);
}
