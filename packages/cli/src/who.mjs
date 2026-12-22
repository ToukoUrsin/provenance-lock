// @ts-check
/**
 * Who can replace a contract's code? Answered by read-only simulation, for any contract address.
 *
 * A contract's code changes only through two host functions (update_current_contract_wasm and, for
 * CAP-85, update_current_contract_executable_ref). If the wasm imports neither, nobody can replace
 * it. Otherwise we simulate its upgrade call with the hash of an unrelated project's wasm that is
 * already uploaded to the same network. The answer is "yes" only when the simulated ledger entry
 * of the contract really runs that other code afterwards; the simulation then also names the
 * signatures the call asked for. Nothing is signed or sent.
 */
import { xdr, Address, StrKey, Contract, Account, Keypair, TransactionBuilder, contract as contractNs } from '@stellar/stellar-sdk';
import { instanceExecutable } from './soroban.mjs';

const SETUP = {
  mainnet: {
    rpcs: ['https://mainnet.sorobanrpc.com', 'https://rpc.lightsail.network/', 'https://soroban-rpc.mainnet.stellar.gateway.fm'],
    horizon: 'https://horizon.stellar.org',
    // Unrelated code to try to install: two attested releases uploaded to mainnet (fixtures/).
    probes: ['0940df004f9706d14cf9ae63199adacfb3ccd37f8d650d284cc2ca1e9ff9831c', '32677e1a2abdbfb57c0f2da513aeed864aa081d604b192cde062f859ff4c446d'],
  },
  // On testnet: Reflector's attested oracle build and our own verifier.
  testnet: { rpcs: ['https://soroban-testnet.stellar.org'], horizon: 'https://horizon-testnet.stellar.org', probes: ['25fc306065cbb9b05461db78ec259802cb916053ba5b3ab911b0a72dd1a81439', '19b6e9ddee70c11bdd16e2791ed2a3246d9996d7fbe891c9ac2c8690e6fd9b9f'] },
  local: { rpcs: ['http://localhost:8000/rpc'], horizon: 'http://localhost:8000', probes: ['d31fde95a91b1821813eb1a975067e0f9e57b67e68b03e8a10890a024f9898fc'] },
};
/** Host functions that change the calling contract's executable: module "l", export names from env.json. */
const REPLACERS = ['6', 'j'];
const UPGRADE_NAME = /upgrad|wasm|set_code|update_code|new_code|update_contract|migrate/i;
const GETTER_NAME = /^(get_)?(super_?)?(admin|owner|operator|governor|governance|manager|dao)(_address)?$/i;
const MAX_SIMS = 24;

/** @typedef {import('./soroban.mjs').Net} Net */
/** @typedef {{ address: string, type: 'account', needed: number | null, signers: number, threshold: number, homeDomain: string | null } | { address: string, type: 'contract' }} Authoriser */
/** @typedef {{ fn: string, authorisers: Authoriser[], installs: string }} Path */

/** Contract code by hash: it never changes, so a census reads each build once. */
const codeCache = new Map();

export async function rpcCall(/** @type {Net} */ net, /** @type {string} */ method, /** @type {any} */ params) {
  let last;
  for (const url of SETUP[/** @type {keyof typeof SETUP} */ (net.name)].rpcs) {
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(12000) });
      const j = await r.json();
      if (j.error) throw new Error(`${method}: ${j.error.message}`);
      return j.result;
    } catch (e) { last = e; }
  }
  throw last;
}

/** The ledger key of a contract's instance (base64). */
export const instanceKey = (/** @type {string} */ id) =>
  xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: new Address(id).toScAddress(), key: xdr.ScVal.scvLedgerKeyContractInstance(), durability: xdr.ContractDataDurability.persistent })).toXDR('base64');
const codeKey = (/** @type {string} */ hash) => xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(hash, 'hex') })).toXDR('base64');

/** The wasm module bytes inside a contract code ledger entry (raw XDR). */
function codeOf(/** @type {Buffer} */ data) {
  const at = data.indexOf(Buffer.from([0, 0x61, 0x73, 0x6d]));
  return data.subarray(at, at + data.readUInt32BE(at - 4));
}

/** Can this module call a host function that changes its own code? Reads the wasm import section. */
export function canReplaceItself(/** @type {Buffer} */ wasm) {
  let i = 8;
  const leb = () => { let r = 0, s = 0, b; do { b = wasm[i++]; r |= (b & 0x7f) << s; s += 7; } while (b & 0x80); return r >>> 0; };
  const str = () => { const n = leb(); const s = wasm.subarray(i, i + n).toString(); i += n; return s; };
  while (i < wasm.length) {
    const id = wasm[i++];
    const end = leb() + i;
    if (id !== 2) { i = end; continue; }
    for (let n = leb(); n > 0; n--) {
      const module = str(), name = str();
      if (module === 'l' && REPLACERS.includes(name)) return true;
      const kind = wasm[i++];
      if (kind === 0) leb();
      else if (kind === 3) i += 2;
      else { if (kind === 1) i++; const flags = wasm[i++]; leb(); if (flags & 1) leb(); }
    }
    return false;
  }
  return false;
}

/** Every account and contract address inside a decoded value. */
export const addressesIn = (/** @type {any} */ x) => [...new Set(JSON.stringify(x).match(/\b[GC][A-Z2-7]{55}\b/g) ?? [])];

/** Raw SorobanAuthorizationEntry: whose signature the call asked for (null: the transaction's own source). */
export function authAddress(/** @type {string} */ b64) {
  const b = Buffer.from(b64, 'base64');
  if (b.readUInt32BE(0) === 0) return null;
  return b.readUInt32BE(4) === 0 ? StrKey.encodeEd25519PublicKey(b.subarray(12, 44)) : StrKey.encodeContract(b.subarray(8, 40));
}

/** How many of an account's signers must sign a contract call (Soroban asks for the medium threshold). */
export async function account(/** @type {Net} */ net, /** @type {string} */ address) {
  const r = await fetch(`${SETUP[/** @type {keyof typeof SETUP} */ (net.name)].horizon}/accounts/${address}`, { signal: AbortSignal.timeout(12000) });
  if (r.status === 404) return { address, type: /** @type {const} */ ('account'), needed: null, signers: 0, threshold: 1, homeDomain: null }; // no such account: nobody can sign for it
  if (!r.ok) throw new Error(`Horizon ${r.status} for ${address}`);
  const j = await r.json();
  const threshold = Math.max(1, j.thresholds.med_threshold);
  const weights = j.signers.filter((/** @type {any} */ s) => s.type === 'ed25519_public_key' && s.weight > 0).map((/** @type {any} */ s) => s.weight).sort((/** @type {number} */ a, /** @type {number} */ b) => b - a);
  let sum = 0, needed = 0;
  for (const w of weights) { if (sum >= threshold) break; sum += w; needed++; }
  return { address, type: /** @type {const} */ ('account'), needed: sum >= threshold ? needed : null, signers: weights.length, threshold, homeDomain: j.home_domain ?? null };
}

/** An argument for one parameter, or null when it is a type we cannot make up. */
function argument(/** @type {any} */ type, /** @type {string} */ hash, /** @type {string} */ address) {
  const k = String(type.type ?? '').replace('scSpecType', '');
  if (k === 'BytesN') return type.bytesN.n === 32 ? xdr.ScVal.scvBytes(Buffer.from(hash, 'hex')) : null;
  if (k === 'Bytes') return xdr.ScVal.scvBytes(Buffer.alloc(0));
  if (k === 'Address') return new Address(address).toScVal();
  if (k === 'U32') return xdr.ScVal.scvU32(1);
  if (k === 'Bool') return xdr.ScVal.scvBool(false);
  if (k === 'Option') return xdr.ScVal.scvVoid();
  if (k === 'Vec') return xdr.ScVal.scvVec([]);
  if (k === 'String') return xdr.ScVal.scvString('');
  if (k === 'Symbol') return xdr.ScVal.scvSymbol('');
  return null;
}

/** The wasm module behind a hash, or null when its code is archived. */
export async function wasmOf(/** @type {Net} */ net, /** @type {string} */ wasmHash) {
  const hit = codeCache.get(wasmHash);
  if (hit) return hit;
  const code = await rpcCall(net, 'getLedgerEntries', { keys: [codeKey(wasmHash)] });
  if (!code.entries?.length) return null;
  const wasm = Buffer.from(codeOf(Buffer.from(code.entries[0].xdr, 'base64')));
  if (codeCache.size > 100) codeCache.clear();
  codeCache.set(wasmHash, wasm);
  return wasm;
}

/** A module's public functions, from the interface stored in the wasm. */
export const functionsOf = (/** @type {Buffer} */ wasm) => contractNs.Spec.fromWasm(wasm).funcs().map((/** @type {any} */ f) => ({ name: String(f.name), inputs: f.inputs, outputs: f.outputs }));

/** Simulates one call from an account that does not exist: nothing is signed, nothing is sent. */
export function simulateCall(/** @type {Net} */ net, /** @type {string} */ id, /** @type {string} */ fn, /** @type {xdr.ScVal[]} */ args) {
  const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), '0'), { fee: '100', networkPassphrase: net.passphrase }).addOperation(new Contract(id).call(fn, ...args)).setTimeout(60).build();
  return rpcCall(net, 'simulateTransaction', { transaction: tx.toXDR() });
}

/**
 * @param {Net} net @param {string} id a contract address (C...)
 * @returns {Promise<any>} verdict: fixed | replaceable | staged | unsure | builtin | shared | missing
 */
export async function whoCanReplace(net, id, depth = 0) {
  const inst = await rpcCall(net, 'getLedgerEntries', { keys: [instanceKey(id)] });
  const base = { id, network: net.name, ledger: inst.latestLedger };
  if (!inst.entries?.length) return { ...base, verdict: 'missing' };
  const data = Buffer.from(inst.entries[0].xdr, 'base64');
  const exe = instanceExecutable(data);
  const stored = /** @type {any} */ (xdr.LedgerEntryData.fromXDR(data));

  if (exe.kind === 'stellar-asset') {
    const j = JSON.parse(JSON.stringify(stored));
    const storage = j.contract_data?.val?.contract_instance?.storage ?? [];
    const admin = addressesIn(storage.filter((/** @type {any} */ e) => /"Admin"/.test(JSON.stringify(e.key))))[0] ?? null;
    const controlled = admin?.startsWith('C') && depth === 0 ? await whoCanReplace(net, admin, 1) : null;
    return { ...base, verdict: 'builtin', admin, controlled };
  }
  if (exe.kind === 'external-ref') return { ...base, verdict: 'shared', owner: addressesIn(JSON.parse(JSON.stringify(stored)).contract_data?.val?.contract_instance?.executable ?? {})[0] ?? null };

  const wasmHash = /** @type {string} */ (exe.wasm);
  const wasm = await wasmOf(net, wasmHash);
  if (!wasm) return { ...base, wasm: wasmHash, verdict: 'unsure', reason: 'Its code is archived, so it cannot be simulated.', functions: [] };
  if (!canReplaceItself(wasm)) return { ...base, wasm: wasmHash, verdict: 'fixed' };

  let sims = 0;
  const simulate = (/** @type {string} */ fn, /** @type {xdr.ScVal[]} */ args) => { sims++; return simulateCall(net, id, fn, args); };

  const fns = functionsOf(wasm);
  const upgrades = fns.filter((f) => UPGRADE_NAME.test(f.name)).sort((a, b) => Number(b.name === 'upgrade') - Number(a.name === 'upgrade'));
  const functions = upgrades.map((f) => `${f.name}(${f.inputs.map((/** @type {any} */ i) => String(i.name)).join(', ')})`);

  // Addresses the contract knows: stored in its instance, or returned by an admin()/owner() getter.
  const known = addressesIn(JSON.parse(JSON.stringify(stored)).contract_data.val).filter((a) => a !== id);
  for (const g of fns.filter((f) => !f.inputs.length && GETTER_NAME.test(f.name)).slice(0, 4)) {
    const r = await simulate(g.name, []).catch(() => null);
    if (r?.results?.[0]?.xdr) known.unshift(...addressesIn(xdr.ScVal.fromXDR(r.results[0].xdr, 'base64')));
  }
  const candidates = [...new Set(known)].slice(0, 8);

  const probe = SETUP[/** @type {keyof typeof SETUP} */ (net.name)].probes.find((h) => h !== wasmHash) ?? wasmHash;
  /** @type {Path[]} */
  const paths = [];
  /** @type {Path[]} */
  const staged = [];
  let reason = '';
  for (const f of upgrades) {
    const wantsHash = f.inputs.some((/** @type {any} */ i) => i.type.type === 'scSpecTypeBytesN' && i.type.bytesN.n === 32);
    if (!wantsHash) continue;
    const odd = f.inputs.find((/** @type {any} */ i) => argument(i.type, probe, id) === null);
    if (odd) { reason ||= `${f.name} also asks for "${String(odd.name)}", which we cannot make up.`; continue; }
    const wantsAddress = f.inputs.some((/** @type {any} */ i) => i.type.type === 'scSpecTypeAddress');
    for (const a of wantsAddress ? candidates : [id]) {
      if (sims >= MAX_SIMS) break;
      const r = await simulate(f.name, f.inputs.map((/** @type {any} */ i) => argument(i.type, probe, a)));
      if (r.error) { reason ||= `${f.name} was refused in simulation: ${/Error\([^)]*\)/.exec(r.error)?.[0] ?? 'error'}.`; continue; }
      const auth = [...new Set((r.results?.[0]?.auth ?? []).map(authAddress))];
      const key = instanceKey(id);
      const after = (r.stateChanges ?? []).find((/** @type {any} */ c) => c.key === key)?.after;
      const now = after ? instanceExecutable(Buffer.from(after, 'base64').subarray(4)) : null;
      // No signature asked for, or only the transaction's sender: do not guess, leave it to a person.
      if (!auth.length || auth.includes(null)) { reason ||= `${f.name} ran in simulation without naming a signer; read its code.`; continue; }
      const path = { fn: f.name, installs: probe, authorisers: await Promise.all(auth.map((x) => (/** @type {string} */ (x).startsWith('G') ? account(net, /** @type {string} */ (x)) : { address: /** @type {string} */ (x), type: /** @type {const} */ ('contract') }))) };
      if (now?.kind === 'wasm' && now.wasm === probe && (probe !== wasmHash || (r.events ?? []).some((/** @type {string} */ e) => Buffer.from(e, 'base64').includes('executable_update')))) paths.push(path);
      else staged.push(path);
      break;
    }
  }
  const out = { ...base, wasm: wasmHash, functions };
  // The weakest way in is the answer: the path that needs the fewest on-chain signers.
  const cost = (/** @type {Path} */ p) => p.authorisers.reduce((n, a) => n + (a.type === 'account' ? (a.needed ?? 1000) : 100), 0);
  if (paths.length) return { ...out, verdict: 'replaceable', path: paths.sort((a, b) => cost(a) - cost(b))[0] };
  if (staged.length) return { ...out, verdict: 'staged', path: staged.sort((a, b) => cost(a) - cost(b))[0] };
  return { ...out, verdict: 'unsure', reason: reason || 'It can change its own code, but we found no upgrade call to simulate.' };
}

/** True when a single on-chain signer is enough to replace the code. */
export const oneSigner = (/** @type {any} */ w) => w.verdict === 'replaceable' && w.path.authorisers.length === 1 && w.path.authorisers[0].type === 'account' && w.path.authorisers[0].needed === 1;
