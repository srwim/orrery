// Passkeys (WebAuthn), verified with WebCrypto only.
//
// Registration takes the public key from the browser's getPublicKey() (SPKI) rather than decoding the CBOR
// attestation object: attestation is "none", so the browser's word is all the attestation would carry anyway,
// and it saves a CBOR and COSE parser. Every ceremony still checks the challenge, the origin, the relying party
// and the user-present and user-verified flags; sign-in also checks the signature and the signature counter.
import { b64u } from './util.js';

const enc = new TextEncoder(), dec = new TextDecoder();
export const unb64u = (s) => Uint8Array.from(atob(String(s || '').replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const sha256 = async (bytes) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

export const ALGS = { ES256: -7, EdDSA: -8, RS256: -257 };
const UP = 0x01, UV = 0x04, AT = 0x40;

/** A fresh random challenge, base64url. */
export const challenge = () => b64u(crypto.getRandomValues(new Uint8Array(32)));

function authData(bytes) {
  if (bytes.length < 37) throw new Error('authenticator data is too short');
  const flags = bytes[32], signCount = new DataView(bytes.buffer, bytes.byteOffset + 33, 4).getUint32(0);
  let credId = null;
  if (flags & AT && bytes.length >= 55) {
    const len = (bytes[53] << 8) | bytes[54];
    credId = bytes.slice(55, 55 + len);
  }
  return { rpIdHash: bytes.slice(0, 32), flags, signCount, credId };
}

/** The checks both ceremonies share. Returns the parsed authenticator data or throws with the reason. */
async function common({ clientDataJSON, authenticatorData, type, challenge: expected, origin, rpId }) {
  let cd;
  try { cd = JSON.parse(dec.decode(clientDataJSON)); } catch { throw new Error('client data is not JSON'); }
  if (cd.type !== type) throw new Error(`expected ${type}`);
  if (cd.challenge !== expected) throw new Error('challenge mismatch');
  if (cd.origin !== origin) throw new Error('origin mismatch');
  if (cd.crossOrigin === true) throw new Error('cross-origin ceremony');
  const ad = authData(authenticatorData);
  if (!same(ad.rpIdHash, await sha256(enc.encode(rpId)))) throw new Error('relying party mismatch');
  if (!(ad.flags & UP)) throw new Error('user not present');
  if (!(ad.flags & UV)) throw new Error('user not verified');
  return ad;
}

function importSpki(spki, alg) {
  if (alg === ALGS.ES256) return crypto.subtle.importKey('spki', spki, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  if (alg === ALGS.RS256) return crypto.subtle.importKey('spki', spki, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  if (alg === ALGS.EdDSA) return crypto.subtle.importKey('spki', spki, { name: 'Ed25519' }, false, ['verify']);
  throw new Error('unsupported algorithm');
}

/** ECDSA signatures arrive DER-encoded; WebCrypto wants r and s side by side, 32 bytes each. */
export function derToRaw(der) {
  let i = 2;
  if (der[0] !== 0x30) throw new Error('bad signature');
  if (der[1] & 0x80) i = 2 + (der[1] & 0x7f);
  const int = () => {
    if (der[i++] !== 0x02) throw new Error('bad signature');
    const len = der[i++], v = der.slice(i, i + len);
    i += len;
    const t = v[0] === 0 ? v.slice(1) : v;
    if (t.length > 32) throw new Error('bad signature');
    const out = new Uint8Array(32);
    out.set(t, 32 - t.length);
    return out;
  };
  const r = int(), s = int(), out = new Uint8Array(64);
  out.set(r); out.set(s, 32);
  return out;
}

/**
 * A new passkey. rawId, clientDataJSON, authenticatorData and publicKey (SPKI) are bytes.
 * Returns { id, publicKey, alg, signCount } to store, or throws.
 */
export async function verifyRegistration({ rawId, clientDataJSON, authenticatorData, publicKey, alg, challenge: ch, origin, rpId }) {
  const ad = await common({ clientDataJSON, authenticatorData, type: 'webauthn.create', challenge: ch, origin, rpId });
  if (!ad.credId || !same(ad.credId, rawId)) throw new Error('credential id mismatch');
  if (!rawId.length || rawId.length > 1023) throw new Error('bad credential id');
  await importSpki(publicKey, alg); // refuses a key that doesn't match its algorithm
  return { id: b64u(rawId), publicKey: b64u(publicKey), alg, signCount: ad.signCount };
}

/**
 * Sign-in with a stored passkey. Returns the new signature counter, or throws.
 * A counter that doesn't move forward (when either side uses one) means a cloned authenticator.
 */
export async function verifyAssertion({ clientDataJSON, authenticatorData, signature, stored, challenge: ch, origin, rpId }) {
  const ad = await common({ clientDataJSON, authenticatorData, type: 'webauthn.get', challenge: ch, origin, rpId });
  const key = await importSpki(unb64u(stored.public_key), stored.alg);
  const data = new Uint8Array([...authenticatorData, ...(await sha256(clientDataJSON))]);
  const ok = stored.alg === ALGS.ES256 ? await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, derToRaw(signature), data)
    : stored.alg === ALGS.RS256 ? await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature, data)
    : await crypto.subtle.verify('Ed25519', key, signature, data);
  if (!ok) throw new Error('bad signature');
  if ((ad.signCount || stored.sign_count) && ad.signCount <= stored.sign_count) throw new Error('signature counter went backwards');
  return ad.signCount;
}
