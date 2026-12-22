// @ts-check
/**
 * The guardian's review rule. A staged release is approved only if
 *  1. its commit is on the repository's default branch (protect that branch so merging needs a
 *     reviewed pull request, and this means "someone reviewed this code"), and
 *  2. when the installed release is known, its commit is a descendant of the installed release's
 *     commit, so an old commit of main re-tagged with a higher version (an old, known-bad build)
 *     is vetoed too.
 * A tag pushed from a laptop on an unmerged commit is vetoed. Reads the answer from the demo
 * snapshot when it has one, else asks GitHub's compare API.
 */
import { gh } from './github.mjs';

/** @returns {Promise<{approve: boolean, reason: string, commit: string|null}>} */
export async function review(/** @type {string} */ repo, /** @type {string} */ tag, /** @type {any} */ snap, /** @type {{installed?: string, label?: string}} */ opts = {}) {
  const what = opts.label ?? tag;
  const rels = snap?.repo === repo ? snap.releases : null;
  const s = rels ? rels.find((/** @type {any} */ r) => r.tag === tag) : null;
  let onMain = s?.on_main;
  let commit = s?.commit ?? null;
  let def = 'main';
  /** @type {boolean|null} */ let newer = null;
  if (onMain === undefined || onMain === null) {
    const meta = await gh(`/repos/${repo}`);
    def = meta?.default_branch ?? 'main';
    const cmp = await gh(`/repos/${repo}/compare/${def}...${tag}`);
    onMain = cmp ? cmp.status === 'identical' || cmp.status === 'behind' : false;
    commit = cmp?.commits?.at(-1)?.sha ?? commit;
    if (onMain && opts.installed) {
      const c2 = await gh(`/repos/${repo}/compare/${opts.installed}...${tag}`);
      newer = c2 ? c2.status === 'ahead' : null;
    }
  } else if (onMain && opts.installed && rels) {
    // demo snapshot: main is linear, releases listed newest first
    const main = rels.filter((/** @type {any} */ r) => r.on_main !== false);
    const i = main.findIndex((/** @type {any} */ r) => r.tag === tag), j = main.findIndex((/** @type {any} */ r) => r.tag === opts.installed);
    newer = i >= 0 && j >= 0 ? i < j && main[i].commit !== main[j].commit : null;
  }
  if (!onMain) return { approve: false, reason: opts.label ? `${what} was never merged into ${def}.` : `${tag} points at a commit that was never merged into ${def}.`, commit };
  if (newer === false) return { approve: false, reason: `${what} is on ${def}, but its commit is not newer than the installed release ${opts.installed}: an old build re-tagged.`, commit };
  return { approve: true, reason: opts.label ? `${what} is merged into ${def}${newer ? `, and newer than the installed ${opts.installed}` : ''}.` : `${tag} is a commit on the default branch (${def})${newer ? `, newer than the installed ${opts.installed}` : ''}.`, commit };
}
