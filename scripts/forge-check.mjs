#!/usr/bin/env node
// @ts-check
/** Simulates the forged-certificate attack N times against the deployed verifier and prints each result. */
import { readFile } from 'node:fs/promises';
import { network, Keypair, releaseAsset, bundleFor, simulate, call, policyScVal, hashScVal, bundleScVal } from './lib.mjs';
import { forgeBundle } from '../packages/cli/src/demo.mjs';
const st = JSON.parse(await readFile(new URL('../deploy/testnet.json', import.meta.url), 'utf8'));
const net = network('testnet');
const asset = await releaseAsset(st.demo_repo, 'v1.1.0');
const genuine = await bundleFor(st.demo_repo, asset.sha256);
const policy = { ...st.policy, rekorKey: Buffer.from(st.policy.rekorKey, 'hex'), ctLogKey: Buffer.from(st.policy.ctLogKey, 'hex'), fulcioKeyHash: Buffer.from(st.policy.fulcioKeyHash, 'hex') };
const src = Keypair.fromPublicKey(st.admin);
for (let i = 0; i < Number(process.argv[2] ?? 4); i++) {
  const f = forgeBundle(genuine, st.wasm.backdoor);
  const sim = /** @type {any} */ (await simulate(net, /** @type {any} */ (src), call(st.verifier, 'verify', policyScVal(policy), hashScVal(st.wasm.backdoor), bundleScVal(f))));
  console.log(i, f.cert.equals(genuine.cert) ? 'CERT UNCHANGED' : 'cert changed', String(sim.error ?? 'PASSED').match(/Error\([^)]*\)|failed [a-z0-9 ]+/g)?.slice(0, 2).join(' '));
}
