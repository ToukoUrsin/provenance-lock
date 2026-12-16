#!/usr/bin/env node
// @ts-check
/**
 * Replays every public team's real release history through the lock, as if each team had adopted
 * it at its first attested build, with the policy that team's own usual release path implies:
 * its repository, its usual workflow file, its usual ref (vX.Y.Z tags, or its main branch, pinned
 * exactly) and its usual runner. Builds are taken in the order Sigstore's CT log timestamped
 * them; each is checked by the deployed verifier (a simulation on testnet, no fee), then the
 * contracts' version rule (newer tag, or a later build of the pinned branch), applied here in
 * JavaScript exactly as require_newer does it. Prints what would have
 * installed and what the contract would have refused, and why. Writes fixtures/replay.json and
 * numbers.json "replay".
 *   node scripts/replay.mjs [--verifier C...]
 */
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { scValToNative } from '@stellar/stellar-sdk';
import { network, Keypair, friendbot, call, simulate, policyScVal, hashScVal, bundleScVal, packedFromJson, trustRoots, contractErrorCode, ERRORS } from './lib.mjs';

const root = new URL('../', import.meta.url);
const st = JSON.parse(await readFile(new URL('deploy/testnet.json', root), 'utf8'));
const vi = process.argv.indexOf('--verifier');
const verifier = vi > 0 ? process.argv[vi + 1] : st.strict?.verifier;
if (!verifier) throw new Error('no verifier v2 (run scripts/deploy-strict.mjs)');
const net = network('testnet');
const keysFile = new URL('deploy/keys.testnet.json', root);
const src = await readFile(keysFile, 'utf8').then((t) => Keypair.fromSecret(JSON.parse(t).admin)).catch(async () => { const k = Keypair.random(); await friendbot(net, k.publicKey()); return k; });
const trust = await trustRoots();

/** Fulcio extension value by its last OID arc (1.3.6.1.4.1.57264.1.N), from the DER certificate. */
function ext(/** @type {Buffer} */ der, /** @type {number} */ arc) {
  const oid = Buffer.from([0x06, 0x0a, 0x2b, 0x06, 0x01, 0x04, 0x01, 0x83, 0xbf, 0x30, 0x01, arc]);
  let p = der.indexOf(oid); if (p < 0) return null; p += oid.length;
  if (der[p] === 0x01) p += 3;
  const len = (/** @type {number} */ q) => { let l = der[q + 1], h = 2; if (l & 0x80) { const n = l & 0x7f; l = 0; for (let k = 0; k < n; k++) l = l * 256 + der[q + 2 + k]; h = 2 + n; } return [l, h]; };
  let [l, h] = len(p); let q = p + h;
  if (der[q] === 0x0c) { const [l2, h2] = len(q); return der.subarray(q + h2, q + h2 + l2).toString(); }
  return der.subarray(q, q + l).toString();
}
/** The first SCT's timestamp (ms): the moment Sigstore's CT log saw the certificate. */
function sctTime(/** @type {Buffer} */ der) {
  const oid = Buffer.from([0x06, 0x0a, 0x2b, 0x06, 0x01, 0x04, 0x01, 0xd6, 0x79, 0x02, 0x04, 0x02]);
  let p = der.indexOf(oid); if (p < 0) return 0; p += oid.length;
  // OCTET STRING { OCTET STRING { list_len(2) sct_len(2) version(1) log_id(32) timestamp(8) } }
  for (let k = 0; k < 2; k++) { p += 1; let l = der[p]; p += 1; if (l & 0x80) p += l & 0x7f; }
  p += 2 + 2 + 1 + 32;
  return Number(der.readBigUInt64BE(p));
}
const tagV = (/** @type {string} */ r) => { const m = /^refs\/tags\/v(\d+)\.(\d+)\.(\d+)$/.exec(r); return m && !/(^|\.)0\d/.test(r.slice(11)) ? [Number(m[1]), Number(m[2]), Number(m[3])] : null; };
const family = (/** @type {string} */ n) => n.replace(/[_-]?v?\d+\.\d+\.\d+/, '').replace(/\.optimized/, '');

const fixtures = [];
for (const n of (await readdir(new URL('fixtures/bundles/', root))).sort()) {
  const f = JSON.parse(await readFile(new URL('fixtures/bundles/' + n, root), 'utf8'));
  const der = Buffer.from(f.packed.cert, 'base64');
  const stm = JSON.parse(Buffer.from(f.packed.payload, 'base64').toString());
  const name = stm.subject.find((/** @type {any} */ s) => s.digest.sha256 === f.wasm_sha256)?.name ?? f.asset;
  if (f.repo.startsWith('ToukoUrsin/')) continue; // our own demo repo is not a third-party history
  fixtures.push({ f, ref: ext(der, 14) ?? '', wf: ext(der, 9) ?? '', runner: ext(der, 11) ?? '', t: sctTime(der), fam: family(name) });
}
const mode = (/** @type {string[]} */ xs) => { const c = new Map(); for (const x of xs) c.set(x, (c.get(x) ?? 0) + 1); return [...c.entries()].sort((a, b) => b[1] - a[1])[0][0]; };

const groups = new Map();
for (const x of fixtures) { const k = x.f.repo + ' :: ' + x.fam; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(x); }
const results = [];
const tally = { builds: 0, first: 0, installs: 0, same_build: 0, not_lockable_as_is: 0, refused: /** @type {Record<string, number>} */ ({}) };
for (const [k, xs] of groups) {
  xs.sort((a, b) => a.t - b.t);
  const kind = (/** @type {string} */ r) => (tagV(r) ? 'tags' : r.startsWith('refs/tags/') ? 'other-tags' : r);
  const refMode = mode(xs.map((x) => kind(x.ref)));
  if (refMode === 'other-tags') {
    // This team tags releases another way (contracts-v0.3.0, v1.1, ...): the default policy needs
    // vX.Y.Z tags or a pinned branch, so it is not lockable as it releases today.
    tally.builds += xs.length; tally.not_lockable_as_is += xs.length;
    results.push({ key: k, repo: xs[0].f.repo, policy: null, lockable_as_is: false, steps: xs.map((x) => ({ release: x.f.release, ref: x.ref, at: new Date(x.t).toISOString(), outcome: 'tag scheme is not vX.Y.Z' })), counts: { not_lockable_as_is: xs.length } });
    continue;
  }
  const wfPath = mode(xs.map((x) => x.wf.replace(/@.*$/, '')));
  const runner = mode(xs.map((x) => x.runner));
  const policy = { repoId: xs[0].f.repo_id, refPrefix: refMode === 'tags' ? 'refs/tags/v' : refMode, workflowPrefix: wfPath + '@', runnerEnv: runner, subjectName: '' };
  const pv = policyScVal({ ...policy, rekorKey: trust.rekorKey, ctLogKey: trust.ctLogKey, fulcioKeyHash: trust.fulcioKeyHash });
  /** @type {any} */ let cur = null; const steps = [];
  for (const x of xs) {
    tally.builds++;
    const sim = /** @type {any} */ (await simulate(net, src, call(verifier, 'verify', pv, hashScVal(x.f.wasm_sha256), bundleScVal(packedFromJson(x.f.packed)))).catch((e) => ({ error: String(e) })));
    let outcome;
    if ('error' in sim) {
      const code = contractErrorCode(String(sim.error));
      outcome = code ? /** @type {any} */ (ERRORS)[code] ?? 'Error' + code : (/Crypto/.test(String(sim.error)) ? 'NotFromFulcio' : 'Error');
      if (outcome === 'Error') process.stderr.write('ERR ' + String(sim.error).slice(0, 200) + '\n');
    } else {
      const v = scValToNative(sim.result.retval).version;
      const tv = [v.major, v.minor, v.patch];
      if (tv.every((n) => n === 0)) outcome = 'NotATag';
      else if (cur && cur.wasm === x.f.wasm_sha256) outcome = 'same_build';
      else if (!cur) { outcome = 'first'; cur = { v: tv, wasm: x.f.wasm_sha256 }; }
      else if (tv[0] > cur.v[0] || (tv[0] === cur.v[0] && (tv[1] > cur.v[1] || (tv[1] === cur.v[1] && tv[2] > cur.v[2])))) { outcome = 'install'; cur = { v: tv, wasm: x.f.wasm_sha256 }; }
      else outcome = 'Downgrade';
    }
    if (outcome === 'first') tally.first++; else if (outcome === 'install') tally.installs++; else if (outcome === 'same_build') tally.same_build++; else tally.refused[outcome] = (tally.refused[outcome] ?? 0) + 1;
    steps.push({ release: x.f.release, ref: x.ref, workflow: x.wf.replace(/^https:\/\/github.com\//, ''), runner: x.runner, at: new Date(x.t).toISOString(), wasm: x.f.wasm_sha256, outcome });
  }
  results.push({ key: k, repo: xs[0].f.repo, policy, lockable_as_is: true, steps, counts: steps.reduce((m, s) => ((m[s.outcome] = (m[s.outcome] ?? 0) + 1), m), /** @type {Record<string, number>} */ ({})) });
  process.stderr.write(k + ' ' + JSON.stringify(results.at(-1).counts) + '\n');
}
const refusedTotal = Object.values(tally.refused).reduce((a, b) => a + b, 0);
const lockable = results.filter((r) => r.lockable_as_is);
const clean = lockable.filter((r) => Object.keys(r.counts).every((o) => ['first', 'install', 'same_build'].includes(o)));
const withUp = lockable.filter((r) => r.steps.filter((x) => x.outcome !== 'same_build').length > 1);
const withUpClean = withUp.filter((r) => Object.keys(r.counts).every((o) => ['first', 'install', 'same_build'].includes(o)));
const summary = { verifier, groups: results.length, groups_with_upgrade: withUp.length, groups_with_upgrade_never_refused: withUpClean.length, repos: new Set(results.map((r) => r.repo)).size, lockable_groups: lockable.length, lockable_repos: new Set(lockable.map((r) => r.repo)).size, ...tally, refused_total: refusedTotal, groups_never_refused: clean.length, run_at: new Date().toISOString() };
await writeFile(new URL('fixtures/replay.json', root), JSON.stringify({ summary, results }, null, 1));
const nums = JSON.parse(await readFile(new URL('numbers.json', root), 'utf8'));
nums.replay = summary;
await writeFile(new URL('numbers.json', root), JSON.stringify(nums, null, 2));
console.log(JSON.stringify(summary, null, 1));
