#!/usr/bin/env node
// @ts-check
/**
 * Deploys the demo to Stellar testnet from scratch: the shared verifier, the fleet (CAP-85 owner)
 * on release v1.0.0 of ToukoUrsin/lock-demo-vault, and N fleet members. Writes deploy/testnet.json
 * (public ids and transactions) and deploy/keys.testnet.json (testnet secrets, git-ignored).
 *
 *   make wasm && node scripts/deploy-testnet.mjs [--members 200] [--delay 720]
 */
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import {
  network, friendbot, Keypair, ensureWasm, deploy, submit, call, policyScVal, addressScVal, hashScVal, u32ScVal,
  releaseAsset, bundleFor, bundleScVal, repoId, trustRoots, xdrVec,
} from './lib.mjs';

const arg = (/** @type {string} */ k, /** @type {number} */ d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? Number(process.argv[i + 1]) : d;
};
const MEMBERS = arg('--members', 200);
const DELAY = arg('--delay', 17280); // policy changes wait about a day of ledgers
const UPGRADE_DELAY = arg('--upgrade-delay', 2); // demo: 2 ledgers (~10 s) so visitors see stage -> veto/execute; production: e.g. 17280
const BATCH = 20;
const REPO = process.env.DEMO_REPO ?? 'ToukoUrsin/lock-demo-vault';
const root = new URL('../', import.meta.url);
const wasm = (/** @type {string} */ n) => readFile(new URL(`target/wasm32v1-none/release/${n}.wasm`, root));

async function main() {
  const net = network('testnet');
  const keysPath = new URL('deploy/keys.testnet.json', root);
  const keys = existsSync(keysPath)
    ? JSON.parse(await readFile(keysPath, 'utf8'))
    : { admin: Keypair.random().secret(), guardian: Keypair.random().secret() };
  await writeFile(keysPath, JSON.stringify(keys, null, 1));
  const admin = Keypair.fromSecret(keys.admin);
  const guardian = Keypair.fromSecret(keys.guardian);
  await friendbot(net, admin.publicKey());
  await friendbot(net, guardian.publicKey());

  const trust = await trustRoots();
  const demoRepoId = await repoId(REPO);
  const policy = {
    repoId: demoRepoId,
    refPrefix: 'refs/tags/v',
    workflowPrefix: `https://github.com/${REPO}/.github/workflows/release.yml@refs/tags/v`,
    runnerEnv: '',
    subjectName: 'vault.wasm',
    rekorKey: trust.rekorKey,
    ctLogKey: trust.ctLogKey,
    fulcioKeyHash: trust.fulcioKeyHash,
  };
  const v1 = await releaseAsset(REPO, 'v1.0.0');
  const txs = {};
  const up = async (/** @type {string} */ name, /** @type {Buffer} */ bytes) => {
    const r = await ensureWasm(net, admin, bytes);
    if (r.tx) txs[`upload_${name}`] = r.tx;
    return r.wasmHash;
  };
  const verifierHash = await up('verifier', await wasm('verifier'));
  const fleetHash = await up('fleet', await wasm('fleet'));
  const backdoorHash = await up('backdoor', await wasm('demo_backdoor'));
  const v1Hash = await up('vault_v1.0.0', v1.bytes);

  const verifier = await deploy(net, admin, verifierHash);
  txs.deploy_verifier = verifier.hash;
  const fleet = await deploy(net, admin, fleetHash, [
    addressScVal(admin.publicKey()), addressScVal(guardian.publicKey()), addressScVal(verifier.contractId),
    policyScVal(policy), hashScVal(v1Hash), bundleScVal(await bundleFor(REPO, v1.sha256)), u32ScVal(DELAY), u32ScVal(UPGRADE_DELAY),
  ]);
  txs.deploy_fleet = fleet.hash;

  const members = [];
  const memberTxs = [];
  for (let i = 0; i < MEMBERS; i += BATCH) {
    const salts = [];
    for (let k = i; k < Math.min(i + BATCH, MEMBERS); k++) salts.push(hashScVal(createHash('sha256').update(`member-${k}`).digest('hex')));
    const r = await submit(net, admin, call(fleet.contractId, 'deploy_members', xdrVec(salts)));
    if (!r.ok) throw new Error(`deploy_members failed ${r.hash}`);
    members.push(...r.value);
    memberTxs.push(r.hash);
    process.stderr.write(`members: ${members.length}\n`);
  }
  const state = {
    network: 'testnet', deployed_at: new Date().toISOString(), demo_repo: REPO, demo_repo_id: demoRepoId,
    admin: admin.publicKey(), guardian: guardian.publicKey(), verifier: verifier.contractId, fleet: fleet.contractId,
    policy: { ...policy, rekorKey: trust.rekorKey.toString('hex'), ctLogKey: trust.ctLogKey.toString('hex'), fulcioKeyHash: trust.fulcioKeyHash.toString('hex') }, delay_ledgers: DELAY, upgrade_delay: UPGRADE_DELAY,
    wasm: { verifier: verifierHash, fleet: fleetHash, backdoor: backdoorHash, 'v1.0.0': v1Hash },
    txs, member_txs: memberTxs, members,
  };
  await writeFile(new URL('deploy/testnet.json', root), JSON.stringify(state, null, 1));
  console.log(JSON.stringify({ verifier: verifier.contractId, fleet: fleet.contractId, members: members.length }));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
