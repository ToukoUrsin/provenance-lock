#!/usr/bin/env node
// @ts-check
/**
 * Saves GitHub's answers for the practice contract's repository to fixtures/practice.json, so
 * `provenance-lock practice` works for people whose address has used up GitHub's 60 requests an hour.
 *   GITHUB_TOKEN=... node scripts/save-practice.mjs
 */
import { writeFile } from 'node:fs/promises';
import { gh } from './lib.mjs';
import { PRACTICE } from '../packages/cli/src/practice.mjs';
import { findRelease } from '../packages/cli/src/lock.mjs';

const R = `/repos/${PRACTICE.repo}`;
/** @type {Record<string, any>} */
const answers = {};
const slim = (/** @type {any} */ r) => ({ tag_name: r.tag_name, assets: r.assets.map((/** @type {any} */ a) => ({ name: a.name, digest: a.digest, browser_download_url: a.browser_download_url })) });
const list = await gh(`${R}/releases?per_page=50`);
answers[`${R}/releases?per_page=50`] = list.map(slim);
const repo = await gh(R);
answers[R] = { id: repo.id, default_branch: repo.default_branch };
const newest = await findRelease(PRACTICE.repo, undefined, PRACTICE.artifact);
const rel = await gh(`${R}/releases/tags/${encodeURIComponent(newest.release)}`);
answers[`${R}/releases/tags/${encodeURIComponent(newest.release)}`] = slim(rel);
const sha = rel.assets.find((/** @type {any} */ a) => a.name === newest.name).digest.replace('sha256:', '');
const proofs = await gh(`${R}/attestations/sha256:${sha}?per_page=100`);
answers[`${R}/attestations/sha256:${sha}?per_page=100`] = { attestations: proofs.attestations.map((/** @type {any} */ a) => ({ bundle: a.bundle })) };
// The guardian compares the staged commit with the default branch. Every proof of this build names one.
for (const a of proofs.attestations) {
  const commit = JSON.parse(Buffer.from(a.bundle.dsseEnvelope.payload, 'base64').toString()).predicate.buildDefinition.resolvedDependencies[0].digest.gitCommit;
  const path = `${R}/compare/${repo.default_branch}...${commit}`;
  answers[path] = { status: (await gh(path)).status };
}
await writeFile(new URL('../fixtures/practice.json', import.meta.url), JSON.stringify({ at: new Date().toISOString().slice(0, 10), repo: PRACTICE.repo, answers }, null, 1) + '\n');
console.log(Object.keys(answers).join('\n'));
