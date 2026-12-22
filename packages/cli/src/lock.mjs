// @ts-check
/**
 * Lock a contract that is already deployed: the steps behind `provenance-lock lock`, `handover`,
 * `stage`, `approve`, `veto`, `upgrade`, `call`, `allow` and `attack`.
 *
 * A Provenance Account becomes the contract's admin. It signs an upgrade only to a wasm with
 * GitHub's build proof from the pinned repository, after a waiting time and the guardian's approval.
 * What a team needs to repeat the steps is public and lives in one file, provenance-lock.json
 * (`Lock` below); the keys never do.
 */
import { xdr, Address, StrKey, Keypair, contract as contractNs } from '@stellar/stellar-sdk';
import { gh, attestations, repoId } from './github.mjs';
import { pack, subjects } from './pack.mjs';
import { releaseAsset, bundleFor, ensureWasm } from './index.mjs';
import { read, submit, call, deploy, simulate, policyScVal, hashScVal, bundleScVal, contractErrorCode, ERRORS, scValToNative } from './soroban.mjs';
import { trustRoots } from './trust.mjs';
import { review } from './guardian.mjs';
import { ACCOUNT_ERRORS, ACCOUNT_WHY, callAsAccount, currentCode, rulesScVal, stageOnAccount } from './account.mjs';
import { planLock, stepArgs, isDangerous } from './plan.mjs';
import { whoCanReplace } from './who.mjs';

/** @typedef {import('./soroban.mjs').Net} Net */
/**
 * @typedef {{ network: string, contract: string, account: string, repo: string, artifact: string, upgrade: { fn: string, args: string[] },
 *   steps: import('./plan.mjs').Step[], guardian: string, owner: string, verifier: string, release: string, created: string, txs: Record<string, string> }} Lock
 */

/** An error whose message is written for the person at the command line. */
export class LockProblem extends Error {}
const fail = (/** @type {string} */ m) => { throw new LockProblem(m); };

const LEDGER_SECONDS = 5;
/** "about 17 hours" for a number of ledgers. */
export function duration(/** @type {number} */ ledgers) {
  const s = ledgers * LEDGER_SECONDS;
  if (s < 90) return `about ${s} seconds`;
  if (s < 5400) return `about ${Math.round(s / 60)} minutes`;
  return `about ${Math.round(s / 3600)} hours`;
}

/* ---------- the release and its proof ---------- */

/**
 * The start of an artifact's file name that identifies the contract: pool_v1.2.0.wasm -> pool_v.
 * The separator stays, so "market_v" does not also match market_manager_v1.2.0.wasm.
 */
export function artifactPrefix(/** @type {string} */ name) {
  const m = /^(.+?[_-]v?)\d+(\.\d+)*[^/]*\.wasm$/.exec(name);
  return m ? m[1] : name;
}

const wasmAssets = (/** @type {any} */ rel) => (rel?.assets ?? []).map((/** @type {any} */ a) => String(a.name)).filter((/** @type {string} */ n) => n.endsWith('.wasm'));

/** The release to install or learn from, and the one wasm in it that belongs to this contract. */
export async function findRelease(/** @type {string} */ repo, /** @type {string | undefined} */ release, /** @type {string | undefined} */ artifact) {
  const rels = release ? [await gh(`/repos/${repo}/releases/tags/${encodeURIComponent(release)}`)] : await gh(`/repos/${repo}/releases?per_page=50`);
  if (!rels) fail(`GitHub shows no public repository ${repo}.`);
  if (release && !rels[0]) fail(`${repo} has no release ${release}.`);
  const all = rels.flatMap((/** @type {any} */ r) => wasmAssets(r).map((/** @type {string} */ name) => ({ release: String(r.tag_name), name })));
  if (!all.length) fail(`${release ?? 'No release'} of ${repo}${release ? ' has no' : ' has a'} .wasm file. Publish the wasm with GitHub's build proof first (examples/release.yml).`);
  const mine = artifact ? all.filter((/** @type {any} */ a) => a.name.startsWith(artifact)) : all;
  const kinds = [...new Set(mine.map((/** @type {any} */ a) => artifactPrefix(a.name)))];
  if (!mine.length) fail(`No file starting with "${artifact}" in ${release ?? 'the releases'} of ${repo}. There: ${[...new Set(all.map((/** @type {any} */ a) => a.name))].slice(0, 12).join(', ')}.`);
  if (kinds.length > 1) fail(`${repo} releases several contracts. Name this one with --artifact: ${kinds.join(', ')}`);
  return { release: mine[0].release, name: mine[0].name, artifact: artifact ?? kinds[0] };
}

/** Asks the on-chain verifier about a proof, by simulation. Returns what the proof says, or why it was refused. */
async function askVerifier(/** @type {Net} */ net, /** @type {string} */ verifier, /** @type {any} */ policy, /** @type {string} */ sha256, /** @type {any} */ packed) {
  try {
    return { ok: true, claims: await read(net, verifier, 'verify', [policyScVal(policy), hashScVal(sha256), bundleScVal(packed)]) };
  } catch (e) {
    const code = contractErrorCode(e);
    return { ok: false, error: code ? /** @type {any} */ (ERRORS)[code] ?? `#${code}` : String(/** @type {any} */ (e)?.message ?? e).slice(0, 200) };
  }
}

/**
 * The rules a repository's own release already fits: read from one real release, not typed in.
 * The verifier contract says what the proof contains, so the lock pins exactly what will be checked later.
 */
export async function learnPolicy(/** @type {Net} */ net, /** @type {string} */ verifier, /** @type {string} */ repo, /** @type {{ release: string, name: string, artifact: string }} */ found, /** @type {string} */ runner) {
  const asset = await releaseAsset(repo, found.release, found.name);
  const packed = await bundleFor(repo, asset.sha256).catch(() => fail(`${found.name} in ${found.release} has no GitHub build proof. Add actions/attest-build-provenance to the release workflow (examples/release.yml).`));
  const trust = await trustRoots();
  const base = { repoId: await repoId(repo), refPrefix: '', subjectName: found.artifact, rekorKey: trust.rekorKey, ctLogKey: trust.ctLogKey, fulcioKeyHash: trust.fulcioKeyHash };
  const seen = await askVerifier(net, verifier, base, asset.sha256, packed);
  if (!seen.ok) fail(`The verifier refuses the proof of ${found.release}: ${seen.error}.`);
  const c = seen.claims;
  const ref = String(c.git_ref);
  const zero = !c.version.major && !c.version.minor && !c.version.patch;
  if (zero) fail(`${found.release} was built from ${ref}. The lock orders releases by version, so it needs tags like v1.2.3 (or builds from one branch).`);
  if (runner !== 'any' && String(c.runner) !== runner) fail(`${found.release} was built on a ${c.runner} runner. Whoever controls that machine could get a proof for any code. Release from GitHub's own runners, or accept it with --runner ${c.runner}.`);
  const policy = { ...base, refPrefix: ref.startsWith('refs/tags/') ? 'refs/tags/v' : ref, workflowPrefix: String(c.workflow).replace(/@.*$/, '@'), runnerEnv: runner === 'any' ? '' : runner };
  const again = await askVerifier(net, verifier, policy, asset.sha256, packed);
  if (!again.ok) fail(`${found.release} does not fit its own rules: ${again.error}.`);
  return { policy, claims: c, sha256: asset.sha256 };
}

/* ---------- lock: create the account ---------- */

/**
 * Creates the Provenance Account. The contract itself is not touched yet.
 * @param {Net} net @param {any} payer pays the fees
 * @param {{ contract: string, repo: string, guardian: string, owner: string, release?: string, artifact?: string, allow?: string[], runner?: string, delay?: number, rulesDelay?: number, handoverFn?: string }} o
 */
export async function createLock(net, payer, o) {
  if (!net.verifier) fail('Locking is on testnet only: the contracts are not audited. On mainnet this command prints the plan.');
  if (!StrKey.isValidEd25519PublicKey(o.owner)) fail('--owner must be an account key (G...).');
  if (!StrKey.isValidEd25519PublicKey(o.guardian) && !StrKey.isValidContract(o.guardian)) fail('--guardian must be an account or contract address (G... or C...).');
  if (o.guardian === o.owner) fail('The guardian must be a different key from the owner. Otherwise one stolen key is enough again.');
  // A guardian that does not exist can never approve, and then nothing could ever be upgraded.
  if (o.guardian.startsWith('G')) await net.server.getAccount(o.guardian).catch(() => fail(`The guardian ${o.guardian} does not exist on ${net.name}. Fund it first: only it can approve upgrades.`));
  const plan = await planLock(net, o.contract, { handoverFn: o.handoverFn });
  if (!plan.possible) fail(/** @type {string} */ (plan.reason));
  for (const f of o.allow ?? []) if (isDangerous(f)) fail(`${f} cannot be on the allow-list: with it, the owner's key alone could take the lock off.`);
  const found = await findRelease(o.repo, o.release, o.artifact);
  const learned = await learnPolicy(net, net.verifier, o.repo, found, o.runner ?? 'github-hosted');
  const delay = o.delay ?? 720, rulesDelay = o.rulesDelay ?? 17280;
  const upgrade = /** @type {{ fn: string, args: string[] }} */ (plan.upgrade);
  const allowed = [...(o.allow ?? []), ...(plan.accept ? [plan.accept] : [])];
  const account = await deploy(net, payer, /** @type {string} */ (net.accountWasm), [
    xdr.ScVal.scvBytes(StrKey.decodeEd25519PublicKey(o.owner)), new Address(o.guardian).toScVal(), new Address(net.verifier).toScVal(), rulesScVal(learned.policy, [upgrade.fn], allowed, delay, rulesDelay),
  ]);
  /** @type {Lock} */
  const lock = {
    network: net.name, contract: plan.contract, account: account.contractId, repo: o.repo, artifact: found.artifact, upgrade, steps: /** @type {any} */ (plan.steps),
    guardian: o.guardian, owner: o.owner, verifier: net.verifier, release: found.release, created: new Date().toISOString(), txs: { account: account.hash },
  };
  return { lock, plan, policy: learned.policy, claims: learned.claims, delay, rulesDelay, allowed, refused: (plan.unlisted ?? []).filter((f) => !allowed.includes(f)) };
}

/* ---------- handover: make the account the admin ---------- */

/** What account.mjs calls the pair it works on. */
const pair = (/** @type {Net} */ net, /** @type {Lock} */ lock) => ({ legacy: { contract: lock.contract, account: lock.account }, wasm: { account: net.accountWasm } });
const refusal = (/** @type {any} */ r) => { if (r.code === 30) return "NotAllowed (#30): this call is not on the account's allow-list. The owner can propose it with: provenance-lock allow --fns ..."; const n = /** @type {any} */ (ACCOUNT_ERRORS)[r.code]; return n ? `${n} (#${r.code}): ${/** @type {any} */ (ACCOUNT_WHY)[n] ?? ''}` : /Crypto|InvalidAction/.test(String(r.simError)) ? 'the signature is not the owner key of this account' : String(r.simError ?? r.status); };

/** True when the simulated upgrade asks for the Provenance Account and nobody else. */
export async function isLocked(/** @type {Net} */ net, /** @type {Lock} */ lock) {
  const who = await whoCanReplace(net, lock.contract);
  const a = who.path?.authorisers ?? [];
  return { who, locked: who.verdict === 'replaceable' && a.length === 1 && a[0].address === lock.account };
}

/** Would this account accept the release it was created from? Runs the real check on-chain, by simulation. */
export async function rehearse(/** @type {Net} */ net, /** @type {Lock} */ lock) {
  const found = await findRelease(lock.repo, lock.release, lock.artifact);
  const asset = await releaseAsset(lock.repo, found.release, found.name);
  const packed = await bundleFor(lock.repo, asset.sha256);
  await read(net, lock.account, 'stage_upgrade', [new Address(lock.contract).toScVal(), hashScVal(asset.sha256), bundleScVal(packed)])
    .catch((e) => fail(`The account would refuse ${found.release}, so handing the contract over now could freeze it: ${/** @type {any} */ (ERRORS)[contractErrorCode(e) ?? 0] ?? String(e).slice(0, 200)}.`));
  return found.release;
}

/**
 * Runs the plan's calls: the current admin's, then the account's own acceptance. Stops at the first
 * one that fails; until the last call the old admin can still take the offer back.
 * @param {Net} net @param {Lock} lock @param {any} adminKp @param {any} ownerKp @param {(line: string) => void} say
 */
export async function handover(net, lock, adminKp, ownerKp, say) {
  if ((await isLocked(net, lock)).locked) return { already: true };
  if (Buffer.from(await read(net, lock.account, 'owner')).toString('hex') !== Buffer.from(ownerKp.rawPublicKey()).toString('hex')) fail('This key is not the owner of the Provenance Account. Set OWNER_SECRET to the owner key: after the hand-over only it can start an upgrade.');
  const release = await rehearse(net, lock);
  say(`rehearsal: the account would accept ${release} from ${lock.repo}`);
  // Plan again with the real address: the contract may have changed since the account was made.
  const plan = await planLock(net, lock.contract, { to: lock.account, handoverFn: lock.steps.filter((s) => s.by === 'admin').at(-1)?.fn });
  if (!plan.possible) fail(/** @type {string} */ (plan.reason));
  const txs = [];
  for (const s of /** @type {import('./plan.mjs').Step[]} */ (plan.steps)) {
    if (s.by === 'admin' && s.signer !== adminKp.publicKey()) fail(`${s.fn} must be signed by the contract's admin ${s.signer}. STELLAR_SECRET holds ${adminKp.publicKey()}.`);
    const args = stepArgs(s, lock.account, (await net.server.getLatestLedger()).sequence);
    const r = s.by === 'admin' ? await submit(net, adminKp, call(lock.contract, s.fn, ...args)).then((x) => ({ ok: x.ok, tx: x.hash, explorer: x.explorer, status: x.status })) : await callAsAccount(net, adminKp, ownerKp, pair(net, lock), s.fn, args, { land: false });
    if (!r.ok) fail(`${s.fn} failed: ${refusal(r)}. The hand-over is not complete; run it again.`);
    say(`${s.fn}: ${r.explorer}`);
    txs.push({ fn: s.fn, tx: r.tx });
  }
  const after = await isLocked(net, lock);
  if (!after.locked) fail('The calls went through, but a simulated upgrade still does not ask only for the Provenance Account. Check the contract before relying on the lock.');
  return { already: false, txs, who: after.who };
}

/* ---------- releases: stage, approve, veto, upgrade ---------- */

const targetVal = (/** @type {Lock} */ lock) => new Address(lock.contract).toScVal();
export const staged = (/** @type {Net} */ net, /** @type {Lock} */ lock) => read(net, lock.account, 'staged', [targetVal(lock)]);
const versionOf = (/** @type {Net} */ net, /** @type {Lock} */ lock) => read(net, lock.account, 'version_of', [targetVal(lock)]);
export const versionText = (/** @type {any} */ v) => (v ? `v${v.major}.${v.minor}.${v.patch}` : null);
/** "v1.2.0", or for a build of a branch the commit it came from. */
export const buildText = (/** @type {any} */ claims) => (String(claims.git_ref).startsWith('refs/tags/') ? String(claims.git_ref).slice(10) : `commit ${String(claims.commit).slice(0, 12)} of ${String(claims.git_ref).replace('refs/heads/', '')}`);

/** The owner puts a release and its proof on the account. The verifier checks the proof in the same transaction. */
export async function stage(/** @type {Net} */ net, /** @type {Lock} */ lock, /** @type {any} */ payer, /** @type {any} */ ownerKp, /** @type {string | undefined} */ release) {
  const found = await findRelease(lock.repo, release, lock.artifact);
  const asset = await releaseAsset(lock.repo, found.release, found.name);
  if ((await currentCode(net, lock.contract)) === asset.sha256) fail(`The contract already runs ${found.release}.`);
  const packed = await bundleFor(lock.repo, asset.sha256);
  await ensureWasm(net, payer, asset.bytes);
  const r = await stageOnAccount(net, payer, ownerKp, pair(net, lock), asset.sha256, packed);
  if (!r.ok) fail(`Refused: ${r.code === 10 ? `${found.release} is not newer than what is installed (Downgrade)` : r.code ? /** @type {any} */ (ERRORS)[r.code] ?? `#${r.code}` : r.error ?? 'the transaction failed'}.`);
  return { release: found.release, wasm: asset.sha256, tx: r.tx, explorer: r.explorer, readyAt: Number(r.value.ready_at), claims: r.value.claims };
}

/** What the guardian should know before it signs: is the staged commit merged, and newer than what runs? */
export async function reviewStaged(/** @type {Net} */ net, /** @type {Lock} */ lock) {
  const s = await staged(net, lock);
  if (!s) fail('Nothing is staged for this contract.');
  const v = await versionOf(net, lock);
  // Builds of a branch carry their build time as version, which the account already orders on-chain; only tags can be compared on GitHub.
  const installed = v && String(s.claims.git_ref).startsWith('refs/tags/') ? versionText(v) ?? undefined : undefined;
  return { staged: s, ...(await review(lock.repo, String(s.claims.commit), null, { installed, label: `commit ${String(s.claims.commit).slice(0, 12)}` })) };
}

/** The guardian's two answers. */
export async function decide(/** @type {Net} */ net, /** @type {Lock} */ lock, /** @type {any} */ guardianKp, /** @type {'approve' | 'veto'} */ answer) {
  if (guardianKp.publicKey() !== lock.guardian) fail(`GUARDIAN_SECRET is ${guardianKp.publicKey()}, but this account's guardian is ${lock.guardian}.`);
  const r = await submit(net, guardianKp, call(lock.account, answer, targetVal(lock)));
  if (!r.ok) fail(`${answer} failed: ${r.explorer}`);
  return { tx: r.hash, explorer: r.explorer };
}

const upgradeArgs = (/** @type {Lock} */ lock, /** @type {string} */ wasm) => lock.upgrade.args.map((t) => (t === 'BytesN' ? hashScVal(wasm) : new Address(lock.account).toScVal()));

/** Installs the staged release. Says what is missing instead of sending a call that would be refused. */
export async function install(/** @type {Net} */ net, /** @type {Lock} */ lock, /** @type {any} */ payer, /** @type {any} */ ownerKp, /** @type {(line: string) => void} */ say) {
  const s = await staged(net, lock);
  if (!s) fail('Nothing is staged. Run: provenance-lock stage --release TAG');
  if (!s.approved) fail(`${buildText(s.claims)} is staged but the guardian has not approved it. Run: provenance-lock approve`);
  const wasm = Buffer.from(s.wasm_hash).toString('hex');
  const left = Number(s.ready_at) - (await net.server.getLatestLedger()).sequence;
  if (left > 60) fail(`${buildText(s.claims)} is approved. Its waiting time ends in ${duration(left)} (ledger ${s.ready_at}).`);
  if (left > 0) say(`waiting ${left} more ledger${left === 1 ? '' : 's'}`);
  for (let i = 0; i < 300 && (await net.server.getLatestLedger()).sequence < Number(s.ready_at); i++) await new Promise((r) => setTimeout(r, 1500));
  const r = await callAsAccount(net, payer, ownerKp, pair(net, lock), lock.upgrade.fn, upgradeArgs(lock, wasm), { land: false });
  if (!r.ok) fail(`Refused: ${refusal(r)}`);
  if ((await currentCode(net, lock.contract)) !== wasm) fail(`The call went through (${r.explorer}) but the contract does not run the new code.`);
  return { tx: r.tx, explorer: r.explorer, wasm, build: buildText(s.claims) };
}

/** Signs an upgrade to code nobody staged, with the real owner key, and puts the refusal on-chain. */
export async function attack(/** @type {Net} */ net, /** @type {Lock} */ lock, /** @type {any} */ payer, /** @type {any} */ ownerKp) {
  // The account's own code: on the network already, and certainly not a release of this contract.
  const before = await currentCode(net, lock.contract);
  const r = await callAsAccount(net, payer, ownerKp, pair(net, lock), lock.upgrade.fn, upgradeArgs(lock, /** @type {string} */ (net.accountWasm)));
  if (r.ok || (await currentCode(net, lock.contract)) !== before) fail(`NOT LOCKED: the upgrade was accepted (${r.explorer}).`);
  return { tx: r.tx, explorer: r.explorer, error: refusal(r) };
}

/* ---------- everyday calls and the account's own rules ---------- */

/** Calls one of the contract's functions as the account, for example set_fee. Only allow-listed ones pass. */
export async function callAs(/** @type {Net} */ net, /** @type {Lock} */ lock, /** @type {any} */ payer, /** @type {any} */ ownerKp, /** @type {string} */ fn, /** @type {Record<string, any>} */ args) {
  if (!(await isLocked(net, lock)).locked) fail('The contract is not locked yet, so there is nothing to call through. Run: provenance-lock handover');
  const spec = contractNs.Spec.fromWasm(await net.server.getContractWasmByContractId(lock.contract));
  if (!spec.funcs().some((f) => String(f.name) === fn)) fail(`The contract has no function ${fn}.`);
  const r = await callAsAccount(net, payer, ownerKp, pair(net, lock), fn, spec.funcArgsToScVals(fn, args), { land: false });
  if (!r.ok) fail(`Refused: ${refusal(r)}`);
  return { tx: r.tx, explorer: r.explorer };
}

/** Proposes a new allow-list. It waits the long delay and needs the guardian, like everything that weakens the lock. */
export async function proposeAllowed(/** @type {Net} */ net, /** @type {Lock} */ lock, /** @type {any} */ payer, /** @type {any} */ ownerKp, /** @type {string[]} */ fns) {
  const now = await read(net, lock.account, 'rules');
  const p = now.policy;
  const text = (/** @type {any} */ b) => Buffer.from(b).toString();
  const policy = { issuer: text(p.issuer), repoId: text(p.repo_id), refPrefix: text(p.ref_prefix), workflowPrefix: text(p.workflow_prefix), runnerEnv: text(p.runner_env), subjectName: text(p.subject_name), rekorKey: Buffer.from(p.rekor_key), ctLogKey: Buffer.from(p.ct_log_key), fulcioKeyHash: Buffer.from(p.fulcio_key_hash) };
  const rules = rulesScVal(policy, now.upgrade_fns.map(String), fns, Number(now.delay), Number(now.rules_delay));
  const r = await callAsAccount(net, payer, ownerKp, { legacy: { contract: lock.account, account: lock.account }, wasm: pair(net, lock).wasm }, 'propose_rules', [rules], { land: false });
  if (!r.ok) fail(`Refused: ${refusal(r)}`);
  return { tx: r.tx, explorer: r.explorer, delay: Number(now.rules_delay) };
}

/** The allow-list that waits for the guardian. */
export async function pendingRules(/** @type {Net} */ net, /** @type {Lock} */ lock) {
  const p = await read(net, lock.account, 'pending_rules');
  if (!p) fail('No change of the rules is waiting.');
  return { allowed: /** @type {string[]} */ (p.rules.allowed_fns.map(String)), readyAt: Number(p.ready_at) };
}

/** approve_rules and cancel_rules are the guardian's; apply_rules is anyone's once the wait is over. */
export async function rulesCall(/** @type {Net} */ net, /** @type {Lock} */ lock, /** @type {any} */ signer, /** @type {'approve_rules' | 'cancel_rules' | 'apply_rules'} */ fn) {
  const p = await read(net, lock.account, 'pending_rules');
  if (!p) fail('No change of the rules is waiting.');
  if (fn === 'apply_rules') {
    const left = Number(p.ready_at) - (await net.server.getLatestLedger()).sequence;
    if (!p.approved) fail('The guardian has not approved the new rules. Run: provenance-lock approve --rules');
    if (left > 0) fail(`The new rules can be applied in ${duration(left)} (ledger ${p.ready_at}).`);
  } else if (signer.publicKey() !== lock.guardian) fail(`GUARDIAN_SECRET is ${signer.publicKey()}, but this account's guardian is ${lock.guardian}.`);
  const r = await submit(net, signer, call(lock.account, fn));
  if (!r.ok) fail(`${fn} failed: ${r.explorer}`);
  return { tx: r.hash, explorer: r.explorer, allowed: p.rules.allowed_fns.map(String) };
}

/** Everything a person needs to see: who can change the code, the rules, what is staged. */
export async function status(/** @type {Net} */ net, /** @type {Lock} */ lock) {
  const [l, s, v, rules, pending, code, now] = await Promise.all([isLocked(net, lock), staged(net, lock), versionOf(net, lock), read(net, lock.account, 'rules'), read(net, lock.account, 'pending_rules'), currentCode(net, lock.contract), net.server.getLatestLedger()]);
  return { ...l, staged: s, version: versionText(v), rules, pending, code, ledger: now.sequence };
}
