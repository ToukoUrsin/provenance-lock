// @ts-check
/**
 * Can a deployed contract be locked without changing its code, and with which calls?
 *
 * Locking means making a Provenance Account the one that must sign the contract's upgrades. This
 * module finds the calls that do it, read-only: it picks the functions whose name and parameters
 * look like a hand-over and simulates each one on the live network. A function counts only when the
 * simulation asks for the current admin's signature and writes the new address into this contract's
 * own storage. A name alone is not enough: PYUSD's admin contract has a `set_admin` that would hand
 * over the token instead.
 */
import { createHash } from 'node:crypto';
import { xdr, Address, StrKey, scValToNative } from '@stellar/stellar-sdk';
import { whoCanReplace, simulateCall, functionsOf, wasmOf, authAddress, addressesIn, account } from './who.mjs';

const FIRST = /^(set|update|change|transfer|propose|nominate|offer|begin|start)_.*(admin|owner|governor|governance|authority)/i;
const ACCEPT = /^(accept|claim|confirm)_.*(admin|owner|governor|governance|authority)/i;
const ROLE_NAMES = ['upgrader', 'UPGRADER', 'upgrade', 'UPGRADE', 'upgrader_role', 'UPGRADER_ROLE', 'Upgrader'];
/** How long the new admin has to accept (about a day), where the contract asks for a limit. */
const ACCEPT_WITHIN = 17280;
/** An address nobody controls, standing in for a Provenance Account that does not exist yet. */
const STAND_IN = StrKey.encodeContract(createHash('sha256').update('provenance-lock stand-in').digest());

/** Functions that would let the owner's key alone walk around the lock. Never on the allow-list. */
export const isDangerous = (/** @type {string} */ fn) => FIRST.test(fn) || /role|renounce|upgrad|wasm|set_code|migrate/i.test(fn);

/** @typedef {{ possible: boolean, contract: string, reason?: string, network?: string, upgrade?: { fn: string, args: string[] }, signer?: any, steps?: Step[], accept?: string | null, unlisted?: string[], choices?: string[], who: any }} Plan */
/** @typedef {{ by: 'admin' | 'account', signer: string | null, fn: string, args: { name: string, kind: 'account' | 'signer' | 'address' | 'role' | 'until' | 'within', value?: string }[] }} Step */

const typeOf = (/** @type {any} */ i) => String(i.type.type).replace('scSpecType', '');

/** The step's arguments as contract values, with the Provenance Account's address filled in. */
export function stepArgs(/** @type {Step} */ step, /** @type {string} */ to, /** @type {number} */ ledger) {
  return step.args.map((a) => {
    if (a.kind === 'account') return new Address(to).toScVal();
    if (a.kind === 'signer') return new Address(/** @type {string} */ (step.signer)).toScVal();
    if (a.kind === 'address') return new Address(/** @type {string} */ (a.value)).toScVal();
    if (a.kind === 'role') return xdr.ScVal.scvSymbol(/** @type {string} */ (a.value));
    return xdr.ScVal.scvU32(a.kind === 'until' ? ledger + ACCEPT_WITHIN : ACCEPT_WITHIN);
  });
}

/** The first hand-over call for one function, or null when it takes something we cannot fill in. */
function handoverStep(/** @type {any} */ f, /** @type {string} */ signer) {
  const addresses = f.inputs.filter((/** @type {any} */ i) => typeOf(i) === 'Address');
  if (!addresses.length) return null;
  const target = addresses.find((/** @type {any} */ i) => /new|proposed|next|pending/i.test(String(i.name))) ?? (addresses.length === 1 ? addresses[0] : null);
  if (!target) return null;
  /** @type {Step['args']} */
  const args = [];
  for (const i of f.inputs) {
    const name = String(i.name);
    if (i === target) args.push({ name, kind: 'account' });
    else if (typeOf(i) === 'Address') args.push({ name, kind: 'signer' });
    else if (typeOf(i) === 'U32') args.push({ name, kind: /until/i.test(name) ? 'until' : 'within' });
    else return null;
  }
  return /** @type {Step} */ ({ by: 'admin', signer, fn: f.name, args });
}

/** A call on the contract's role list: grant_role, revoke_role. Parameter order differs between versions, names do not. */
function roleStep(/** @type {any} */ f, /** @type {string} */ signer, /** @type {string} */ role, /** @type {string | null} */ holder) {
  /** @type {Step['args']} */
  const args = [];
  for (const i of f.inputs) {
    const name = String(i.name);
    if (typeOf(i) === 'Symbol') args.push({ name, kind: 'role', value: role });
    else if (typeOf(i) !== 'Address') return null;
    else if (name === 'account') args.push(holder ? { name, kind: 'address', value: holder } : { name, kind: 'account' });
    else args.push({ name, kind: 'signer' });
  }
  return /** @type {Step} */ ({ by: 'admin', signer, fn: f.name, args });
}

/** Did the simulated call run, asking for `signer` and nobody else? */
function asksOnly(/** @type {any} */ sim, /** @type {string} */ signer) {
  if (sim.error) return false;
  const auth = [...new Set((sim.results?.[0]?.auth ?? []).map(authAddress))];
  return auth.length === 1 && auth[0] === signer;
}

/** ... and did it store `to` in this contract's own storage? */
function storesAddress(/** @type {any} */ sim, /** @type {string} */ id, /** @type {string} */ to, /** @type {string} */ signer) {
  if (!asksOnly(sim, signer)) return false;
  const own = StrKey.decodeContract(id), raw = StrKey.decodeContract(to);
  // LedgerKey::ContractData starts with two u32 tags, then the contract's 32-byte id.
  return (sim.stateChanges ?? []).some((/** @type {any} */ c) => c.after && Buffer.from(c.key, 'base64').subarray(8, 40).equals(own) && Buffer.from(c.after, 'base64').includes(raw));
}

const show = (/** @type {Step} */ s) => `${s.fn}(${s.args.map((a) => (a.kind === 'account' ? 'the account' : a.kind === 'role' ? a.value : a.kind === 'address' ? `${a.value?.slice(0, 5)}…${a.value?.slice(-4)}` : a.name)).join(', ')})`;
/** The plan's calls in words, for the command line and the site. */
export const describe = (/** @type {Step[]} */ steps) => steps.map((s) => ({ call: show(s), signedBy: s.by === 'admin' ? s.signer : 'the Provenance Account' }));

/**
 * @param {import('./soroban.mjs').Net} net @param {string} id a contract address
 * @param {{ who?: any, to?: string, handoverFn?: string }} [o] who: an answer from whoCanReplace, to save asking again;
 *   to: the Provenance Account, once it exists
 * @returns {Promise<Plan>}
 */
export async function planLock(net, id, o = {}) {
  const to = o.to ?? STAND_IN;
  let who = o.who ?? (await whoCanReplace(net, id));
  if (who.verdict === 'builtin' && who.controlled) who = who.controlled;
  const contract = who.id;
  const no = (/** @type {string} */ reason) => ({ contract, possible: false, reason, who });
  if (who.verdict === 'missing') return no('There is no contract at this address.');
  if (who.verdict === 'builtin') return no("It is a token built into Stellar: its code cannot be replaced, so there is nothing to lock.");
  if (who.verdict === 'fixed') return no('Its code can never change, so there is nothing to lock.');
  if (who.verdict === 'shared') return no('It runs shared code (CAP-85). Lock the contract that owns that code.');
  if (who.verdict === 'staged') return no('Its code changes in two steps of its own. The lock covers contracts that upgrade in one call.');
  if (who.verdict !== 'replaceable') return no(`We could not simulate its upgrade. ${who.reason ?? ''}`.trim());
  if (who.path.authorisers.length !== 1) return no('Several parties sign its upgrade. The lock replaces one admin.');
  const upgrader = who.path.authorisers[0];
  if (upgrader.type === 'contract') return no(upgrader.address === contract ? 'The contract signs its own upgrades. Its own rule would have to change.' : 'Another contract signs its upgrades. That contract would have to hand the role over.');

  const fns = functionsOf(/** @type {Buffer} */ (await wasmOf(net, who.wasm)));
  const byName = (/** @type {string} */ n) => fns.find((/** @type {any} */ f) => f.name === n);
  const up = byName(who.path.fn);
  if (typeOf(up.inputs[0]) !== 'BytesN' || up.inputs.slice(1).some((/** @type {any} */ i) => typeOf(i) !== 'Address')) return no(`${up.name} takes more than the new code's hash and an address, which the lock cannot check.`);
  const ask = async (/** @type {string} */ fn, /** @type {xdr.ScVal[]} */ args = []) => { const r = await simulateCall(net, contract, fn, args).catch(() => null); return r?.results?.[0]?.xdr ? scValToNative(xdr.ScVal.fromXDR(r.results[0].xdr, 'base64')) : undefined; };

  /** @type {Step[]} */
  const steps = [];
  let admin = upgrader.address;
  // Contracts with a role list: the upgrade may ask for a role instead of the admin.
  if (byName('has_role') && byName('grant_role') && byName('revoke_role') && up.inputs.length > 1) {
    let role = null;
    for (const r of ROLE_NAMES) {
      const has = await ask('has_role', [new Address(upgrader.address).toScVal(), xdr.ScVal.scvSymbol(r)]);
      if (has !== undefined && has !== null && has !== false) { role = r; break; }
    }
    if (role) {
      const owner = byName('get_admin') ? addressesIn(await ask('get_admin') ?? null)[0] : null;
      if (!owner) return no(`Its "${role}" role decides who upgrades, and we could not read who hands that role out.`);
      admin = owner;
      if (byName('get_role_admin') && (await ask('get_role_admin', [xdr.ScVal.scvSymbol(role)]))) return no(`Another role hands out its "${role}" role, so moving the admin would not close it.`);
      const holders = [];
      const n = Number((await ask('get_role_member_count', [xdr.ScVal.scvSymbol(role)])) ?? 0);
      if (!n) return no(`We could not list who holds its "${role}" role.`);
      for (let i = 0; i < n; i++) holders.push(String(await ask('get_role_member', [xdr.ScVal.scvSymbol(role), xdr.ScVal.scvU32(i)])));
      const grant = roleStep(byName('grant_role'), admin, role, null);
      if (!grant || !storesAddress(await simulateCall(net, contract, grant.fn, stepArgs(grant, to, who.ledger)), contract, to, admin)) return no(`Its admin could not hand the "${role}" role to a new address in simulation.`);
      steps.push(grant);
      for (const h of holders.filter((h) => h !== to)) {
        const revoke = roleStep(byName('revoke_role'), admin, role, h);
        if (!revoke || !asksOnly(await simulateCall(net, contract, revoke.fn, stepArgs(revoke, to, who.ledger)), admin)) return no(`Its admin could not take the "${role}" role from ${h} in simulation.`);
        steps.push(revoke);
      }
    }
  }

  // The admin itself: one call, or an offer the new admin has to accept.
  const found = [];
  for (const f of fns.filter((/** @type {any} */ f) => (o.handoverFn ? f.name === o.handoverFn : FIRST.test(f.name)))) {
    const step = handoverStep(f, admin);
    if (step && storesAddress(await simulateCall(net, contract, step.fn, stepArgs(step, to, who.ledger)).catch((e) => ({ error: String(e) })), contract, to, admin)) found.push(step);
  }
  if (!found.length) return no('It has no call that hands its admin role to another address. It needs one ordinary upgrade that adds the check (or such a call) first.');
  if (found.length > 1) return { ...no(`More than one call hands a role over (${found.map((s) => s.fn).join(', ')}). Name the right one with --handover-fn.`), choices: found.map((s) => s.fn) };
  steps.push(found[0]);
  const stem = /admin|owner|governor|governance|authority/i.exec(found[0].fn)?.[0].toLowerCase() ?? '';
  const accept = fns.find((/** @type {any} */ f) => !f.inputs.length && ACCEPT.test(f.name) && f.name.toLowerCase().includes(stem));
  if (accept) steps.push({ by: 'account', signer: null, fn: accept.name, args: [] });

  const signer = await account(net, admin);
  // Functions that return nothing usually change something. The owner should see which ones the account will refuse.
  const returnsNothing = (/** @type {any} */ f) => !f.outputs.length || /"scSpecTypeVoid"/.test(JSON.stringify(f.outputs[0]?.result?.okType ?? ''));
  const used = new Set([up.name, ...steps.map((s) => s.fn)]);
  const unlisted = fns.filter((/** @type {any} */ f) => returnsNothing(f) && !f.name.startsWith('__') && !used.has(f.name) && !isDangerous(f.name)).map((/** @type {any} */ f) => f.name);
  return { contract, possible: true, network: net.name, upgrade: { fn: up.name, args: up.inputs.map((/** @type {any} */ i) => typeOf(i)) }, signer, steps, accept: accept?.name ?? null, unlisted, who };
}

/** The command that locks this contract, or on mainnet the one that prints its plan. */
export function lockCommand(/** @type {string} */ network, /** @type {string} */ contract, /** @type {string | null} */ repo = null) {
  return network === 'mainnet'
    ? `npx provenance-lock lock --network mainnet --contract ${contract}`
    : `npx provenance-lock lock --contract ${contract} --repo ${repo ?? 'OWNER/REPO'} --guardian G...`;
}
