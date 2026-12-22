// @ts-check
/** Provenance Lock client: find the attestation for a release, pack it, install it. */
import { createHash } from 'node:crypto';
import { xdr } from '@stellar/stellar-sdk';
import { gh, attestations } from './github.mjs';
import { pack, subjects } from './pack.mjs';
import { submit, call, hashScVal, bundleScVal, uploadWasm, ledgerEntriesRaw } from './soroban.mjs';

export * from './pack.mjs';
export * from './github.mjs';
export * from './soroban.mjs';
export * from './trust.mjs';

/** A release asset's bytes, checked against GitHub's own digest. */
const assetCache = new Map();
const bundleCache = new Map();

export async function releaseAsset(/** @type {string} */ repo, /** @type {string} */ tag, name = 'vault.wasm') {
  const k = `${repo}@${tag}/${name}`;
  if (!assetCache.has(k)) assetCache.set(k, releaseAssetUncached(repo, tag, name).catch((e) => { assetCache.delete(k); throw e; }));
  return assetCache.get(k);
}

async function releaseAssetUncached(/** @type {string} */ repo, /** @type {string} */ tag, name = 'vault.wasm') {
  const rel = await gh(`/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`);
  const a = rel?.assets?.find((/** @type {any} */ x) => x.name === name);
  if (!a) throw new Error(`${repo} ${tag} has no asset ${name}`);
  const bytes = Buffer.from(await (await fetch(a.browser_download_url)).arrayBuffer());
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (a.digest && a.digest !== `sha256:${sha256}`) throw new Error('asset bytes do not match the digest GitHub reports');
  return { bytes, sha256, url: a.browser_download_url, tag };
}

/** The packed attestation GitHub holds for this wasm in this repo (first one with a Rekor proof). */
export async function bundleFor(/** @type {string} */ repo, /** @type {string} */ sha256) {
  const k = `${repo}:${sha256}`;
  if (!bundleCache.has(k)) bundleCache.set(k, bundleForUncached(repo, sha256).catch((e) => { bundleCache.delete(k); throw e; }));
  return bundleCache.get(k);
}

async function bundleForUncached(/** @type {string} */ repo, /** @type {string} */ sha256) {
  const errors = [];
  for (const b of await attestations(repo, sha256)) {
    try {
      const p = pack(b);
      if (subjects(p).some((s) => s.sha256 === sha256)) return p;
    } catch (e) {
      errors.push(String(e));
    }
  }
  throw new Error(`no usable attestation for sha256:${sha256} in ${repo}${errors.length ? ': ' + errors.join('; ') : ''}`);
}

/** Uploads the wasm unless the network already has it. */
export async function ensureWasm(/** @type {import('./soroban.mjs').Net} */ net, /** @type {any} */ signer, /** @type {Buffer} */ wasm) {
  const hash = createHash('sha256').update(wasm).digest();
  const key = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash }));
  const got = await ledgerEntriesRaw(net, [key]);
  if (got.length) return { wasmHash: hash.toString('hex'), uploaded: false };
  const r = await uploadWasm(net, signer, wasm);
  return { wasmHash: r.wasmHash, uploaded: true, tx: r.hash };
}

/** The fleet's (or any locked contract's) upgrade call. */
export const upgradeOp = (/** @type {string} */ contractId, /** @type {string} */ wasmHex, /** @type {import('./pack.mjs').Packed} */ packed) =>
  call(contractId, 'upgrade', hashScVal(wasmHex), bundleScVal(packed));

export async function upgrade(/** @type {import('./soroban.mjs').Net} */ net, /** @type {any} */ admin, /** @type {string} */ contractId, /** @type {string} */ wasmHex, /** @type {import('./pack.mjs').Packed} */ packed) {
  return submit(net, admin, upgradeOp(contractId, wasmHex, packed));
}
