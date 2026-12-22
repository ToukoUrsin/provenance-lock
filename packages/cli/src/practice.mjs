// @ts-check
/**
 * A contract to practise on: a real project's build on testnet, owned by a key you just made.
 *
 * It is an older build of RedStone's price-feed adapter. RedStone's repository has released newer
 * ones since, each with GitHub's proof, so the whole path can be walked without a repository of
 * your own. The code is already on testnet; this only makes a new contract from it. RedStone is
 * not involved in this project.
 */
import { Keypair, Address } from '@stellar/stellar-sdk';
import { friendbot, deploy, submit, call } from './soroban.mjs';

export const PRACTICE = {
  repo: 'redstone-finance/redstone-public-contracts',
  artifact: 'redstone-adapter_v',
  /** The build of 23 September 2025, commit 9ba996c6. */
  wasm: '41bcf82b614b6c52747619648b6d71545f27eba6590ed12c61f1d07273e20160',
};

/** Two funded testnet keys and the contract, with the first key as its owner. */
export async function practiceContract(/** @type {import('./soroban.mjs').Net} */ net) {
  const admin = Keypair.random(), guardian = Keypair.random();
  await Promise.all([friendbot(net, admin.publicKey()), friendbot(net, guardian.publicKey())]);
  const d = await deploy(net, admin, PRACTICE.wasm);
  const init = await submit(net, admin, call(d.contractId, 'init', new Address(admin.publicKey()).toScVal()));
  if (!init.ok) throw new Error(`could not set the owner: ${init.explorer}`);
  return { admin, guardian, contract: d.contractId, tx: d.hash, explorer: `${net.explorer}/contract/${d.contractId}` };
}
