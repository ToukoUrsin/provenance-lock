#!/usr/bin/env node
// @ts-check
/** Prints why a testnet transaction failed: status and the error events it emitted. */
import { humanizeEvents } from '@stellar/stellar-sdk';
import { network } from './lib.mjs';
const net = network('testnet');
const big = (/** @type {any} */ _k, /** @type {any} */ v) => (typeof v === 'bigint' ? v.toString() : v);
for (const h of process.argv.slice(2)) {
  const r = /** @type {any} */ (await net.server.getTransaction(h));
  const ev = humanizeEvents(r.diagnosticEventsXdr ?? []).filter((e) => JSON.stringify(e.topics, big).includes('error'));
  console.log(h.slice(0, 8), r.status, JSON.stringify(ev.slice(0, 2).map((e) => ({ topics: e.topics, data: e.data })), big).slice(0, 400));
}
