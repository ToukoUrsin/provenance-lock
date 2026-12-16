#!/usr/bin/env node
// @ts-check
/**
 * A real Stellar project's contract, locked without changing its code: Reflector's price-oracle
 * ("pulse") release v6.0.1, the exact wasm GitHub Actions built and attested in
 * reflector-network/reflector-contract, deployed on testnet with a Provenance Account as its admin.
 * The account's policy is the one Reflector would use: their repository, release tags, the
 * stellar-expert soroban-build-workflow, GitHub-hosted runners. Then: a backdoor upgrade is
 * refused, and Reflector's own next release (v7.1.0) is staged, reviewed and installed.
 *   GITHUB_TOKEN=... node scripts/deploy-reflector.mjs
 */
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { xdr, Address, nativeToScVal } from '@stellar/stellar-sdk';
import { network, Keypair, ensureWasm, deploy, addressScVal, packedFromJson, read, call, submit, policyScVal, hashScVal, bundleScVal } from './lib.mjs';
import { SorobanDataBuilder } from '@stellar/stellar-sdk';
import { rulesScVal, callAsAccount, stageOnAccount } from '../packages/cli/src/account.mjs';
import { review } from '../packages/cli/src/guardian.mjs';

const root = new URL('../', import.meta.url);
const st = JSON.parse(await readFile(new URL('deploy/testnet.json', root), 'utf8'));
const keys = JSON.parse(await readFile(new URL('deploy/keys.testnet.json', root), 'utf8'));
const net = network('testnet');
const owner = Keypair.fromSecret(keys.admin);
const guardian = Keypair.fromSecret(keys.guardian);
const REPO = 'reflector-network/reflector-contract';
const fx = async (/** @type {string} */ rel) => {
  const { readdir } = await import('node:fs/promises');
  for (const n of await readdir(new URL('fixtures/bundles/', root))) {
    const j = JSON.parse(await readFile(new URL('fixtures/bundles/' + n, root), 'utf8'));
    if (j.repo === REPO && j.release === rel) return j;
  }
  throw new Error('no fixture for ' + rel);
};
const v6 = await fx('v6.0.1_reflector-pulse-contract_cli27.0.0');
const v7 = await fx('v7.1.0_reflector-pulse-contract_cli28.1.0');
const beam7 = await fx('v7.1.0_reflector-beam-contract_cli28.1.0');
const bytes = async (/** @type {any} */ f) => { const b = Buffer.from(await (await fetch(f.asset_url)).arrayBuffer()); if (createHash('sha256').update(b).digest('hex') !== f.wasm_sha256) throw new Error('asset hash mismatch'); return b; };

const policy = {
  repoId: v6.repo_id, refPrefix: 'refs/tags/v',
  workflowPrefix: 'https://github.com/stellar-expert/soroban-build-workflow/.github/workflows/release.yml@',
  runnerEnv: 'github-hosted', subjectName: 'reflector-pulse-contract',
  rekorKey: Buffer.from(st.policy.rekorKey, 'hex'), ctLogKey: Buffer.from(st.policy.ctLogKey, 'hex'), fulcioKeyHash: Buffer.from(st.policy.fulcioKeyHash, 'hex'),
};
const allowed = ['config', 'set_price', 'add_assets', 'set_cache_size', 'set_history_retention_period', 'set_fee_config'];
// Verifier v3 (artifact pinned by name prefix: Reflector names carry the version after it).
const vw = await ensureWasm(net, owner, await readFile(new URL('out/verifier.wasm', root)));
const verifier3 = await deploy(net, owner, vw.wasmHash);
const account = await deploy(net, owner, st.wasm.account, [xdr.ScVal.scvBytes(owner.rawPublicKey()), addressScVal(st.guardian), addressScVal(verifier3.contractId), rulesScVal(policy, ['update_contract'], allowed, 2, 17280)]);
const w6 = await ensureWasm(net, owner, await bytes(v6));
await ensureWasm(net, owner, await bytes(v7));
const oracle = await deploy(net, owner, w6.wasmHash, []);
const R = { legacy: { contract: oracle.contractId, account: account.contractId }, wasm: { account: st.wasm.account } };
// initialise the oracle with the account as admin (an allow-listed admin call the account signs)
const sym = (/** @type {string} */ s) => xdr.ScVal.scvSymbol(s);
const map = (/** @type {Record<string, xdr.ScVal>} */ o) => xdr.ScVal.scvMap(Object.keys(o).sort().map((k) => new xdr.ScMapEntry({ key: sym(k), val: o[k] })));
const assetOther = (/** @type {string} */ s) => xdr.ScVal.scvVec([sym('Other'), sym(s)]);
const cfg = map({
  admin: new Address(account.contractId).toScVal(), assets: xdr.ScVal.scvVec([assetOther('BTC'), assetOther('ETH'), assetOther('XLM')]),
  base_asset: assetOther('USD'), cache_size: nativeToScVal(4, { type: 'u32' }), decimals: nativeToScVal(14, { type: 'u32' }),
  fee_config: xdr.ScVal.scvVec([sym('None')]), history_retention_period: nativeToScVal(86400000n, { type: 'u64' }), resolution: nativeToScVal(300000, { type: 'u32' }),
});
const init = await callAsAccount(net, owner, owner, R, 'config', [cfg]);
const out = /** @type {any} */ ({ repo: REPO, verifier: verifier3.contractId, verifier_wasm: vw.wasmHash, account: account.contractId, oracle: oracle.contractId, v6: v6.wasm_sha256, v7: v7.wasm_sha256, txs: { account: account.hash, oracle: oracle.hash, config: init.tx }, config_ok: init.ok });
out.version_before = await read(net, oracle.contractId, 'version').catch((e) => String(e).slice(0, 80));
const back = await callAsAccount(net, owner, owner, R, 'update_contract', [xdr.ScVal.scvBytes(Buffer.from(st.wasm.backdoor, 'hex'))]);
out.backdoor = { tx: back.tx, ok: back.ok, code: back.code };
// Reflector's other contract (beam), a genuine newer build from the same tag and workflow: the
// account's policy pins the pulse artifact, so the verifier refuses it (#18 WrongArtifact). Submitted
// as a transaction against the verifier with the account's own policy so the refusal is on-chain.
{
  const instanceKey = (/** @type {string} */ id) => xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: new Address(id).toScAddress(), key: xdr.ScVal.scvLedgerKeyContractInstance(), durability: xdr.ContractDataDurability.persistent }));
  const codeKey = (/** @type {string} */ h) => xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(h, 'hex') }));
  const data = new SorobanDataBuilder().setFootprint([instanceKey(verifier3.contractId), codeKey(vw.wasmHash)], []).setResources(150_000_000, 120_000, 0).setResourceFee(30_000_000).build();
  const r = await submit(net, owner, call(verifier3.contractId, 'verify', policyScVal(policy), hashScVal(beam7.wasm_sha256), bundleScVal(packedFromJson(beam7.packed))), { sorobanData: data });
  out.sibling = { tx: r.hash, ok: r.ok, release: beam7.release };
}
const staged = await stageOnAccount(net, owner, owner, R, v7.wasm_sha256, packedFromJson(v7.packed));
out.staged = { tx: staged.tx, ok: staged.ok, err: staged.error };
const claims = staged.value?.claims;
const g = await review(REPO, String(claims?.commit ?? ''), null);
out.guardian = g;
if (staged.ok && g.approve) {
  const ap = await submit(net, guardian, call(account.contractId, 'approve', new Address(R.legacy.contract).toScVal()));
  out.approved = { tx: ap.hash, ok: ap.ok };
  for (let i = 0; i < 40 && (await net.server.getLatestLedger()).sequence < (staged.value.ready_at ?? 0); i++) await new Promise((r) => setTimeout(r, 1500));
  const up = await callAsAccount(net, owner, owner, R, 'update_contract', [xdr.ScVal.scvBytes(Buffer.from(v7.wasm_sha256, 'hex'))]);
  out.upgrade = { tx: up.tx, ok: up.ok, code: up.code, sim: up.simError };
  out.version_after = await read(net, oracle.contractId, 'version').catch((e) => String(e).slice(0, 80));
}
st.reflector = out;
await writeFile(new URL('deploy/testnet.json', root), JSON.stringify(st, null, 1));
console.log(JSON.stringify(out, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 1));
