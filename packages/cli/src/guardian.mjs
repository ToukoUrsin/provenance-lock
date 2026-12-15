// @ts-check
/**
 * The guardian's review rule: a staged release is approved only if its commit is on the
 * repository's protected default branch (where, in a real team, merging needs a reviewed pull
 * request). A tag pushed from a laptop on an unmerged commit is vetoed. Reads the answer from the
 * demo snapshot when it has one, else asks GitHub's compare API.
 */
import { gh } from './github.mjs';

/** @returns {Promise<{approve: boolean, reason: string, commit: string|null}>} */
export async function review(/** @type {string} */ repo, /** @type {string} */ tag, /** @type {any} */ snap) {
  const s = snap?.repo === repo ? snap.releases.find((/** @type {any} */ r) => r.tag === tag) : null;
  let onMain = s?.on_main;
  let commit = s?.commit ?? null;
  let def = 'main';
  if (onMain === undefined || onMain === null) {
    const meta = await gh(`/repos/${repo}`);
    def = meta?.default_branch ?? 'main';
    const cmp = await gh(`/repos/${repo}/compare/${def}...${tag}`);
    onMain = cmp ? cmp.status === 'identical' || cmp.status === 'behind' : false;
    commit = cmp?.commits?.at(-1)?.sha ?? commit;
  }
  return onMain
    ? { approve: true, reason: `${tag} is a commit on the protected ${def} branch.`, commit }
    : { approve: false, reason: `${tag} points at a commit that was never merged into ${def}: nobody reviewed it.`, commit };
}
