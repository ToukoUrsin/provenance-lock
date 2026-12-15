#!/usr/bin/env node
// @ts-check
/**
 * Writes fixtures/demo/releases.json: every release of the demo repo with its asset URL, sha256 and
 * packed attestation, so the demo server never needs GitHub's API (60 unauthenticated calls an hour).
 *   GITHUB_TOKEN=... node scripts/snapshot-demo.mjs [OWNER/REPO]
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { gh } from '../packages/cli/src/github.mjs';
import { bundleFor, packedToJson } from '../packages/cli/src/index.mjs';

const repo = process.argv[2] ?? 'ToukoUrsin/lock-demo-vault';
const rel = (await gh(`/repos/${repo}/releases?per_page=100`)) ?? [];
const def = (await gh(`/repos/${repo}`))?.default_branch ?? 'main';
const out = [];
for (const r of rel) {
  const a = r.assets.find((/** @type {any} */ x) => x.name === 'vault.wasm');
  if (!a?.digest) continue;
  const sha256 = a.digest.replace(/^sha256:/, '');
  const packed = await bundleFor(repo, sha256);
  const commit = (await gh(`/repos/${repo}/commits/${r.tag_name}`))?.sha ?? null;
  // Is the release commit on the protected default branch? (what the guardian checks)
  const cmp = await gh(`/repos/${repo}/compare/${def}...${r.tag_name}`);
  const on_main = cmp ? cmp.status === 'identical' || cmp.status === 'behind' : null;
  out.push({ tag: r.tag_name, asset: a.name, asset_url: a.browser_download_url, sha256, commit, on_main, packed: packedToJson(packed) });
}
await mkdir(new URL('../fixtures/demo/', import.meta.url), { recursive: true });
await writeFile(new URL('../fixtures/demo/releases.json', import.meta.url), JSON.stringify({ repo, fetched_at: new Date().toISOString(), releases: out }, null, 1));
console.log(out.length, 'releases');
