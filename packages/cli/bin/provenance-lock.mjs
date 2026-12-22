#!/usr/bin/env node
// @ts-check
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { network, Keypair, releaseAsset, bundleFor, ensureWasm, upgrade, simulate, call, policyScVal, hashScVal, bundleScVal, trustRoots, packedToJson, contractErrorCode, ERRORS, repoId, friendbot, useSaved } from '../src/index.mjs';
import * as L from '../src/lock.mjs';
import { planLock, describe, isDangerous } from '../src/plan.mjs';
import { practiceContract, PRACTICE } from '../src/practice.mjs';

const HELP = `provenance-lock: a contract accepts new code only if GitHub's proof shows your release built it.

Lock a contract you already run (testnet; on mainnet "lock" prints the plan and sends nothing)
  practice                               make two testnet keys and a contract to practise on
  lock --contract C... --repo OWNER/REPO --guardian G...
       [--artifact NAME] [--allow set_fee,pause] [--release TAG] [--owner G...]
       [--delay LEDGERS] [--rules-delay LEDGERS] [--runner github-hosted|self-hosted|any]
                                         create the Provenance Account; your contract is not touched yet
  handover                               make that account the contract's admin, then check it
  attack                                 try to install other code with your real key; must be refused
  status                                 who can replace the code now, the rules, what is staged

Ship a release
  stage [--release TAG]                  owner: put a release and its proof on-chain (default: the newest)
  approve | veto                         guardian: check the staged commit on GitHub, then sign
  upgrade                                owner: install it once it is approved and the wait is over

Everyday
  call --fn set_fee --args '{"fee":30}'  use an admin function on the allow-list
  allow --fns a,b                        propose a new allow-list (waits, needs the guardian)
  approve --rules | veto --rules | apply-rules
                                         to leave the lock: allow --fns set_admin, approve --rules --unlock

For a contract that checks the proof itself (one added line of code)
  upgrade --contract C... --repo OWNER/REPO --tag v1.2.0 [--asset vault.wasm]
  verify --verifier C... --repo OWNER/REPO --tag v1.2.0 [--asset vault.wasm]
  bundle --repo OWNER/REPO --sha256 HEX

Keys come from the environment, or from provenance-lock.env in this folder:
  STELLAR_SECRET   the contract's admin today; pays the fees
  OWNER_SECRET     owner of the Provenance Account, if it is another key
  GUARDIAN_SECRET  only for approve and veto; keep it with someone else
provenance-lock.json holds the addresses (no secrets). --file NAME uses another file.`;

const args = process.argv.slice(2);
const cmd = args[0];
const has = (/** @type {string} */ k) => args.includes(`--${k}`);
const maybe = (/** @type {string} */ k) => {
  const i = args.indexOf(`--${k}`);
  if (i < 0) return undefined;
  if (args[i + 1] === undefined || args[i + 1].startsWith('--')) throw new L.LockProblem(`--${k} needs a value`);
  return args[i + 1];
};
const opt = (/** @type {string} */ k, /** @type {string=} */ d) => {
  const v = maybe(k) ?? d;
  if (v === undefined) throw new L.LockProblem(`missing --${k}`);
  return v;
};
const list = (/** @type {string} */ k) => (maybe(k) ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const ledgers = (/** @type {string} */ k) => {
  const v = maybe(k);
  if (v === undefined) return undefined;
  if (!/^\d{1,7}$/.test(v)) throw new L.LockProblem(`--${k} is a number of ledgers (one is about 5 seconds)`);
  return Number(v);
};
const say = (/** @type {string} */ s = '') => console.log(s);

const ENV_FILE = 'provenance-lock.env';
if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
const key = (/** @type {string} */ name, /** @type {string=} */ fallback) => {
  const s = process.env[name] ?? (fallback ? process.env[fallback] : undefined);
  if (!s) throw new L.LockProblem(`set ${name}${fallback ? ` (or ${fallback})` : ''} to the secret key (S...)`);
  try { return Keypair.fromSecret(s); } catch { throw new L.LockProblem(`${name} is not a Stellar secret key`); }
};

// Practising must not depend on GitHub's hourly limit, which people behind one address share.
const saved = new URL('../../../fixtures/practice.json', import.meta.url);
if (existsSync(saved)) useSaved(JSON.parse(await readFile(saved, 'utf8')));

const lockFile = maybe('file') ?? 'provenance-lock.json';
async function lockHere() {
  if (!existsSync(lockFile)) throw new L.LockProblem(`no ${lockFile} here. Run "provenance-lock lock" first, or point to the file with --file.`);
  return /** @type {L.Lock} */ (JSON.parse(await readFile(lockFile, 'utf8')));
}

/** One line for "who can replace this code?". */
function answer(/** @type {any} */ who, /** @type {string=} */ account) {
  const a = who.path?.authorisers ?? [];
  if (!a.length) return who.reason ?? who.verdict;
  return a.map((/** @type {any} */ x) => (x.address === account ? `only the Provenance Account ${x.address}` : x.type === 'account' && x.needed === 1 && x.signers === 1 ? `one signer, ${x.address}` : x.type === 'account' ? `${x.needed} of the ${x.signers} signers of ${x.address}` : `the contract ${x.address}`)).join(' and ');
}

/** CPU instructions a simulated call would use. */
function cpuOf(/** @type {any} */ sim) {
  const data = sim.transactionData?.build();
  const res = typeof data?.resources === 'function' ? data.resources() : data?.resources;
  const n = typeof res?.instructions === 'function' ? res.instructions() : res?.instructions;
  return n === undefined ? undefined : Number(n);
}

/** On mainnet: the plan only, from the live contract, with nothing signed or sent. */
async function mainnetPlan(/** @type {any} */ net) {
  const plan = await planLock(net, opt('contract'), { handoverFn: maybe('handover-fn') });
  if (plan.contract !== opt('contract')) say(`This token's code is built into Stellar. Its admin contract is ${plan.contract}, so the plan is for that one.\n`);
  say(`Who can replace the code today: ${answer(plan.who)}`);
  if (!plan.possible) { say(`No plan: ${plan.reason}`); process.exitCode = 1; return; }
  say(`\nThe calls that would lock it (${plan.accept ? 'all but the last simulated on mainnet just now; the last needs the others first' : 'simulated on mainnet just now'}):`);
  describe(/** @type {any} */ (plan.steps)).forEach((s, i) => say(`  ${i + 1}. ${s.call}\n     signed by ${s.signedBy}`));
  say(`\nAfter that ${/** @type {any} */ (plan.upgrade).fn} runs only for a wasm with GitHub's proof, approved by the guardian.`);
  if (plan.unlisted?.length) say(`The account signs nothing else. If the admin needs one of these, allow it: ${plan.unlisted.join(', ')}`);
  if (maybe('repo')) {
    const test = network('testnet');
    const found = await L.findRelease(opt('repo'), maybe('release'), maybe('artifact'));
    const { policy, claims } = await L.learnPolicy(test, /** @type {string} */ (test.verifier), opt('repo'), found, opt('runner', 'github-hosted'));
    say(`\n${found.release} fits the lock (checked by our verifier on testnet): built from ${claims.git_ref} by ${policy.workflowPrefix} on a ${claims.runner} runner.`);
  }
  say('\nNothing was signed or sent. The contracts are not audited, so the hand-over itself works on testnet only.');
}

const commands = {
  async practice() {
    const net = network('testnet');
    if (existsSync(ENV_FILE)) throw new L.LockProblem(`${ENV_FILE} is already here. Delete it, and ${lockFile}, to start again.`);
    const p = await practiceContract(net);
    await writeFile(ENV_FILE, `# Testnet keys made by "provenance-lock practice". Worth nothing; do not reuse.\nSTELLAR_SECRET=${p.admin.secret()}\nGUARDIAN_SECRET=${p.guardian.secret()}\n`, { mode: 0o600 });
    say(`An ordinary upgradeable contract on testnet, with your new key as its only admin:\n  ${p.explorer}\nIt runs an older build from ${PRACTICE.repo}. The keys are in ${ENV_FILE}.\n\nLock it:\n  npx provenance-lock lock --contract ${p.contract} --repo ${PRACTICE.repo} --artifact ${PRACTICE.artifact} --guardian ${p.guardian.publicKey()} --delay 2`);
  },
  async lock() {
    const net = network(/** @type {any} */ (opt('network', 'testnet')));
    if (net.name === 'mainnet') return mainnetPlan(net);
    if (existsSync(lockFile)) throw new L.LockProblem(`${lockFile} is already here (a lock for another contract?). Use --file NAME.`);
    const admin = key('STELLAR_SECRET');
    const owner = maybe('owner') ?? (process.env.OWNER_SECRET ? key('OWNER_SECRET').publicKey() : admin.publicKey());
    const r = await L.createLock(net, admin, { contract: opt('contract'), repo: opt('repo'), guardian: opt('guardian'), owner, release: maybe('release'), artifact: maybe('artifact'), allow: list('allow'), runner: maybe('runner'), delay: ledgers('delay'), rulesDelay: ledgers('rules-delay'), handoverFn: maybe('handover-fn') });
    await writeFile(lockFile, JSON.stringify(r.lock, null, 1) + '\n');
    say(`Provenance Account ${r.lock.account}\n  ${net.explorer}/contract/${r.lock.account}`);
    say(`\nIt will sign ${r.lock.upgrade.fn} only for code that
  was built from ${r.lock.repo}, ${r.policy.refPrefix.startsWith('refs/tags/') ? 'a version tag newer than the last' : r.policy.refPrefix}
  by ${r.policy.workflowPrefix.replace('https://github.com/', '').replace(/@$/, '')}${r.policy.runnerEnv ? ` on a ${r.policy.runnerEnv} runner` : ''}
  as ${r.lock.artifact}*, waited ${r.delay} ledgers (${L.duration(r.delay)}) and was approved by ${r.lock.guardian}`);
    say(`These rules were read from your release ${r.lock.release}, whose proof passes them.`);
    say(`\nAdmin calls it signs with the owner's key alone: ${r.allowed.join(', ') || 'none'}`);
    if (r.refused.length) say(`It refuses every other one. If the admin needs any of these, delete ${lockFile} and run this again with --allow: ${r.refused.join(', ')}`);
    say(`\nYour contract is not changed yet. Saved to ${lockFile}. The hand-over will run:`);
    describe(r.lock.steps).forEach((s, i) => say(`  ${i + 1}. ${s.call}, signed by ${s.signedBy}`));
    say('\nNext:\n  npx provenance-lock handover');
  },
  async handover() {
    const lock = await lockHere(), net = network(/** @type {any} */ (lock.network));
    const r = await L.handover(net, lock, key('STELLAR_SECRET'), key('OWNER_SECRET', 'STELLAR_SECRET'), say);
    if (r.already) return say('Already locked: a simulated upgrade asks only for the Provenance Account.');
    say(`\nLocked. Who can replace this code now: ${answer(r.who, lock.account)}\n\nSee for yourself, with your own admin key:\n  npx provenance-lock attack`);
  },
  async attack() {
    const lock = await lockHere(), net = network(/** @type {any} */ (lock.network));
    const r = await L.attack(net, lock, key('STELLAR_SECRET'), key('OWNER_SECRET', 'STELLAR_SECRET'));
    say(`Refused on-chain. ${r.error}\n  ${r.explorer}\nThe contract still runs the same code.`);
  },
  async status() {
    const lock = await lockHere(), net = network(/** @type {any} */ (lock.network));
    const s = await L.status(net, lock);
    say(`contract          ${lock.contract}\nruns              wasm ${s.code.slice(0, 12)}…, ${!s.version ? 'the code it had before the lock' : /^v0\.2\d{7}\./.test(s.version) ? `built ${s.version.slice(3, 7)}-${s.version.slice(7, 9)}-${s.version.slice(9, 11)}` : s.version}\nwho can replace   ${answer(s.who, lock.account)}\nlocked            ${s.locked ? 'yes' : 'NO'}\nrepository        ${lock.repo}, ${lock.artifact}*\nguardian          ${lock.guardian}\nallowed calls     ${s.rules.allowed_fns.map(String).join(', ') || 'none'}`);
    const left = s.staged ? Number(s.staged.ready_at) - s.ledger : 0;
    say(`staged            ${s.staged ? `${L.buildText(s.staged.claims)}, ${s.staged.approved ? 'approved' : 'waiting for the guardian'}, ${left > 0 ? `ready in ${L.duration(left)}` : 'wait over'}` : 'nothing'}`);
    if (s.pending) say(`rules change      allow ${s.pending.rules.allowed_fns.map(String).join(', ') || 'nothing'}; ${s.pending.approved ? 'approved' : 'waiting for the guardian'}; from ledger ${s.pending.ready_at}`);
  },
  async stage() {
    const lock = await lockHere(), net = network(/** @type {any} */ (lock.network));
    const r = await L.stage(net, lock, key('STELLAR_SECRET'), key('OWNER_SECRET', 'STELLAR_SECRET'), maybe('release') ?? maybe('tag'));
    say(`Staged ${r.release}\nThe verifier accepted its proof on-chain: ${String(r.claims.git_ref).replace('refs/', '')}, commit ${String(r.claims.commit).slice(0, 12)}\n  ${r.explorer}\n\nNext, the guardian:\n  npx provenance-lock approve`);
  },
  async approve() { return guardian('approve'); },
  async veto() { return guardian('veto'); },
  async upgrade() {
    if (maybe('contract')) return upgradeWithProof();
    const lock = await lockHere(), net = network(/** @type {any} */ (lock.network));
    const r = await L.install(net, lock, key('STELLAR_SECRET'), key('OWNER_SECRET', 'STELLAR_SECRET'), say);
    say(`Installed ${r.build} (wasm ${r.wasm.slice(0, 12)}…)\n  ${r.explorer}`);
  },
  async call() {
    const lock = await lockHere(), net = network(/** @type {any} */ (lock.network));
    let a; try { a = JSON.parse(opt('args', '{}')); } catch { throw new L.LockProblem('--args must be JSON, for example \'{"fee":30}\''); }
    const r = await L.callAs(net, lock, key('STELLAR_SECRET'), key('OWNER_SECRET', 'STELLAR_SECRET'), opt('fn'), a);
    say(`${opt('fn')}: ${r.explorer}`);
  },
  async allow() {
    const lock = await lockHere(), net = network(/** @type {any} */ (lock.network));
    const r = await L.proposeAllowed(net, lock, key('STELLAR_SECRET'), key('OWNER_SECRET', 'STELLAR_SECRET'), list('fns'));
    if (list('fns').some(isDangerous)) say('Careful: once the guardian approves this and it is applied, the owner can take the lock off again. That is the way out if you want one.');
    say(`Proposed. It waits ${r.delay} ledgers (${L.duration(r.delay)}) and needs the guardian.\n  ${r.explorer}\n\nNext:\n  npx provenance-lock approve --rules\n  npx provenance-lock apply-rules`);
  },
  async 'apply-rules'() {
    const lock = await lockHere(), net = network(/** @type {any} */ (lock.network));
    const r = await L.rulesCall(net, lock, key('STELLAR_SECRET'), 'apply_rules');
    say(`Applied. Allowed calls: ${r.allowed.join(', ') || 'none'}\n  ${r.explorer}`);
  },
  async verify() {
    const net = network(/** @type {any} */ (opt('network', 'testnet')));
    const repo = opt('repo');
    const asset = await releaseAsset(repo, opt('tag'), opt('asset', 'vault.wasm'));
    const packed = await bundleFor(repo, asset.sha256);
    const policy = policyScVal({ repoId: opt('repo-id', await repoId(repo)), refPrefix: opt('ref-prefix', ''), workflowPrefix: opt('workflow-prefix', ''), ...(await trustRoots()) });
    const src = Keypair.random();
    await friendbot(net, src.publicKey());
    const sim = await simulate(net, src, call(opt('verifier'), 'verify', policy, hashScVal(asset.sha256), bundleScVal(packed)));
    const code = contractErrorCode(/** @type {any} */ (sim).error ?? '');
    const ok = !('error' in sim);
    console.log(JSON.stringify({ ok, error: code ? ERRORS[/** @type {keyof typeof ERRORS} */ (code)] : null, cpu_instructions: cpuOf(sim) }, null, 1));
    if (!ok) process.exitCode = 1;
  },
  async bundle() {
    console.log(JSON.stringify(packedToJson(await bundleFor(opt('repo'), opt('sha256'))), null, 1));
  },
};

/** approve and veto: the guardian sees the review before anything is signed. */
async function guardian(/** @type {'approve' | 'veto'} */ what) {
  const lock = await lockHere(), net = network(/** @type {any} */ (lock.network));
  const kp = key('GUARDIAN_SECRET');
  if (has('rules')) {
    const p = await L.pendingRules(net, lock);
    say(`Proposed allow-list: ${p.allowed.join(', ') || 'none'}`);
    if (what === 'approve' && p.allowed.some(isDangerous) && !has('unlock')) throw new L.LockProblem(`Not approved: with ${p.allowed.filter(isDangerous).join(', ')} allowed, the owner's key alone can take the lock off. If that is the plan, add --unlock.`);
    const r = await L.rulesCall(net, lock, kp, what === 'approve' ? 'approve_rules' : 'cancel_rules');
    return say(`${what === 'approve' ? 'Approved' : 'Cancelled'} on-chain\n  ${r.explorer}`);
  }
  const v = await L.reviewStaged(net, lock);
  say(`Staged: ${L.buildText(v.staged.claims)}\nReview: ${v.reason}`);
  if (what === 'approve' && !v.approve) throw new L.LockProblem('Not approved. Stop this release with: provenance-lock veto');
  const r = await L.decide(net, lock, kp, what);
  say(`${what === 'approve' ? 'Approved' : 'Vetoed'} on-chain\n  ${r.explorer}${what === 'approve' ? '\n\nNext, the owner:\n  npx provenance-lock upgrade' : ''}`);
}

/** For a contract that checks the proof itself: download, fetch the proof, upload, upgrade. */
async function upgradeWithProof() {
  const net = network(/** @type {any} */ (opt('network', 'testnet')));
  const admin = key('STELLAR_SECRET');
  const repo = opt('repo');
  const asset = await releaseAsset(repo, opt('tag'), opt('asset', 'vault.wasm'));
  const packed = await bundleFor(repo, asset.sha256);
  console.error(`attestation: Rekor entry ${packed.leaf_index} (tree ${packed.tree_size})`);
  const up = await ensureWasm(net, admin, asset.bytes);
  const r = await upgrade(net, admin, opt('contract'), up.wasmHash, packed);
  console.log(JSON.stringify({ ok: r.ok, tx: r.hash, explorer: r.explorer, wasm: up.wasmHash, claims: r.value }, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 1));
  if (!r.ok) process.exitCode = 1;
}

if (!cmd || !Object.hasOwn(commands, cmd)) {
  console.error(HELP);
  process.exit(cmd && cmd !== 'help' && cmd !== '--help' && cmd !== '-h' ? 2 : 0);
}
/** @type {any} */ (commands)[cmd]().catch((/** @type {any} */ e) => {
  console.error(e instanceof L.LockProblem ? e.message : String(e?.message ?? e));
  process.exitCode = 1;
});
