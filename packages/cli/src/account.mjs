// @ts-check
/**
 * Provenance Account client: sign calls as the account (its owner's ed25519 key signs the
 * Soroban authorization payload) and run the demo against an ordinary upgradeable contract
 * whose admin is the account.
 */
import { xdr, Address, Operation, TransactionBuilder, SorobanDataBuilder, rpc, BASE_FEE, scValToNative, nativeToScVal, authorizeEntry, humanizeEvents } from '@stellar/stellar-sdk';

/** The account's own error code from a failed transaction's diagnostic events. */
async function accountErrorCode(/** @type {any} */ net, /** @type {string} */ h) {
  try {
    const t = /** @type {any} */ (await net.server.getTransaction(h));
    for (const ev of humanizeEvents(t.diagnosticEventsXdr ?? [])) {
      for (const top of /** @type {any[]} */ (ev.topics ?? [])) if (top && top.type === 'contract' && typeof top.code === 'number') return top.code;
    }
  } catch {}
  return null;
}
import { submit, contractErrorCode, call, hashScVal, bundleScVal, ledgerEntriesRaw, instanceExecutable, read, policyScVal, deploy } from './soroban.mjs';

const sym = (/** @type {string} */ s) => xdr.ScVal.scvSymbol(s);

/** The same from a simulation: the error event that this account's contract raised. */
function simulatedErrorCode(/** @type {any} */ sim, /** @type {string} */ account) {
  for (const e of JSON.parse(JSON.stringify(sim.events ?? []))) {
    if (e.event?.contract_id !== account) continue;
    for (const t of e.event.body?.v0?.topics ?? []) if (typeof t.error?.contract === 'number') return t.error.contract;
  }
  return null;
}

/** Sets the account's signature (its owner's ed25519 key over the auth payload) on entries that name it. */
export async function signAsAccount(/** @type {any} */ net, /** @type {any[]} */ entries, /** @type {string} */ account, /** @type {any} */ ownerKp, /** @type {string=} */ desc) {
  const what = (/** @type {any} */ e) => { try { const inv = typeof e.rootInvocation === 'function' ? e.rootInvocation() : e.rootInvocation; const fn = typeof inv.function === 'function' ? inv.function() : inv.function; const f = typeof fn.contractFn === 'function' ? fn.contractFn() : fn.value(); const name = f.functionName().toString(); const to = Address.fromScAddress(f.contractAddress()).toString(); const sub = (typeof inv.subInvocations === 'function' ? inv.subInvocations() : []).length; return `${name} on ${to.slice(0, 5)}…${to.slice(-4)}${sub ? ` (+${sub} inner call)` : ''}`; } catch { return 'a contract call'; } };
  const latest = (await net.server.getLatestLedger()).sequence;
  const out = [];
  for (const e of entries) {
    if (e.credentials?.type === 'sorobanCredentialsSourceAccount') { out.push(e); continue; }
    try {
      out.push(await authorizeEntry(e, async (/** @type {any} */ pre, /** @type {Uint8Array} */ payload) => ({
        signatureScVal: xdr.ScVal.scvMap([new xdr.ScMapEntry({ key: sym('signature'), val: xdr.ScVal.scvBytes(Buffer.from(await ownerKp.sign(Buffer.from(payload), desc ?? what(e), pre))) })]),
        address: account,
      }), latest + 100, net.passphrase, account));
    } catch (err) {
      if (String(err).includes('no credential node')) out.push(e); else throw err;
    }
  }
  return out;
}

/** The nonce of the account's credential in a signed entry (for the nonce ledger key). */
function nonceOf(/** @type {any} */ e) {
  const v = e.credentials?.value ?? e.credentials;
  return v?.nonce ?? v?.address?.nonce ?? v?.signers?.[0]?.nonce;
}

const instanceKey = (/** @type {string} */ id) =>
  xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: new Address(id).toScAddress(), key: xdr.ScVal.scvLedgerKeyContractInstance(), durability: xdr.ContractDataDurability.persistent }));
const codeKey = (/** @type {string} */ hex) => xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(hex, 'hex') }));

/**
 * Calls target.fn(args) with the account as the authorizing admin. If the account refuses, the
 * call is still submitted (fixed footprint) so the refusal is a failed transaction on-chain;
 * with `land: false` nothing is sent and the refusal is only returned.
 * @returns {Promise<any>}
 */
export async function callAsAccount(/** @type {any} */ net, /** @type {any} */ feeKp, /** @type {any} */ ownerKp, /** @type {any} */ st, /** @type {string} */ fn, /** @type {xdr.ScVal[]} */ args, { land = true } = {}) {
  const target = st.legacy.contract, account = st.legacy.account;
  const src = await net.server.getAccount(feeKp.publicKey());
  const op0 = Operation.invokeContractFunction({ contract: target, function: fn, args });
  const rec = await net.server.simulateTransaction(new TransactionBuilder(src, { fee: BASE_FEE, networkPassphrase: net.passphrase }).addOperation(op0).setTimeout(60).build());
  if (rpc.Api.isSimulationError(rec)) throw new Error(`recording simulation failed: ${rec.error}`);
  const auth = await signAsAccount(net, /** @type {any} */ (rec).result.auth, account, ownerKp, `${fn}(…) on ${target.slice(0, 5)}…${target.slice(-4)}, as its admin`);
  const op = Operation.invokeContractFunction({ contract: target, function: fn, args, auth });
  const tx = new TransactionBuilder(await net.server.getAccount(feeKp.publicKey()), { fee: BASE_FEE, networkPassphrase: net.passphrase }).addOperation(op).setTimeout(120).build();
  const sim = await net.server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationError(sim)) {
    const r = await submit(net, feeKp, op);
    return { ok: r.ok, tx: r.hash, explorer: r.explorer, status: r.status };
  }
  const code = contractErrorCode(sim.error) ?? simulatedErrorCode(sim, account);
  if (!land) return { ok: false, code, simError: String(sim.error).slice(0, 300) };
  // Land the refusal: what the call itself touches (from the recording), plus what the account's own check reads.
  const nonce = nonceOf(auth.find((/** @type {any} */ e) => e.credentials?.type !== 'sorobanCredentialsSourceAccount') ?? auth[0]);
  const stagedKey = xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: new Address(account).toScAddress(), key: xdr.ScVal.scvVec([sym('Staged'), new Address(target).toScVal()]), durability: xdr.ContractDataDurability.persistent }));
  const nonceKey = xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: new Address(account).toScAddress(), key: xdr.ScVal.scvLedgerKeyNonce(new xdr.ScNonceKey({ nonce })), durability: xdr.ContractDataDurability.temporary }));
  const touched = /** @type {any} */ (rec).transactionData;
  const id = (/** @type {xdr.LedgerKey} */ k) => k.toXDR('base64');
  const write = new Map([...touched.getReadWrite(), nonceKey].map((k) => [id(k), k]));
  const readOnly = new Map([...touched.getReadOnly(), instanceKey(target), codeKey(await currentCode(net, target)), instanceKey(account), codeKey(st.wasm.account), stagedKey].filter((k) => !write.has(id(k))).map((k) => [id(k), k]));
  const data = new SorobanDataBuilder()
    .setFootprint([...readOnly.values()], [...write.values()])
    .setResources(60_000_000, 120_000, 4_000).setResourceFee(20_000_000).build();
  const r = await submit(net, feeKp, op, { sorobanData: data });
  return { ok: r.ok, tx: r.hash, explorer: r.explorer, status: r.status, code: code ?? (await accountErrorCode(net, r.hash)), simError: String(sim.error).slice(0, 300) };
}

/** The wasm hash an ordinary contract runs now. */
export async function currentCode(/** @type {any} */ net, /** @type {string} */ id) {
  const [e] = await ledgerEntriesRaw(net, [instanceKey(id)]);
  const x = instanceExecutable(e.data);
  if (x.kind !== 'wasm') throw new Error('not a wasm contract');
  return /** @type {string} */ (x.wasm);
}

/** #[contracttype] Rules for the account. */
export function rulesScVal(/** @type {any} */ policy, /** @type {string[]} */ upgradeFns, /** @type {string[]} */ allowedFns, /** @type {number} */ delay, /** @type {number} */ rulesDelay) {
  const entries = { allowed_fns: xdr.ScVal.scvVec(allowedFns.map(sym)), delay: nativeToScVal(delay, { type: 'u32' }), policy: policyScVal(policy), rules_delay: nativeToScVal(rulesDelay, { type: 'u32' }), upgrade_fns: xdr.ScVal.scvVec(upgradeFns.map(sym)) };
  return xdr.ScVal.scvMap(Object.keys(entries).sort().map((k) => new xdr.ScMapEntry({ key: sym(k), val: /** @type {any} */ (entries)[k] })));
}

/**
 * Deploys a Provenance Account owned by ownerPub and an ordinary upgradeable contract whose admin
 * is that account. The policy is the fleet's; fees come from feeKp.
 */
export async function deployAccount(/** @type {any} */ net, /** @type {any} */ feeKp, /** @type {any} */ st, /** @type {Uint8Array} */ ownerPub, /** @type {string} */ contractWasm) {
  const policy = { ...st.policy, rekorKey: Buffer.from(st.policy.rekorKey, 'hex'), ctLogKey: Buffer.from(st.policy.ctLogKey, 'hex'), fulcioKeyHash: Buffer.from(st.policy.fulcioKeyHash, 'hex') };
  const account = await deploy(net, feeKp, st.wasm.account, [
    xdr.ScVal.scvBytes(Buffer.from(ownerPub)), new Address(st.guardian).toScVal(), new Address(st.verifier).toScVal(), rulesScVal(policy, ['upgrade'], ['set_fee'], 2, 17280),
  ]);
  const contract = await deploy(net, feeKp, contractWasm, [new Address(account.contractId).toScVal()]);
  return { account: account.contractId, contract: contract.contractId, txs: { account: account.hash, contract: contract.hash } };
}

/** The demo's actions against the ordinary contract whose admin is the account. */
export function legacyDemo(/** @type {any} */ net, /** @type {any} */ ownerKp, /** @type {any} */ guardianKp, /** @type {any} */ st, /** @type {(tag: string) => Promise<any>} */ release, /** @type {() => Promise<{tag: string, v: number[]}[]>} */ releases, /** @type {(tag: string, installed?: string) => Promise<{approve: boolean, reason: string}>} */ reviewTag, /** @type {any} */ feeKp = ownerKp) {
  const target = () => st.legacy.contract;
  const version = async () => String(await read(net, target(), 'version'));
  const why = (/** @type {any} */ r) => {
    const name = r.code ? /** @type {any} */ (ACCOUNT_ERRORS)[r.code] ?? null : null;
    if (!name && !r.ok && /Error\(Auth, InvalidAction\)|Crypto/.test(String(r.simError ?? ''))) return { ...r, error: 'BadSignature', why: 'The signature does not match the account owner key, so the account refused to sign.' };
    return { ...r, error: name, why: name ? /** @type {any} */ (ACCOUNT_WHY)[name] : r.simError };
  };
  return {
    version,
    /** The stolen owner key asks the account to sign an upgrade to the backdoor. */
    async backdoor() { return { kind: 'legacy-backdoor', ...why(await callAsAccount(net, feeKp, ownerKp, st, 'upgrade', [hashScVal(st.wasm.backdoor)])) }; },
    /** The stolen owner key tries to hand the admin role to the thief. */
    async handover() { return { kind: 'legacy-handover', ...why(await callAsAccount(net, feeKp, ownerKp, st, 'set_admin', [new Address(feeKp.publicKey()).toScVal()])) }; },
    /** An everyday admin action on the allow-list. */
    async fee() {
      const now = Number(await read(net, target(), 'fee').catch(() => -1));
      let fee = 10 + Math.floor(Math.random() * 40);
      if (fee === now) fee = now >= 49 ? 10 : now + 1;
      const r = await callAsAccount(net, feeKp, ownerKp, st, 'set_fee', [nativeToScVal(fee, { type: 'u32' })]);
      return { kind: 'legacy-fee', ...(r.ok ? { fee } : { error: r.code ? undefined : 'BadSignature', why: 'The signature does not match the account owner key, so the account refused.' }), ...r };
    },
    /** A hacked laptop pushes v99.0.0 from an unmerged commit: attested, staged, reviewed, vetoed. */
    async insider() {
      const s0 = await read(net, st.legacy.account, 'staged', [new Address(target()).toScVal()]).catch(() => null);
      if (s0) await submit(net, guardianKp, call(st.legacy.account, 'veto', new Address(target()).toScVal()));
      const { asset, packed } = await release('v99.0.0');
      const { ensureWasm } = await import('./index.mjs');
      await ensureWasm(net, feeKp, await asset.load());
      const staged = await stageOnAccount(net, feeKp, ownerKp, st, asset.sha256, packed);
      if (!staged.ok) return { kind: 'legacy-insider', ok: false, staged };
      // The thief asks the account to sign the upgrade once the delay is over, with no approval: refused.
      const readyAt = staged.value?.ready_at ?? 0;
      for (let i = 0; i < 40 && (await net.server.getLatestLedger()).sequence < readyAt; i++) await new Promise((r) => setTimeout(r, 1500));
      const early = why(await callAsAccount(net, feeKp, ownerKp, st, 'upgrade', [hashScVal(asset.sha256)]));
      const g = await reviewTag('v99.0.0');
      const v = g.approve ? null : await submit(net, guardianKp, call(st.legacy.account, 'veto', new Address(target()).toScVal()));
      return { kind: 'legacy-insider', tag: 'v99.0.0', staged: { tx: staged.tx }, executed_without_approval: { tx: early.tx, ok: early.ok, error: early.error }, guardian: g, vetoed: v ? { tx: v.hash, ok: v.ok } : null };
    },
    /** The real way: stage the next attested release, wait out the veto window, upgrade. */
    async upgrade() {
      const cur = (await version()).split('.').map(Number);
      const next = (await releases()).find((r) => r.v[0] > cur[0] || (r.v[0] === cur[0] && (r.v[1] > cur[1] || (r.v[1] === cur[1] && r.v[2] > cur[2]))));
      if (!next) return { kind: 'legacy-upgrade', done: true, message: 'Every release is installed.' };
      const { asset, packed } = await release(next.tag);
      const { ensureWasm } = await import('./index.mjs');
      await ensureWasm(net, feeKp, await asset.load());
      const s0 = await read(net, st.legacy.account, 'staged', [new Address(target()).toScVal()]).catch(() => null);
      if (s0) await submit(net, guardianKp, call(st.legacy.account, 'veto', new Address(target()).toScVal()));
      const staged = await stageOnAccount(net, feeKp, ownerKp, st, asset.sha256, packed);
      if (!staged.ok) return { kind: 'legacy-upgrade', ok: false, staged };
      const g = await reviewTag(next.tag, `v${cur.join('.')}`);
      if (!g.approve) { const v = await submit(net, guardianKp, call(st.legacy.account, 'veto', new Address(target()).toScVal())); return { kind: 'legacy-upgrade', ok: false, guardian: g, vetoed: { tx: v.hash } }; }
      let ap = await submit(net, guardianKp, call(st.legacy.account, 'approve', new Address(target()).toScVal())).catch(() => null);
      // Confirm on-chain before asking for the upgrade signature; resubmit once if the approval did not land.
      for (let k = 0; k < 2; k++) {
        const sNow = await read(net, st.legacy.account, 'staged', [new Address(target()).toScVal()]).catch(() => null);
        if (sNow?.approved) break;
        ap = await submit(net, guardianKp, call(st.legacy.account, 'approve', new Address(target()).toScVal()));
      }
      if (!ap?.ok) { const sNow = await read(net, st.legacy.account, 'staged', [new Address(target()).toScVal()]).catch(() => null); if (!sNow?.approved) return { kind: 'legacy-upgrade', ok: false, error: 'The guardian approval did not land; try again.' }; }
      const readyAt = staged.value?.ready_at ?? 0;
      for (let i = 0; i < 40 && (await net.server.getLatestLedger()).sequence < readyAt; i++) await new Promise((r) => setTimeout(r, 1500));
      const r = await callAsAccount(net, feeKp, ownerKp, st, 'upgrade', [hashScVal(asset.sha256)]);
      return { kind: 'legacy-upgrade', tag: next.tag, staged_tx: staged.tx, approved_tx: ap?.ok ? ap.hash : null, ...r, guardian: g, version: r.ok ? await version() : null, rekor_index: packed.log_index?.toString() ?? null };
    },
  };
}

export const ACCOUNT_ERRORS = { 30: 'NotAllowed', 31: 'NotStaged', 32: 'TooEarly', 33: 'BadUpgradeCall', 34: 'NothingPending', 35: 'AlreadyPending', 36: 'NotApproved' };
export const ACCOUNT_WHY = {
  NotStaged: 'No attested release was staged for this code, so the account will not sign the upgrade.',
  NotAllowed: 'Not on the account\'s allow-list: it never signs a hand-over of the admin role.',
  TooEarly: 'The release is staged but its public veto window is still running.',
  NotApproved: 'The release is staged but the guardian has not approved it, so the account will not sign the upgrade.',
};

/** Stage a release on the account (owner-authorized self call). */
export async function stageOnAccount(/** @type {any} */ net, /** @type {any} */ feeKp, /** @type {any} */ ownerKp, /** @type {any} */ st, /** @type {string} */ wasmHex, /** @type {any} */ packed) {
  const account = st.legacy.account;
  const args = [new Address(st.legacy.contract).toScVal(), hashScVal(wasmHex), bundleScVal(packed)];
  const src = await net.server.getAccount(feeKp.publicKey());
  const op0 = Operation.invokeContractFunction({ contract: account, function: 'stage_upgrade', args });
  const rec = await net.server.simulateTransaction(new TransactionBuilder(src, { fee: BASE_FEE, networkPassphrase: net.passphrase }).addOperation(op0).setTimeout(60).build());
  if (rpc.Api.isSimulationError(rec)) return { ok: false, error: String(rec.error).slice(0, 300), code: contractErrorCode(rec.error) };
  const auth = await signAsAccount(net, /** @type {any} */ (rec).result.auth, account, ownerKp, `stage_upgrade(wasm ${wasmHex.slice(0, 8)}…) on your account`);
  const r = await submit(net, feeKp, Operation.invokeContractFunction({ contract: account, function: 'stage_upgrade', args, auth }));
  return { ok: r.ok, tx: r.hash, explorer: r.explorer, value: r.value };
}

export { call, scValToNative, nativeToScVal };
