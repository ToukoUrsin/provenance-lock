#!/usr/bin/env node
// @ts-check
/** Runs the demo's attacks once against the testnet fleet and prints the failed transactions. */
import { readFile } from 'node:fs/promises';
import { network, Keypair } from './lib.mjs';
import { demo } from '../packages/cli/src/demo.mjs';

const root = new URL('../', import.meta.url);
const st = JSON.parse(await readFile(new URL('deploy/testnet.json', root), 'utf8'));
const keys = JSON.parse(await readFile(new URL('deploy/keys.testnet.json', root), 'utf8'));
const foreign = JSON.parse(await readFile(new URL(`fixtures/bundles/${process.argv[2] || (await pickForeign())}`, root), 'utf8'));
const d = demo(network('testnet'), Keypair.fromSecret(keys.admin), Keypair.fromSecret(keys.guardian), st, { foreign });
const which = process.argv[3] ?? 'all';
const out = {};
for (const k of ['attackBackdoor', 'attackForge', 'attackForeign', 'attackDowngrade', 'attackPolicy', 'attackInsider', 'installNext']) {
  if (which !== 'all' && which !== k) continue;
  out[k] = await d[k]();
}
console.log(JSON.stringify(out, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 1));

async function pickForeign() {
  const { readdir } = await import('node:fs/promises');
  const names = (await readdir(new URL('fixtures/bundles/', root))).sort();
  return names.find((n) => n.startsWith('reflector-network__')) ?? names[0];
}
