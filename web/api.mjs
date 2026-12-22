// @ts-check
/**
 * The demo API: reads the testnet fleet and runs the demo's real transactions. It holds the
 * fleet's testnet admin and guardian keys (that is the point of the demo: the key alone is not
 * enough). Loaded by server.mjs after it starts listening.
 */
import { readFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { xdr, Address, StrKey } from '@stellar/stellar-sdk';
import { network, Keypair, read, ledgerEntriesRaw, instanceExecutable } from '../packages/cli/src/index.mjs';
import { demo, releases, versionOf, redeployFleet, demoRelease, demoSnapshot, knownReleases } from '../packages/cli/src/demo.mjs';
import { review } from '../packages/cli/src/guardian.mjs';
import { legacyDemo, deployAccount } from '../packages/cli/src/account.mjs';
import { friendbot } from '../packages/cli/src/soroban.mjs';
import { whoCanReplace } from '../packages/cli/src/who.mjs';
import { planLock, describe, lockCommand } from '../packages/cli/src/plan.mjs';

const ROOT = new URL('../', import.meta.url);
let st = JSON.parse(await readFile(new URL(process.env.DEPLOY_FILE ?? 'deploy/testnet.json', ROOT), 'utf8'));
const numbers = existsSync(new URL('numbers.json', ROOT).pathname) ? JSON.parse(await readFile(new URL('numbers.json', ROOT), 'utf8')) : {};
/** Mainnet code we have locked a copy of (scripts/lock-live-code.mjs). */
const tried = JSON.parse(await readFile(new URL('deploy/live-code.json', ROOT), 'utf8'));
const net = network('testnet');
const mainnet = network('mainnet');

// Public attestations we know (fixtures/): wasm sha256 -> where GitHub Actions built it.
// Loaded after the server starts listening, so a cold start serves the page at once.
const index = new Map();
/** @type {any} */
let foreign = null;
async function loadIndex() {
  for (const n of (await readdir(new URL('fixtures/bundles/', ROOT))).sort()) {
    const j = JSON.parse(await readFile(new URL(`fixtures/bundles/${n}`, ROOT), 'utf8'));
    if (!index.has(j.wasm_sha256)) index.set(j.wasm_sha256, { repo: j.repo, release: j.release, asset: j.asset });
    if (!foreign && j.repo === 'reflector-network/reflector-contract') foreign = j;
  }
  for (const r of demoSnapshot?.releases ?? []) if (!index.has(r.sha256)) index.set(r.sha256, { repo: demoSnapshot.repo, release: r.tag, asset: r.asset });
  live = makeLive();
}

const keys = { admin: process.env.ADMIN_SECRET, guardian: process.env.GUARDIAN_SECRET };
const makeLive = () => (keys.admin && keys.guardian ? demo(net, Keypair.fromSecret(/** @type {string} */ (keys.admin)), Keypair.fromSecret(/** @type {string} */ (keys.guardian)), st, { foreign, onStep: (/** @type {string} */ text) => { step = text; } }) : null);
/** What the running action is doing right now, for /api/progress. */
let step = '';
/** @type {any} */
let live = null;
let resetting = false;

/** When every release is installed, deploy a fresh fleet on v1.0.0 so the next visitor can ship again. */
function resetWhenDone() {
  if (resetting || !keys.admin) return;
  resetting = true;
  serial(async () => {
    st = await redeployFleet(net, Keypair.fromSecret(/** @type {string} */ (keys.admin)), st);
    live = makeLive();
    stateCache.at = 0;
    console.log('fresh fleet', st.fleet);
  })
    .catch((e) => console.error('reset failed', e))
    .finally(() => (resetting = false));
}

// One signed transaction at a time (the admin account's sequence number).
let chain = Promise.resolve();
let queued = 0;
const log = [];
/** Rejects after ms (a stuck RPC or GitHub call must never freeze the queue). */
const within = (/** @type {Promise<any>} */ p, /** @type {number} */ ms, /** @type {string} */ what) =>
  Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error(`${what} took too long; try again.`), { status: 504 })), ms))]);

function serial(/** @type {() => Promise<any>} */ fn) {
  if (queued >= 10) return Promise.reject(Object.assign(new Error('Busy: ten transactions are already waiting. Try again in a minute.'), { status: 429 }));
  queued++;
  const run = () => { step = ''; return within(fn(), 150000, 'The transaction'); };
  const p = chain.then(run, run);
  chain = p.catch(() => {}).finally(() => { queued--; step = ''; });
  return p;
}

const instanceKey = (/** @type {string} */ id) =>
  xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: new Address(id).toScAddress(), key: xdr.ScVal.scvLedgerKeyContractInstance(), durability: xdr.ContractDataDurability.persistent }));

/** Each member's executable, read from its ledger entry (batched). */
async function memberExecutables() {
  const out = { externalRef: 0, other: 0 };
  for (let i = 0; i < st.members.length; i += 100) {
    for (const e of await ledgerEntriesRaw(net, st.members.slice(i, i + 100).map(instanceKey))) {
      if (instanceExecutable(e.data).kind === 'external-ref') out.externalRef++;
      else out.other++;
    }
  }
  return out;
}

const tagCommits = new Map();
/** The commit a release tag points at (immutable, cached). */
async function tagCommit(/** @type {string} */ tag) {
  if (tagCommits.has(tag)) return tagCommits.get(tag);
  const snapPath = new URL('fixtures/demo/releases.json', ROOT);
  const snap = existsSync(snapPath) ? JSON.parse(await readFile(snapPath, 'utf8')) : null;
  const hit = snap?.releases?.find((/** @type {any} */ x) => x.tag === tag);
  if (hit?.commit) return hit.commit;
  const { gh } = await import('../packages/cli/src/github.mjs');
  const r = await gh(`/repos/${st.demo_repo}/commits/${tag}`).catch(() => null);
  const sha = r?.sha ?? null;
  if (sha) tagCommits.set(tag, sha);
  return sha;
}

let stateCache = { at: 0, value: null };
async function state() {
  if (stateCache.value && Date.now() - stateCache.at < 8000) return stateCache.value;
  if (stateCache.value) return within(freshState(), 12000, 'Reading testnet').catch(() => stateCache.value);
  return within(freshState(), 25000, 'Reading testnet');
}

async function legacyState() {
  try {
    const [version, fee, admin] = await Promise.all([read(net, st.legacy.contract, 'version'), read(net, st.legacy.contract, 'fee'), read(net, st.legacy.contract, 'admin')]);
    return { version: String(version), fee: Number(fee), admin: String(admin) };
  } catch (e) {
    return { error: String(/** @type {any} */ (e)?.message ?? e).slice(0, 120) };
  }
}

async function vaultBalances() {
  const v = st.vaults; if (!v) return null;
  const b = async (/** @type {string} */ id) => { try { return String(await read(net, v.xlm, 'balance', [new Address(id).toScVal()])); } catch { return null; } };
  const [plain, locked] = await Promise.all([b(v.plain.contract), b(v.locked.contract)]);
  return { plain, locked };
}

async function freshState() {
  const [version, current, exes, rels, pending, upgrades] = await Promise.all([
    read(net, st.fleet, 'version'),
    read(net, st.fleet, 'current'),
    memberExecutables(),
    releases(st.demo_repo).catch(() => []),
    read(net, st.fleet, 'pending'),
    read(net, st.fleet, 'upgrades'),
  ]);
  const sample = st.members[Math.floor(Math.random() * st.members.length)];
  const tagRef = await tagCommit(`v${versionOf(version)}`);
  const sampleVersion = await read(net, sample, 'version').catch(() => null);
  const v = versionOf(version);
  const cur = v.split('.').map(Number);
  const next = rels.find((/** @type {any} */ r) => r.v[0] > cur[0] || (r.v[0] === cur[0] && (r.v[1] > cur[1] || (r.v[1] === cur[1] && r.v[2] > cur[2]))));
  const value = {
    network: 'testnet', explorer: net.explorer, fleet: st.fleet, verifier: st.verifier, admin: st.admin, guardian: st.guardian,
    demoRepo: st.demo_repo, policy: { repoId: st.policy.repoId, refPrefix: st.policy.refPrefix, workflowPrefix: st.policy.workflowPrefix }, delayLedgers: st.delay_ledgers,
    version: v, current: Buffer.from(current).toString('hex'), members: st.members, pointing: exes.externalRef, upgrades,
    sample: { id: sample, version: sampleVersion }, installed: { tag: `v${v}`, commit: tagRef, workflow: '.github/workflows/release.yml' }, releases: rels.map((/** @type {any} */ r) => r.tag), next: next?.tag ?? null,
    pending: pending ? { readyAt: pending.ready_at } : null, queued, upgradeDelay: st.upgrade_delay ?? 0,
    vaults: st.vaults ? { ...st.vaults, live: await vaultBalances() } : null,
    strict: st.strict ? { verifier: st.strict.verifier, cases: Object.fromEntries(Object.entries(st.strict.cases).map(([k, c]) => [k, /** @type {any} */ (c).error ? null : { repo: /** @type {any} */ (c).repo, fleet: /** @type {any} */ (c).fleet, upgrade: /** @type {any} */ (c).upgrade, older: /** @type {any} */ (c).older, tag_build: /** @type {any} */ (c).tag_build ?? null, sibling: /** @type {any} */ (c).sibling ?? null }])) } : null,
    replay: numbers.replay ?? null,
    reflector: st.reflector ? { oracle: st.reflector.oracle, account: st.reflector.account, txs: st.reflector.txs, backdoor: st.reflector.backdoor?.tx, sibling: st.reflector.sibling?.tx, staged: st.reflector.staged?.tx, upgrade: st.reflector.upgrade?.tx, before: st.reflector.version_before, after: st.reflector.version_after } : null,
    legacy: st.legacy ? { contract: st.legacy.contract, account: st.legacy.account, delay: st.legacy.delay, allowed: st.legacy.allowed_fns, ...(await legacyState()) } : null, foreign: foreign ? { repo: foreign.repo, release: foreign.release } : null,
    canAct: !!live && !resetting, resetting, numbers, log: log.slice(-12).reverse(),
  };
  stateCache = { at: Date.now(), value };
  // A fleet with every demo release installed (for example after a cold start on an older deploy file)
  // is replaced at once, so a visitor never lands on a fleet with nothing left to ship.
  if (live && rels.length && !next && !resetting) resetWhenDone();
  return value;
}

// "Who can replace this code?" runs up to 24 simulations on public RPCs: a few at a time, answers kept for a minute.
/** @type {Map<string, { at: number, value: Promise<any> }>} */
const whoCache = new Map();
let whoRunning = 0;
function who(/** @type {string} */ id, /** @type {string} */ which) {
  const k = `${which}:${id}`;
  const hit = whoCache.get(k);
  if (hit && Date.now() - hit.at < 60000) return hit.value;
  if (whoRunning >= 8) return Promise.reject(Object.assign(new Error('Busy: other visitors are checking contracts. Try again in a few seconds.'), { status: 429 }));
  whoRunning++;
  const value = within(whoCanReplace(which === 'mainnet' ? mainnet : net, id), 45000, 'The simulation').finally(() => { whoRunning--; });
  value.catch(() => whoCache.delete(k));
  if (whoCache.size > 500) whoCache.clear();
  whoCache.set(k, { at: Date.now(), value });
  return value;
}

/** Is every signer of the upgrade a Provenance Account? Known by its code, so contracts locked from the command line count too. */
async function signedByLock(/** @type {any} */ w) {
  const signers = (w.path?.authorisers ?? []).map((/** @type {any} */ a) => a.address);
  if (!signers.length || signers.some((/** @type {string} */ a) => !a.startsWith('C'))) return false;
  const entries = await ledgerEntriesRaw(net, signers.map(instanceKey));
  return entries.length === signers.length && entries.every((/** @type {any} */ e) => instanceExecutable(e.data).wasm === net.accountWasm);
}

/** How this contract could be locked, for one whose code an account can replace. Read-only, like the check itself. */
async function lockPlan(/** @type {any} */ w, /** @type {string} */ which) {
  const target = w.verdict === 'builtin' && w.controlled ? w.controlled : w;
  if (target.verdict !== 'replaceable' || target.path.authorisers.some((/** @type {any} */ a) => a.type !== 'account')) return null;
  const p = await within(planLock(which === 'mainnet' ? mainnet : net, target.id, { who: target }), 20000, 'The plan').catch(() => null);
  if (!p) return null;
  if (!p.possible) return { possible: false, reason: p.reason };
  return { possible: true, contract: p.contract, steps: describe(p.steps ?? []), command: lockCommand(which, p.contract, index.get(target.wasm)?.repo ?? null), tried: tried.contracts.some((/** @type {any} */ c) => c.wasm === target.wasm) ? tried.network : null, repo: index.get(target.wasm)?.repo ?? null };
}

/** What runs a contract (mainnet or testnet), who can replace that code, and whether a public GitHub attestation names it. */
async function check(/** @type {string} */ id, /** @type {string} */ which) {
  if (!StrKey.isValidContract(id)) throw Object.assign(new Error('Not a contract address. It starts with C and has 56 characters.'), { status: 400 });
  const n = which === 'mainnet' ? mainnet : net;
  const [e] = await ledgerEntriesRaw(n, [instanceKey(id)]);
  if (!e) return { id, network: which, found: false };
  const exe = instanceExecutable(e.data);
  if (exe.kind === 'external-ref' && which === 'testnet' && st.members.includes(id)) {
    const cur = Buffer.from(await read(net, st.fleet, 'current')).toString('hex');
    const v = versionOf(await read(net, st.fleet, 'version'));
    return { id, network: which, found: true, kind: 'fleet-member', fleet: st.fleet, wasm: cur, attestation: { repo: st.demo_repo, release: `v${v}`, asset: 'vault.wasm' }, indexSize: index.size };
  }
  const w = await who(id, which);
  const locked = which === 'testnet' && (await signedByLock(w));
  const plan = locked ? null : await lockPlan(w, which);
  const role = which === 'testnet' ? { [st.fleet]: 'the demo fleet contract, which holds the lock for its members', [st.verifier]: 'the shared verifier contract' }[id] : undefined;
  if (exe.kind === 'wasm') return { id, network: which, found: true, kind: 'wasm', who: w, locked, plan, role: role ?? null, wasm: exe.wasm, attestation: index.get(exe.wasm) ?? null, indexSize: index.size };
  return { id, network: which, found: true, kind: exe.kind, who: w, plan };
}


function send(/** @type {import('node:http').ServerResponse} */ res, /** @type {number} */ code, /** @type {any} */ body) {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body, (_, v) => (typeof v === 'bigint' ? v.toString() : v)));
}

async function body(/** @type {import('node:http').IncomingMessage} */ req) {
  let s = '';
  for await (const c of req) {
    s += c;
    if (s.length > 4096) throw Object.assign(new Error('too large'), { status: 413 });
  }
  try {
    return s ? JSON.parse(s) : {};
  } catch {
    throw Object.assign(new Error('Send JSON, for example {"kind":"backdoor"}.'), { status: 400 });
  }
}

const LEGACY = { 'legacy-insider': 'insider', 'legacy-backdoor': 'backdoor', 'legacy-handover': 'handover', 'legacy-fee': 'fee', 'legacy-upgrade': 'upgrade' };
const makeLegacy = () => (keys.admin && keys.guardian && st.legacy
  ? legacyDemo(net, Keypair.fromSecret(/** @type {string} */ (keys.admin)), Keypair.fromSecret(/** @type {string} */ (keys.guardian)), st,
      (tag) => demoRelease(st.demo_repo, tag), async () => (await releases(st.demo_repo)).filter((/** @type {any} */ r) => r.v[0] >= 2), (tag, installed) => review(st.demo_repo, tag, demoSnapshot, { installed }))
  : null);
const legacy = makeLegacy();
const ACTIONS = { backdoor: 'attackBackdoor', forge: 'attackForge', insider: 'attackInsider', foreign: 'attackForeign', downgrade: 'attackDowngrade', policy: 'attackPolicy', release: 'installNext' };

// "Lock your own contract": the visitor's browser makes an ed25519 key (WebCrypto, never leaves the
// browser). The server deploys a Provenance Account owned by that key plus an ordinary vault whose
// admin is the account, pays the fees from a fresh Friendbot account per visitor, and asks the
// browser to sign each authorization payload. The guardian is the demo's guardian.
const own = new Map();
const ownByIp = new Map();
let ownHour = { at: Date.now(), n: 0 };
const OWN_V2 = () => (demoSnapshot?.releases ?? []).find((/** @type {any} */ r) => r.tag === 'v2.0.0')?.sha256;
const OWN_FNS = { 'own-backdoor': 'backdoor', 'own-handover': 'handover', 'own-fee': 'fee', 'own-upgrade': 'upgrade', 'own-insider': 'insider' };
function ownSession(/** @type {string} */ id) { const s = own.get(id); if (!s) throw Object.assign(new Error('Unknown or expired session. Create a new key and contract.'), { status: 404 }); return s; }
/** After a server restart the browser still knows its account and vault: rebuild the session with a new fee account (the owner key stays in the browser, so nothing else is needed). */
async function ownRevive(/** @type {any} */ b) {
  const id = String(b.id ?? '');
  if (own.has(id)) return own.get(id);
  const ok = (/** @type {any} */ x) => typeof x === 'string' && /^C[A-Z2-7]{55}$/.test(x);
  if (!ok(b.account) || !ok(b.contract)) return ownSession(id);
  const feeKp = Keypair.random();
  await friendbot(net, feeKp.publicKey());
  const s = { id, st: { ...st, legacy: { account: b.account, contract: b.contract, delay: 2 } }, feeKp, queue: [], waiter: null, pending: null, busy: false, at: Date.now() };
  own.set(id, s);
  return s;
}
function emit(/** @type {any} */ s, /** @type {any} */ ev) { if (s.waiter) { const w = s.waiter; s.waiter = null; w(ev); } else s.queue.push(ev); }
function nextEvent(/** @type {any} */ s) { if (s.queue.length) return Promise.resolve(s.queue.shift()); return within(new Promise((r) => (s.waiter = r)), 170000, 'The transaction'); }
const remoteSigner = (/** @type {any} */ s) => ({
  sign: (/** @type {Buffer} */ payload, /** @type {string} */ what, /** @type {any} */ pre) => new Promise((res, rej) => {
    const t = setTimeout(() => { s.pending = null; rej(new Error('No signature from the browser within 120 s.')); }, 120000);
    s.pending = { payload: Buffer.from(payload).toString('hex'), res: (/** @type {Buffer} */ b) => { clearTimeout(t); res(b); }, rej: (/** @type {Error} */ e) => { clearTimeout(t); rej(e); } };
    let preimage = null;
    try { preimage = pre ? pre.toXDR('base64') : null; } catch { preimage = null; }
    emit(s, { need_signature: s.pending.payload, what: what ?? 'a contract call', preimage });
  }),
});
async function ownNew(/** @type {string} */ pubHex, /** @type {string} */ ip) {
  if (!/^[0-9a-f]{64}$/.test(pubHex)) throw Object.assign(new Error('pubkey must be 32 bytes of hex'), { status: 400 });
  if (Date.now() - ownHour.at > 3600000) ownHour = { at: Date.now(), n: 0 };
  const mine = (ownByIp.get(ip) ?? []).filter((/** @type {number} */ t) => Date.now() - t < 3600000);
  if (mine.length >= 5 || ownHour.n >= 60) throw Object.assign(new Error('Too many new contracts this hour; try again later.'), { status: 429 });
  ownByIp.set(ip, [...mine, Date.now()]); ownHour.n++;
  const feeKp = Keypair.random();
  await friendbot(net, feeKp.publicKey());
  const { account, contract, txs } = await deployAccount(net, feeKp, st, Buffer.from(pubHex, 'hex'), /** @type {string} */ (OWN_V2()));
  const id = Buffer.from(Keypair.random().rawPublicKey()).toString('hex').slice(0, 24);
  const sst = { ...st, legacy: { account, contract, delay: 2 } };
  const s = { id, st: sst, feeKp, queue: [], waiter: null, pending: null, busy: false, at: Date.now() };
  own.set(id, s);
  for (const [k, v] of own) if (Date.now() - v.at > 3 * 3600000) own.delete(k);
  return { id, account, contract, txs, owner: pubHex, version: '2.0.0' };
}

await loadIndex();

/** Handles /api/*. */
export async function handle(/** @type {import('node:http').IncomingMessage} */ req, /** @type {import('node:http').ServerResponse} */ res, /** @type {URL} */ url) {
  try {
    if (url.pathname === '/api/state') return send(res, 200, await state());
    if (url.pathname === '/api/progress') return send(res, 200, { step, queued });
    if (url.pathname === '/api/check') {
      const which = url.searchParams.get('network') ?? 'mainnet';
      if (which !== 'mainnet' && which !== 'testnet') return send(res, 400, { error: 'network must be mainnet or testnet' });
      return send(res, 200, await check(url.searchParams.get('id') ?? '', which));
    }
    if (url.pathname === '/api/verify') {
      // (the verify itself is bounded below)
      if (!live) return send(res, 503, { error: 'Not ready yet, try again in a second.' });
      const r = (url.searchParams.get('repo') ?? '').trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/+$/, '');
      const tag = url.searchParams.get('tag') ?? '';
      if (r && !tag) { const k = knownReleases(r); return send(res, 400, { error: k.length ? `Give a release tag. Attested releases we know for ${r}: ${k.slice(0, 8).join(', ')}.` : 'Give a release tag too.', releases: k }); }
      if (!r || !tag) return send(res, 400, { error: 'Give a repository (owner/name) and a release tag.' });
      return send(res, 200, await within(live.verifyRelease(r.trim(), tag.trim(), url.searchParams.get('asset') || undefined), 60000, 'Verifying'));
    }
    if (url.pathname === '/api/own/new' && req.method === 'POST') {
      if (!keys.guardian) return send(res, 503, { error: 'This server has no testnet keys configured.' });
      const { pubkey } = await body(req);
      return send(res, 200, await within(ownNew(String(pubkey ?? '').toLowerCase(), String(req.headers['fly-client-ip'] ?? req.socket.remoteAddress)), 90000, 'Deploying your contract'));
    }
    if (url.pathname === '/api/own/act' && req.method === 'POST') {
      const b = await body(req);
      const { kind } = b;
      const s = await ownRevive(b);
      const fn = typeof kind === 'string' && Object.hasOwn(OWN_FNS, kind) ? OWN_FNS[/** @type {keyof typeof OWN_FNS} */ (kind)] : null;
      if (!fn) return send(res, 400, { error: 'unknown action' });
      if (s.busy) return send(res, 409, { error: 'Your previous action is still running.' });
      s.busy = true; s.queue = []; s.at = Date.now();
      const d = legacyDemo(net, remoteSigner(s), Keypair.fromSecret(/** @type {string} */ (keys.guardian)), s.st, (tag) => demoRelease(st.demo_repo, tag), async () => (await releases(st.demo_repo)).filter((/** @type {any} */ r) => r.v[0] >= 2), (tag, installed) => review(st.demo_repo, tag, demoSnapshot, { installed }), s.feeKp);
      /** @type {any} */ (d)[fn]().then((/** @type {any} */ r) => emit(s, { done: { ...r, kind: r.kind, action: kind } })).catch((/** @type {any} */ e) => emit(s, { error: String(e?.message ?? e).slice(0, 300) })).finally(() => (s.busy = false));
      return send(res, 200, await nextEvent(s));
    }
    if (url.pathname === '/api/own/sign' && req.method === 'POST') {
      const { id, signature, refuse } = await body(req);
      const s = ownSession(String(id));
      if (!s.pending) return send(res, 400, { error: 'Nothing is waiting for a signature.' });
      if (refuse) { const p = s.pending; s.pending = null; p.rej?.(new Error('Your browser refused to sign: ' + String(refuse).slice(0, 200))); return send(res, 200, await nextEvent(s)); }
      if (!/^[0-9a-f]{128}$/i.test(String(signature))) return send(res, 400, { error: 'signature must be 64 bytes of hex' });
      const p = s.pending; s.pending = null; p.res(Buffer.from(String(signature), 'hex'));
      return send(res, 200, await nextEvent(s));
    }
    if (url.pathname === '/api/own/state') {
      const s = ownSession(String(url.searchParams.get('id')));
      const v = await read(net, s.st.legacy.contract, 'version').catch(() => null);
      const fee = await read(net, s.st.legacy.contract, 'fee').catch(() => null);
      return send(res, 200, { version: v ? String(v) : null, fee: fee == null ? null : Number(fee) });
    }
    if (url.pathname === '/api/act' && req.method === 'POST') {
      if (!live) return send(res, 503, { error: 'This server has no testnet keys configured.' });
      const { kind } = await body(req);
      const lfn = typeof kind === 'string' && Object.hasOwn(LEGACY, kind) ? LEGACY[/** @type {keyof typeof LEGACY} */ (kind)] : undefined;
      const fn = typeof kind === 'string' && Object.hasOwn(ACTIONS, kind) ? ACTIONS[/** @type {keyof typeof ACTIONS} */ (kind)] : undefined;
      if (!fn && !(lfn && legacy)) return send(res, 400, { error: 'unknown action' });
      // Every request waits its turn in one queue (the admin account signs one transaction at a
      // time); nobody is turned away because someone else, or a shared IP, is mid-transaction.
      const result = await serial(() => (lfn ? /** @type {any} */ (legacy)[lfn]() : live[fn]()));
      // When every demo release is installed, a fresh fleet on v1.0.0 replaces this one.
      if (kind === 'release' && result.done) { result.message = `${result.message} A fresh fleet on v1.0.0 is being deployed (about two minutes); /api/state shows its address. Meanwhile ship releases on your own contract below.`; resetWhenDone(); }
      log.push({ at: new Date().toISOString(), kind, tx: (kind === 'insider' || kind === 'legacy-insider') ? (result.vetoed?.tx ?? result.staged?.tx) : (result.tx ?? result.proposed?.tx ?? result.staged?.tx), error: (kind === 'insider' || kind === 'legacy-insider') ? 'NotApproved' : (result.error ?? null), ok: !!result.ok, tag: result.tag ?? null });
      stateCache.at = 0;
      return send(res, 200, result);
    }
    return send(res, 404, { error: 'not found' });
  } catch (e) {
    const err = /** @type {any} */ (e);
    send(res, err.status ?? 500, { error: String(err.message ?? err).slice(0, 300) });
  }
}
