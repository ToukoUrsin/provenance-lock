// @ts-check
/**
 * Turns a Sigstore bundle (v0.1-v0.3, as GitHub's attestations API returns it) into the flat
 * fields the Provenance Lock verifier contract takes. One implementation, used by the CLI, the
 * web app and the fixture script.
 */
import { createHash } from 'node:crypto';

/**
 * @typedef {{cert: Buffer, payload_type: string, payload: Buffer, sig: Buffer, body: Buffer,
 *   leaf_index: bigint, tree_size: bigint, proof: Buffer[], root: Buffer, checkpoint: string, log_index?: bigint}} Packed
 * (log_index is Rekor's global entry number, for links; the contract does not take it.)
 */

const b64 = (/** @type {string} */ s) => Buffer.from(s, 'base64');

/**
 * @param {any} bundle a Sigstore bundle object
 * @returns {Packed}
 * @throws if the bundle has no Rekor inclusion proof (timestamp-only bundles are not supported)
 */
export function pack(bundle) {
  const vm = bundle.verificationMaterial ?? {};
  const certB64 = vm.certificate?.rawBytes ?? vm.x509CertificateChain?.certificates?.[0]?.rawBytes;
  if (!certB64) throw new Error('bundle has no signing certificate');
  const env = bundle.dsseEnvelope;
  if (!env) throw new Error('bundle is not a DSSE envelope');
  const tlog = (vm.tlogEntries ?? [])[0];
  if (!tlog?.inclusionProof?.checkpoint?.envelope) throw new Error('bundle has no Rekor inclusion proof');
  if (tlog.kindVersion?.kind !== 'dsse') throw new Error(`unsupported Rekor entry kind ${tlog.kindVersion?.kind}`);
  const ip = tlog.inclusionProof;
  return {
    cert: b64(certB64),
    payload_type: env.payloadType,
    payload: b64(env.payload),
    sig: b64(env.signatures[0].sig),
    body: b64(tlog.canonicalizedBody),
    leaf_index: BigInt(ip.logIndex),
    tree_size: BigInt(ip.treeSize),
    proof: (ip.hashes ?? []).map(b64),
    root: b64(ip.rootHash),
    checkpoint: ip.checkpoint.envelope,
    log_index: tlog.logIndex !== undefined ? BigInt(tlog.logIndex) : undefined,
  };
}

/** JSON-safe form used by fixtures/ (bytes as base64, 32-byte values as hex). */
export function packedToJson(/** @type {Packed} */ p) {
  return {
    cert: p.cert.toString('base64'),
    payload_type: p.payload_type,
    payload: p.payload.toString('base64'),
    sig: p.sig.toString('base64'),
    body: p.body.toString('base64'),
    leaf_index: p.leaf_index.toString(),
    tree_size: p.tree_size.toString(),
    proof: p.proof.map((h) => h.toString('hex')),
    root: p.root.toString('hex'),
    checkpoint: p.checkpoint,
    ...(p.log_index !== undefined ? { log_index: p.log_index.toString() } : {}),
  };
}

/** @returns {Packed} */
export function packedFromJson(/** @type {any} */ j) {
  return {
    cert: b64(j.cert),
    payload_type: j.payload_type,
    payload: b64(j.payload),
    sig: b64(j.sig),
    body: b64(j.body),
    leaf_index: BigInt(j.leaf_index),
    tree_size: BigInt(j.tree_size),
    proof: j.proof.map((/** @type {string} */ h) => Buffer.from(h, 'hex')),
    root: Buffer.from(j.root, 'hex'),
    checkpoint: j.checkpoint,
    log_index: j.log_index !== undefined ? BigInt(j.log_index) : undefined,
  };
}

/** The in-toto subjects of a packed bundle: [{name, sha256}]. */
export function subjects(/** @type {Packed} */ p) {
  const st = JSON.parse(p.payload.toString('utf8'));
  return (st.subject ?? []).map((/** @type {any} */ s) => ({ name: s.name, sha256: s.digest?.sha256 }));
}

export const sha256hex = (/** @type {Buffer} */ b) => createHash('sha256').update(b).digest('hex');

/** Rekor's public key (PEM SubjectPublicKeyInfo) -> the 65-byte SEC1 point the policy pins. */
export function rekorKeyFromPem(/** @type {string} */ pem) {
  const der = b64(pem.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, ''));
  if (der.length !== 91 || der[26] !== 4) throw new Error('not a P-256 public key');
  return der.subarray(26);
}
