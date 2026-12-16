#!/usr/bin/env node
// @ts-check
/** Runs the Provenance Account demo actions once against testnet and prints the results. */
import { readFile } from 'node:fs/promises';
import { network, Keypair } from './lib.mjs';
import { legacyDemo } from '../packages/cli/src/account.mjs';
import { demoRelease, releases, demoSnapshot } from '../packages/cli/src/demo.mjs';
import { review } from '../packages/cli/src/guardian.mjs';
const root = new URL('../', import.meta.url);
const st = JSON.parse(await readFile(new URL('deploy/testnet.json', root), 'utf8'));
const keys = JSON.parse(await readFile(new URL('deploy/keys.testnet.json', root), 'utf8'));
const d = legacyDemo(network('testnet'), Keypair.fromSecret(keys.admin), Keypair.fromSecret(keys.guardian), st, (t) => demoRelease(st.demo_repo, t), async () => (await releases(st.demo_repo)).filter((r) => r.v[0] >= 2), (t, installed) => review(st.demo_repo, t, demoSnapshot, { installed }));
const which = (process.argv[2] ?? 'insider,backdoor,handover,fee,upgrade').split(',');
const out = {};
for (const k of which) { try { out[k] = await d[k](); } catch (e) { out[k] = { threw: String(e?.message ?? e).slice(0, 400) }; } }
console.log(JSON.stringify(out, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 1));
