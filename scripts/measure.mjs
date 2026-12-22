#!/usr/bin/env node
// @ts-check
/**
 * Writes numbers.json: every number the README, the site and the film show. Inputs:
 *   target/lock-core-report.json  (cargo test --release -p lock-core --test real_bundles)
 *   target/onchain-cost.json      (cargo test --release -p verifier --test onchain_cost)
 *   fixtures/                     (scripts/fetch-bundles.mjs)
 *   live: mainnet RPC (which attested wasms are deployed; the per-transaction instruction limit)
 *   deploy/testnet.json           (the demo fleet)
 *   fixtures/replay.json          (scripts/replay.mjs: real release histories replayed)
 */
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { xdr } from '@stellar/stellar-sdk';
import { network, ledgerEntriesRaw } from './lib.mjs';

const root = new URL('../', import.meta.url);
const j = async (/** @type {string} */ p) => JSON.parse(await readFile(new URL(p, root), 'utf8'));

const core = await j('target/lock-core-report.json');
const cost = await j('target/onchain-cost.json');
const fx = await j('fixtures/index.json');
const st = await j('deploy/testnet.json');
const main = network('mainnet');

// Per-transaction instruction limit, read live from mainnet's network config.
const cfgKey = xdr.LedgerKey.configSetting(new xdr.LedgerKeyConfigSetting({ configSettingId: xdr.ConfigSettingId.fromName('configSettingContractComputeV0') })).toXDR('base64');
const cfgRes = await (await fetch(main.server.serverURL.toString(), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getLedgerEntries', params: { keys: [cfgKey] } }) })).json();
// LedgerEntryData XDR: u32 type (8 = config setting), u32 setting id (1 = compute), i64 ledgerMaxInstructions, i64 txMaxInstructions, ...
const cfgRaw = Buffer.from(cfgRes.result.entries[0].xdr, 'base64');
if (cfgRaw.readUInt32BE(0) !== 8 || cfgRaw.readUInt32BE(4) !== 1) throw new Error('unexpected config entry');
const txMaxInstructions = Number(cfgRaw.readBigInt64BE(16));

/** The git ref a build ran from: Fulcio extension 1.3.6.1.4.1.57264.1.14, a DER UTF8String. */
function sourceRef(/** @type {Buffer} */ der) {
  const oid = Buffer.from([0x06, 0x0a, 0x2b, 0x06, 0x01, 0x04, 0x01, 0x83, 0xbf, 0x30, 0x01, 14]);
  const at = der.indexOf(oid) + oid.length; // OCTET STRING { UTF8String { ref } }, both shorter than 128 bytes
  const ref = der.subarray(at + 4, at + 4 + der[at + 3]).toString('utf8');
  if (at < oid.length || der[at] !== 0x04 || der[at + 2] !== 0x0c || !ref.startsWith('refs/')) throw new Error('no source ref in the certificate');
  return ref;
}
const RELEASE_TAG = /^refs\/tags\/v\d+\.\d+\.\d+$/;

// Which attested wasms are live contract code on mainnet.
const byWasm = new Map();
for (const n of (await readdir(new URL('fixtures/bundles/', root))).sort()) {
  const b = await j(`fixtures/bundles/${n}`);
  if (!byWasm.has(b.wasm_sha256)) byWasm.set(b.wasm_sha256, { repo: b.repo, release: b.release, asset: b.asset, source_ref: sourceRef(Buffer.from(b.packed.cert, 'base64')) });
}
const hashes = [...byWasm.keys()];
const live = [];
for (let i = 0; i < hashes.length; i += 100) {
  const keys = hashes.slice(i, i + 100).map((h) => xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(h, 'hex') })));
  // LedgerKey XDR for contract code: u32 type, then the 32-byte hash.
  for (const e of await ledgerEntriesRaw(main, keys)) live.push(e.key.subarray(4, 36).toString('hex'));
}
const tagged = live.filter((h) => RELEASE_TAG.test(byWasm.get(h).source_ref));
const pct = (/** @type {number} */ x) => Math.round((x / txMaxInstructions) * 1000) / 10;

const numbers = {
  measured_at: new Date().toISOString(),
  bundles: { total: core.bundles_total, verified: core.verified, repos: core.repos, skipped_no_rekor_proof: fx.skipped['bundle has no Rekor inclusion proof'] ?? 0, repos_searched: fx.repos_searched, fetched_at: fx.fetched_at },
  rejects: { swapped_wasm: core.rejects_swapped, wrong_repo: core.rejects_wrong_repo, tag_rule_correct: core.tag_rule_correct },
  fuzz: { cases: core.fuzz_cases, rejected: core.fuzz_rejected },
  forged: { attacker_key: core.forged_key_rejected, rewritten_claims: core.forged_claims_rejected, of: core.bundles_total },
  cost: {
    wasm_bytes: cost.wasm_bytes, cpu_median: cost.cpu_instructions.median, cpu_p95: cost.cpu_instructions.p95, cpu_max: cost.cpu_instructions.max,
    memory_bytes_max: cost.memory_bytes_max, tx_max_instructions: txMaxInstructions, limit_share_median: pct(cost.cpu_instructions.median), limit_share_max: pct(cost.cpu_instructions.max),
  },
  census: { attested_wasms: hashes.length, attested_live: live.length, repos_live: new Set(live.map((h) => byWasm.get(h).repo)).size, live: live.map((h) => ({ wasm: h, ...byWasm.get(h) })),
    live_release_tag: tagged.length, repos_release_tag: new Set(tagged.map((h) => byWasm.get(h).repo)).size,
    release_tag_rule: 'source ref (Fulcio OID 1.3.6.1.4.1.57264.1.14) matches refs/tags/vX.Y.Z, which the default lock policy accepts as is' },
  // Public facts the film and README cite (not measured here; sources given).
  story: {
    radiant_loss_usd_m: 50, first_contact: 'September 2024', infected_developers: 3,
    sources: ['https://cointelegraph.com/news/radiant-capital-north-korean-impersonated-ex-contractor-50-million-hack', 'https://www.securityweek.com/radiant-capital-50-million-heist-blamed-on-north-korean-hackers/'],
  },
  fleet: { network: 'testnet', contract: st.fleet, verifier: st.verifier, members: st.members.length, deployed_at: st.deployed_at },
  replay: (await j('fixtures/replay.json')).summary,
};
const old = await j('numbers.json').catch(() => ({}));
if (old.exposure) /** @type {any} */ (numbers).exposure = old.exposure; // written by scripts/exposure.mjs
await writeFile(new URL('numbers.json', root), JSON.stringify(numbers, null, 1) + '\n');
console.log(JSON.stringify({ ...numbers, census: { ...numbers.census, live: numbers.census.live.length } }, null, 1));
