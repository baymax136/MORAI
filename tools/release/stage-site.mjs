import { workerData } from 'node:worker_threads';
import { sites } from './sites.mjs';

const { index, id, entries } = workerData;
const node = sites()[index];
node.prepare(id, entries);
await node.verify(id, entries, false);
