#!/usr/bin/env node
// @ts-check
/**
 * How long the testnet entries behind the demo and the CLI stay live. Soroban archives an entry
 * whose time runs out, and testnet gives new ones only a week.
 *   node scripts/ttl.mjs                 lists what has less than 14 days left
 *   node scripts/ttl.mjs --extend 30     restores archived ones and extends all to 30 days, paid by new Friendbot accounts
 */
import { readFile } from 'node:fs/promises';
import { xdr, Address, Operation, TransactionBuilder, SorobanDataBuilder, Account, rpc, StrKey } from '@stellar/stellar-sdk';
import { network, submit, Keypair, friendbot } from './lib.mjs';
import { PRACTICE } from '../packages/cli/src/practice.mjs';

const DAY = 17280;
/** A transaction can pay at most 429 XLM (a 32-bit number of stroops). */
const MAX_FEE = 380e7;
/** What one Friendbot account can spend, with some left for its own reserve. */
const BUDGET = 9500e7;

const net = network('testnet');
const root = new URL('../', import.meta.url);
const days = Number(process.argv[process.argv.indexOf('--extend') + 1] ?? 0);
const extend = process.argv.includes('--extend');
if (extend && !(days > 0 && days <= 170)) throw new Error('--extend needs a number of days (1 to 170)');

const text = (await Promise.all(['deploy/testnet.json', 'fixtures/demo/releases.json'].map((f) => readFile(new URL(f, root), 'utf8').catch(() => '')))).join('\n') + JSON.stringify([PRACTICE, net.verifier, net.accountWasm]);
const contracts = [...new Set(text.match(/\bC[A-Z2-7]{55}\b/g) ?? [])].filter((c) => StrKey.isValidContract(c));
// 64 hex digits in those files are wasm hashes or transaction hashes; the network answers only for the wasms.
const hashes = [...new Set(text.match(/\b[0-9a-f]{64}\b/g) ?? [])];
const keys = [
  ...contracts.map((c) => xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: new Address(c).toScAddress(), key: xdr.ScVal.scvLedgerKeyContractInstance(), durability: xdr.ContractDataDurability.persistent }))),
  ...hashes.map((h) => xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(h, 'hex') }))),
].map((k) => k.toXDR('base64'));

/** @typedef {{ key: string, name: string, size: number, left: number }} Row */
async function rows() {
  /** @type {Row[]} */
  const out = [];
  for (let i = 0; i < keys.length; i += 150) {
    const j = await (await fetch(net.rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getLedgerEntries', params: { keys: keys.slice(i, i + 150) } }) })).json();
    for (const e of j.result.entries) {
      const b = Buffer.from(e.key, 'base64');
      out.push({ key: e.key, name: b.length === 36 ? `code ${b.subarray(-32).toString('hex').slice(0, 12)}` : StrKey.encodeContract(b.subarray(8, 40)), size: Buffer.from(e.xdr, 'base64').length, left: e.liveUntilLedgerSeq - j.result.latestLedger });
    }
  }
  return out.sort((a, b) => a.left - b.left);
}
const show = (/** @type {Row} */ r) => `${r.name}  ${r.left < 0 ? 'archived' : `${(r.left / DAY).toFixed(1)} days`}  ${r.size} bytes`;

/** Brings archived entries back, one per transaction. */
async function restore(/** @type {Row[]} */ gone) {
  if (!gone.length) return;
  const payer = Keypair.random();
  await friendbot(net, payer.publicKey());
  for (const r of gone) {
    const op = Operation.restoreFootprint({});
    const data = new SorobanDataBuilder().setReadWrite([xdr.LedgerKey.fromXDR(r.key, 'base64')]).build();
    const sim = /** @type {any} */ (await net.server.simulateTransaction(new TransactionBuilder(new Account(payer.publicKey(), '0'), { fee: '100', networkPassphrase: net.passphrase }).addOperation(op).setSorobanData(data).setTimeout(60).build()));
    if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
    const t = await submit(net, payer, op, { sorobanData: sim.transactionData.build() });
    console.log(`${r.name}: ${t.ok ? 'restored' : `failed ${t.explorer}`}`);
  }
}

/** The transaction data and fee for extending these entries to `to` ledgers from now. */
async function quote(/** @type {Row[]} */ part, /** @type {number} */ to) {
  const op = Operation.extendFootprintTtl({ extendTo: to });
  const data = new SorobanDataBuilder().setReadOnly(part.map((r) => xdr.LedgerKey.fromXDR(r.key, 'base64'))).build();
  const sim = /** @type {any} */ (await net.server.simulateTransaction(new TransactionBuilder(new Account(Keypair.random().publicKey(), '0'), { fee: '100', networkPassphrase: net.passphrase }).addOperation(op).setSorobanData(data).setTimeout(60).build()));
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  return { op, data: sim.transactionData.build(), fee: Number(sim.minResourceFee) };
}

if (extend) await restore((await rows()).filter((r) => r.left < 0));
const all = await rows();
const short = all.filter((r) => r.left < (extend ? days : 14) * DAY);
console.log(`${all.length} entries, ${short.length} with less than ${extend ? days : 14} days left`);
if (!extend) for (const r of short) console.log(show(r));
else {
  const target = days * DAY;
  const small = short.filter((r) => r.left > 0 && !r.name.startsWith('code')), code = short.filter((r) => r.left > 0 && r.name.startsWith('code'));
  /** @type {Row[][]} */
  const jobs = [...code.map((r) => [r])];
  for (let i = 0; i < small.length; i += 20) jobs.push(small.slice(i, i + 20));
  let spent = 0, failures = 0;
  // Each worker pays from its own account, so they do not wait for each other's sequence numbers.
  await Promise.all(Array.from({ length: 6 }, async () => {
    let payer = null, budget = 0;
    for (let part = jobs.shift(); part; part = jobs.shift()) {
      const from = Math.max(...part.map((r) => r.left));
      const full = await quote(part, target);
      const steps = Math.ceil(full.fee / MAX_FEE);
      for (let i = 1; i <= steps; i++) {
        const q = await quote(part, Math.round(from + ((target - from) * i) / steps));
        if (q.fee > budget) { payer = Keypair.random(); await friendbot(net, payer.publicKey()); budget = BUDGET; }
        const r = await submit(net, /** @type {any} */ (payer), q.op, { sorobanData: q.data }).catch((e) => ({ ok: false, explorer: String(e.message) }));
        if (!r.ok) { console.log(`failed: ${r.explorer}`); i--; if (++failures > 30) return; continue; }
        budget -= q.fee; spent += q.fee;
      }
      console.log(`${part.length > 1 ? `${part.length} contracts` : part[0].name}: ${days} days`);
    }
  }));
  console.log(`test XLM spent: ${Math.round(spent / 1e7)}`);
  for (const r of (await rows()).filter((x) => x.left < target - DAY)) console.log('still short:', show(r));
}
