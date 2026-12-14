#!/usr/bin/env node
// @ts-check
/**
 * Builds fixtures/bundles/: every public GitHub build attestation of a Soroban .wasm release
 * asset we can find. Discovery: repositories whose workflows use the community Soroban release
 * workflow (stellar-expert/soroban-build-workflow) or actions/attest with stellar contract build,
 * then their releases' .wasm assets, then the attestations GitHub stores for each asset digest.
 *
 *   GITHUB_TOKEN=... node scripts/fetch-bundles.mjs [--max-repos N]
 *
 * Writes one JSON file per attestation plus fixtures/index.json (counts, skips with reasons).
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { gh, attestations } from '../packages/cli/src/github.mjs';
import { pack, packedToJson, subjects, rekorKeyFromPem } from '../packages/cli/src/pack.mjs';
import { trustRoots } from '../packages/cli/src/trust.mjs';

const OUT = new URL('../fixtures/', import.meta.url);
const mi = process.argv.indexOf('--max-repos');
const maxRepos = mi > 0 ? Number(process.argv[mi + 1]) : 400;
const QUERIES = [
  '"stellar-expert/soroban-build-workflow" path:.github/workflows',
  '"stellar contract build" "actions/attest" path:.github/workflows',
  '"soroban contract build" "attest-build-provenance" path:.github/workflows',
  '"wasm32" "attest-build-provenance" soroban path:.github/workflows',
];

async function searchRepos() {
  const repos = new Set();
  for (const q of QUERIES) {
    for (let page = 1; page <= 10; page++) {
      const j = await gh(`/search/code?q=${encodeURIComponent(q)}&per_page=100&page=${page}`);
      const items = j?.items ?? [];
      for (const it of items) repos.add(it.repository.full_name);
      if (items.length < 100) break;
      await new Promise((r) => setTimeout(r, 7000)); // code search: 10 requests a minute
    }
  }
  return [...repos].sort().slice(0, maxRepos);
}

async function main() {
  await mkdir(new URL('bundles/', OUT), { recursive: true });
  const rekorPem = await (await fetch('https://rekor.sigstore.dev/api/v1/log/publicKey')).text();
  await writeFile(new URL('rekor.json', OUT), JSON.stringify({ source: 'https://rekor.sigstore.dev/api/v1/log/publicKey', pem: rekorPem, sec1_hex: rekorKeyFromPem(rekorPem).toString('hex') }, null, 1));
  const t = await trustRoots();
  await writeFile(new URL('trust.json', OUT), JSON.stringify({ source: t.source, rekor_key_hex: t.rekorKey.toString('hex'), ct_log_key_hex: t.ctLogKey.toString('hex'), fulcio_key_hash_hex: t.fulcioKeyHash.toString('hex') }, null, 1));
  const repos = await searchRepos();
  const stats = { fetched_at: new Date().toISOString(), repos_searched: repos.length, wasm_assets: 0, assets_with_digest: 0, assets_hashed_here: 0, attested_assets: 0, bundles: 0, packed: 0, skipped: /** @type {Record<string, number>} */ ({}), repos_with_bundles: 0 };
  const files = [];
  for (const repo of repos) {
    const meta = await gh(`/repos/${repo}`);
    if (!meta || meta.private) continue;
    const releases = (await gh(`/repos/${repo}/releases?per_page=100`)) ?? [];
    const seen = new Set();
    let got = 0;
    for (const rel of releases) {
      for (const a of rel.assets ?? []) {
        if (!a.name.endsWith('.wasm')) continue;
        stats.wasm_assets++;
        let digest = (a.digest ?? '').replace(/^sha256:/, '');
        if (digest) stats.assets_with_digest++;
        else {
          // Releases from before GitHub added asset digests: hash the file ourselves.
          if (a.size > 2_000_000) continue;
          const buf = Buffer.from(await (await fetch(a.browser_download_url)).arrayBuffer());
          digest = createHash('sha256').update(buf).digest('hex');
          stats.assets_hashed_here++;
        }
        if (seen.has(digest)) continue;
        seen.add(digest);
        const bundles = await attestations(repo, digest);
        if (bundles.length) stats.attested_assets++;
        bundles.forEach((b, i) => {
          stats.bundles++;
          try {
            const p = pack(b);
            if (!subjects(p).some((s) => s.sha256 === digest)) throw new Error('subject does not name the asset');
            const pt = JSON.parse(p.payload.toString('utf8')).predicateType;
            if (pt !== 'https://slsa.dev/provenance/v1') throw new Error(`not build provenance (${pt})`);
            const name = `${repo.replace('/', '__')}__${digest.slice(0, 16)}__${i}.json`;
            files.push(writeFile(new URL(`bundles/${name}`, OUT), JSON.stringify({ repo, repo_id: String(meta.id), release: rel.tag_name, asset: a.name, asset_url: a.browser_download_url, wasm_sha256: digest, packed: packedToJson(p) })));
            stats.packed++;
            got++;
          } catch (e) {
            const why = String(/** @type {Error} */ (e).message);
            stats.skipped[why] = (stats.skipped[why] ?? 0) + 1;
          }
        });
      }
    }
    if (got) stats.repos_with_bundles++;
    process.stderr.write(`${repo}: ${got} bundles\n`);
  }
  await Promise.all(files);
  await writeFile(new URL('index.json', OUT), JSON.stringify(stats, null, 1));
  console.log(JSON.stringify(stats));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
