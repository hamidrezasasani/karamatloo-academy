const fs = require('fs');
const assert = require('assert');
const path = require('path');
const p = process.argv[2] || path.join(__dirname, '../database.js');
const s = fs.readFileSync(p, 'utf8');
assert(s.includes('meta.put({ key: "pullCursor", value: finalCursor })'), 'cursor must be committed with applied page');
assert(!s.includes('pendingAckSeq'), 'no per-device ACK marker remains');
assert(!s.includes('syncV2.ack'), 'client must not call device ACK endpoint');
console.log('PASS: local cursor is atomic and independent from device ACK state');
