#!/usr/bin/env node
// @ts-check
/**
 * Two vaults, one stolen key. Deploys lock-demo-vault v2.0.0 (its real attested release) twice
 * and funds each with the same testnet XLM:
 *   - "plain": its admin is the owner's key directly (how most Soroban contracts are run today);
 *   - "locked": its admin is a Provenance Account owned by the same key.
 * The thief has that key and a laptop build with withdraw_all (contracts/vault-drainer). On the
 * plain vault: upgrade succeeds and withdraw_all empties it. On the locked vault: the account
 * refuses to sign the upgrade (#31 NotStaged), and withdraw_all does not exist there. Writes the
 * transactions and balances to deploy/testnet.json "vaults".
 *   node scripts/two-vaults.mjs   (after make wasm; needs deploy/keys.testnet.json)
 */
import { readFile, writeFile } from 'node:fs/promises';
import { Asset, Address, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { network, Keypair, friendbot, ensureWasm, deploy, submit, call, read, addressScVal, releaseAsset, hashScVal } from './lib.mjs';
import { rulesScVal, callAsAccount } from '../packages/cli/src/account.mjs';

const root = new URL('../', import.meta.url);
const st = JSON.parse(await readFile(new URL('deploy/testnet.json', root), 'utf8'));
const keys = JSON.parse(await readFile(new URL('deploy/keys.testnet.json', root), 'utf8'));
const net = network('testnet');
const owner = Keypair.fromSecret(keys.admin);
const thief = Keypair.random(); // where the stolen funds go
await friendbot(net, thief.publicKey());
const XLM = Asset.native().contractId(net.passphrase);
const AMOUNT = 5_000_0000000n; // 5,000 testnet XLM in stroops
const bal = async (/** @type {string} */ id) => BigInt(await read(net, XLM, 'balance', [new Address(id).toScVal()]));

const v2 = await releaseAsset(st.demo_repo, 'v2.0.0');
const v2w = await ensureWasm(net, owner, v2.bytes);
const drainer = await ensureWasm(net, owner, await readFile(new URL('out/vault_drainer.wasm', root)));
const policy = { ...st.policy, rekorKey: Buffer.from(st.policy.rekorKey, 'hex'), ctLogKey: Buffer.from(st.policy.ctLogKey, 'hex'), fulcioKeyHash: Buffer.from(st.policy.fulcioKeyHash, 'hex') };
const account = await deploy(net, owner, st.wasm.account, [xdr.ScVal.scvBytes(owner.rawPublicKey()), addressScVal(st.guardian), addressScVal(st.verifier), rulesScVal(policy, ['upgrade'], ['set_fee'], 2, 17280)]);
const plain = await deploy(net, owner, v2w.wasmHash, [addressScVal(owner.publicKey())]);
const locked = await deploy(net, owner, v2w.wasmHash, [addressScVal(account.contractId)]);
const fund = async (/** @type {string} */ id) => submit(net, owner, call(XLM, 'transfer', addressScVal(owner.publicKey()), new Address(id).toScVal(), nativeToScVal(AMOUNT, { type: 'i128' })));
const f1 = await fund(plain.contractId), f2 = await fund(locked.contractId);
const before = { plain: (await bal(plain.contractId)).toString(), locked: (await bal(locked.contractId)).toString(), thief: (await bal(thief.publicKey())).toString() };

// The thief, holding the owner's key, does the same two things to both vaults.
const up1 = await submit(net, owner, call(plain.contractId, 'upgrade', hashScVal(drainer.wasmHash)));
const dr1 = await submit(net, owner, call(plain.contractId, 'withdraw_all', new Address(XLM).toScVal(), addressScVal(thief.publicKey())));
const up2 = await callAsAccount(net, owner, owner, { ...st, legacy: { account: account.contractId, contract: locked.contractId } }, 'upgrade', [hashScVal(drainer.wasmHash)]);
const dr2 = await submit(net, owner, call(locked.contractId, 'withdraw_all', new Address(XLM).toScVal(), addressScVal(thief.publicKey()))).catch((e) => ({ ok: false, hash: null, error: String(e).slice(0, 160) }));
const after = { plain: (await bal(plain.contractId)).toString(), locked: (await bal(locked.contractId)).toString(), thief: (await bal(thief.publicKey())).toString() };
const out = {
  at: new Date().toISOString(), xlm: XLM, amount: AMOUNT.toString(), thief: thief.publicKey(), drainer_wasm: drainer.wasmHash, vault_wasm: v2w.wasmHash,
  plain: { contract: plain.contractId, admin: owner.publicKey(), fund_tx: f1.hash, upgrade_tx: up1.hash, upgrade_ok: up1.ok, drain_tx: dr1.hash, drain_ok: dr1.ok },
  locked: { contract: locked.contractId, admin: account.contractId, fund_tx: f2.hash, upgrade_tx: up2.tx, upgrade_ok: up2.ok, upgrade_code: up2.code, drain_tx: /** @type {any} */ (dr2).hash ?? null, drain_ok: /** @type {any} */ (dr2).ok ?? false, drain_error: /** @type {any} */ (dr2).error ?? null },
  before, after,
};
st.vaults = out;
await writeFile(new URL('deploy/testnet.json', root), JSON.stringify(st, null, 1));
console.log(JSON.stringify(out, null, 1));
