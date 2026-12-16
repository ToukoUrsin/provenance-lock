#!/usr/bin/env node
// @ts-check
/**
 * Guardian bot. Watches a fleet and/or Provenance Accounts for staged upgrades. It approves one
 * on-chain only when the release commit is on the repository's default branch and vetoes the rest.
 * A staged upgrade never runs without its approval, so a stopped guardian blocks, it never lets through.
 *
 *   GUARDIAN_SECRET=S... GITHUB_TOKEN=... node scripts/guardian.mjs --repo OWNER/REPO [--fleet C...] [--account C... --target C...] [--network testnet] [--once]
 *
 * The guardian key must be the one the fleet / account names as guardian.
 */
import { network, Keypair, read, call, submit } from './lib.mjs';
import { review } from '../packages/cli/src/guardian.mjs';
import { Address } from '@stellar/stellar-sdk';

const args = process.argv.slice(2);
const opt = (/** @type {string} */ k) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : undefined; };
const net = network(/** @type {any} */ (opt('network') ?? 'testnet'));
const repo = opt('repo');
if (!repo || !process.env.GUARDIAN_SECRET) { console.error('need --repo and GUARDIAN_SECRET'); process.exit(2); }
const kp = Keypair.fromSecret(process.env.GUARDIAN_SECRET);
const seen = new Set();

async function checkFleet(/** @type {string} */ fleet) {
  const s = await read(net, fleet, 'staged').catch(() => null);
  if (!s) return;
  const key = fleet + Buffer.from(s.wasm_hash).toString('hex');
  if (seen.has(key)) return;
  seen.add(key);
  const ref = String(s.claims.commit);
  const iv = await read(net, fleet, 'version').catch(() => null);
  const g = await review(/** @type {string} */ (repo), ref, null, iv ? { installed: `v${iv.major}.${iv.minor}.${iv.patch}` } : {});
  console.log(new Date().toISOString(), 'fleet', fleet.slice(0, 8), String(s.claims.git_ref), g.approve ? 'APPROVE' : 'VETO', g.reason);
  const r = g.approve ? await submit(net, kp, call(fleet, 'approve_upgrade')) : await submit(net, kp, call(fleet, 'veto_upgrade'));
  console.log(g.approve ? '  approve tx' : '  veto tx', r.hash, r.ok);
}

async function checkAccount(/** @type {string} */ account, /** @type {string} */ target) {
  const s = await read(net, account, 'staged', [new Address(target).toScVal()]).catch(() => null);
  if (!s) return;
  const key = account + Buffer.from(s.wasm_hash).toString('hex');
  if (seen.has(key)) return;
  seen.add(key);
  const iv = await read(net, account, 'version_of', [new Address(target).toScVal()]).catch(() => null);
  const g = await review(/** @type {string} */ (repo), String(s.claims.commit), null, iv ? { installed: `v${iv.major}.${iv.minor}.${iv.patch}` } : {});
  console.log(new Date().toISOString(), 'account', account.slice(0, 8), String(s.claims.git_ref), g.approve ? 'APPROVE' : 'VETO', g.reason);
  const r = await submit(net, kp, call(account, g.approve ? 'approve' : 'veto', new Address(target).toScVal()));
  console.log(g.approve ? '  approve tx' : '  veto tx', r.hash, r.ok);
}

for (;;) {
  try {
    if (opt('fleet')) await checkFleet(/** @type {string} */ (opt('fleet')));
    if (opt('account') && opt('target')) await checkAccount(/** @type {string} */ (opt('account')), /** @type {string} */ (opt('target')));
  } catch (e) { console.error('check failed:', String(/** @type {any} */ (e)?.message ?? e)); }
  if (args.includes('--once')) break;
  await new Promise((r) => setTimeout(r, 4000));
}
