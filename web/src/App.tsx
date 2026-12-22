import { useEffect, useMemo, useRef, useState } from 'react';
import { act, check, getState, short, type State } from './api';

const REPO_URL = 'https://github.com/ToukoUrsin/provenance-lock';

/** Seconds since this mounted: real transactions take 20-80 s, so the button shows they are moving. */
function Elapsed({ hint }: { hint?: string }) {
  const [t0] = useState(() => Date.now());
  const [, tick] = useState(0);
  useEffect(() => { const id = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(id); }, []);
  return <>{` ${Math.round((Date.now() - t0) / 1000)} s`}{hint ? ` · ${hint}` : ''}</>;
}

/** The step the server is on (stage, approve, wait, switch), polled while an action runs. */
function Progress() {
  const [step, setStep] = useState('');
  useEffect(() => {
    let on = true;
    const poll = async () => {
      try { const j = await (await fetch('/api/progress')).json(); if (on) setStep(j.step ?? ''); } catch { /* keep the last step */ }
    };
    poll();
    const id = setInterval(poll, 1500);
    return () => { on = false; clearInterval(id); };
  }, []);
  return <p className="progress" role="status"><span className="spin" />{step || 'Sending a real testnet transaction'}<span className="muted"><Elapsed /></span></p>;
}

type Attack = { kind: string; title: string; detail: (s: State | null) => string };
const ATTACKS: Attack[] = [
  { kind: 'backdoor', title: 'Install my backdoor', detail: () => 'A build from your laptop with an extra withdraw_all function.' },
  { kind: 'forge', title: "Forge GitHub's certificate", detail: () => 'A look-alike certificate: your own key, every GitHub field copied.' },
  { kind: 'insider', title: 'Push a release from a hacked laptop', detail: () => 'Tag v99.0.0 on an unmerged commit. GitHub really builds and attests it.' },
  { kind: 'foreign', title: 'Borrow a real proof', detail: (s) => `A genuine GitHub attestation, from ${s?.foreign?.repo ?? 'another project'}.` },
  { kind: 'downgrade', title: 'Roll back to an older release', detail: () => 'A genuine older release, the kind with a known bug.' },
  { kind: 'policy', title: 'Change the rules', detail: () => 'Point the lock at your own repository.' },
];

const NAMES: Record<string, string> = {
  SubjectMismatch: 'No proof names this code',
  WrongRepo: 'Proof is from the wrong repository',
  Downgrade: 'Older than the installed release',
  NotFromFulcio: 'Certificate not issued by Fulcio',
  WrongArtifact: "Another contract's build",
};


function Fleet({ s, flip }: { s: State | null; flip: { from: string; to: string; at: number } | null }) {
  const n = s?.members.length ?? 200;
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!flip) return;
    let raf = 0;
    const tick = () => {
      setNow(performance.now());
      if (performance.now() - flip.at < 2600) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [flip]);
  return (
    <div className="fleet" aria-label={`${n} contracts`}>
      {Array.from({ length: n }, (_, i) => {
        const col = i % 40;
        const row = Math.floor(i / 40);
        const delay = (col + row) * 35;
        let v = s?.version ?? '';
        let old = false;
        if (flip) {
          old = now - flip.at <= delay;
          v = old ? flip.from : flip.to;
        }
        const id = s?.members[i];
        return id ? (
          <a key={i} className={`cell${old ? ' old' : ''}${flip && !old ? ' new' : ''}`} href={`${s!.explorer}/contract/${id}`} target="_blank" rel="noreferrer" title={`${id} · v${v}`} />
        ) : (
          <span key={i} className="cell ghost" />
        );
      })}
    </div>
  );
}

function Tx({ s, hash, label = 'Transaction' }: { s: State | null; hash?: string; label?: string }) {
  if (!hash || !s) return null;
  return (
    <a className="tx" href={`${s.explorer}/tx/${hash}`} target="_blank" rel="noreferrer">
      {label} {short(hash, 5)} ↗
    </a>
  );
}

function Result({ s, r }: { s: State | null; r: any }) {
  if (r.error && !r.kind && !r.tag) return <div className="result bad"><b>Could not run</b><p>{r.error}</p></div>;
  if (r.kind === 'policy')
    return (
      <div className="result wait">
        <b>Waiting in public, then cancelled</b>
        <p>The new rules could only apply after {s?.delayLedgers ?? 17280} ledgers (about a day), visible to everyone, and only with the guardian's on-chain approval. The guardian cancelled them. (In this demo the server holds the guardian key too; in real use it is a different person or multisig.)</p>
        <div className="links"><Tx s={s} hash={r.proposed?.tx} label="Proposed" /><Tx s={s} hash={r.cancelled?.tx} label="Cancelled" /></div>
      </div>
    );
  if (r.kind === 'insider')
    return (
      <div className="result wait">
        <b>Genuine build, never approved</b>
        <p>GitHub really built and signed {r.tag}, so the fleet staged it. Run without the guardian's approval, it was refused. Then the guardian vetoed it: {r.guardian?.reason}</p><p className="small muted">In this demo the server also holds the guardian key; in real use it is someone else's.</p>
        <div className="links"><Tx s={s} hash={r.staged?.tx} label="Staged" />{r.executed_without_approval?.tx && <Tx s={s} hash={r.executed_without_approval.tx} label="Run without approval: failed" />}<Tx s={s} hash={r.vetoed?.tx} label="Vetoed" /></div>
      </div>
    );
  if (r.skipped) return <div className="result"><b>Nothing to roll back to</b><p>{r.message}</p></div>;
  if (r.kind)
    return (
      <div className="result bad">
        <b>Refused on-chain</b>
        <p>{r.why}</p>
        <div className="links"><span className="code">{r.code === 'Crypto' ? 'Error(Crypto): failed secp256r1 verification' : `Error #${r.code} ${r.error}`}</span><Tx s={s} hash={r.tx} label="Failed transaction" /></div>
      </div>
    );
  return null;
}

function Release({ s, r }: { s: State | null; r: any }) {
  if (r.done) return <div className="result"><b>All releases are installed</b><p>{r.message}</p></div>;
  const c = r.claims ?? {};
  const steps = [
    { k: 'Tagged', v: `${r.tag} in ${s?.demoRepo}`, href: `https://github.com/${s?.demoRepo}/releases/tag/${r.tag}` },
    { k: 'Built by GitHub Actions', v: `commit ${short(c.commit ?? '', 4)} · ${c.runner ?? ''} runner`, href: `https://github.com/${s?.demoRepo}/commit/${c.commit}` },
    { k: 'In the public log', v: r.rekor_index ? `Rekor entry ${r.rekor_index}` : 'Rekor', href: r.rekor_index ? `https://search.sigstore.dev/?logIndex=${r.rekor_index}` : undefined },
    ...(r.staged_tx ? [{ k: 'Checked and staged', v: `attestation verified on-chain; waits ${r.delay_ledgers} ledgers`, href: s ? `${s.explorer}/tx/${r.staged_tx}` : undefined }] : []),
    ...(r.guardian ? [{ k: 'Guardian approved on-chain', v: r.guardian.reason, href: r.approved_tx && s ? `${s.explorer}/tx/${r.approved_tx}` : undefined }] : []),
    { k: 'Installed', v: `one transaction, ${s?.members.length ?? 200} contracts`, href: s ? `${s.explorer}/tx/${r.tx}` : undefined },
  ];
  return (
    <ol className="chain">
      {steps.map((x) => (
        <li key={x.k}>
          <span className="dot" />
          <b>{x.k}</b>
          {x.href ? <a href={x.href} target="_blank" rel="noreferrer">{x.v} ↗</a> : <span>{x.v}</span>}
        </li>
      ))}
    </ol>
  );
}

function VerifyRelease() {
  const [repo, setRepo] = useState('reflector-network/reflector-contract');
  const [tag, setTag] = useState('v7.1.0_reflector-pulse-contract_cli28.1.0');
  const [r, setR] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const go = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !repo.trim() || !tag.trim()) return;
    setBusy(true);
    setR(null);
    try {
      const res = await fetch(`/api/verify?repo=${encodeURIComponent(repo.trim())}&tag=${encodeURIComponent(tag.trim())}`);
      const j = await res.json();
      setR(res.ok ? j : { error: j.error ?? res.statusText, failed: true });
    } catch (err: any) {
      setR({ error: err.message, failed: true });
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="check" onSubmit={go}>
      <div className="row">
        <input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="owner/repository" aria-label="GitHub repository" spellCheck={false} />
        <input value={tag} onChange={(e) => setTag(e.target.value)} placeholder="release tag" aria-label="Release tag" spellCheck={false} />
        <button disabled={busy || !repo.trim() || !tag.trim()}>{busy ? 'Verifying…' : 'Verify'}</button>
      </div>
      {r && (
        <div className={`result ${r.ok ? 'good' : 'bad'}`}>
          {r.failed ? <><b>Could not verify</b><p>{r.error}</p></>
            : r.ok ? <><b>Passes the on-chain check</b><p>{r.asset}: built by GitHub Actions from {r.claims.git_ref} at commit {String(r.claims.commit).slice(0, 7)}, {r.claims.runner} runner.</p>{r.note && <p className="small">{r.note}</p>}{(r.warnings ?? []).filter((w: string) => w !== r.note).map((w: string) => <p key={w} className="small">⚠ {w}</p>)}<div className="links">{r.cpu > 0 && <span className="code">{(r.cpu / 1e6).toFixed(1)}M instructions</span>}{r.rekor_index && <a className="tx" href={`https://search.sigstore.dev/?logIndex=${r.rekor_index}`} target="_blank" rel="noreferrer">Rekor {r.rekor_index} ↗</a>}</div></>
            : <><b>Refused</b><p>{r.why}</p><span className="code">{r.asset} · {r.error}</span></>}
        </div>
      )}
      <p className="sub small">Runs the deployed verifier contract (a simulation: no transaction, no fee) against any public release's attestation, with a policy pinned to that repository.</p>
    </form>
  );
}

function Legacy({ s, busy, run, result }: { s: State | null; busy: string; run: (k: string) => void; result: any }) {
  const L = s?.legacy;
  if (!L) return null;
  const buttons = [
    { kind: 'legacy-backdoor', title: 'Install my backdoor', detail: 'Sign the upgrade with the stolen key.' },
    { kind: 'legacy-insider', title: 'Push from a hacked laptop', detail: 'Stage v99.0.0, an unmerged but attested build.' },
    { kind: 'legacy-handover', title: 'Make me the admin', detail: 'set_admin(thief), signed with the stolen key.' },
    { kind: 'legacy-fee', title: 'Change the fee', detail: 'An everyday admin call on the allow-list.' },
    { kind: 'legacy-upgrade', title: 'Ship the next release', detail: `Stage the attested build, wait ${L.delay} ledgers, upgrade.` },
  ];
  return (
    <section className="panel" id="legacy">
      <h2>Already deployed? No code change.</h2>
      <p className="sub">Most upgradeable contracts check <code>admin.require_auth()</code>. Give the admin role to a Provenance Account and the admin's signature itself carries the rule.</p>
      <div className="legacy-card">
        <div><span className="muted">Ordinary contract</span><a className="tx" href={`${s!.explorer}/contract/${L.contract}`} target="_blank" rel="noreferrer">{short(L.contract, 5)} ↗</a></div>
        <div><span className="muted">Runs</span><b>v{L.version ?? '…'}</b></div>
        <div><span className="muted">Fee</span><b>{L.fee ?? '…'}</b></div>
        <div><span className="muted">Admin</span><a className="tx" href={`${s!.explorer}/contract/${L.account}`} target="_blank" rel="noreferrer">Provenance Account {short(L.account, 4)} ↗</a></div>
      </div>
      <div className="answer">{busy.startsWith('legacy-') && !result && <Progress />}{result && <LegacyResult s={s} r={result} />}</div>
      <div className="attacks">
        {buttons.map((b) => (
          <button key={b.kind} className="attack" onClick={() => run(b.kind)} disabled={!!busy || !s?.canAct}>
            <b>{busy === b.kind ? 'Sending…' : b.title}</b>
            <span>{b.detail}</span>
          </button>
        ))}
      </div>
      {s?.reflector && (
        <div className="reflector">
          <b>A real project's release, locked as-is (our testnet copy)</b>
          <p>Reflector's own attested oracle release v{s.reflector.before} runs on our testnet copy with a Provenance Account as admin, pinned to Reflector's repository and release workflow. A backdoor upgrade failed; Reflector's real next release v{s.reflector.after} passed the guardian and installed. No line of Reflector's code changed. The account was made admin when we set the copy up; Reflector's live oracles have no call that hands that role over, so they would need one ordinary upgrade first.</p>
          <div className="links">
            <a className="tx" href={`${s.explorer}/contract/${s.reflector.oracle}`} target="_blank" rel="noreferrer">Oracle ↗</a>
            <Tx s={s} hash={s.reflector.backdoor} label="Backdoor refused" />{(s.reflector as any).sibling && <Tx s={s} hash={(s.reflector as any).sibling} label="Beam contract instead: refused" />}
            <Tx s={s} hash={s.reflector.upgrade} label={`v${s.reflector.before} → v${s.reflector.after}`} />
          </div>
        </div>
      )}
    </section>
  );
}


const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (h: string) => new Uint8Array((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));
async function postJson(path: string, body: unknown) {
  const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({ error: 'Bad response' }));
  if (!r.ok) throw new Error(j.error ?? 'Request failed');
  return j;
}

function Strict({ s }: { s: State | null }) {
  const x = (s as any)?.strict; const rp = (s as any)?.replay;
  if (!x) return null;
  const r = x.cases.redstone, h = x.cases.hello;
  const T = (hash: string, label: string) => <a className="tx" href={`${s!.explorer}/tx/${hash}`} target="_blank" rel="noreferrer">{label} ↗</a>;
  return (
    <section className="panel" id="strict">
      <h2>Strict mode: merged code only, no guardian needed</h2>
      <p className="sub">Pin the protected main branch instead of release tags. The contract then refuses any build that did not come from exactly <code>refs/heads/main</code>, and orders builds by the time Sigstore's log signed them. Shown with real recorded GitHub-hosted attestations of two public projects (this GitHub account cannot start hosted runners, so the demo's own releases are not used here).</p>
      <div className="attacks">
        {r && <div className="result good"><b>RedStone's price-feed adapter</b><p>Newer main build installed; the older build refused (Downgrade); RedStone's sibling price-feed contract refused (WrongArtifact).</p><div className="links">{T(r.upgrade.tx, 'Installed')}{r.older && T(r.older.tx, 'Older: refused')}{r.sibling && T(r.sibling.tx, 'Sibling: refused')}</div></div>}
        {h && <div className="result good"><b>fnando/stellar-hello</b><p>Same workflow, built from main and from tags. Main build installed; a genuine tag build refused (WrongRef).</p><div className="links">{T(h.upgrade.tx, 'Installed')}{h.tag_build && T(h.tag_build.tx, 'Tag build: refused')}{h.older && T(h.older.tx, 'Older: refused')}</div></div>}
      </div>
      {rp && <p className="sub small">Replay of real release histories: {rp.builds} attested builds of {rp.groups} contracts from {rp.repos} repositories, run through the deployed verifier with each team's own usual release path. Of the {rp.groups_with_upgrade ?? 45} contract histories with an upgrade, {rp.groups_with_upgrade_never_refused ?? 36} would have passed every upgrade with no refusal; {rp.refused_total} builds would have been refused (another workflow, another ref, pre-release tags). Each team's policy is taken from its own history, so this measures adoption cost. <code>node scripts/replay.mjs</code></p>}
    </section>
  );
}

function TwoVaults({ s }: { s: State | null }) {
  const v = (s as any)?.vaults; if (!v) return null;
  const xlm = (x: string | null | undefined) => (x == null ? '…' : (Number(BigInt(x) / 10000000n)).toLocaleString('en-US') + ' XLM');
  const T = (h: string, l: string) => <a className="tx" href={`${s!.explorer}/tx/${h}`} target="_blank" rel="noreferrer">{l} ↗</a>;
  return (
    <section className="panel" id="vaults">
      <h2>Same stolen key, two vaults</h2>
      <p className="sub">Both run the same attested release and held 5,000 testnet XLM. One has the key as its admin, the other a Provenance Account owned by the same key. The thief signed the same backdoor upgrade on both.</p>
      <div className="attacks">
        <div className="result bad"><b>Plain vault: {xlm(v.live?.plain ?? v.after.plain)}</b><p>The upgrade went through and withdraw_all sent everything to the thief.</p><div className="links">{T(v.plain.upgrade_tx, 'Backdoor installed')}{T(v.plain.drain_tx, 'Drained')}</div></div>
        <div className="result good"><b>Locked vault: {xlm(v.live?.locked ?? v.after.locked)}</b><p>The account refused to sign the upgrade (#31 NotStaged). The backdoor never got in.</p><div className="links">{T(v.locked.upgrade_tx, 'Upgrade refused')}</div></div>
      </div>
    </section>
  );
}

function OwnLock({ s }: { s: State | null }) {
  const keyRef = useRef<CryptoKeyPair | null>(null);
  const [sess, setSess] = useState<any>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [res, setRes] = useState<any>(null);
  const [signed, setSigned] = useState(0);
  const [signing, setSigning] = useState<string[]>([]);
  const [info, setInfo] = useState<{ version: string | null; fee: number | null } | null>(null);
  const refresh = async (id: string) => { try { const r = await fetch('/api/own/state?id=' + id); if (r.ok) setInfo(await r.json()); } catch { /* ignore */ } };
  const create = async () => {
    setErr(null); setRes(null); setBusy('new');
    try {
      if (!crypto?.subtle) throw new Error('This browser has no WebCrypto.');
      let kp: CryptoKeyPair;
      try { kp = (await crypto.subtle.generateKey({ name: 'Ed25519' } as any, false, ['sign', 'verify'])) as CryptoKeyPair; }
      catch { throw new Error('This browser cannot make Ed25519 keys (needs a current Chrome, Firefox or Safari).'); }
      keyRef.current = kp;
      const pub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
      const r = await postJson('/api/own/new', { pubkey: hex(pub) });
      setSess(r); setInfo({ version: r.version, fee: null }); refresh(r.id);
    } catch (e: any) { setErr(String(e.message ?? e)); }
    setBusy(null);
  };
  const go = async (kind: string) => {
    if (!sess || !keyRef.current) return;
    setErr(null); setRes(null); setBusy(kind); setSigned(0);
    try {
      let r = await postJson('/api/own/act', { id: sess.id, kind, account: sess.account, contract: sess.contract });
      let n = 0;
      setSigning([]);
      const testnetId = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('Test SDF Network ; September 2015'))));
      // Contract strkey (C...) -> its 32-byte id (base32, version byte and checksum dropped).
      const cid = (s: string) => { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, val = 0; const out: number[] = []; for (const ch of s) { val = (val << 5) | A.indexOf(ch); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } } return hex(new Uint8Array(out.slice(1, 33))); };
      while (r.need_signature) {
        // Check what we are asked to sign: hash the preimage ourselves, read the call from its XDR,
        // and sign only a testnet call on our own vault or our own account.
        if (!r.preimage) throw new Error('The server sent no preimage; not signing blind.');
        const raw = Uint8Array.from(atob(r.preimage), (c) => c.charCodeAt(0));
        const h = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', raw)));
        if (h !== r.need_signature) throw new Error('The payload does not match its preimage; refused to sign.');
        const dv = new DataView(raw.buffer);
        // HashIdPreimage: type(4) | networkId(32) | nonce(8) | expiration(4) | [type 10: signer ScAddress type(4)=1 + id(32)]
        // | invocation: fn type(4)=0 | ScAddress type(4)=1 | contract id(32) | symbol len(4) | name
        const ty = dv.getInt32(0);
        if (ty !== 9 && ty !== 10) throw new Error('Not a contract-call authorization; refused to sign.');
        if (hex(raw.slice(4, 36)) !== testnetId) throw new Error('Not a testnet authorization; refused to sign.');
        let o = 48;
        if (ty === 10) { if (dv.getInt32(o) !== 1 || hex(raw.slice(o + 4, o + 36)) !== cid(sess.account)) throw new Error('This authorization is not for your account; refused to sign.'); o += 36; }
        if (dv.getInt32(o) !== 0 || dv.getInt32(o + 4) !== 1) throw new Error('Not a contract-call authorization; refused to sign.');
        const targetId = hex(raw.slice(o + 8, o + 40));
        const name = new TextDecoder().decode(raw.slice(o + 44, o + 44 + dv.getUint32(o + 40)));
        const target = targetId === cid(sess.contract) ? sess.contract : targetId === cid(sess.account) ? sess.account : null;
        if (!target) throw new Error(`Asked to authorize ${name} on a contract that is not yours; refused to sign.`);
        setSigning((x) => [...x, `${name}() on ${target === sess.contract ? 'your vault' : 'your account'} ${target.slice(0, 5)}…${target.slice(-4)} (decoded and hash-checked here)`]);
        const sig = new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' } as any, keyRef.current.privateKey, unhex(r.need_signature)));
        setSigned(++n);
        r = await postJson('/api/own/sign', { id: sess.id, signature: hex(sig) });
      }
      if (r.error) throw new Error(r.error);
      setRes(r.done); refresh(sess.id);
    } catch (e: any) { setErr(String(e.message ?? e)); fetch('/api/own/sign', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: sess.id, refuse: String(e.message ?? e) }) }).catch(() => {}); }
    setBusy(null);
  };
  const buttons = [
    { kind: 'own-backdoor', title: 'Sign a backdoor upgrade', detail: 'Your key signs upgrade(laptop build).' },
    { kind: 'own-handover', title: 'Sign set_admin(thief)', detail: 'Your key tries to hand the admin role away.' },
    { kind: 'own-fee', title: 'Sign set_fee', detail: 'An everyday call on the allow-list.' },
    { kind: 'own-insider', title: 'Stage the hacked-laptop v99', detail: 'Really attested, never merged: it gets staged, the upgrade is refused.' },
    { kind: 'own-upgrade', title: 'Ship the next release', detail: 'You stage it, the guardian approves, you sign the upgrade.' },
  ];
  return (
    <section className="panel" id="own">
      <h2>Lock your own contract. You hold the key.</h2>
      <p className="sub">Your browser makes an Ed25519 key that never leaves it (WebCrypto, not exportable). The server deploys a fresh vault on testnet with a Provenance Account owned by your key as its admin, pays the fees from a new Friendbot account, and asks your browser to sign each authorization. The guardian is the demo's.</p>
      {!sess ? (
        <button className="primary" onClick={create} disabled={!!busy || !s?.canAct}>{busy === 'new' ? 'Making your key, deploying your contract… (about 20 s)' : 'Make my key and my contract'}</button>
      ) : (
        <>
          <div className="legacy-card">
            <div><span className="muted">Your key (public half)</span><b className="code">{short(sess.owner, 6)}</b></div>
            <div><span className="muted">Your vault</span><a className="tx" href={`${s?.explorer}/contract/${sess.contract}`} target="_blank" rel="noreferrer">{short(sess.contract, 5)} ↗</a></div>
            <div><span className="muted">Runs</span><b>v{info?.version ?? sess.version}</b></div>
            <div><span className="muted">Admin</span><a className="tx" href={`${s?.explorer}/contract/${sess.account}`} target="_blank" rel="noreferrer">your Provenance Account {short(sess.account, 4)} ↗</a></div>
          </div>
          <div className="answer">
            {signing.length > 0 && <p className="sub small">Your browser signed: {signing.map((w, i) => <span key={i} className="code">{w.replace(/^(C\w{4})\w+(\w{4})/, '$1…$2')} </span>)}</p>}
            {err && <div className="result bad"><b>Could not run</b><p>{err}</p></div>}
            {res && <LegacyResult s={s} r={res} />}
          </div>
          <div className="attacks">
            {buttons.map((b) => (
              <button key={b.kind} className="attack" onClick={() => go(b.kind)} disabled={!!busy}>
                <b>{busy === b.kind ? (signed ? `Signed ${signed}× in your browser, sending…` : 'Preparing…') : b.title}</b>
                <span>{b.detail}</span>
              </button>
            ))}
          </div>
        </>
      )}
      {!sess && err && <div className="result bad"><b>Could not run</b><p>{err}</p></div>}
    </section>
  );
}

function LegacyResult({ s, r }: { s: State | null; r: any }) {
  if (r.error && !r.kind) return <div className="result bad"><b>Could not run</b><p>{r.error}</p></div>;
  if (r.done) return <div className="result"><b>Every release is installed</b><p>{r.message}</p></div>;
  if (r.kind === 'legacy-fee')
    return <div className={`result ${r.ok ? 'good' : 'bad'}`}><b>{r.ok ? `Fee set to ${r.fee}` : 'Refused'}</b><p>Allowed: the account signs everyday admin calls on its allow-list with the owner key.</p><div className="links"><Tx s={s} hash={r.tx} label="Transaction" /></div></div>;
  if (r.kind === 'legacy-insider')
    return <div className="result wait"><b>Staged, never approved, vetoed</b><p>The account accepted the attested build {r.tag} only as a staged upgrade. Asked to sign the upgrade without the guardian's approval, it refused (NotApproved). {r.guardian?.reason}</p><div className="links"><Tx s={s} hash={r.staged?.tx} label="Staged" />{r.executed_without_approval?.tx && <Tx s={s} hash={r.executed_without_approval.tx} label="Upgrade without approval: failed" />}<Tx s={s} hash={r.vetoed?.tx} label="Vetoed" /></div></div>;
  if (r.kind === 'legacy-upgrade')
    return r.ok
      ? <div className="result good"><b>Upgraded to {r.tag}</b><p>The account checked GitHub's attestation when the release was staged; the guardian approved it on-chain ({r.guardian?.reason}); after the delay the account signed the contract's own upgrade call.</p><div className="links"><Tx s={s} hash={r.staged_tx} label="Staged" />{r.approved_tx && <Tx s={s} hash={r.approved_tx} label="Approved" />}<Tx s={s} hash={r.tx} label="Upgraded" /></div></div>
      : <div className="result bad"><b>Could not upgrade</b><p>{r.staged?.error ?? r.simError ?? 'Unknown error'}</p></div>;
  return (
    <div className="result bad">
      <b>The account refused to sign</b>
      <p>{r.why}</p>
      <div className="links"><span className="code">Error #{r.code} {r.error}</span><Tx s={s} hash={r.tx} label="Failed transaction" /></div>
    </div>
  );
}

/** Contracts to try: live mainnet ones, and our two testnet vaults for contrast. */
const EXAMPLES = [
  { label: 'PYUSD', id: 'CCCRWH6Q3FNP3I2I57BDLM5AFAT7O6OF6GKQOC6SSJNDAVRZ57SPHGU2', network: 'mainnet' },
  { label: 'SolvBTC', id: 'CBIJBDNZNF4X35BJ4FFZWCDBSCKOP5NB4PLG4SNENRMLAPYG4P5FM6VN', network: 'mainnet' },
  { label: 'deJTRSY', id: 'CBI7UCH5KGSVQRO5H4SUCZUTZABCITZLRHQQZTWL2TK4RZ72TAR6IHRV', network: 'mainnet' },
  { label: 'USDC', id: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75', network: 'mainnet' },
  { label: 'Our locked vault', id: 'CBIEAS76URWTT6CCKBTSUI7PUX2B5NRBC4REVAZOAU7SPA5BUP447SUQ', network: 'testnet' },
];
const NUMBER = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];

/** One sentence for "who can replace this code?" from a simulated upgrade (packages/cli/src/who.mjs). */
function whoAnswer(w: any, locked: boolean): { title: string; tone: string; text: string; signers: any[] } {
  const p = w.path;
  const accounts = (p?.authorisers ?? []).filter((a: any) => a.type === 'account');
  const contracts = (p?.authorisers ?? []).filter((a: any) => a.type === 'contract');
  const call = p ? `${p.fn}` : '';
  if (w.verdict === 'fixed') return { title: 'Nobody can replace this code', tone: 'good', text: 'The contract never calls the network function that changes code.', signers: [] };
  if (w.verdict === 'shared') return { title: "Another contract holds this contract's code", tone: '', text: "It runs shared code (CAP-85). The contract below decides when that code changes.", signers: w.owner ? [{ address: w.owner, type: 'contract' }] : [] };
  if (w.verdict === 'replaceable' || w.verdict === 'staged') {
    const a = accounts[0];
    const later = w.verdict === 'staged';
    if (contracts.length || accounts.length > 1 || !a) {
      if (locked) return { title: 'Only an attested release can replace this code', tone: 'good', text: "Its admin is a Provenance Account. It signs an upgrade only when GitHub's build proof and the guardian's approval are already on-chain. The admin key alone is refused.", signers: contracts };
      if (contracts.some((c: any) => c.address === w.id)) return { title: 'The contract itself decides', tone: '', text: `Its own signing rule must approve ${call}. We cannot see from outside who that is.`, signers: [] };
      return { title: contracts.length ? 'Another contract decides' : `${accounts.length} accounts must sign together`, tone: '', text: contracts.length ? `${call} asks for the approval of the contract below. Its own rule applies: a multisig, a vote or a time lock, for example.` : `${call} asks for each account below.`, signers: p.authorisers };
    }
    const one = a.needed === 1;
    const n = NUMBER[a.needed] ?? String(a.needed);
    if (a.needed == null) return { title: 'Nobody can sign for a replacement', tone: 'good', text: "The account that would have to approve it has too few signers to reach its own threshold.", signers: accounts };
    const of = a.signers > a.needed ? ` of ${a.signers}` : '';
    if (later) return { title: one ? 'One on-chain signer can start a code change' : `${n}${of} signers together can start a code change`, tone: one ? 'bad' : 'wait', text: `${call} accepted another project's code in simulation. The code itself changes in a later step, so there is time to notice.`, signers: accounts };
    return {
      title: one ? `One${of} on-chain signer${of ? 's' : ''} can replace this code` : `${n}${of} signers together can replace this code`,
      tone: one ? 'bad' : 'wait',
      text: `We just simulated ${call} with another project's code. With ${one ? 'this one signature' : 'these signatures'} the contract would run it.`,
      signers: accounts,
    };
  }
  return { title: 'We could not tell', tone: '', text: `${w.reason ?? 'The upgrade call could not be simulated.'} That is not a sign of safety or danger.`, signers: [] };
}

function WhoCard({ r }: { r: any }) {
  const top = r.who;
  const viaAdmin = top.verdict === 'builtin' && top.controlled;
  const w = viaAdmin ? top.controlled : top;
  const ex = `https://stellar.expert/explorer/${r.network === 'mainnet' ? 'public' : 'testnet'}`;
  const Addr = ({ a, label }: { a: string; label: string }) => <a className="tx" href={`${ex}/${a.startsWith('C') ? 'contract' : 'account'}/${a}`} target="_blank" rel="noreferrer">{label} {short(a, 5)} ↗</a>;
  if (top.verdict === 'builtin' && !viaAdmin)
    return (
      <div className="result">
        <b>Nobody can replace this token's code</b>
        <p>It is the token contract built into Stellar. {top.admin ? 'The admin below can still mint and freeze, but cannot change code.' : ''}</p>
        {top.admin && <div className="links"><Addr a={top.admin} label="Admin" /></div>}
      </div>
    );
  const a = whoAnswer(w, !!r.locked);
  const oneKey = w.verdict !== 'fixed' && a.signers.some((s: any) => s.needed === 1);
  return (
    <div className={`result ${a.tone}`}>
      <b>{a.title}</b>
      {viaAdmin && <p>This token's own code is built into Stellar. A separate admin contract controls it, minting included, so we checked that one.</p>}
      <p>{a.text}</p>
      <div className="links">
        {viaAdmin && <Addr a={w.id} label="Admin contract" />}
        {a.signers.map((s: any) => <Addr key={s.address} a={s.address} label={s.type === 'contract' ? 'Contract' : s.signers > 1 ? `${s.needed} of ${s.signers} signers` : 'Signer'} />)}
        <span className="code">read-only, ledger {Number(w.ledger).toLocaleString('en-US')}</span>
      </div>
      {oneKey && <p className="small muted">This shows what the network would accept, not a flaw or a theft. The chain cannot show how that key is kept: it may be split between people or held in secure hardware.</p>}
      {r.attestation && !r.locked && <p className="small">GitHub Actions built this code: {r.attestation.repo}, {r.attestation.release}. The team could require that proof on-chain today.</p>}
      <LockPlan plan={r.plan} network={r.network} />
    </div>
  );
}

const SETUP_LINE = `git clone ${REPO_URL} && cd provenance-lock && npm install`;

function Commands({ lines }: { lines: string[] }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(lines.join('\n')); setCopied(true); window.setTimeout(() => setCopied(false), 1800); } catch { /* the text can still be selected */ }
  };
  return (
    <div className="commands">
      <pre className="snippet">{lines.join('\n')}</pre>
      <button type="button" onClick={() => void copy()} aria-live="polite">{copied ? 'Copied' : 'Copy'}</button>
    </div>
  );
}

/** How the contract just checked could be locked as it is: the calls, and the command that runs them (packages/cli/src/plan.mjs). */
function LockPlan({ plan, network }: { plan: any; network: string }) {
  if (!plan) return null;
  if (!plan.possible) return <div className="lockplan"><h3>Locking it</h3><p>{plan.reason}</p></div>;
  const steps = plan.steps as { call: string; signedBy: string }[];
  const main = network === 'mainnet';
  const accepts = steps.length > 1 && !steps[steps.length - 1].signedBy.startsWith('G');
  return (
    <div className="lockplan">
      <h3>It can be locked without changing its code</h3>
      <p>Its admin hands the role to a Provenance Account{steps.length > 1 ? ' in these calls' : ' in one call'}. {accepts ? 'We simulated all but the last just now; the last needs the others first.' : 'We simulated it just now.'}</p>
      <ol>{steps.map((x, i) => <li key={i}><code>{x.call}</code><span className="muted">{x.signedBy.startsWith('G') ? `signed by ${short(x.signedBy, 5)}` : `signed by ${x.signedBy}`}</span></li>)}</ol>
      {plan.tried && <p>We ran these calls on a new contract made from exactly this code, on {plan.tried === 'testnet' ? 'testnet' : 'a local test network'}. A backdoor signed with the admin key was refused, and an approved release installed.</p>}
      <Commands lines={[SETUP_LINE, plan.command]} />
      <p className="small muted">{main
        ? 'The lock is not audited, so on mainnet this command prints the plan and sends nothing. The same command locks testnet contracts for real.'
        : `It reads the rules from your own release, creates the account and shows what comes next. ${plan.repo ? '' : 'Put in your repository and '}${plan.repo ? 'Put in ' : ''}the guardian's address: a second key, held by someone else.`}</p>
    </div>
  );
}

/** What the same question answered for every contract that was active on mainnet in one day (scripts/exposure.mjs). */
function Exposure({ x }: { x: any }) {
  if (!x?.census) return null;
  const c = x.census;
  return <p className="sub small">In the 24 hours to {new Date(c.to).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}, {c.wasm_contracts.toLocaleString('en-US')} contracts with their own code were active on mainnet. One on-chain signer can replace the code of {c.one_signer} of them in one call. {c.cannot_change} can never change. {x.second_count ? `In a second count the same day it was ${x.second_count.one_signer} of ${x.second_count.wasm_contracts}, and the command above could lock ${x.second_count.one_signer_lockable} of those ${x.second_count.one_signer} as they are. ` : ''}<code>node scripts/exposure.mjs --census</code></p>;
}

function Check() {
  const [id, setId] = useState('');
  const [netw, setNetw] = useState('mainnet');
  const [r, setR] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const run = async (address: string, network: string) => {
    if (!address.trim() || busy) return;
    setBusy(true);
    setR(null);
    try {
      setR(await check(address, network));
    } catch (err: any) {
      setR({ error: err.message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="check" onSubmit={(e) => { e.preventDefault(); void run(id, netw); }}>
      <div className="row">
        <input value={id} onChange={(e) => setId(e.target.value)} placeholder="Contract address, C…" aria-label="Contract address" spellCheck={false} />
        <select value={netw} onChange={(e) => setNetw(e.target.value)} aria-label="Network">
          <option value="mainnet">Mainnet</option>
          <option value="testnet">Testnet</option>
        </select>
        <button disabled={busy || !id.trim()}>{busy ? 'Checking…' : 'Check'}</button>
      </div>
      <div className="examples">
        {EXAMPLES.map((x) => (
          <button type="button" key={x.id} disabled={busy} onClick={() => { setId(x.id); setNetw(x.network); void run(x.id, x.network); }}>{x.label}</button>
        ))}
      </div>
      <div className="answer" aria-live="polite">
        {busy && <p className="progress"><span className="spin" />Simulating an upgrade on {netw}, read-only<span className="muted"><Elapsed /></span></p>}
        {r && (r.error ? <div className="result"><b>Could not check</b><p>{r.error}</p></div>
          : !r.found ? <div className="result"><b>No such contract</b><p>Nothing at that address on {r.network}.</p></div>
          : r.kind === 'fleet-member' ? <div className="result good"><b>Only an attested release can replace this code</b><p>This demo contract runs the fleet's shared code: {r.attestation.repo} {r.attestation.release}, built by GitHub Actions. The fleet contract checks the proof before that code changes.</p><div className="links"><span className="code">wasm {short(r.wasm, 8)}</span></div></div>
          : r.role ? <div className="result good"><b>Nobody can replace this code</b><p>This is {r.role}. It has no way to change its own code.</p></div>
          : r.who ? <WhoCard r={r} /> : null)}
      </div>
    </form>
  );
}

export function App() {
  const [s, setS] = useState<State | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [result, setResult] = useState<any>(null);
  const [rel, setRel] = useState<any>(null);
  const [flip, setFlip] = useState<{ from: string; to: string; at: number } | null>(null);
  const [stamp, setStamp] = useState(0);
  const [lres, setLres] = useState<any>(null);
  const timer = useRef<number>(0);

  const load = async () => {
    try {
      setS(await getState());
      setErr('');
    } catch (e: any) {
      setErr(e.message);
    }
  };
  useEffect(() => {
    load();
    timer.current = window.setInterval(load, 15000);
    return () => clearInterval(timer.current);
  }, []);

  const run = async (kind: string) => {
    if (busy) return;
    setBusy(kind);
    const isL = kind.startsWith('legacy-');
    if (kind === 'release') setRel(null);
    else if (isL) setLres(null);
    else setResult(null);
    try {
      const r = await act(kind);
      if (isL) {
        setLres(r);
      } else if (kind === 'release') {
        setRel(r);
        if (r.ok && s) setFlip({ from: s.version, to: r.tag.replace(/^v/, ''), at: performance.now() });
      } else {
        setResult(r);
        if (r.kind && r.kind !== 'policy' && r.kind !== 'insider' && !r.skipped) {
          setStamp(Date.now());
          window.setTimeout(() => setStamp(0), 2400);
        }
      }
      void load();
    } catch (e: any) {
      (isL ? setLres : kind === 'release' ? setRel : setResult)({ error: e.message });
    } finally {
      setBusy('');
    }
  };

  const nums = s?.numbers ?? {};
  const facts = useMemo(
    () => [
      { n: nums.bundles?.outside ? `${nums.bundles.outside} of ${nums.bundles.outside}` : '…', l: `real build proofs from ${nums.bundles?.outside_repos ?? '…'} other Stellar projects pass the compiled verifier` },
      { n: nums.fuzz?.rejected ? nums.fuzz.rejected.toLocaleString('en-US') : '…', l: 'tampered copies tried, every one refused' },
      { n: nums.cost?.limit_share_median ? `${nums.cost.limit_share_median}%` : '…', l: "of one transaction's compute budget per check (median)" },
      { n: nums.census?.attested_live ?? '…', l: 'attested builds already uploaded to mainnet' },
    ],
    [nums],
  );

  return (
    <main>
      <header className="top">
        <span className="brand"><span className="mark" />Provenance Lock</span>
        <nav><a href="#try">Try it</a><a href="#check">Check a contract</a><a href={REPO_URL} target="_blank" rel="noreferrer">Code</a></nav>
      </header>

      <section className="hero">
        <h1>Steal the admin key.<br />Still can't change the code.</h1>
        <p className="lede">
          On Stellar mainnet today, one on-chain signer can replace the code of the contract that can mint PYUSD, and of the SolvBTC, deJTRSY and deJAAA tokens. <a href="#check">Check any contract</a>. Provenance Lock makes a contract also ask for GitHub's signed proof that the new code was built from its team's own release.
        </p>
        <div className={`stage ${stamp ? 'stamped' : ''}`}>
          <Fleet s={s} flip={flip} />
          {stamp ? <div className="stamp" key={stamp}>Refused</div> : null}
        </div>
        <div className="seal">
          {s ? (
            <>
              <span className="pill">Running {s.installed.tag}</span>
              <span>built by GitHub Actions from <a href={`https://github.com/${s.demoRepo}`} target="_blank" rel="noreferrer">{s.demoRepo}</a></span>
              {s.installed.commit && <a className="code" href={`https://github.com/${s.demoRepo}/commit/${s.installed.commit}`} target="_blank" rel="noreferrer">commit {s.installed.commit.slice(0, 7)}</a>}
              <span className="muted">{s.pointing} contracts, one shared code, live on testnet · <a href={`${s.explorer}/contract/${s.fleet}`} target="_blank" rel="noreferrer">fleet ↗</a></span>
            </>
          ) : (
            <span className="muted">{err ? `Testnet is slow to answer: ${err}` : 'Reading the fleet from Stellar testnet…'}</span>
          )}
        </div>
      </section>

      <section id="try" className="panel">
        <h2>You have the admin key. Try.</h2>
        <p className="sub">Each square above is a live contract. Each button sends a real testnet transaction signed with their admin key.</p>
        <div className="answer">
          {busy && !result && ATTACKS.some((a) => a.kind === busy) && <Progress />}
          {result && <Result s={s} r={result} />}
        </div>
        <div className="attacks">
          {ATTACKS.map((a) => (
            <button key={a.kind} className="attack" onClick={() => run(a.kind)} disabled={!!busy || (s ? !s.canAct : false)}>
              <b>{busy === a.kind ? ((s as any)?.queued > 1 ? `Waiting behind ${(s as any).queued - 1} other visitor action(s)…` : 'Sending…') : a.title}</b>
              <span>{a.detail(s)}</span>
            </button>
          ))}
        </div>
      </section>

      <section id="check" className="panel">
        <h2>Who can replace this contract's code?</h2>
        <p className="sub">Any Stellar contract. We simulate its upgrade on the live network with another project's code and read whose signature it asks for. Nothing is signed or sent.</p>
        <Check />
        <Exposure x={nums.exposure} />
      </section>

      <section className="panel">
        <h2>The real way in</h2>
        <p className="sub">Tag a release. GitHub builds it and signs what it built. The fleet checks that proof, the guardian approves it on-chain, and after {s?.upgradeDelay ?? 2} ledgers one transaction switches all {s?.members.length ?? 200} contracts.</p>
        <button className="primary" onClick={() => run('release')} disabled={!!busy || !s?.next || !s?.canAct}>
          {busy === 'release' ? 'Installing… (about a minute)' : s?.next ? `Install ${s.next}` : 'All releases installed'}
        </button>
        {busy === 'release' && !rel && <Progress />}
        {rel && (rel.error ? <div className="result bad"><b>Could not install</b><p>{rel.error}</p></div> : <Release s={s} r={rel} />)}
      </section>

      <TwoVaults s={s} />
      <OwnLock s={s} />
      <Legacy s={s} busy={busy} run={run} result={lres} />
      <Strict s={s} />

      <section className="panel facts">
        <h2>Measured</h2>
        <div className="grid">
          {facts.map((f) => (
            <div key={f.l} className="fact"><b>{f.n}</b><span>{f.l}</span></div>
          ))}
        </div>
        <p className="sub small">From numbers.json in the repository, produced by <a href={`${REPO_URL}#measured`} target="_blank" rel="noreferrer">make measure</a>.</p>
      </section>

      {nums.census?.live?.length > 0 && (
        <section className="panel">
          <h2>Who can lock their upgrades today</h2>
          <p className="sub">These teams already ship builds that GitHub Actions attested, and those exact builds are uploaded to Stellar mainnet. They are not users of this project. Their release process already makes the proof; where a contract has one admin and a call that hands the role over, a Provenance Account as admin locks it without a code change.</p>
          <ul className="teams">
            {Object.entries((nums.census.live as { repo: string }[]).reduce((m: Record<string, number>, l) => ((m[l.repo] = (m[l.repo] ?? 0) + 1), m), {}))
              .sort((a, b) => b[1] - a[1])
              .slice(0, 12)
              .map(([repo, n]) => (
                <li key={repo}>
                  <a href={`https://github.com/${repo}`} target="_blank" rel="noreferrer">{repo}</a>
                  <span>{n} live {n === 1 ? 'contract build' : 'contract builds'}</span>
                </li>
              ))}
          </ul>
          <p className="sub small">{nums.census.attested_live} attested builds are uploaded to mainnet as contract code, across {new Set((nums.census.live as { repo: string }[]).map((l) => l.repo)).size} repositories, found by checking every attested release wasm ({nums.census.attested_wasms}) against mainnet contract code. {nums.census.live_release_tag} of them were built from a vX.Y.Z release tag, which the default lock policy accepts as it is.</p>
        </section>
      )}

      <section className="panel">
        <h2>Verify any release</h2>
        <p className="sub">Your own input: any public GitHub release with a .wasm asset.</p>
        <VerifyRelease />
      </section>

      <section className="panel">
        <h2>Lock your own contract</h2>
        <p className="sub"><b>Already deployed:</b> no code change. The command creates a Provenance Account with the rules of your own release, then hands it the admin role. No contract at hand? <code>npx provenance-lock practice</code> makes one on testnet.</p>
        <Commands lines={[SETUP_LINE, 'npx provenance-lock lock --contract C... --repo OWNER/REPO --guardian G...', 'npx provenance-lock handover', 'npx provenance-lock attack    # your real admin key, refused']} />
        <p className="sub" style={{ marginTop: 22 }}><b>New contract:</b> one call in your upgrade function, after your admin check.</p>
        <pre className="snippet">{`provenance_lock::require_attested_upgrade(&env, &verifier, &policy, &wasm_hash, &bundle);`}</pre>
        <p className="sub small">Or own a CAP-85 fleet: every member follows one executable that changes only through this check. <a href={REPO_URL} target="_blank" rel="noreferrer">How it works ↗</a></p>
      </section>

      {s && s.log.length > 0 && (
        <section className="panel">
          <h2>Recent attempts</h2>
          <ul className="log">
            {s.log.map((l) => (
              <li key={l.at + l.kind}>
                <span>{new Date(l.at).toLocaleTimeString()}</span>
                <span>{l.kind === 'release' ? `Installed ${l.tag}` : l.kind === 'policy' ? 'Rule change, cancelled' : l.kind === 'insider' || l.kind === 'legacy-insider' ? 'Hacked-laptop release, never approved' : l.ok && l.kind === 'legacy-upgrade' ? `Upgraded the ordinary contract${l.tag ? ` to ${l.tag}` : ''}` : l.ok && l.kind === 'legacy-fee' ? 'Fee changed: an allowed everyday call' : `Refused: ${NAMES[l.error ?? ''] ?? l.error ?? l.kind}`}</span>
                <Tx s={s} hash={l.tx} label="tx" />
              </li>
            ))}
          </ul>
        </section>
      )}

      <footer>
        <span>Touko Ursin · MIT</span>
        <span>Verifier {short(s?.verifier ?? '', 4)} · Fleet {short(s?.fleet ?? '', 4)}</span>
      </footer>
    </main>
  );
}
