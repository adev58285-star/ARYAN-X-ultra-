'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const codec = require('../utils/aryanDb/sessionId');

const creds = {
  noiseKey: { private: { type: 'Buffer', data: [1, 2, 3] }, public: { type: 'Buffer', data: [4, 5, 6] } },
  signedIdentityKey: { private: { type: 'Buffer', data: [7] }, public: { type: 'Buffer', data: [8] } },
  registrationId: 12345,
  me: { id: '255600000000:1@s.whatsapp.net', name: 'Aryan' },
  registered: true,
};

const prefixed = codec.encodeSessionId(creds);
const prefixless = prefixed.replace(/^Aryan:~/, '');
const typo = `Aryran:~${prefixless}`;
const plain = codec.encodeSessionId(creds, { prefix: '', gzip: false });

for (const value of [prefixed, prefixless, typo, plain, `"${prefixed}"`]) {
  assert(codec.isBase64SessionId(value), `should accept ${value.slice(0, 12)}...`);
  const decoded = codec.decodeSessionId(value);
  assert(decoded?.creds?.some((row) => row.key === 'creds'));
  assert.strictEqual(JSON.parse(decoded.creds[0].value).registrationId, 12345);
}

// Same session, any prefix form -> same fingerprint.
assert.strictEqual(codec.fingerprintSessionId(prefixed), codec.fingerprintSessionId(prefixless));
assert.strictEqual(codec.fingerprintSessionId(prefixed), codec.fingerprintSessionId(typo));

// Files/snapshot payloads.
const filesPayload = Buffer.from(JSON.stringify({
  files: { 'creds.json': creds, 'pre-key-1.json': { keyId: 1 } },
})).toString('base64');
assert(codec.decodeSessionId(`Aryan:~${filesPayload}`)?.files?.['pre-key-1.json']);

const snapshotPayload = Buffer.from(JSON.stringify({
  sessionCreds: [{ key: 'creds', value: JSON.stringify(creds), updated_at: 1 }],
  sessionKeys: [{ type: 'pre-key', id: '1', value: '{}', updated_at: 1 }],
  sessionAuthMeta: [{ key: 'status', value: 'verified' }],
})).toString('base64url');
assert.strictEqual(codec.decodeSessionId(snapshotPayload)?.keys.length, 1);

// Legacy handle still supported, junk rejected.
assert(codec.isSupportedSessionId('ARYAN-X:~ab12cd'));
assert(!codec.isBase64SessionId('ARYAN-X:~ab12cd'));
assert(!codec.isSupportedSessionId('hello'));
assert(!codec.isSupportedSessionId('Aryan:~not-valid!!!'));
assert(!codec.isSupportedSessionId(Buffer.from('{"hello":"world"}').toString('base64')));

// SQLite-only: no Mongo/Postgres adapters or dependencies remain.
const root = path.join(__dirname, '..');
assert(!fs.existsSync(path.join(root, 'utils/aryanDb/mongoAdapter.js')));
assert(!fs.existsSync(path.join(root, 'utils/aryanDb/pgAdapter.js')));
const pkg = require('../package.json');
assert(!pkg.dependencies.mongodb && !pkg.dependencies.pg);
assert(pkg.dependencies['better-sqlite3'] && pkg.dependencies['sql.js']);
for (const file of ['database.js', 'config.js', 'index.js']) {
  const text = fs.readFileSync(path.join(root, file), 'utf8');
  assert(!/mongoAdapter|pgAdapter|MONGODB_URI|DATABASE_URL/.test(text), `${file} still references remote DB`);
}

console.log('session-id/sqlite tests passed');
