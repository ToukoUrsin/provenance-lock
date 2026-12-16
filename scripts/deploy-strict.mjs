#!/usr/bin/env node
// @ts-check
/**
 * The strict lock: "only code merged into the protected main branch, built on GitHub-hosted
 * runners", enforced by the contract alone (no guardian, no delay). Deploys verifier v2 (exact
 * branch pin; branch builds ordered by their CT timestamp) and two CAP-85 fleets whose policies pin
 * a real project's main branch, its release workflow and github-hosted runners:
 *   - RedStone's Stellar price-feed adapter (redstone-finance/redstone-public-contracts),
 *   - fnando/stellar-hello, which also has tag builds of the same workflow (to show WrongRef).
 * Every build used is a real, recorded GitHub attestation from fixtures/ (this account cannot start
 * GitHub-hosted runners: its Actions are billing-locked). Then: newer main build installs; an older
 * main build, a tag build, a sibling contract's build are refused on-chain (failed transactions).
 *   node scripts/deploy-strict.mjs   (after make wasm; needs deploy/keys.testnet.json)
 */
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { scValToNative } from '@stellar/stellar-sdk';
import { network, Keypair, ensureWasm, deploy, submit, call, simulate, policyScVal, addressScVal, hashScVal, u32ScVal, bundleScVal, packedFromJson, xdrVec, trustRoots, upgradeOp } from './lib.mjs';
import { attempt } from '../packages/cli/src/demo.mjs';

const root = new URL('../', import.meta.url);
const st = JSON.parse(await readFile(new URL('deploy/testnet.json', root), 'utf8'));
const keys = JSON.parse(await readFile(new URL('deploy/keys.testnet.json', root), 'utf8'));
const net = network('testnet');
const admin = Keypair.fromSecret(keys.admin);
const guardian = Keypair.fromSecret(keys.guardian);
const trust = await trustRoots();
const out = /** @type {any} */ ({ deployed_at: new Date().toISOString(), cases: {} });

const v2 = await ensureWasm(net, admin, await readFile(new URL('out/verifier.wasm', root)));
const verifier = await deploy(net, admin, v2.wasmHash);
out.verifier = verifier.contractId; out.wasm = { verifier: v2.wasmHash };
const fleetWasm = await ensureWasm(net, admin, await readFile(new URL('out/fleet.wasm', root)));
out.wasm.fleet = fleetWasm.wasmHash;

const fixtures = [];
for (const n of (await readdir(new URL('fixtures/bundles/', root))).sort()) fixtures.push(JSON.parse(await readFile(new URL('fixtures/bundles/' + n, root), 'utf8')));
const subjectName = (/** @type {any} */ f) => { const s = JSON.parse(Buffer.from(f.packed.payload, 'base64').toString()); return s.subject.find((/** @type {any} */ x) => x.digest.sha256 === f.wasm_sha256)?.name ?? ''; };
const pol = (/** @type {any} */ p) => policyScVal({ ...p, rekorKey: trust.rekorKey, ctLogKey: trust.ctLogKey, fulcioKeyHash: trust.fulcioKeyHash });
/** What verifier v2 says about a fixture under an open policy (repo only). */
async function claimsOf(/** @type {any} */ f) {
  const sim = /** @type {any} */ (await simulate(net, admin, call(verifier.contractId, 'verify', pol({ repoId: f.repo_id, refPrefix: '', workflowPrefix: '', runnerEnv: '', subjectName: '' }), hashScVal(f.wasm_sha256), bundleScVal(packedFromJson(f.packed)))));
  if ('error' in sim) return null;
  return scValToNative(sim.result.retval);
}
const bytesOf = async (/** @type {any} */ f) => { const b = Buffer.from(await (await fetch(f.asset_url)).arrayBuffer()); if (createHash('sha256').update(b).digest('hex') !== f.wasm_sha256) throw new Error('asset hash mismatch ' + f.asset_url); return b; };
const vstr = (/** @type {any} */ v) => `${v.major}.${v.minor}.${v.patch}`;

async function runCase(/** @type {string} */ key, /** @type {string} */ repo, /** @type {string} */ workflowPrefix, /** @type {string} */ subject, /** @type {(n: string) => boolean} */ isSibling) {
  const mine = fixtures.filter((f) => f.repo === repo);
  const rows = [];
  for (const f of mine) { const c = await claimsOf(f); if (c) rows.push({ f, c, name: subjectName(f) }); }
  const main = rows.filter((r) => r.c.git_ref === 'refs/heads/main' && r.c.runner === 'github-hosted' && String(r.c.workflow).startsWith(workflowPrefix) && r.name === subject)
    .sort((a, b) => (a.c.version.minor - b.c.version.minor) || (a.c.version.patch - b.c.version.patch));
  const uniq = []; for (const r of main) if (!uniq.find((u) => u.f.wasm_sha256 === r.f.wasm_sha256)) uniq.push(r);
  if (uniq.length < 2) throw new Error(key + ': fewer than 2 main builds');
  const policy = { repoId: uniq[0].f.repo_id, refPrefix: 'refs/heads/main', workflowPrefix, runnerEnv: 'github-hosted', subjectName: subject };
  const first = uniq[0], next = uniq[uniq.length - 1];
  for (const r of [first, next]) await ensureWasm(net, admin, await bytesOf(r.f));
  const fleet = await deploy(net, admin, fleetWasm.wasmHash, [addressScVal(admin.publicKey()), addressScVal(guardian.publicKey()), addressScVal(verifier.contractId), pol(policy), hashScVal(first.f.wasm_sha256), bundleScVal(packedFromJson(first.f.packed)), u32ScVal(17280), u32ScVal(0)]);
  const salts = [0, 1, 2].map((k) => hashScVal(createHash('sha256').update(`strict-${key}-${k}`).digest('hex')));
  const mem = await submit(net, admin, call(fleet.contractId, 'deploy_members', xdrVec(salts)));
  const S = { fleet: fleet.contractId, verifier: verifier.contractId, wasm: { fleet: fleetWasm.wasmHash, verifier: v2.wasmHash } };
  const c = /** @type {any} */ ({ repo, policy, fleet: fleet.contractId, members: mem.value, deploy_tx: fleet.hash, members_tx: mem.hash,
    main_builds: uniq.map((r) => ({ wasm: r.f.wasm_sha256, commit: r.c.commit, version: vstr(r.c.version), release: r.f.release })), initial: { wasm: first.f.wasm_sha256, version: vstr(first.c.version) } });
  const up = await submit(net, admin, upgradeOp(fleet.contractId, next.f.wasm_sha256, packedFromJson(next.f.packed)));
  c.upgrade = { tx: up.hash, ok: up.ok, to: vstr(next.c.version), wasm: next.f.wasm_sha256 };
  const older = uniq.find((r) => r !== next);
  if (older) c.older = { version: vstr(older.c.version), ...(await attempt(net, admin, S, older.f.wasm_sha256, packedFromJson(older.f.packed))) };
  const tagBuild = rows.find((r) => String(r.c.git_ref).startsWith('refs/tags/') && r.name === subject);
  if (tagBuild) c.tag_build = { ref: tagBuild.c.git_ref, ...(await attempt(net, admin, S, tagBuild.f.wasm_sha256, packedFromJson(tagBuild.f.packed))) };
  const sib = rows.find((r) => r.c.git_ref === 'refs/heads/main' && r.name !== subject && isSibling(r.name));
  if (sib) c.sibling = { name: sib.name, ...(await attempt(net, admin, S, sib.f.wasm_sha256, packedFromJson(sib.f.packed))) };
  out.cases[key] = c;
}

const strip = (/** @type {any} */ o) => JSON.parse(JSON.stringify(o, (k, v) => (k === 'why' || k === 'explorer' ? undefined : typeof v === 'bigint' ? v.toString() : v)));
try {
  await runCase('redstone', 'redstone-finance/redstone-public-contracts', 'https://github.com/stellar-expert/soroban-build-workflow/.github/workflows/release.yml@', 'redstone-adapter_v1.0.0.wasm', (n) => /price-feed|sep-40/.test(n));
} catch (e) { out.cases.redstone = { error: String(e).slice(0, 300) }; }
try {
  await runCase('hello', 'fnando/stellar-hello', 'https://github.com/fnando/stellar-hello/.github/workflows/release-tag.yml@', 'hello.wasm', () => false);
} catch (e) { out.cases.hello = { error: String(e).slice(0, 300) }; }
st.strict = strip(out);
await writeFile(new URL('deploy/testnet.json', root), JSON.stringify(st, null, 1));
console.log(JSON.stringify(st.strict, null, 1));
