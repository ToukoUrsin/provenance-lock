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
    bundleScVal(await bundleFor(st.demo_repo, st.wasm['v1.0.0'])), u32ScVal(st.delay_ledgers),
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
export async function releases(/** @type {string} */ repo) {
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
  SubjectMismatch: 'No GitHub Actions attestation names this wasm. It was not built by the release workflow.',
  WrongRepo: 'The attestation is genuine, but the build ran in another repository.',
  NotFromFulcio: 'The certificate copies GitHub\'s fields, but Sigstore\'s Certificate Transparency log never saw Fulcio issue it.',
  Downgrade: 'The attestation is genuine, but it is for an older release than the one installed.',
  WrongWorkflow: 'The build ran another workflow than the one the policy pins.',
  WrongRef: 'The build was not made from a release tag.',
  NotATag: 'The build was not made from a release tag.',
};

/**
 * The admin calls upgrade(wasm, bundle). Simulated first (to read the refusal), then submitted
 * with the admin's source-account authorization and fixed resources, so it lands as a failed tx.
 */
async function attempt(/** @type {any} */ net, /** @type {any} */ admin, /** @type {any} */ st, /** @type {string} */ wasmHex, /** @type {any} */ packed) {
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
  const current = async () => versionOf(await read(net, st.fleet, 'version'));
  return {
    current,
    async installNext() {
      const cur = (await current()).split('.').map(Number);
      const next = (await releases(repo)).find((r) => newer(r.v, cur) > 0);
      if (!next) return { done: true, message: `All releases up to v${cur.join('.')} are installed.` };
      const asset = await releaseAsset(repo, next.tag);
      const packed = await bundleFor(repo, asset.sha256);
      await ensureWasm(net, admin, asset.bytes);
      const r = await submit(net, admin, upgradeOp(st.fleet, asset.sha256, packed));
      return { ok: r.ok, tx: r.hash, explorer: r.explorer, tag: next.tag, wasm: asset.sha256, rekor_index: packed.log_index?.toString() ?? null, claims: r.value };
    },
    /** The admin key installs a laptop build, with the real attestation of the installed release. */
    async attackBackdoor() {
      const cur = await current();
      const asset = await releaseAsset(repo, `v${cur}`);
      const packed = await bundleFor(repo, asset.sha256);
      return { kind: 'backdoor', wasm: st.wasm.backdoor, ...(await attempt(net, admin, st, st.wasm.backdoor, packed)) };
    },
    /** A look-alike certificate with the thief's own key and every GitHub field copied. */
    async attackForge() {
      const cur = await current();
      const asset = await releaseAsset(repo, `v${cur}`);
      const genuine = await bundleFor(repo, asset.sha256);
      return { kind: 'forge', wasm: st.wasm.backdoor, ...(await attempt(net, admin, st, st.wasm.backdoor, forgeBundle(genuine, st.wasm.backdoor))) };
    },
    /** Dry run of the on-chain verifier on any public GitHub release (no transaction, no fee). */
    async verifyRelease(/** @type {string} */ r, /** @type {string} */ tag, /** @type {string=} */ assetName) {
      if (!/^[\w.-]+\/[\w.-]+$/.test(r)) throw Object.assign(new Error('Repository must look like owner/name.'), { status: 400 });
      const rel = await gh(`/repos/${r}/releases/tags/${encodeURIComponent(tag)}`);
      if (!rel) throw Object.assign(new Error(`No release ${tag} in ${r}.`), { status: 404 });
      const a = rel.assets.find((/** @type {any} */ x) => (assetName ? x.name === assetName : x.name.endsWith('.wasm')));
      if (!a) throw Object.assign(new Error('That release has no .wasm asset.'), { status: 404 });
      const sha = (a.digest ?? '').replace(/^sha256:/, '');
      if (!sha) throw Object.assign(new Error('GitHub reports no digest for that asset.'), { status: 404 });
      let packed;
      try {
        packed = await bundleFor(r, sha);
      } catch {
        return { repo: r, tag, asset: a.name, wasm: sha, ok: false, error: 'NoAttestation', why: 'GitHub holds no build attestation for this file.' };
      }
      const policy = { ...st.policy, repoId: await repoId(r), refPrefix: '', workflowPrefix: '', rekorKey: Buffer.from(st.policy.rekorKey, 'hex'), ctLogKey: Buffer.from(st.policy.ctLogKey, 'hex'), fulcioKeyHash: Buffer.from(st.policy.fulcioKeyHash, 'hex') };
      const sim = /** @type {any} */ (await simulate(net, admin, call(st.verifier, 'verify', policyScVal(policy), hashScVal(sha), bundleScVal(packed))));
      const code = contractErrorCode(sim.error ?? '');
      const name = code ? ERRORS[/** @type {keyof typeof ERRORS} */ (code)] : null;
      if ('error' in sim) return { repo: r, tag, asset: a.name, wasm: sha, ok: false, error: name ?? 'Error', why: name ? WHY[/** @type {keyof typeof WHY} */ (name)] ?? name : String(sim.error).slice(0, 160) };
      const { scValToNative } = await import('@stellar/stellar-sdk');
      return { repo: r, tag, asset: a.name, wasm: sha, ok: true, claims: scValToNative(sim.result.retval), cpu: Number(sim.cost?.cpuInsns ?? 0), rekor_index: packed.log_index?.toString() ?? null };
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
      if (!older.length) return { kind: 'downgrade', skipped: true, message: 'No older release than the installed one yet.' };
      const pick = older[0];
      const asset = await releaseAsset(repo, pick.tag);
      const packed = await bundleFor(repo, asset.sha256);
      await ensureWasm(net, admin, asset.bytes);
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
