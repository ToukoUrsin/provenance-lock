#!/usr/bin/env node
// @ts-check
/**
 * The whole demo on your machine with your own testnet keys, in one command: npm run demo
 *
 * Makes an admin and a guardian key, funds them with Friendbot, deploys a fresh fleet (and an
 * ordinary contract behind a Provenance Account) on testnet, then serves the site on :8080.
 * It reuses the contract wasm already uploaded to testnet, so it needs Node only, no Rust.
 * The keys stay in deploy/local.json (git-ignored); run it again to reuse them and the fleet.
 *
 *   npm run demo [-- --members 20] [--fresh]
 */
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { network, Keypair, friendbot, deploy } from '../packages/cli/src/soroban.mjs';
import { redeployFleet, demoSnapshot } from '../packages/cli/src/demo.mjs';
import { deployAccount } from '../packages/cli/src/account.mjs';

const root = new URL('../', import.meta.url);
const at = (/** @type {string} */ p) => new URL(p, root);
const LOCAL = at('deploy/local.json');
const i = process.argv.indexOf('--members');
const members = i > 0 ? Number(process.argv[i + 1]) : 20;

async function setUp() {
  const st = JSON.parse(await readFile(at('deploy/testnet.json'), 'utf8'));
  const net = network('testnet');
  const admin = Keypair.random();
  const guardian = Keypair.random();
  console.log('Funding an admin and a guardian key with Friendbot');
  await friendbot(net, admin.publicKey());
  await friendbot(net, guardian.publicKey());
  console.log(`Deploying a fleet with ${members} members`);
  const mine = await redeployFleet(net, admin, { ...st, admin: admin.publicKey(), guardian: guardian.publicKey(), members: Array(members).fill('') });
  console.log('Deploying an ordinary contract behind a Provenance Account');
  const v2 = demoSnapshot.releases.find((/** @type {any} */ r) => r.tag === 'v2.0.0').sha256;
  const legacy = await deployAccount(net, admin, mine, admin.rawPublicKey(), v2);
  const state = { ...mine, legacy: { ...st.legacy, ...legacy, delay: 2 }, keys: { admin: admin.secret(), guardian: guardian.secret() } };
  await writeFile(LOCAL, JSON.stringify(state, null, 1), { mode: 0o600 });
  return state;
}

const state = existsSync(LOCAL) && !process.argv.includes('--fresh') ? JSON.parse(await readFile(LOCAL, 'utf8')) : await setUp();
console.log(`Your fleet: https://stellar.expert/explorer/testnet/contract/${state.fleet}`);

const build = spawnSync('npm', ['run', 'build', '-w', 'web'], { cwd: root.pathname, stdio: 'inherit' });
if (build.status !== 0) process.exit(build.status ?? 1);

process.env.DEPLOY_FILE = 'deploy/local.json';
process.env.ADMIN_SECRET = state.keys.admin;
process.env.GUARDIAN_SECRET = state.keys.guardian;
await import('../web/server.mjs');
console.log('Open http://localhost:8080 and try to install the backdoor.');
