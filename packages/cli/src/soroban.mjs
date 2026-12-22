// @ts-check
/** Stellar RPC helpers: contract calls, wasm upload, deploy, and Provenance Lock argument types. */
import {
  rpc, Keypair, Networks, TransactionBuilder, Operation, Contract, xdr, nativeToScVal, scValToNative, Address, BASE_FEE, Transaction, FeeBumpTransaction, SorobanDataBuilder,
} from '@stellar/stellar-sdk';

export const NETWORKS = {
  testnet: { rpc: 'https://soroban-testnet.stellar.org', passphrase: Networks.TESTNET, friendbot: 'https://friendbot.stellar.org', explorer: 'https://stellar.expert/explorer/testnet',
    // The shared verifier (no admin, no upgrade function) and the Provenance Account's code: contracts/verifier and contracts/provenance-account as built by `make wasm`.
    verifier: 'CBJMKHQYZ5EICXFZ67Q667R2AZFJNMKOLRTGYBE6PPPAHNT4WMO5M6CO', accountWasm: '3ab4500aeca933ecd29da5d31874558c39d7c54c332dda373ac28250b7a799bc' },
  mainnet: { rpc: 'https://mainnet.sorobanrpc.com', passphrase: Networks.PUBLIC, friendbot: '', explorer: 'https://stellar.expert/explorer/public', verifier: null, accountWasm: null },
  /** A local network (stellar/quickstart --local), for tests. */
  local: { rpc: 'http://localhost:8000/rpc', passphrase: Networks.STANDALONE, friendbot: 'http://localhost:8000/friendbot', explorer: 'local', verifier: /** @type {string | null} */ (null), accountWasm: /** @type {string | null} */ (null) },
};

/** @param {keyof typeof NETWORKS} name */
export function network(name = 'testnet') {
  const n = NETWORKS[name];
  if (!n) throw new Error(`unknown network ${name}`);
  const rpcUrl = process.env.STELLAR_RPC_URL ?? n.rpc;
  return { ...n, name, server: new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith('http://') }) };
}

/** @typedef {ReturnType<typeof network>} Net */

/** Funds a testnet account through Friendbot unless it already exists. */
export async function friendbot(/** @type {Net} */ net, /** @type {string} */ addr) {
  const funded = () => net.server.getAccount(addr).then(() => true, () => false);
  if (await funded()) return;
  let last = '';
  // Friendbot is a shared public service: it can be busy, and the RPC sees the new account a ledger later.
  for (let i = 0; i < 4; i++) {
    const r = await fetch(`${net.friendbot}?addr=${addr}`, { signal: AbortSignal.timeout(20000) }).catch((e) => ({ ok: false, status: 0, text: async () => String(e) }));
    if (!r.ok) last = `friendbot ${r.status}: ${(await r.text()).slice(0, 200)}`;
    for (let k = 0; k < 5; k++) {
      if (await funded()) return;
      if (!r.ok) break;
      await new Promise((f) => setTimeout(f, 1500));
    }
    await new Promise((f) => setTimeout(f, 1500 * (i + 1)));
  }
  throw new Error(last || `friendbot did not fund ${addr}`);
}

const sym = (/** @type {string} */ s) => xdr.ScVal.scvSymbol(s);
const bytes = (/** @type {Buffer|Uint8Array} */ b) => xdr.ScVal.scvBytes(Buffer.from(b));
const u64 = (/** @type {bigint} */ n) => nativeToScVal(n, { type: 'u64' });

/** A #[contracttype] struct: a map with symbol keys in sorted order. */
function struct(/** @type {Record<string, xdr.ScVal>} */ fields) {
  return xdr.ScVal.scvMap(
    Object.keys(fields).sort().map((k) => new xdr.ScMapEntry({ key: sym(k), val: fields[k] })),
  );
}

/**
 * @param {{issuer?: string, repoId: string, refPrefix?: string, workflowPrefix?: string, runnerEnv?: string, subjectName?: string, rekorKey: Buffer, ctLogKey: Buffer, fulcioKeyHash: Buffer}} p
 */
export function policyScVal(p) {
  return struct({
    issuer: bytes(Buffer.from(p.issuer ?? 'https://token.actions.githubusercontent.com')),
    repo_id: bytes(Buffer.from(p.repoId)),
    ref_prefix: bytes(Buffer.from(p.refPrefix ?? 'refs/tags/v')),
    workflow_prefix: bytes(Buffer.from(p.workflowPrefix ?? '')),
    runner_env: bytes(Buffer.from(p.runnerEnv ?? '')),
    subject_name: bytes(Buffer.from(p.subjectName ?? '')),
    rekor_key: bytes(p.rekorKey),
    ct_log_key: bytes(p.ctLogKey),
    fulcio_key_hash: bytes(p.fulcioKeyHash),
  });
}

/** @param {import('./pack.mjs').Packed} b */
export function bundleScVal(b) {
  return struct({
    cert: bytes(b.cert),
    payload_type: bytes(Buffer.from(b.payload_type)),
    payload: bytes(b.payload),
    sig: bytes(b.sig),
    body: bytes(b.body),
    leaf_index: u64(b.leaf_index),
    tree_size: u64(b.tree_size),
    proof: xdr.ScVal.scvVec(b.proof.map(bytes)),
    root: bytes(b.root),
    checkpoint: bytes(Buffer.from(b.checkpoint)),
  });
}

export const hashScVal = (/** @type {string} */ hex) => bytes(Buffer.from(hex, 'hex'));
export const addressScVal = (/** @type {string} */ a) => new Address(a).toScVal();
export const u32ScVal = (/** @type {number} */ n) => nativeToScVal(n, { type: 'u32' });
export { scValToNative, Keypair };

/**
 * Builds, simulates, signs and submits one operation; waits for the result.
 * @param {Net} net @param {Keypair} signer @param {xdr.Operation} op
 * @param {{signers?: Keypair[], sorobanData?: xdr.SorobanTransactionData, fee?: string}} [o]
 * sorobanData: submit with these resources without simulating (used to put a call that is
 * expected to fail on-chain, so the refusal is a public failed transaction).
 */
const signerChains = new Map();
/** One transaction at a time per signing account (shared keys are used by several visitors at once), with one retry when the sequence number raced or the transaction never landed. */
export async function submit(net, signer, op, o = {}) {
  const k = signer.publicKey();
  const prev = signerChains.get(k) ?? Promise.resolve();
  const run = async () => {
    try {
      const r = await submitOnce(net, signer, op, o);
      if (r.status === 'NOT_FOUND') return await submitOnce(net, signer, op, o);
      return r;
    } catch (e) {
      if (/txBadSeq|txTooLate|NOT_FOUND/i.test(String(/** @type {any} */ (e)?.message ?? e))) return await submitOnce(net, signer, op, o);
      throw e;
    }
  };
  const p = prev.then(run, run);
  signerChains.set(k, p.catch(() => {}));
  return p;
}

/** The most a plain transaction can offer: its fee is a 32-bit number of stroops (429 XLM). */
const MAX_PLAIN_FEE = 4294967295;

/**
 * The same call wrapped in a fee bump, whose fee is a 64-bit number. Testnet needs it when its
 * storage is over target: on 22 December 2026 one new account contract cost more than 429 XLM there.
 */
function feeBump(/** @type {Net} */ net, /** @type {Keypair} */ signer, /** @type {any} */ plain, /** @type {any} */ sim, /** @type {Keypair[]} */ signers = []) {
  const data = (/** @type {string} */ fee) => new SorobanDataBuilder(sim.transactionData.build()).setResourceFee(fee);
  // The builder refuses an inner transaction whose own fee does not fit, so it gets the resource fee afterwards.
  const envelope = rpc.assembleTransaction(plain, { ...sim, minResourceFee: '0', transactionData: data('0') }).build().toEnvelope();
  /** @type {any} */ (envelope).value.tx.ext = xdr.TransactionExt.sorobanData(data(sim.minResourceFee).build());
  const inner = new Transaction(envelope, net.passphrase);
  inner.sign(signer, ...signers);
  return TransactionBuilder.buildFeeBumpTransaction(signer, BASE_FEE, inner, net.passphrase);
}

async function submitOnce(net, signer, op, o = {}) {
  const account = await net.server.getAccount(signer.publicKey());
  let tx = new TransactionBuilder(account, { fee: o.fee ?? BASE_FEE, networkPassphrase: net.passphrase }).addOperation(op).setTimeout(120);
  if (o.sorobanData) tx = tx.setSorobanData(o.sorobanData);
  /** @type {any} */
  let built = tx.build();
  let fee = Number(built.fee);
  let simError = null;
  if (!o.sorobanData) {
    const sim = await net.server.simulateTransaction(built);
    if (rpc.Api.isSimulationError(sim)) {
      simError = sim.error;
      const e = new Error(`simulation failed: ${sim.error}`);
      /** @type {any} */ (e).simulation = sim;
      throw e;
    }
    fee += Number(sim.minResourceFee);
    built = fee > MAX_PLAIN_FEE ? feeBump(net, signer, built, sim, o.signers) : rpc.assembleTransaction(built, sim).build();
  }
  built.sign(signer, ...(built instanceof FeeBumpTransaction ? [] : o.signers ?? []));
  const sent = await net.server.sendTransaction(built);
  if (sent.status === 'ERROR') {
    const why = /tx[A-Z][A-Za-z]+/.exec(JSON.stringify(sent.errorResult ?? ''))?.[0] ?? 'the network refused the transaction';
    throw new Error(`send failed: ${why}${fee > 100e7 ? `. ${net.name} asks ${Math.round(fee / 1e7)} XLM for it: storage there is priced by how full the network is` : ''}`);
  }
  if (sent.status === 'TRY_AGAIN_LATER') throw new Error('send failed: NOT_FOUND (try again later)');
  const res = await net.server.pollTransaction(sent.hash, { attempts: 40, sleepStrategy: () => 1500 });
  const out = { hash: sent.hash, status: res.status, ledger: /** @type {any} */ (res).ledger, explorer: `${net.explorer}/tx/${sent.hash}`, simError };
  if (res.status === 'SUCCESS') {
    const rv = /** @type {any} */ (res).returnValue;
    return { ...out, ok: true, value: rv ? scValToNative(rv) : undefined, result: res };
  }
  return { ...out, ok: false, result: res };
}

/** Simulates a call and returns the decoded value (read-only use). */
export async function read(/** @type {Net} */ net, /** @type {string} */ contractId, /** @type {string} */ fn, /** @type {xdr.ScVal[]} */ args = [], source = Keypair.random().publicKey()) {
  const account = await net.server.getAccount(source).catch(() => null);
  const acc = account ?? new (await import('@stellar/stellar-sdk')).Account(source, '0');
  const tx = new TransactionBuilder(acc, { fee: BASE_FEE, networkPassphrase: net.passphrase }).addOperation(new Contract(contractId).call(fn, ...args)).setTimeout(60).build();
  const sim = await net.server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  return sim.result ? scValToNative(sim.result.retval) : undefined;
}

/** Simulation result of a call, success or not (for a dry run that shows the contract error). */
export async function simulate(/** @type {Net} */ net, /** @type {Keypair} */ signer, /** @type {xdr.Operation} */ op) {
  const account = await net.server.getAccount(signer.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: net.passphrase }).addOperation(op).setTimeout(60).build();
  return net.server.simulateTransaction(tx);
}

export const call = (/** @type {string} */ id, /** @type {string} */ fn, /** @type {xdr.ScVal[]} */ ...args) => new Contract(id).call(fn, ...args);

export async function uploadWasm(/** @type {Net} */ net, /** @type {Keypair} */ signer, /** @type {Buffer} */ wasm) {
  const r = await submit(net, signer, Operation.uploadContractWasm({ wasm }));
  if (!r.ok) throw new Error(`upload failed ${r.hash}`);
  return { ...r, wasmHash: Buffer.from(r.value).toString('hex') };
}

export async function deploy(/** @type {Net} */ net, /** @type {Keypair} */ signer, /** @type {string} */ wasmHashHex, /** @type {xdr.ScVal[]} */ constructorArgs = [], salt = Keypair.random().rawPublicKey()) {
  const op = Operation.createCustomContract({ address: new Address(signer.publicKey()), wasmHash: Buffer.from(wasmHashHex, 'hex'), salt: Buffer.from(salt), constructorArgs });
  const r = await submit(net, signer, op);
  if (!r.ok) throw new Error(`deploy failed ${r.hash}`);
  return { ...r, contractId: /** @type {string} */ (r.value) };
}

/**
 * getLedgerEntries over plain JSON-RPC, returning raw XDR bytes (key and entry data). Used where
 * a fixed offset is all we need, which avoids decoding whole entries.
 * @param {Net} net @param {xdr.LedgerKey[]} keys
 */
export async function ledgerEntriesRaw(net, keys) {
  const res = await fetch(net.server.serverURL.toString(), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getLedgerEntries', params: { keys: keys.map((k) => k.toXDR('base64')) } }),
  });
  const j = await res.json();
  if (j.error) throw new Error(`getLedgerEntries: ${j.error.message}`);
  return (j.result.entries ?? []).map((/** @type {any} */ e) => ({ key: Buffer.from(e.key, 'base64'), data: Buffer.from(e.xdr, 'base64') }));
}

/**
 * The executable of a contract instance entry (raw LedgerEntryData of the instance key):
 * type u32, ext u32, address type u32, contract id [32], key ScVal type u32, durability u32,
 * value ScVal type u32, then ContractExecutable: 0 wasm (+ hash), 1 Stellar asset, 2 external ref.
 */
export function instanceExecutable(/** @type {Buffer} */ data) {
  const kind = data.readUInt32BE(56);
  if (kind === 0) return { kind: 'wasm', wasm: data.subarray(60, 92).toString('hex') };
  if (kind === 1) return { kind: 'stellar-asset' };
  return { kind: 'external-ref' };
}

/** Error(Contract, #N) code from a failed transaction or simulation, if any. */
export function contractErrorCode(/** @type {any} */ x) {
  const s = typeof x === 'string' ? x : JSON.stringify(x?.simulation?.error ?? x?.message ?? x);
  const m = /Error\(Contract, #(\d+)\)/.exec(s);
  return m ? Number(m[1]) : null;
}

export const ERRORS = {
  1: 'BadCert', 2: 'WrongIssuer', 3: 'WrongRepo', 4: 'WrongRef', 5: 'SubjectMismatch', 6: 'BadSignature', 7: 'BodyMismatch',
  8: 'NotInLog', 9: 'BadCheckpoint', 10: 'Downgrade', 11: 'WrongWorkflow', 12: 'WrongRunner', 13: 'BadStatement', 14: 'BadBundle',
  15: 'WrongPredicate', 16: 'NotATag', 17: 'NotFromFulcio', 18: 'WrongArtifact', 21: 'NothingPending', 22: 'TooEarly', 23: 'AlreadyPending', 24: 'NothingStaged', 25: 'AlreadyStaged', 26: 'NotApproved',
};
