#!/usr/bin/env node
// @ts-check
/**
 * provenance-lock upgrade --contract C... --repo OWNER/REPO --tag v1.2.0 [--asset vault.wasm] [--network testnet]
 *   Downloads the release asset, fetches GitHub's attestation for it, uploads the wasm if needed
 *   and calls the contract's upgrade(wasm_hash, bundle). Signs with STELLAR_SECRET.
 * provenance-lock verify --verifier C... --repo OWNER/REPO --tag v1.2.0 [--asset vault.wasm] [--repo-id 123]
 *   Dry run: asks the on-chain verifier (simulation, no fee) whether the attestation passes.
 * provenance-lock bundle --repo OWNER/REPO --sha256 HEX
 *   Prints the packed bundle (the contract argument) as JSON.
 */
import { network, Keypair, releaseAsset, bundleFor, ensureWasm, upgrade, simulate, call, policyScVal, hashScVal, bundleScVal, trustRoots, packedToJson, contractErrorCode, ERRORS, repoId } from '../src/index.mjs';

const args = process.argv.slice(2);
const cmd = args[0];
const opt = (/** @type {string} */ k, /** @type {string=} */ d) => {
  const i = args.indexOf(`--${k}`);
  if (i > 0) return args[i + 1];
  if (d !== undefined) return d;
  throw new Error(`missing --${k}`);
};

/** CPU instructions a simulated call would use. */
function cpuOf(/** @type {any} */ sim) {
  const data = sim.transactionData?.build();
  const res = typeof data?.resources === 'function' ? data.resources() : data?.resources;
  const n = typeof res?.instructions === 'function' ? res.instructions() : res?.instructions;
  return n === undefined ? undefined : Number(n);
}

async function main() {
  const net = network(/** @type {any} */ (opt('network', 'testnet')));
  if (cmd === 'upgrade') {
    const secret = process.env.STELLAR_SECRET;
    if (!secret) throw new Error('set STELLAR_SECRET to the admin secret key');
    const admin = Keypair.fromSecret(secret);
    const repo = opt('repo');
    const asset = await releaseAsset(repo, opt('tag'), opt('asset', 'vault.wasm'));
    const packed = await bundleFor(repo, asset.sha256);
    console.error(`attestation: Rekor entry ${packed.leaf_index} (tree ${packed.tree_size})`);
    const up = await ensureWasm(net, admin, asset.bytes);
    const r = await upgrade(net, admin, opt('contract'), up.wasmHash, packed);
    console.log(JSON.stringify({ ok: r.ok, tx: r.hash, explorer: r.explorer, wasm: up.wasmHash, claims: r.value }, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 1));
    if (!r.ok) process.exit(1);
  } else if (cmd === 'verify') {
    const repo = opt('repo');
    const asset = await releaseAsset(repo, opt('tag'), opt('asset', 'vault.wasm'));
    const packed = await bundleFor(repo, asset.sha256);
    const trust = await trustRoots();
    const policy = policyScVal({ repoId: opt('repo-id', await repoId(repo)), refPrefix: opt('ref-prefix', ''), workflowPrefix: opt('workflow-prefix', ''), ...trust });
    const src = Keypair.random();
    const { friendbot } = await import('../src/soroban.mjs');
    await friendbot(net, src.publicKey());
    const sim = await simulate(net, src, call(opt('verifier'), 'verify', policy, hashScVal(asset.sha256), bundleScVal(packed)));
    const code = contractErrorCode(/** @type {any} */ (sim).error ?? '');
    const ok = !('error' in sim);
    console.log(JSON.stringify({ ok, error: code ? ERRORS[/** @type {keyof typeof ERRORS} */ (code)] : null, cpu_instructions: cpuOf(sim) }, null, 1));
    if (!ok) process.exit(1);
  } else if (cmd === 'bundle') {
    console.log(JSON.stringify(packedToJson(await bundleFor(opt('repo'), opt('sha256'))), null, 1));
  } else {
    console.error('usage: provenance-lock upgrade|verify|bundle (see the comment at the top of this file)');
    process.exit(2);
  }
}

main().catch((e) => {
  console.error(String(e?.message ?? e));
  process.exit(1);
});
