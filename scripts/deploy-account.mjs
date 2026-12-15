#!/usr/bin/env node
// @ts-check
/**
 * Adds the Provenance Account demo to an existing testnet deployment (deploy/testnet.json):
 * the account (owner = the demo's admin key, same guardian, same verifier and policy, delay 2
 * ledgers) and an ordinary upgradeable contract (lock-demo-vault v2.0.0) whose admin is it.
 *   node scripts/deploy-account.mjs
 */
import { readFile, writeFile } from 'node:fs/promises';
import { network, Keypair, ensureWasm, deploy, addressScVal, releaseAsset } from './lib.mjs';
import { rulesScVal } from '../packages/cli/src/account.mjs';
import { xdr } from '@stellar/stellar-sdk';

const root = new URL('../', import.meta.url);
const st = JSON.parse(await readFile(new URL('deploy/testnet.json', root), 'utf8'));
const keys = JSON.parse(await readFile(new URL('deploy/keys.testnet.json', root), 'utf8'));
const net = network('testnet');
const owner = Keypair.fromSecret(keys.admin);
const policy = { ...st.policy, rekorKey: Buffer.from(st.policy.rekorKey, 'hex'), ctLogKey: Buffer.from(st.policy.ctLogKey, 'hex'), fulcioKeyHash: Buffer.from(st.policy.fulcioKeyHash, 'hex') };
const accWasm = await ensureWasm(net, owner, await readFile(new URL('out/provenance_account.wasm', root)).catch(() => readFile(new URL('target/wasm32v1-none/release/provenance_account.wasm', root))));
const account = await deploy(net, owner, accWasm.wasmHash, [
  xdr.ScVal.scvBytes(owner.rawPublicKey()), addressScVal(st.guardian), addressScVal(st.verifier), rulesScVal(policy, ['upgrade'], ['set_fee'], 2, 17280),
]);
const v2 = await releaseAsset(st.demo_repo, 'v2.0.0');
const v2w = await ensureWasm(net, owner, v2.bytes);
const legacy = await deploy(net, owner, v2w.wasmHash, [addressScVal(account.contractId)]);
st.wasm.account = accWasm.wasmHash;
st.legacy = { account: account.contractId, contract: legacy.contractId, deployed_at: new Date().toISOString(), txs: { account: account.hash, contract: legacy.hash }, delay: 2, rules_delay: 17280, upgrade_fns: ['upgrade'], allowed_fns: ['set_fee'] };
await writeFile(new URL('deploy/testnet.json', root), JSON.stringify(st, null, 1));
console.log(JSON.stringify(st.legacy));
