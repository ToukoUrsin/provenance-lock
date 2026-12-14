// @ts-check
/**
 * Sigstore's public-good trust roots, read from its TUF repository's trusted_root.json:
 * Rekor's key, the CT log key and the Fulcio intermediate's key hash, in the forms the
 * verifier's policy takes.
 */
import { createHash, X509Certificate } from 'node:crypto';

export const TRUSTED_ROOT = 'https://raw.githubusercontent.com/sigstore/root-signing/main/targets/trusted_root.json';

const point = (/** @type {Buffer} */ spki) => {
  if (spki.length !== 91 || spki[26] !== 4) throw new Error('not a P-256 SubjectPublicKeyInfo');
  return spki.subarray(26);
};
const open = (/** @type {any} */ k) => !k.validFor?.end || Date.parse(k.validFor.end) > Date.now();

/** @returns {Promise<{rekorKey: Buffer, ctLogKey: Buffer, fulcioKeyHash: Buffer, source: string}>} */
export async function trustRoots(url = TRUSTED_ROOT) {
  const tr = await (await fetch(url)).json();
  const rekor = tr.tlogs.find((/** @type {any} */ l) => l.baseUrl === 'https://rekor.sigstore.dev' && open(l.publicKey));
  const ct = tr.ctlogs.find((/** @type {any} */ l) => l.baseUrl.startsWith('https://ctfe.sigstore.dev') && open(l.publicKey));
  const ca = tr.certificateAuthorities.find((/** @type {any} */ c) => c.uri === 'https://fulcio.sigstore.dev' && open(c));
  const inter = new X509Certificate(Buffer.from(ca.certChain.certificates[0].rawBytes, 'base64'));
  const spki = /** @type {Buffer} */ (inter.publicKey.export({ type: 'spki', format: 'der' }));
  return {
    rekorKey: point(Buffer.from(rekor.publicKey.rawBytes, 'base64')),
    ctLogKey: point(Buffer.from(ct.publicKey.rawBytes, 'base64')),
    fulcioKeyHash: createHash('sha256').update(spki).digest(),
    source: url,
  };
}
