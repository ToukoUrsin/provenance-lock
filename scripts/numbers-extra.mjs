// Adds facts measured from committed files (no network) to numbers.json:
// bundles from outside projects (the demo repo excluded) and the two-vault result from deploy/testnet.json.
// Run: node scripts/numbers-extra.mjs
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
const root = new URL('../', import.meta.url);
const n = JSON.parse(readFileSync(new URL('numbers.json', root), 'utf8'));
const st = JSON.parse(readFileSync(new URL('deploy/testnet.json', root), 'utf8'));
const dir = new URL('fixtures/bundles/', root);
const repos = new Set(); let outside = 0, demo = 0;
for (const f of readdirSync(dir)) {
  const j = JSON.parse(readFileSync(new URL(f, dir), 'utf8'));
  if (j.repo === st.demo_repo) demo++; else { outside++; repos.add(j.repo); }
}
n.bundles = { ...n.bundles, outside, outside_repos: repos.size, demo_repo: demo };
const v = st.vaults;
if (v) n.vaults = { xlm_each: Number(v.amount) / 1e7, plain: { upgrade_ok: v.plain.upgrade_ok, drained: v.plain.drain_ok, upgrade_tx: v.plain.upgrade_tx, drain_tx: v.plain.drain_tx }, locked: { upgrade_ok: v.locked.upgrade_ok, error_code: v.locked.upgrade_code, upgrade_tx: v.locked.upgrade_tx, kept_xlm: Number(v.amount) / 1e7 } };
writeFileSync(new URL('numbers.json', root), JSON.stringify(n, null, 2) + '\n');
console.log(JSON.stringify({ bundles: n.bundles, vaults: n.vaults }));
