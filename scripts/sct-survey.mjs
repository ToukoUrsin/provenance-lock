#!/usr/bin/env node
// @ts-check
/** Survey: which CT logs signed the SCTs embedded in fixtures' Fulcio certs, and which Fulcio intermediates issued them. */
import { readdir, readFile } from 'node:fs/promises';
import { createHash, X509Certificate } from 'node:crypto';
const root = new URL('../', import.meta.url);
const tr = await (await fetch('https://raw.githubusercontent.com/sigstore/root-signing/main/targets/trusted_root.json')).json();
const sha = (/** @type {Buffer} */ b) => createHash('sha256').update(b).digest('hex');
const logs = Object.fromEntries(tr.ctlogs.map((/** @type {any} */ l) => [Buffer.from(l.logId.keyId, 'base64').toString('hex'), { url: l.baseUrl, details: l.publicKey.keyDetails, start: l.publicKey.validFor?.start, end: l.publicKey.validFor?.end, spki_sha: sha(Buffer.from(l.publicKey.rawBytes, 'base64')) }]));
const cas = [];
for (const ca of tr.certificateAuthorities) for (const c of ca.certChain.certificates) {
  const x = new X509Certificate(Buffer.from(c.rawBytes, 'base64'));
  cas.push({ subject: x.subject.replace(/\n/g, ', '), spki_sha: sha(x.publicKey.export({ type: 'spki', format: 'der' })), uri: ca.uri, start: ca.validFor?.start, end: ca.validFor?.end });
}
const OID_SCT = Buffer.from('060a2b06010401d679020402', 'hex');
const seenLogs = {}; const seenIssuers = {};
for (const n of await readdir(new URL('fixtures/bundles/', root))) {
  const j = JSON.parse(await readFile(new URL(`fixtures/bundles/${n}`, root), 'utf8'));
  const der = Buffer.from(j.packed.cert, 'base64');
  const x = new X509Certificate(der);
  const iss = x.issuer.replace(/\n/g, ', ');
  seenIssuers[iss] = (seenIssuers[iss] ?? 0) + 1;
  const i = der.indexOf(OID_SCT);
  if (i < 0) { seenLogs.none = (seenLogs.none ?? 0) + 1; continue; }
  // after OID: OCTET STRING (outer) -> OCTET STRING (inner) -> u16 list len, u16 sct len, sct: ver(1) logid(32)
  let k = i + OID_SCT.length;
  const skipTL = () => { k++; let l = der[k++]; if (l & 0x80) { const nb = l & 0x7f; l = 0; for (let q = 0; q < nb; q++) l = (l << 8) | der[k++]; } return l; };
  skipTL(); skipTL();
  k += 2; // list len
  const nsct = [];
  const listEnd = k - 2 + 2 + der.readUInt16BE(k - 2);
  while (k < listEnd) { const len = der.readUInt16BE(k); k += 2; const logid = der.subarray(k + 1, k + 33).toString('hex'); nsct.push(logid); k += len; }
  for (const id of nsct) seenLogs[id] = (seenLogs[id] ?? 0) + 1;
}
console.log(JSON.stringify({ logs_in_trusted_root: logs, cas, seenLogs, seenIssuers }, null, 1));
