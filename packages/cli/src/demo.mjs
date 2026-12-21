// @ts-check
/**
 * The live demo's actions against the testnet fleet: install the next real release, and four
 * attacks made with the fleet's real admin key. Attacks are submitted as real transactions so
 * each refusal is a failed transaction anyone can open on the explorer.
 */
import { xdr, Address, SorobanDataBuilder, Operation } from '@stellar/stellar-sdk';
import { gh } from './github.mjs';
import { releaseAsset, bundleFor, ensureWasm, upgradeOp } from './index.mjs';
import { submit, simulate, read, call, policyScVal, contractErrorCode, ERRORS, hashScVal, bundleScVal } from './soroban.mjs';
import { packedFromJson, subjects } from './pack.mjs';
import { review } from './guardian.mjs';
export { snapRef as demoSnapshot };
import { generateKeyPairSync, sign as nodeSign, X509Certificate } from 'node:crypto';
import { repoId } from './github.mjs';

const jwkPoint = (/** @type {any} */ jwk) => Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);

/**
 * The forged bundle a thief would try next: a copy of a real Fulcio certificate of the right
 * repository, but with the thief's own public key, and an in-toto statement for the backdoor
 * signed with that key. Every GitHub field is right; only Fulcio never issued it.
 */
export function forgeBundle(/** @type {import('./pack.mjs').Packed} */ genuine, /** @type {string} */ backdoorHex) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const real = jwkPoint(new X509Certificate(genuine.cert).publicKey.export({ format: 'jwk' }));
  const at = genuine.cert.indexOf(real);
  if (at < 0) throw new Error('certificate key not found');
  const cert = Buffer.from(genuine.cert);
  jwkPoint(publicKey.export({ format: 'jwk' })).copy(cert, at);
  const st = JSON.parse(genuine.payload.toString('utf8'));
  st.subject = [{ name: 'vault.wasm', digest: { sha256: backdoorHex } }];
  const payload = Buffer.from(JSON.stringify(st));
  const pae = Buffer.concat([Buffer.from(`DSSEv1 ${Buffer.byteLength(genuine.payload_type)} ${genuine.payload_type} ${payload.length} `), payload]);
  const sig = nodeSign('sha256', pae, { key: privateKey, dsaEncoding: 'der' });
  return { ...genuine, cert, payload, sig };
}

const instanceKey = (/** @type {string} */ id) =>
  xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: new Address(id).toScAddress(), key: xdr.ScVal.scvLedgerKeyContractInstance(), durability: xdr.ContractDataDurability.persistent }));
const codeKey = (/** @type {string} */ hex) => xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(hex, 'hex') }));

/** Resources for an upgrade call that is expected to fail before it writes anything. */
function failingUpgradeData(/** @type {any} */ st) {
  return new SorobanDataBuilder()
    .setFootprint([instanceKey(st.fleet), codeKey(st.wasm.fleet), instanceKey(st.verifier), codeKey(st.wasm.verifier)], [])
    .setResources(150_000_000, 120_000, 0)
    .setResourceFee(30_000_000)
    .build();
}

/**
 * Deploys a fresh fleet on release v1.0.0 with the same verifier, policy and members count (used
 * when every demo release has been installed). Returns the updated state.
 */
export async function redeployFleet(/** @type {any} */ net, /** @type {any} */ admin, /** @type {any} */ st) {
  const { deploy, addressScVal, u32ScVal } = await import('./soroban.mjs');
  const { createHash } = await import('node:crypto');
  const policy = { ...st.policy, rekorKey: Buffer.from(st.policy.rekorKey, 'hex'), ctLogKey: Buffer.from(st.policy.ctLogKey, 'hex'), fulcioKeyHash: Buffer.from(st.policy.fulcioKeyHash, 'hex') };
  const fleet = await deploy(net, admin, st.wasm.fleet, [
    addressScVal(st.admin), addressScVal(st.guardian), addressScVal(st.verifier), policyScVal(policy), hashScVal(st.wasm['v1.0.0']),
    bundleScVal((await demoRelease(st.demo_repo, 'v1.0.0')).packed), u32ScVal(st.delay_ledgers), u32ScVal(st.upgrade_delay ?? 0),
  ]);
  const members = [];
  const stamp = Date.now();
  for (let i = 0; i < st.members.length; i += 20) {
    const salts = [];
    for (let k = i; k < Math.min(i + 20, st.members.length); k++) salts.push(hashScVal(createHash('sha256').update(`member-${stamp}-${k}`).digest('hex')));
    const r = await submit(net, admin, call(fleet.contractId, 'deploy_members', xdr.ScVal.scvVec(salts)));
    if (!r.ok) throw new Error(`deploy_members failed ${r.hash}`);
    members.push(...r.value);
  }
  return { ...st, fleet: fleet.contractId, members, deployed_at: new Date().toISOString(), txs: { ...st.txs, deploy_fleet: fleet.hash } };
}

export const versionOf = (/** @type {any} */ v) => `${v.major}.${v.minor}.${v.patch}`;

/** Release tags of the demo repo that carry vault.wasm, oldest first. */
/** Offline snapshot of the demo repo's releases (scripts/snapshot-demo.mjs), so the server needs no GitHub API. */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
const SNAP = new URL('../../../fixtures/demo/releases.json', import.meta.url);
const snap = existsSync(SNAP) ? JSON.parse(readFileSync(SNAP, 'utf8')) : null;
const snapRef = snap;
const snapByTag = new Map((snap?.releases ?? []).map((/** @type {any} */ r) => [r.tag, r]));

/** Release asset + packed bundle for a demo tag, from the snapshot (no API) or GitHub. */
export async function demoRelease(/** @type {string} */ repo, /** @type {string} */ tag) {
  const s = snap?.repo === repo ? snapByTag.get(tag) : null;
  if (s) {
    let bytes = null;
    const asset = { sha256: s.sha256, url: s.asset_url, tag, get bytes() { return bytes; }, async load() { bytes = Buffer.from(await (await fetch(s.asset_url)).arrayBuffer()); return bytes; } };
    return { asset, packed: packedFromJson(s.packed), commit: s.commit };
  }
  const a = await releaseAsset(repo, tag);
  return { asset: { ...a, async load() { return a.bytes; } }, packed: await bundleFor(repo, a.sha256), commit: null };
}

/** Known public attestations (fixtures/bundles) by repo and release tag, for verify without the API. */
const FIX = new URL('../../../fixtures/bundles/', import.meta.url);
const fixByRelease = new Map();
/** Attested releases in the fixtures for a repository (for hints in the UI). */
/** Rekor's global log index for a packed bundle that only has its tree leaf: look the entry up by its leaf hash. */
async function rekorIndex(/** @type {any} */ packed) {
  const { createHash } = await import('node:crypto');
  const body = Buffer.from(packed.body);
  const leaf = createHash('sha256').update(Buffer.concat([Buffer.from([0]), body])).digest('hex');
  const r = await fetch('https://rekor.sigstore.dev/api/v1/log/entries/' + leaf, { signal: AbortSignal.timeout(5000) });
  if (!r.ok) return null;
  const j = await r.json();
  const v = /** @type {any} */ (Object.values(j)[0]);
  return v?.logIndex != null ? String(v.logIndex) : null;
}
export const knownReleases = (/** @type {string} */ repo) => [...fixByRelease.keys()].filter((k) => k.startsWith(repo + '@')).map((k) => k.slice(repo.length + 1));
if (existsSync(FIX)) for (const n of readdirSync(FIX)) {
  try { const j = JSON.parse(readFileSync(new URL(n, FIX), 'utf8')); const k = `${j.repo}@${j.release}`; if (!fixByRelease.has(k)) fixByRelease.set(k, j); } catch {}
}

/**
 * People type `v7.1.0`; some workflows name the release `v7.1.0_reflector-pulse-contract_cli28.1.0`.
 * An exact name wins, else an attested release (from the fixtures) that starts with that version.
 */
export function matchTag(/** @type {string} */ repo, /** @type {string} */ tag) {
  if (fixByRelease.has(`${repo}@${tag}`)) return tag;
  return knownReleases(repo).sort().reverse().find((k) => k.startsWith(tag + '_')) ?? tag;
}

const relCache = new Map();
export async function releases(/** @type {string} */ repo) {
  if (snap?.repo === repo) {
    const parse = (/** @type {string} */ t) => (/^v(\d+)\.(\d+)\.(\d+)$/.exec(t) ?? []).slice(1).map(Number);
    return snap.releases.filter((/** @type {any} */ r) => parse(r.tag).length === 3 && r.on_main !== false).map((/** @type {any} */ r) => ({ tag: r.tag, v: parse(r.tag) }))
      .sort((/** @type {any} */ a, /** @type {any} */ b) => a.v[0] - b.v[0] || a.v[1] - b.v[1] || a.v[2] - b.v[2]);
  }
  const hit = relCache.get(repo);
  if (hit && Date.now() - hit.at < 60000) return hit.value;
  const value = await releasesUncached(repo);
  relCache.set(repo, { at: Date.now(), value });
  return value;
}

async function releasesUncached(/** @type {string} */ repo) {
  const rel = (await gh(`/repos/${repo}/releases?per_page=100`)) ?? [];
  const parse = (/** @type {string} */ t) => (/^v(\d+)\.(\d+)\.(\d+)$/.exec(t) ?? []).slice(1).map(Number);
  return rel
    .filter((/** @type {any} */ r) => parse(r.tag_name).length === 3 && r.assets.some((/** @type {any} */ a) => a.name === 'vault.wasm'))
    .map((/** @type {any} */ r) => ({ tag: r.tag_name, v: parse(r.tag_name), url: r.html_url }))
    .sort((/** @type {any} */ a, /** @type {any} */ b) => a.v[0] - b.v[0] || a.v[1] - b.v[1] || a.v[2] - b.v[2]);
}

const newer = (/** @type {number[]} */ a, /** @type {number[]} */ b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** Explains a refusal in plain words. */
export const WHY = {
  NotApproved: 'The release is staged but the guardian never approved it, so it cannot run.',
  SubjectMismatch: 'No GitHub Actions attestation names this wasm. It was not built by the release workflow.',
  WrongRepo: 'The attestation is genuine, but the build ran in another repository.',
  WrongArtifact: 'The attestation is genuine, but for another contract of the same repository.',
  NotFromFulcio: 'The certificate copies GitHub\'s fields, but Sigstore\'s Certificate Transparency log never saw Fulcio issue it.',
  Downgrade: 'The attestation is genuine, but its release is not newer than the one installed.',
  WrongWorkflow: 'The build ran another workflow than the one the policy pins.',
  WrongRef: 'The build was not made from a release tag.',
  NotATag: 'The build was not made from a release tag.',
};

/**
 * The admin calls upgrade(wasm, bundle). Simulated first (to read the refusal), then submitted
 * with the admin's source-account authorization and fixed resources, so it lands as a failed tx.
 */
export async function attempt(/** @type {any} */ net, /** @type {any} */ admin, /** @type {any} */ st, /** @type {string} */ wasmHex, /** @type {any} */ packed) {
  const op = upgradeOp(st.fleet, wasmHex, packed);
  const sim = await simulate(net, admin, op);
  const code = contractErrorCode(/** @type {any} */ (sim).error ?? '');
  let name = code ? ERRORS[/** @type {keyof typeof ERRORS} */ (code)] : null;
  if (!('error' in sim)) throw new Error('expected the fleet to refuse this, but simulation passed');
  // On-chain, a failed P-256 check traps the host instead of returning our error code. The
  // certificate's CT signature is the first one checked, so a trap there means NotFromFulcio.
  if (!name && /secp256r1|Error\(Crypto/.test(String(/** @type {any} */ (sim).error))) name = 'NotFromFulcio';
  const args = [hashScVal(wasmHex), bundleScVal(packed)];
  const auth = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({ contractAddress: new Address(st.fleet).toScAddress(), functionName: 'upgrade', args }),
      ),
      subInvocations: [],
    }),
  });
  const signed = Operation.invokeContractFunction({ contract: st.fleet, function: 'upgrade', args, auth: [auth] });
  const r = await submit(net, admin, signed, { sorobanData: failingUpgradeData(st) });
  return { ok: r.ok, tx: r.hash, explorer: r.explorer, status: r.status, error: name, code: code ?? (name ? 'Crypto' : null), why: name ? WHY[/** @type {keyof typeof WHY} */ (name)] ?? name : String(/** @type {any} */ (sim).error).slice(0, 200) };
}

/**
 * @param {any} net @param {any} admin @param {any} guardian @param {any} st deploy/testnet.json
 * @param {{foreign: any}} data a real attestation from another project (fixtures/)
 */
export function demo(net, admin, guardian, st, data) {
  const repo = st.demo_repo;
  /** Tells the caller which step runs now (the site shows it while a visitor waits). */
  const step = (/** @type {string} */ text) => data.onStep?.(text);
  const current = async () => versionOf(await read(net, st.fleet, 'version'));
  const nextRelease = async () => {
    const cur = (await current()).split('.').map(Number);
    const next = (await releases(repo)).find((r) => newer(r.v, cur) > 0);
    if (!next) return null;
    const d = await demoRelease(repo, next.tag);
    return { tag: next.tag, asset: d.asset, packed: d.packed };
  };
  const waitForLedger = async (/** @type {number} */ seq) => {
    for (let i = 0; i < 60; i++) {
      const l = await net.server.getLatestLedger();
      if (l.sequence >= seq) return;
      await new Promise((r) => setTimeout(r, 1500));
    }
  };
  /** A staged upgrade left behind (a crash between stage and execute) is vetoed first. */
  const clearStaged = async () => {
    if (await read(net, st.fleet, 'staged').catch(() => null)) await submit(net, guardian, call(st.fleet, 'veto_upgrade'));
  };
  return {
    current,
    async installNext() {
      await clearStaged();
      const next = await nextRelease();
      if (!next) return { done: true, message: `All releases up to v${await current()} are installed.` };
      const { asset, packed } = next;
      step(`Uploading ${next.tag}'s wasm`);
      await ensureWasm(net, admin, await asset.load());
      step("The fleet checks GitHub's proof on-chain and stages the release");
      const r = await submit(net, admin, upgradeOp(st.fleet, asset.sha256, packed));
      if (!r.ok) return { ok: false, tx: r.hash, explorer: r.explorer, tag: next.tag };
      let exec = null;
      const delay = st.upgrade_delay ?? 0;
      const g = await review(repo, next.tag, snapRef, { installed: `v${await current()}` });
      if (delay > 0 && !g.approve) {
        const v = await submit(net, guardian, call(st.fleet, 'veto_upgrade'));
        return { ok: false, vetoed: { tx: v.hash, explorer: v.explorer }, guardian: g, tag: next.tag, staged_tx: r.hash };
      }
      let approved = null;
      if (delay > 0) {
        step('The guardian approves it on-chain');
        // Staged: the guardian approves on-chain (without it the upgrade never runs), the (short,
        // demo) delay passes, then anyone can run it.
        approved = await submit(net, guardian, call(st.fleet, 'approve_upgrade')).catch(() => null);
        let s = await read(net, st.fleet, 'staged');
        if (!s?.approved) { approved = await submit(net, guardian, call(st.fleet, 'approve_upgrade')); s = await read(net, st.fleet, 'staged'); }
        step(`Waiting ${delay} ledgers, then one transaction switches ${st.members.length} contracts`);
        await waitForLedger(s.ready_at);
        try { exec = await submit(net, admin, call(st.fleet, 'execute_upgrade')); }
        catch (e) { await waitForLedger(s.ready_at + 1); exec = await submit(net, admin, call(st.fleet, 'execute_upgrade')); }
      }
      return {
        ok: exec ? exec.ok : r.ok, tx: exec ? exec.hash : r.hash, explorer: exec ? exec.explorer : r.explorer, staged_tx: exec ? r.hash : null, approved_tx: approved?.hash ?? null, delay_ledgers: delay,
        tag: next.tag, wasm: asset.sha256, rekor_index: packed.log_index?.toString() ?? null, claims: r.value, guardian: g,
      };
    },
    /** A developer's laptop is compromised and pushes a release tag from an unmerged commit (v99.0.0): GitHub builds and attests it, the fleet stages it, the guardian reviews it and vetoes. */
    async attackInsider() {
      await clearStaged();
      if (!(st.upgrade_delay > 0)) return { kind: 'insider', skipped: true, message: 'This fleet has no upgrade delay.' };
      const tag = 'v99.0.0';
      step('Staging v99.0.0, which GitHub really built and attested');
      const { asset, packed } = await demoRelease(repo, tag);
      await ensureWasm(net, admin, await asset.load());
      const r = await submit(net, admin, upgradeOp(st.fleet, asset.sha256, packed));
      // The thief runs it as soon as the delay is over, before anyone approved it: refused on-chain.
      const s = await read(net, st.fleet, 'staged').catch(() => null);
      let early = null;
      if (s) {
        step('Running it without the guardian: the fleet should refuse');
        await waitForLedger(s.ready_at);
        const x = await submit(net, admin, call(st.fleet, 'execute_upgrade'), { sorobanData: failingUpgradeData(st) });
        early = { tx: x.hash, explorer: x.explorer, ok: x.ok, error: x.ok ? null : 'NotApproved' };
      }
      step('The guardian reviews the commit and vetoes');
      const g = await review(repo, tag, snapRef);
      const v = g.approve ? null : await submit(net, guardian, call(st.fleet, 'veto_upgrade'));
      return { kind: 'insider', tag, staged: { tx: r.hash, explorer: r.explorer, ok: r.ok }, executed_without_approval: early, guardian: g, vetoed: v ? { tx: v.hash, explorer: v.explorer, ok: v.ok } : null, delay_ledgers: st.upgrade_delay };
    },
    /** The admin key installs a laptop build, with the real attestation of the installed release. */
    async attackBackdoor() {
      const cur = await current();
      const { packed } = await demoRelease(repo, `v${cur}`);
      return { kind: 'backdoor', wasm: st.wasm.backdoor, ...(await attempt(net, admin, st, st.wasm.backdoor, packed)) };
    },
    /** A look-alike certificate with the thief's own key and every GitHub field copied. */
    async attackForge() {
      const cur = await current();
      const { packed: genuine } = await demoRelease(repo, `v${cur}`);
      return { kind: 'forge', wasm: st.wasm.backdoor, ...(await attempt(net, admin, st, st.wasm.backdoor, forgeBundle(genuine, st.wasm.backdoor))) };
    },
    /** Dry run of the on-chain verifier on any public GitHub release (no transaction, no fee). */
    async verifyRelease(/** @type {string} */ r, /** @type {string} */ tag, /** @type {string=} */ assetName) {
      if (!/^[\w.-]+\/[\w.-]+$/.test(r)) throw Object.assign(new Error('Repository must look like owner/name.'), { status: 400 });
      tag = matchTag(r, tag);
      const known = fixByRelease.get(`${r}@${tag}`) ?? (snap?.repo === r && snapByTag.get(tag) ? { repo: r, repo_id: st.demo_repo_id, release: tag, asset: 'vault.wasm', wasm_sha256: snapByTag.get(tag).sha256, packed: snapByTag.get(tag).packed } : null);
      if (known) return this.verifyPacked(r, known.repo_id, tag, known.asset, known.wasm_sha256, packedFromJson(known.packed));
      const rel = await gh(`/repos/${r}/releases/tags/${encodeURIComponent(tag)}`);
      const hint = () => { const k = [...fixByRelease.keys()].filter((x) => x.startsWith(r + '@')).map((x) => x.slice(r.length + 1)).slice(0, 6); return k.length ? ` Attested releases we know for ${r}: ${k.join(', ')}.` : ''; };
      if (!rel) throw Object.assign(new Error(`No release ${tag} in ${r}.${hint()}`), { status: 404 });
      const wasms = rel.assets.filter((/** @type {any} */ x) => x.name.endsWith('.wasm')).map((/** @type {any} */ x) => x.name);
      const a = rel.assets.find((/** @type {any} */ x) => (assetName ? x.name === assetName : x.name.endsWith('.wasm')));
      if (!a) throw Object.assign(new Error(`That release has no .wasm asset.${hint()}`), { status: 404 });
      let sha = (a.digest ?? '').replace(/^sha256:/, '');
      if (!sha) {
        // Older releases have no digest field: hash the file ourselves.
        if (a.size > 2_000_000) throw Object.assign(new Error('That .wasm file is larger than 2 MB.'), { status: 400 });
        const buf = Buffer.from(await (await fetch(a.browser_download_url)).arrayBuffer());
        sha = (await import('node:crypto')).createHash('sha256').update(buf).digest('hex');
      }
      let packed;
      try {
        packed = await bundleFor(r, sha);
      } catch {
        return { repo: r, tag, asset: a.name, wasm: sha, ok: false, error: 'NoAttestation', why: 'GitHub holds no build attestation for this file.' };
      }
      const out = await this.verifyPacked(r, await repoId(r), tag, a.name, sha, packed);
      return wasms.length > 1 ? { ...out, other_assets: wasms.filter((n) => n !== a.name), note2: `This release has ${wasms.length} wasm files; add &asset=NAME to check another.` } : out;
    },
    async verifyPacked(/** @type {string} */ r, /** @type {string} */ rid, /** @type {string} */ tag, /** @type {string} */ assetName, /** @type {string} */ sha, /** @type {any} */ packed) {
      const a = { name: assetName };
      const policy = { ...st.policy, repoId: rid, refPrefix: '', workflowPrefix: '', subjectName: '', rekorKey: Buffer.from(st.policy.rekorKey, 'hex'), ctLogKey: Buffer.from(st.policy.ctLogKey, 'hex'), fulcioKeyHash: Buffer.from(st.policy.fulcioKeyHash, 'hex') };
      const sim = /** @type {any} */ (await simulate(net, admin, call(st.verifier, 'verify', policyScVal(policy), hashScVal(sha), bundleScVal(packed))));
      const code = contractErrorCode(sim.error ?? '');
      const name = code ? ERRORS[/** @type {keyof typeof ERRORS} */ (code)] : null;
      if ('error' in sim) return { repo: r, tag, asset: a.name, wasm: sha, ok: false, error: name ?? 'Error', why: name ? WHY[/** @type {keyof typeof WHY} */ (name)] ?? name : String(sim.error).slice(0, 160) };
      const { scValToNative } = await import('@stellar/stellar-sdk');
      let cpu = 0;
      try {
        const td = sim.transactionData.build();
        const res = typeof td.resources === 'function' ? td.resources() : td.resources;
        cpu = Number(typeof res.instructions === 'function' ? res.instructions() : res.instructions);
      } catch {
        cpu = Number(sim.cost?.cpuInsns ?? 0);
      }
      const claims = scValToNative(sim.result.retval);
      const ref = String(claims?.git_ref ?? '');
      const tagOk = /^refs\/tags\/v\d+\.\d+\.\d+$/.test(ref);
      // The guardian's rule, as a read-only hint: is the commit on the default branch?
      let onMain = null;
      try {
        if (snap?.repo === r && snapByTag.get(tag)) onMain = snapByTag.get(tag).on_main !== false;
        else {
          const slow = new Promise((_, rej) => setTimeout(() => rej(new Error('slow')), 8000));
          const meta = /** @type {any} */ (await Promise.race([gh(`/repos/${r}`), slow]));
          const cmp = meta ? /** @type {any} */ (await Promise.race([gh(`/repos/${r}/compare/${meta.default_branch}...${claims?.commit}`), slow])) : null;
          onMain = cmp ? cmp.status === 'identical' || cmp.status === 'behind' : null;
        }
      } catch { onMain = null; }
      const hosted = String(claims?.runner ?? '') === 'github-hosted';
      const lockable = tagOk && onMain !== false;
      const warnings = [
        ...(onMain === false ? [`Commit ${String(claims?.commit ?? '').slice(0, 7)} is not on the default branch: the guardian would veto this release, so it never runs.`] : []),
        ...(!hosted ? ['Built on a self-hosted runner: a policy that pins github-hosted runners refuses it.'] : []),
        ...(/\/\.github\/workflows\/[^@]+@refs\/heads\//.test(String(claims?.workflow ?? '')) && !String(claims?.workflow ?? '').startsWith(`https://github.com/${r}/`) ? [`Built by another repository's workflow pinned to a branch (${String(claims?.workflow).replace('https://github.com/', '')}): that repository is part of what you trust; pin it at a tag or commit if you can.`] : []),
      ];
      return {
        repo: r, tag, asset: a.name, wasm: sha, ok: true, claims, cpu,
        rekor_index: packed.log_index?.toString() ?? (await rekorIndex(packed).catch(() => null)), rekor_tree_leaf: packed.leaf_index?.toString() ?? null,
        lockable, on_default_branch: onMain, warnings,
        note: onMain === false ? warnings[0] : tagOk ? `Built from release tag ${ref.slice(10)}: a lock with the default policy (refs/tags/v + a newer version) accepts this build as it is.`
          : `The attestation is real, but it was built from ${ref || 'an unknown ref'}, not a vX.Y.Z release tag: the default lock policy (refs/tags/v + a newer version) would refuse it. Release from a vX.Y.Z tag to use the lock.`,
      };
    },
    /** A genuine attestation, from another project's repository. */
    async attackForeign() {
      const f = data.foreign;
      return { kind: 'foreign', repo: f.repo, release: f.release, wasm: f.wasm_sha256, ...(await attempt(net, admin, st, f.wasm_sha256, packedFromJson(f.packed))) };
    },
    /** A genuine attestation of an older release of the right repository. */
    async attackDowngrade() {
      const cur = (await current()).split('.').map(Number);
      const older = (await releases(repo)).filter((r) => newer(r.v, cur) < 0);
      if (!older.length) return { kind: 'downgrade', skipped: true, message: 'The fleet is on its first release, so there is nothing older to roll back to yet. Install the next release, then try again.' };
      const pick = older[0];
      const { asset, packed } = await demoRelease(repo, pick.tag);
      await ensureWasm(net, admin, await asset.load());
      return { kind: 'downgrade', tag: pick.tag, wasm: asset.sha256, ...(await attempt(net, admin, st, asset.sha256, packed)) };
    },
    /** The admin key repoints the policy at the thief's repository; the guardian cancels it. */
    async attackPolicy() {
      const pending = await read(net, st.fleet, 'pending');
      if (pending) await submit(net, guardian, call(st.fleet, 'cancel_policy'));
      const thief = { ...st.policy, repoId: data.foreign.repo_id, workflowPrefix: '', rekorKey: Buffer.from(st.policy.rekorKey, 'hex'), ctLogKey: Buffer.from(st.policy.ctLogKey, 'hex'), fulcioKeyHash: Buffer.from(st.policy.fulcioKeyHash, 'hex') };
      const p = await submit(net, admin, call(st.fleet, 'propose_policy', policyScVal(thief)));
      const c = await submit(net, guardian, call(st.fleet, 'cancel_policy'));
      return { kind: 'policy', proposed: { tx: p.hash, explorer: p.explorer, ready_at: p.value?.ready_at }, cancelled: { tx: c.hash, explorer: c.explorer, ok: c.ok }, delay_ledgers: st.delay_ledgers };
    },
  };
}
