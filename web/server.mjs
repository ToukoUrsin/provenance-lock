// @ts-check
/**
 * The demo server: serves the built page and a small API that reads the testnet fleet and runs
 * the demo's real transactions. It holds the fleet's testnet admin and guardian keys (that is
 * the point of the demo: the key alone is not enough).
 */
import http from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { createReadStream, existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { xdr, Address, StrKey } from '@stellar/stellar-sdk';
import { network, Keypair, read, ledgerEntriesRaw, instanceExecutable } from '../packages/cli/src/index.mjs';
import { demo, releases, versionOf, redeployFleet } from '../packages/cli/src/demo.mjs';

const ROOT = new URL('../', import.meta.url);
const DIST = new URL('./dist/', import.meta.url).pathname;
const PORT = Number(process.env.PORT ?? 8080);
let st = JSON.parse(await readFile(new URL('deploy/testnet.json', ROOT), 'utf8'));
const numbers = existsSync(new URL('numbers.json', ROOT).pathname) ? JSON.parse(await readFile(new URL('numbers.json', ROOT), 'utf8')) : {};
const net = network('testnet');
const mainnet = network('mainnet');

// Public attestations we know (fixtures/): wasm sha256 -> where GitHub Actions built it.
const index = new Map();
let foreign = null;
for (const n of (await readdir(new URL('fixtures/bundles/', ROOT))).sort()) {
  const j = JSON.parse(await readFile(new URL(`fixtures/bundles/${n}`, ROOT), 'utf8'));
  if (!index.has(j.wasm_sha256)) index.set(j.wasm_sha256, { repo: j.repo, release: j.release, asset: j.asset });
  if (!foreign && j.repo === 'reflector-network/reflector-contract') foreign = j;
}

const keys = { admin: process.env.ADMIN_SECRET, guardian: process.env.GUARDIAN_SECRET };
const makeLive = () => (keys.admin && keys.guardian ? demo(net, Keypair.fromSecret(/** @type {string} */ (keys.admin)), Keypair.fromSecret(/** @type {string} */ (keys.guardian)), st, { foreign }) : null);
let live = makeLive();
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

// One signed transaction at a time (the admin account's sequence number), short per-IP cooldown.
let chain = Promise.resolve();
let queued = 0;
const lastByIp = new Map();
const log = [];
function serial(/** @type {() => Promise<any>} */ fn) {
  if (queued >= 4) return Promise.reject(Object.assign(new Error('Busy: a few transactions are already running. Try again in a minute.'), { status: 429 }));
  queued++;
  const p = chain.then(fn, fn);
  chain = p.catch(() => {}).finally(() => queued--);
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

let stateCache = { at: 0, value: null };
async function state() {
  if (stateCache.value && Date.now() - stateCache.at < 8000) return stateCache.value;
  const [version, current, exes, rels, pending, upgrades] = await Promise.all([
    read(net, st.fleet, 'version'),
    read(net, st.fleet, 'current'),
    memberExecutables(),
    releases(st.demo_repo).catch(() => []),
    read(net, st.fleet, 'pending'),
    read(net, st.fleet, 'upgrades'),
  ]);
  const sample = st.members[Math.floor(Math.random() * st.members.length)];
  const sampleVersion = await read(net, sample, 'version').catch(() => null);
  const v = versionOf(version);
  const cur = v.split('.').map(Number);
  const next = rels.find((/** @type {any} */ r) => r.v[0] > cur[0] || (r.v[0] === cur[0] && (r.v[1] > cur[1] || (r.v[1] === cur[1] && r.v[2] > cur[2]))));
  const value = {
    network: 'testnet', explorer: net.explorer, fleet: st.fleet, verifier: st.verifier, admin: st.admin, guardian: st.guardian,
    demoRepo: st.demo_repo, policy: { repoId: st.policy.repoId, refPrefix: st.policy.refPrefix, workflowPrefix: st.policy.workflowPrefix }, delayLedgers: st.delay_ledgers,
    version: v, current: Buffer.from(current).toString('hex'), members: st.members, pointing: exes.externalRef, upgrades,
    sample: { id: sample, version: sampleVersion }, releases: rels.map((/** @type {any} */ r) => r.tag), next: next?.tag ?? null,
    pending: pending ? { readyAt: pending.ready_at } : null, foreign: foreign ? { repo: foreign.repo, release: foreign.release } : null,
    canAct: !!live && !resetting, resetting, numbers, log: log.slice(-12).reverse(),
  };
  stateCache = { at: Date.now(), value };
  return value;
}

/** What runs a contract (mainnet or testnet), and whether a public GitHub attestation names that wasm. */
async function check(/** @type {string} */ id, /** @type {string} */ which) {
  if (!StrKey.isValidContract(id)) throw Object.assign(new Error('Not a contract address (C...).'), { status: 400 });
  const n = which === 'mainnet' ? mainnet : net;
  const [e] = await ledgerEntriesRaw(n, [instanceKey(id)]);
  if (!e) return { id, network: which, found: false };
  const exe = instanceExecutable(e.data);
  if (exe.kind === 'wasm') return { id, network: which, found: true, kind: 'wasm', wasm: exe.wasm, attestation: index.get(exe.wasm) ?? null, indexSize: index.size };
  return { id, network: which, found: true, kind: exe.kind };
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };

function send(/** @type {http.ServerResponse} */ res, /** @type {number} */ code, /** @type {any} */ body) {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body, (_, v) => (typeof v === 'bigint' ? v.toString() : v)));
}

async function body(/** @type {http.IncomingMessage} */ req) {
  let s = '';
  for await (const c of req) {
    s += c;
    if (s.length > 4096) throw Object.assign(new Error('too large'), { status: 413 });
  }
  return s ? JSON.parse(s) : {};
}

const ACTIONS = { backdoor: 'attackBackdoor', foreign: 'attackForeign', downgrade: 'attackDowngrade', policy: 'attackPolicy', release: 'installNext' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  try {
    if (url.pathname === '/api/state') return send(res, 200, await state());
    if (url.pathname === '/api/check') return send(res, 200, await check(url.searchParams.get('id') ?? '', url.searchParams.get('network') === 'mainnet' ? 'mainnet' : 'testnet'));
    if (url.pathname === '/api/act' && req.method === 'POST') {
      if (!live) return send(res, 503, { error: 'This server has no testnet keys configured.' });
      const { kind } = await body(req);
      const fn = ACTIONS[/** @type {keyof typeof ACTIONS} */ (kind)];
      if (!fn) return send(res, 400, { error: 'unknown action' });
      const ip = String(req.headers['fly-client-ip'] ?? req.socket.remoteAddress);
      if (Date.now() - (lastByIp.get(ip) ?? 0) < 6000) return send(res, 429, { error: 'One action every few seconds, please.' });
      lastByIp.set(ip, Date.now());
      const result = await serial(() => /** @type {any} */ (live)[fn]());
      if (kind === 'release' && result.done) resetWhenDone();
      log.push({ at: new Date().toISOString(), kind, tx: result.tx ?? result.proposed?.tx, error: result.error ?? null, ok: !!result.ok, tag: result.tag ?? null });
      stateCache.at = 0;
      return send(res, 200, result);
    }
    if (url.pathname.startsWith('/api/')) return send(res, 404, { error: 'not found' });
    let p = normalize(join(DIST, decodeURIComponent(url.pathname)));
    if (!p.startsWith(DIST) || !existsSync(p) || p.endsWith('/')) p = join(DIST, 'index.html');
    res.writeHead(200, { 'content-type': TYPES[/** @type {keyof typeof TYPES} */ (extname(p))] ?? 'application/octet-stream', 'cache-control': p.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache' });
    createReadStream(p).pipe(res);
  } catch (e) {
    const err = /** @type {any} */ (e);
    send(res, err.status ?? 500, { error: String(err.message ?? err).slice(0, 300) });
  }
});
server.listen(PORT, () => console.log(`listening on ${PORT}`));
