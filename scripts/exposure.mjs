#!/usr/bin/env node
// @ts-check
/**
 * Who can replace the code of live mainnet contracts? Read-only: every answer is a simulated upgrade
 * with another project's code (packages/cli/src/who.mjs). Nothing is signed or sent.
 *
 *   node scripts/exposure.mjs C...            answers for any mainnet contract (add --testnet)
 *   node scripts/exposure.mjs                 the contracts named in the README; writes numbers.json (a minute)
 *   node scripts/exposure.mjs --census        also every contract active in the last 17,280 ledgers (about 10 minutes)
 *
 * The census prints and stores counts only, not a list of single-signer contracts.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { xdr, Address } from '@stellar/stellar-sdk';
import { network, instanceExecutable, read } from '../packages/cli/src/soroban.mjs';
import { whoCanReplace, oneSigner } from '../packages/cli/src/who.mjs';
import { planLock } from '../packages/cli/src/plan.mjs';

const args = process.argv.slice(2);
const ids = args.filter((a) => /^C[A-Z2-7]{55}$/.test(a));
const net = network(args.includes('--testnet') ? 'testnet' : 'mainnet');

/** Tokens named in the README. Each address is in the issuer's own stellar.toml, or derives from the asset it lists. */
const NAMED = [
  { token: 'PYUSD', id: 'CCCRWH6Q3FNP3I2I57BDLM5AFAT7O6OF6GKQOC6SSJNDAVRZ57SPHGU2', source: 'https://token-metadata.paxos.com/.well-known/stellar.toml', issuer: 'GDQE7IXJ4HUHV6RQHIUPRJSEZE4DRS5WY577O2FY6YQ5LVWZ7JZTU2V5' },
  { token: 'SolvBTC', id: 'CBIJBDNZNF4X35BJ4FFZWCDBSCKOP5NB4PLG4SNENRMLAPYG4P5FM6VN', source: 'https://solv.finance/.well-known/stellar.toml' },
  { token: 'deJTRSY', id: 'CBI7UCH5KGSVQRO5H4SUCZUTZABCITZLRHQQZTWL2TK4RZ72TAR6IHRV', source: 'https://centrifuge.io/.well-known/stellar.toml' },
  { token: 'deJAAA', id: 'CC64WBDGS6QQP22QTTIACYIXT3WF7BBQEYOQPLTP7GTKYY7PZ74QYGSL', source: 'https://centrifuge.io/.well-known/stellar.toml' },
  { token: 'USDC', id: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75', source: 'https://circle.com/.well-known/stellar.toml', issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN' },
];

/** Units held on Stellar: Horizon's totals for a classic asset, total_supply() for a contract token. */
async function supply(/** @type {any} */ t) {
  if (t.issuer) {
    const r = await (await fetch(`https://horizon.stellar.org/assets?asset_code=${t.token}&asset_issuer=${t.issuer}`)).json();
    const a = r._embedded.records[0];
    return Math.round(Number(a.balances.authorized) + Number(a.contracts_amount) + Number(a.liquidity_pools_amount) + Number(a.claimable_balances_amount));
  }
  const [units, decimals] = [await read(net, t.id, 'total_supply'), await read(net, t.id, 'decimals')];
  return Number(units / 10n ** BigInt(decimals));
}

async function rpc(/** @type {string} */ method, /** @type {any} */ params) {
  let last;
  for (let i = 0; i < 8; i++) {
    try {
      const j = await (await fetch(net.rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(20000) })).json();
      if (j.error) throw new Error(j.error.message);
      return j.result;
    } catch (e) { last = e; await new Promise((r) => setTimeout(r, 2000 * (i + 1))); }
  }
  throw last;
}
async function pool(/** @type {any[]} */ items, /** @type {number} */ n, /** @type {(x: any) => Promise<void>} */ fn) {
  const q = [...items];
  await Promise.all(Array.from({ length: n }, async () => { while (q.length) await fn(q.shift()); }));
}

/** Every contract that emitted an event in the last 17,280 ledgers, then the same question for each one that has its own wasm. */
async function census() {
  const end = (await rpc('getLatestLedger')).sequence - 5;
  const start = end - 17280;
  const active = new Set();
  let first = '', last = '';
  const lanes = [];
  for (let s = start; s < end; s += 360) lanes.push([s, Math.min(end, s + 360)]);
  await pool(lanes, 4, async ([s, e]) => {
    for (let cursor = null; ;) {
      const r = await rpc('getEvents', cursor ? { filters: [{ type: 'contract' }], pagination: { cursor, limit: 10000 } } : { startLedger: s, endLedger: e, filters: [{ type: 'contract' }], pagination: { limit: 10000 } });
      for (const ev of r.events) {
        if (ev.ledger >= e) return;
        active.add(ev.contractId);
        if (!first || ev.ledgerClosedAt < first) first = ev.ledgerClosedAt;
        if (ev.ledgerClosedAt > last) last = ev.ledgerClosedAt;
      }
      if (!r.events.length || r.events.at(-1).ledger >= e - 1) return;
      cursor = r.cursor;
    }
  });
  const keyOf = (/** @type {string} */ id) => xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: new Address(id).toScAddress(), key: xdr.ScVal.scvLedgerKeyContractInstance(), durability: xdr.ContractDataDurability.persistent })).toXDR('base64');
  const byKey = new Map([...active].map((id) => [keyOf(id), id]));
  const keys = [...byKey.keys()];
  const own = [];
  for (let i = 0; i < keys.length; i += 150) for (const e of (await rpc('getLedgerEntries', { keys: keys.slice(i, i + 150) })).entries) if (instanceExecutable(Buffer.from(e.xdr, 'base64')).kind === 'wasm') own.push(byKey.get(e.key));
  console.log(`${active.size} contract ids emitted events, ${own.length} of them run their own wasm`);
  const answers = /** @type {any[]} */ ([]);
  await pool(own, 6, async (id) => {
    let w = { verdict: 'unsure' };
    for (let i = 0; i < 3; i++) try { w = await whoCanReplace(net, id); break; } catch { await new Promise((r) => setTimeout(r, 2000)); }
    answers.push(w);
    if (answers.length % 100 === 0) console.log(`${answers.length} of ${own.length}`);
  });
  // For each one-signer contract: does a simulated hand-over exist, so `provenance-lock lock` can lock it as it is?
  await pool(answers.filter(oneSigner), 4, async (w) => { for (let i = 0; i < 3; i++) try { w.plan = await planLock(net, w.id, { who: w }); break; } catch { await new Promise((r) => setTimeout(r, 2000)); } });
  return tally(answers, { from: first, to: last, ledgers: [start, end] });
}

/** Counts only. */
export function tally(/** @type {any[]} */ answers, /** @type {any} */ span) {
  const one = answers.filter(oneSigner);
  const count = (/** @type {(w: any) => boolean} */ f) => answers.filter(f).length;
  return {
    ...span,
    wasm_contracts: answers.length,
    cannot_change: count((w) => w.verdict === 'fixed'),
    one_signer: one.length,
    one_signer_builds: new Set(one.map((w) => w.wasm)).size,
    one_signer_accounts: new Set(one.map((w) => w.path.authorisers[0].address)).size,
    one_signer_lockable: one.filter((w) => w.plan?.possible).length,
    one_signer_not_lockable: one.filter((w) => !w.plan?.possible).reduce((/** @type {Record<string, number>} */ m, w) => { const why = String(w.plan?.reason ?? 'not checked').replace(/ \(.*?\)|".*?"|\bG[A-Z2-7]{55}\b/g, '').split('. ')[0]; m[why] = (m[why] ?? 0) + 1; return m; }, {}),
    several_signers: count((w) => w.verdict === 'replaceable' && !oneSigner(w) && w.path.authorisers.every((/** @type {any} */ a) => a.type === 'account' && a.needed)),
    contract_decides: count((w) => w.verdict === 'replaceable' && w.path.authorisers.some((/** @type {any} */ a) => a.type === 'contract')),
    two_steps: count((w) => w.verdict === 'staged'),
    no_answer: count((w) => w.verdict === 'unsure' || (w.verdict === 'replaceable' && w.path.authorisers.some((/** @type {any} */ a) => a.type === 'account' && !a.needed))),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (ids.length) {
    for (const id of ids) console.log(JSON.stringify(await whoCanReplace(net, id), null, 1));
  } else {
    const named = [];
    for (const t of NAMED) {
      const w = await whoCanReplace(net, t.id);
      const c = w.controlled ?? w;
      const a = c.path?.authorisers?.[0];
      named.push({ token: t.token, token_contract: t.id, code_contract: c.id, call: c.path?.fn, installs: c.path?.installs, signer: a?.address, signers_needed: a?.needed, signers: a?.signers, one_signer: oneSigner(c), ledger: c.ledger, units: await supply(t), source: t.source });
      console.log(JSON.stringify(named.at(-1)));
    }
    const file = new URL('../numbers.json', import.meta.url);
    const before = JSON.parse(await readFile(file, 'utf8'));
    const done = args.includes('--census') ? await census() : before.exposure?.census;
    const numbers = JSON.parse(await readFile(file, 'utf8'));
    // The first count is the one the README and the film quote; a later one is kept beside it.
    const first = numbers.exposure?.census;
    numbers.exposure = first && args.includes('--census') ? { ...numbers.exposure, second_count: { checked_at: new Date().toISOString(), ...done } } : { checked_at: new Date().toISOString(), named, census: done, second_count: numbers.exposure?.second_count };
    await writeFile(file, JSON.stringify(numbers, null, 2) + '\n');
    if (done) console.log(JSON.stringify(done, null, 1));
  }
}
