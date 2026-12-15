// @ts-check
/** GitHub REST calls Provenance Lock needs: attestations by digest, release assets, repo ids. */

const API = 'https://api.github.com';

/** @param {string} path @param {{token?: string}} [o] */
export async function gh(path, o = {}) {
  const token = o.token ?? process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(path.startsWith('http') ? path : API + path, {
      headers: {
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'provenance-lock',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
    });
    if (res.status === 404) return null;
    if ((res.status === 403 || res.status === 429) && attempt < Number(process.env.GH_RETRIES ?? 4)) {
      const reset = Number(res.headers.get('x-ratelimit-reset') ?? 0) * 1000;
      const wait = Math.min(Math.max(reset - Date.now(), 2000), 65000);
      await new Promise((r) => setTimeout(r, wait));
      continue;
    }
    if (!res.ok) throw new Error(`GitHub ${res.status} on ${path}: ${(await res.text()).slice(0, 200)}`);
    return res.json();
  }
}

/** All Sigstore bundles GitHub holds for a digest in a repo (newest first). */
export async function attestations(/** @type {string} */ repo, /** @type {string} */ sha256, o = {}) {
  const j = await gh(`/repos/${repo}/attestations/sha256:${sha256}?per_page=100`, o);
  return (j?.attestations ?? []).map((/** @type {any} */ a) => a.bundle);
}

export async function repoId(/** @type {string} */ repo, o = {}) {
  const j = await gh(`/repos/${repo}`, o);
  if (!j) throw new Error(`no such repo ${repo}`);
  return String(j.id);
}
