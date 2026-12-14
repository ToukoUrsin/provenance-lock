#!/usr/bin/env node
// @ts-check
/** Writes fixtures/trust.json (Rekor key, CT log key, Fulcio key hash) from Sigstore's trusted_root.json. */
import { writeFile } from 'node:fs/promises';
import { trustRoots } from '../packages/cli/src/trust.mjs';
const t = await trustRoots();
await writeFile(new URL('../fixtures/trust.json', import.meta.url), JSON.stringify({ source: t.source, rekor_key_hex: t.rekorKey.toString('hex'), ct_log_key_hex: t.ctLogKey.toString('hex'), fulcio_key_hash_hex: t.fulcioKeyHash.toString('hex') }, null, 1) + '\n');
console.log(t.fulcioKeyHash.toString('hex'));
