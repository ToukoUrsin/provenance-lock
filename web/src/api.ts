export type State = {
  network: string;
  explorer: string;
  fleet: string;
  verifier: string;
  admin: string;
  guardian: string;
  demoRepo: string;
  policy: { repoId: string; refPrefix: string; workflowPrefix: string };
  delayLedgers: number;
  version: string;
  current: string;
  members: string[];
  pointing: number;
  upgrades: number;
  sample: { id: string; version: string | null };
  installed: { tag: string; commit: string | null; workflow: string };
  releases: string[];
  next: string | null;
  pending: { readyAt: number } | null;
  foreign: { repo: string; release: string } | null;
  canAct: boolean;
  resetting?: boolean;
  upgradeDelay: number;
  reflector: { oracle: string; account: string; backdoor: string; staged: string; upgrade: string; before: number; after: number } | null;
  legacy: { contract: string; account: string; delay: number; allowed: string[]; version?: string; fee?: number; admin?: string; error?: string } | null;
  numbers: Record<string, any>;
  log: { at: string; kind: string; tx?: string; error: string | null; ok: boolean; tag: string | null }[];
};

export async function getState(): Promise<State> {
  const r = await fetch('/api/state');
  if (!r.ok) throw new Error((await r.json()).error ?? r.statusText);
  return r.json();
}

export async function act(kind: string): Promise<any> {
  const r = await fetch('/api/act', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind }) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? r.statusText);
  return j;
}

export async function check(id: string, network: string): Promise<any> {
  const r = await fetch(`/api/check?id=${encodeURIComponent(id.trim())}&network=${network}`);
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? r.statusText);
  return j;
}

export const short = (s: string, n = 6) => (s && s.length > 2 * n + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : s);
