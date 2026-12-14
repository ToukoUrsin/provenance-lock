// @ts-check
export * from '../packages/cli/src/index.mjs';
import { xdr } from '@stellar/stellar-sdk';
export const xdrVec = (/** @type {xdr.ScVal[]} */ v) => xdr.ScVal.scvVec(v);
