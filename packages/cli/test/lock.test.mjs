// @ts-check
/** The parts of the lock that decide something without a network. `npm test` */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Address } from '@stellar/stellar-sdk';
import { artifactPrefix, buildText, versionText, duration } from '../src/lock.mjs';
import { isDangerous, stepArgs, describe, lockCommand } from '../src/plan.mjs';

const G = 'GBLSEE24PNTO6UZIRNAWJZC6KQJPZSNGPG6Y3MZ5XNQR774CY3ERWTUX';
const C = 'CAGVRX54ZJQBP5SNY2KBUKK24LR4XQS6SBF6EW7W7YURBNHKUDXJN7FQ';
const cli = new URL('../bin/provenance-lock.mjs', import.meta.url).pathname;
const run = (/** @type {string[]} */ args, cwd = mkdtempSync(join(tmpdir(), 'pl-')), env = {}) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });

test('the pinned file name cannot match a sibling contract', () => {
  assert.equal(artifactPrefix('market_v1.2.0.wasm'), 'market_v');
  assert.ok(!'market_manager_v1.2.0.wasm'.startsWith(artifactPrefix('market_v1.2.0.wasm')));
  assert.equal(artifactPrefix('reflector-pulse-contract_v7.1.0.wasm'), 'reflector-pulse-contract_v');
  assert.equal(artifactPrefix('vault.wasm'), 'vault.wasm');
  assert.equal(artifactPrefix('perch-ed25519-verifier.wasm'), 'perch-ed25519-verifier.wasm');
});

test('functions that would take the lock off are never everyday calls', () => {
  for (const f of ['set_admin', 'transfer_ownership', 'propose_new_admin', 'change_owner', 'grant_role', 'set_role_admin', 'renounce_admin', 'upgrade', 'update_contract_wasm', 'migrate']) assert.ok(isDangerous(f), f);
  for (const f of ['set_fee', 'pause', 'unpause', 'add_assets', 'mint', 'set_price']) assert.ok(!isDangerous(f), f);
});

test('a hand-over call gets its arguments by meaning, not by position', () => {
  const step = /** @type {import('../src/plan.mjs').Step} */ ({ by: 'admin', signer: G, fn: 'grant_role', args: [{ name: 'caller', kind: 'signer' }, { name: 'account', kind: 'account' }, { name: 'role', kind: 'role', value: 'upgrader' }, { name: 'live_until_ledger', kind: 'until' }, { name: 'expires_in_ledgers', kind: 'within' }] });
  const a = stepArgs(step, C, 1000);
  assert.equal(Address.fromScVal(a[0]).toString(), G);
  assert.equal(Address.fromScVal(a[1]).toString(), C);
  assert.match(JSON.stringify(a[2]), /upgrader/);
  assert.match(JSON.stringify(a[3]), /18280/);
  assert.match(JSON.stringify(a[4]), /17280/);
  assert.deepEqual(describe([step])[0], { call: 'grant_role(caller, the account, upgrader, live_until_ledger, expires_in_ledgers)', signedBy: G });
});

test('builds are named by tag, or by commit for a branch', () => {
  assert.equal(buildText({ git_ref: 'refs/tags/v1.2.0', commit: 'abc' }), 'v1.2.0');
  assert.equal(buildText({ git_ref: 'refs/heads/main', commit: 'aaf18c265ae782919b8baef01b45c17849b7d9a6' }), 'commit aaf18c265ae7 of main');
  assert.equal(versionText({ major: 1, minor: 2, patch: 3 }), 'v1.2.3');
  assert.equal(versionText(null), null);
  assert.equal(duration(17280), 'about 24 hours');
});

test('the command shown for a contract is the one the CLI takes', () => {
  assert.equal(lockCommand('mainnet', C), `npx provenance-lock lock --network mainnet --contract ${C}`);
  assert.equal(lockCommand('testnet', C, 'o/r'), `npx provenance-lock lock --contract ${C} --repo o/r --guardian G...`);
});

test('the CLI stops with a plain sentence, not a stack trace', () => {
  assert.equal(run([]).status, 0);
  assert.equal(run(['nonsense']).status, 2);
  for (const [args, says] of /** @type {[string[], RegExp][]} */ ([
    [['handover'], /no provenance-lock\.json here/],
    [['lock'], /set STELLAR_SECRET/],
    [['lock', '--contract'], /set STELLAR_SECRET|needs a value/],
  ])) {
    const r = run(args);
    assert.equal(r.status, 1);
    assert.match(r.stderr, says);
    assert.doesNotMatch(r.stderr, /\n\s+at /);
  }
  const dir = mkdtempSync(join(tmpdir(), 'pl-'));
  writeFileSync(join(dir, 'provenance-lock.env'), 'STELLAR_SECRET=nope\n');
  assert.match(run(['lock', '--contract', C], dir).stderr, /STELLAR_SECRET is not a Stellar secret key/);
});
