'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');

const sessions = require('../utils/aryanDb/sessionServer');

test('new remote handle is recognized only in the new uppercase format', () => {
  assert.equal(sessions.getSessionFormat('ARYAN-X:~Ab12Cd'), 'new');
  assert.equal(sessions.getSessionFormat('Aryan-x:~Ab12Cd'), 'legacy');
  assert.equal(sessions.getSessionFormat('ARYAN-X:~abc'), 'invalid');
  assert.equal(sessions.getSessionFormat('aryan-x:~Ab12Cd'), 'invalid');
});

test('legacy Base64 session is decoded and normalized to SQLite snapshot', () => {
  const payload = {
    creds: {
      registered: true,
      registrationId: 1234,
      me: { id: '255700000000@s.whatsapp.net' }
    }
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64');
  const sessionId = `Aryan-x:~${encoded}`;

  assert.equal(sessions.getSessionFormat(sessionId), 'legacy');
  assert.equal(sessions.getLegacyPayload(sessionId), encoded);

  const decoded = sessions.decodeSessionJSON(encoded);
  assert.equal(decoded.creds.registered, true);

  const snapshot = sessions.payloadToSnapshot(decoded);
  assert.ok(snapshot);
  assert.equal(snapshot.creds[0].key, 'creds');
  assert.equal(snapshot.meta.find(row => row.key === 'status').value, 'verified');
});

test('legacy Base64 decoder accepts gzip-compressed payloads', () => {
  const payload = {
    creds: {
      registered: true,
      registrationId: 5678
    }
  };
  const encoded = zlib.gzipSync(Buffer.from(JSON.stringify(payload))).toString('base64');

  const decoded = sessions.decodeSessionJSON(encoded);
  assert.equal(decoded.creds.registrationId, 5678);
});

test('new and legacy session identities produce stable partition suffixes', () => {
  const newer = sessions.handleBotIdSuffix('ARYAN-X:~Ab12Cd');
  const legacy = sessions.handleBotIdSuffix('Aryan-x:~QUJDREVGRw==');

  assert.match(newer, /^[a-f0-9]{12}$/);
  assert.match(legacy, /^[a-f0-9]{12}$/);
  assert.notEqual(newer, legacy);
  assert.equal(sessions.handleBotIdSuffix('not-a-session'), null);
});


test('legacy creds-plus-key-map export preserves Signal key rows', () => {
  const payload = {
    creds: { registered: true, registrationId: 9012 },
    keys: {
      'pre-key': {
        '17': { private: { type: 'Buffer', data: [1, 2] }, public: { type: 'Buffer', data: [3, 4] } }
      },
      session: {
        'peer:1': { indexInfo: {}, chains: {} }
      }
    }
  };

  const snapshot = sessions.payloadToSnapshot(payload);
  assert.ok(snapshot);
  assert.equal(snapshot.keys.length, 2);
  assert.ok(snapshot.keys.some(row => row.type === 'pre-key' && row.id === '17'));
  assert.ok(snapshot.keys.some(row => row.type === 'session' && row.id === 'peer:1'));
});
