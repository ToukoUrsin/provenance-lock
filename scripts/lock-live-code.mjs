#!/usr/bin/env node
// @ts-check
/**
 * Does the lock work on the code the README names? For PYUSD's admin contract, SolvBTC, deJTRSY
 * and deJAAA this reads the wasm that runs on mainnet today, makes a new
 * contract from it with fresh test keys, and walks that through the lock: hand-over, an upgrade
 * signed with the real admin key (must be refused), then a staged and approved release (must
 * install). Our demo repository stands in for the issuer's. The issuers are not involved.
 *   node scripts/lock-live-code.mjs --local     on a local network: docker run -p 8000:8000 stellar/quickstart --local
 *   node scripts/lock-live-code.mjs             on testnet
 * Writes deploy/live-code.json.
 */
import { writeFile } from 'node:fs/promises';
import { xdr, Address, nativeToScVal, Asset } from '@stellar/stellar-sdk';
import { network, Keypair, friendbot, deploy, submit, call, ensureWasm } from './lib.mjs';
import { createLock, handover, attack, stage, reviewStaged, decide, install, isLocked } from '../packages/cli/src/lock.mjs';
import { whoCanReplace, wasmOf } from '../packages/cli/src/who.mjs';
import { describe } from '../packages/cli/src/plan.mjs';

const local = process.argv.includes('--local');
const net = network(local ? 'local' : 'testnet'), mainnet = network('mainnet'), testnet = network('testnet');
const addr = (/** @type {string} */ a) => new Address(a).toScVal();
const str = (/** @type {string} */ s) => xdr.ScVal.scvString(s);
const role = (/** @type {string} */ s) => xdr.ScVal.scvSymbol(s);

/** @type {{ name: string, mainnet: string, args: (admin: string) => xdr.ScVal[], secondUpgrader?: boolean }[]} */
const CODE = [
  { name: "PYUSD's admin contract", mainnet: 'CAKBVGHJIK2HPP5JPT2UOP27O2IMKIUUCFGP3LOOMGCZLE3NP73Z44H6', args: (a) => [addr(a), addr(a), addr(a), addr(a), addr(a), xdr.ScVal.scvVec([]), addr(Asset.native().contractId(net.passphrase))] },
  { name: 'SolvBTC', mainnet: 'CBIJBDNZNF4X35BJ4FFZWCDBSCKOP5NB4PLG4SNENRMLAPYG4P5FM6VN', args: (a) => [addr(a), addr(a), addr(a), str('Practice copy'), str('COPY'), nativeToScVal(8, { type: 'u32' })] },
  { name: 'deJTRSY', mainnet: 'CBI7UCH5KGSVQRO5H4SUCZUTZABCITZLRHQQZTWL2TK4RZ72TAR6IHRV', args: (a) => [addr(a), addr(a), addr(a), addr(a), addr(a)], secondUpgrader: true },
  { name: 'deJAAA', mainnet: 'CC64WBDGS6QQP22QTTIACYIXT3WF7BBQEYOQPLTP7GTKYY7PZ74QYGSL', args: (a) => [addr(a), addr(a), addr(a), addr(a), addr(a)], secondUpgrader: true },
];
const say = (/** @type {string} */ s) => console.log('  ' + s);

if (local) {
  // A local network starts empty: give it our verifier and account code, the same bytes as on testnet.
  const setup = Keypair.random();
  await friendbot(net, setup.publicKey());
  const bytes = async (/** @type {string} */ h) => /** @type {Buffer} */ (await wasmOf(testnet, h));
  net.accountWasm = (await ensureWasm(net, setup, await bytes(/** @type {string} */ (testnet.accountWasm)))).wasmHash;
  const verifier = await ensureWasm(net, setup, await bytes('d31fde95a91b1821813eb1a975067e0f9e57b67e68b03e8a10890a024f9898fc'));
  net.verifier = (await deploy(net, setup, verifier.wasmHash)).contractId;
}

const out = [];
for (const c of CODE) {
  console.log(c.name);
  const admin = Keypair.random(), guardian = Keypair.random(), other = Keypair.random();
  await Promise.all([admin, guardian, other].map((k) => friendbot(net, k.publicKey())));
  const live = await whoCanReplace(mainnet, c.mainnet);
  const code = await ensureWasm(net, admin, /** @type {Buffer} */ (await wasmOf(mainnet, live.wasm)));
  if (code.wasmHash !== live.wasm) throw new Error('not the same code');
  const d = await deploy(net, admin, live.wasm, c.args(admin.publicKey()));
  // On mainnet two addresses hold the "upgrader" role of the last two tokens; the copy gets a second one as well.
  if (c.secondUpgrader) await submit(net, admin, call(d.contractId, 'grant_role', addr(admin.publicKey()), addr(other.publicKey()), role('upgrader')));
  const { lock } = await createLock(net, admin, { contract: d.contractId, repo: 'ToukoUrsin/lock-demo-vault', release: 'v2.1.0', runner: 'self-hosted', guardian: guardian.publicKey(), owner: admin.publicKey(), delay: 2 });
  const h = await handover(net, lock, admin, admin, say);
  const after = await isLocked(net, lock);
  const bad = await attack(net, lock, admin, admin);
  say(`backdoor: ${bad.error}`);
  const s = await stage(net, lock, admin, admin, 'v2.1.0');
  const review = await reviewStaged(net, lock);
  if (!review.approve) throw new Error(review.reason);
  const ok = await decide(net, lock, guardian, 'approve');
  const up = await install(net, lock, admin, admin, say);
  say(`installed ${up.build}: ${up.explorer}`);
  out.push({ name: c.name, mainnet: c.mainnet, wasm: live.wasm, contract: d.contractId, account: lock.account, handover: describe(lock.steps).map((x) => x.call), locked: after.locked, backdoor: bad.error.split(':')[0], installed: up.build, txs: { handover: h.txs, attack: bad.tx, stage: s.tx, approve: ok.tx, upgrade: up.tx } });
}
await writeFile(new URL('../deploy/live-code.json', import.meta.url), JSON.stringify({ at: new Date().toISOString(), network: local ? 'local (stellar/quickstart)' : 'testnet', note: 'New contracts made by scripts/lock-live-code.mjs from the wasm of the named mainnet contracts, with test keys. The issuers are not involved.', contracts: out }, null, 1) + '\n');
