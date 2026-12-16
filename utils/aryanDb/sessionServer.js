
'use strict';

/**
 * TEDDY-TECH / ARYAN-X Session Client
 *
 * NEW:
 *   ARYAN-X:~ABC123
 *   Remote Session Server, gzip/Base64 payload.
 *
 * LEGACY:
 *   Aryan-x:~BASE64_DATA
 *   Locally decoded Base64 session data.
 *
 * Both formats restore authentication data into SQLite.
 */

const crypto = require('crypto');
const zlib = require('zlib');

let BufferJSON = null;

try {
  ({ BufferJSON } = require('../baileys-bridge.js'));
} catch (_) {}

// ─── Configuration ─────────────────────────────────────────────

const DEFAULT_SESSION_SERVER_URL =
  'https://aryanxpair-01bfe0549567.herokuapp.com';

const DEFAULT_TIMEOUT_MS = 20000;
const LEASE_DURATION_MS = 20 * 60 * 1000;

const NEW_HANDLE_PATTERN =
  /^ARYAN-X:~[A-Za-z0-9]{4,20}$/;

const LEGACY_PREFIX = 'Aryan-x:~';

const AUTH_KEY_TYPES = [
  'app-state-sync-version',
  'app-state-sync-key',
  'sender-key-memory',
  'sender-key',
  'identity-key',
  'device-list',
  'lid-mapping',
  'pre-key',
  'session',
  'tctoken',
];

// ─── Errors ────────────────────────────────────────────────────

class SessionServerError extends Error {
  constructor(message, {
    status = 0,
    code = 'request_failed'
  } = {}) {
    super(message);

    this.name = 'SessionServerError';
    this.status = status;
    this.code = code;

    this.retryable =
      status === 0 ||
      status === 408 ||
      status === 429 ||
      status >= 500;

    this.terminal = [
      'session_revoked',
      'session_state_missing',
      'invalid_session'
    ].includes(code);
  }
}

// ─── Module State ──────────────────────────────────────────────

const state = {
  leaseToken: null,
  leaseExpiresAt: 0,

  sessionId: null,
  sessionMeta: null,

  everAuthenticated: false,
  lastDb: null,
  authPromise: null,

  revoked: false,
  offlineMode: false
};

// ─── Format Detection ──────────────────────────────────────────

function isNewSession(value) {
  return NEW_HANDLE_PATTERN.test(
    String(value || '').trim()
  );
}

function isLegacySession(value) {
  const raw = String(value || '').trim();

  if (!raw.startsWith(LEGACY_PREFIX)) return false;

  const payload = raw.slice(LEGACY_PREFIX.length);
  // Standard and URL-safe Base64, with optional trailing padding only.
  return /^[A-Za-z0-9+/_-]+={0,2}$/.test(payload);
}

function getSessionFormat(value) {
  if (isNewSession(value)) return 'new';
  if (isLegacySession(value)) return 'legacy';
  return 'invalid';
}

function isTeddyHandle(value) {
  return isNewSession(value);
}

function getLegacyPayload(value) {
  const raw = String(value || '').trim();

  if (!isLegacySession(raw)) return '';

  return raw.slice(LEGACY_PREFIX.length).trim();
}

function handleBody(value) {
  const raw = String(value || '').trim();

  if (!isNewSession(raw)) return '';

  return raw.slice('ARYAN-X:~'.length).toLowerCase();
}

function describeHandleProblem(value) {
  const raw = String(value || '').trim();

  if (!raw) return 'empty';

  if (isNewSession(raw)) return 'valid new session';

  if (isLegacySession(raw)) return 'valid legacy session';

  if (raw.startsWith('ARYAN-X:~')) {
    return 'Invalid new session ID (expected 4-20 letters/digits)';
  }

  if (raw.startsWith(LEGACY_PREFIX)) {
    return 'Legacy session has no Base64 payload';
  }

  return 'Unknown session format';
}

// ─── Server Configuration ──────────────────────────────────────

function getServerUrl() {
  const override = String(
    process.env.TEDDY_SESSION_SERVER_URL ||
    process.env.SESSION_SERVER_URL ||
    process.env.ARYAN_SESSION_SERVER_URL ||
    ''
  ).trim().replace(/\/+$/, '');

  return override ||
    DEFAULT_SESSION_SERVER_URL.replace(/\/+$/, '');
}

function getConfiguredSession() {
  return String(process.env.SESSION_ID || '').trim();
}

function getConfiguredToken() {
  const session = getConfiguredSession();

  return isNewSession(session) ? session : '';
}

function isTokenModeActive() {
  return (
    !state.offlineMode &&
    isNewSession(getConfiguredSession())
  );
}

function markOfflineMode() {
  state.offlineMode = true;
}

// ─── Utilities ─────────────────────────────────────────────────

function sha256Hex(value) {
  return crypto
    .createHash('sha256')
    .update(String(value))
    .digest('hex');
}

function handleBotIdSuffix(value) {
  const format = getSessionFormat(value);
  if (format === 'new') {
    // Preserve the existing new-handle partition so deployments keep the
    // same remote database identity after this update.
    return sha256Hex(handleBody(value)).slice(0, 12);
  }
  if (format === 'legacy') {
    return sha256Hex(getLegacyPayload(value)).slice(0, 12);
  }
  return null;
}

function reviveJSON(value) {
  return JSON.parse(
    JSON.stringify(value),
    BufferJSON?.reviver
  );
}

function canonicalAuthJson(value) {
  try {
    const revived = reviveJSON(value);

    return JSON.parse(
      JSON.stringify(revived, BufferJSON?.replacer)
    );
  } catch (_) {
    return value;
  }
}

// ─── Base64 / Compression Decoder ──────────────────────────────

function decodeBase64Payload(encoded) {
  let value = String(encoded || '')
    .trim()
    .replace(/\s+/g, '');

  if (!value) {
    throw new SessionServerError(
      'Session payload is empty',
      { code: 'invalid_session' }
    );
  }

  // Support URL-safe Base64.
  value = value
    .replace(/-/g, '+')
    .replace(/_/g, '/');

  // Restore missing Base64 padding.
  value += '='.repeat((4 - value.length % 4) % 4);

  const buffer = Buffer.from(value, 'base64');

  if (!buffer.length) {
    throw new SessionServerError(
      'Unable to decode Base64 session',
      { code: 'invalid_session' }
    );
  }

  return buffer;
}

function decompressPayload(buffer) {
  // GZIP magic bytes.
  if (
    buffer.length >= 2 &&
    buffer[0] === 0x1f &&
    buffer[1] === 0x8b
  ) {
    try {
      return zlib.gunzipSync(buffer);
    } catch (error) {
      throw new SessionServerError(
        `Invalid gzip-compressed session payload: ${error.message}`,
        { code: 'invalid_session' }
      );
    }
  }

  // ZLIB header.
  if (
    buffer.length >= 2 &&
    buffer[0] === 0x78
  ) {
    try {
      return zlib.inflateSync(buffer);
    } catch (_) {
      // Continue with uncompressed data.
    }
  }

  return buffer;
}

function decodeSessionJSON(encoded) {
  const buffer = decodeBase64Payload(encoded);
  const decoded = decompressPayload(buffer);

  try {
    return JSON.parse(
      decoded.toString('utf8'),
      BufferJSON?.reviver
    );
  } catch (error) {
    throw new SessionServerError(
      `Invalid session JSON: ${error.message}`,
      { code: 'invalid_session' }
    );
  }
}

// ─── Session Files → SQLite Snapshot ───────────────────────────

function parseAuthKeyFilename(name) {
  if (
    typeof name !== 'string' ||
    !name.endsWith('.json') ||
    name === 'creds.json'
  ) {
    return null;
  }

  const base = name.slice(0, -5);

  const type = AUTH_KEY_TYPES.find(
    candidate => base.startsWith(`${candidate}-`)
  );

  if (!type) return null;

  const id = base
    .slice(type.length + 1)
    .replace(/__/g, '/')
    .replace(/-/g, ':');

  return id ? { type, id } : null;
}

function filesToSnapshot(files) {
  if (!files || typeof files !== 'object') return null;

  const now = Date.now();

  const credsFile = canonicalAuthJson(
    files['creds.json']
  );

  if (
    !credsFile ||
    typeof credsFile !== 'object' ||
    Array.isArray(credsFile)
  ) {
    return null;
  }

  const sessionCreds = [{
    key: 'creds',
    value: JSON.stringify(credsFile),
    updated_at: now
  }];

  const sessionKeys = [];

  for (const [name, value] of Object.entries(files)) {
    if (name === 'creds.json') continue;

    const parsed = parseAuthKeyFilename(name);

    if (!parsed || !value || typeof value !== 'object') {
      continue;
    }

    sessionKeys.push({
      type: parsed.type,
      id: parsed.id,
      value: JSON.stringify(canonicalAuthJson(value)),
      updated_at: now
    });
  }

  const sessionAuthMeta = [
    { key: 'status', value: 'verified' },
    { key: 'source', value: 'ARYAN-X-session-client' }
  ];

  return {
    creds: sessionCreds,
    keys: sessionKeys,
    meta: sessionAuthMeta
  };
}

// ─── Snapshot Validation ───────────────────────────────────────

function validateSnapshot(payload) {
  if (!payload || typeof payload !== 'object') {
    return null;
  }

  const creds = Array.isArray(payload.creds)
    ? payload.creds
    : Array.isArray(payload.sessionCreds)
      ? payload.sessionCreds
      : null;

  const keys = Array.isArray(payload.keys)
    ? payload.keys
    : Array.isArray(payload.sessionKeys)
      ? payload.sessionKeys
      : null;

  const meta = Array.isArray(payload.meta)
    ? payload.meta
    : Array.isArray(payload.sessionAuthMeta)
      ? payload.sessionAuthMeta
      : null;

  if (!creds || !keys || !meta) return null;

  if (!creds.some(row =>
    row?.key === 'creds' &&
    typeof row.value === 'string'
  )) {
    return null;
  }

  if (meta.find(row => row?.key === 'status')?.value !== 'verified') {
    return null;
  }

  if (!creds.every(row =>
    typeof row?.key === 'string' &&
    typeof row?.value === 'string'
  )) {
    return null;
  }

  if (!keys.every(row =>
    typeof row?.type === 'string' &&
    typeof row?.id === 'string' &&
    typeof row?.value === 'string'
  )) {
    return null;
  }

  if (!meta.every(row =>
    typeof row?.key === 'string' &&
    typeof row?.value === 'string'
  )) {
    return null;
  }

  return { creds, keys, meta };
}

// ─── Normalize Different Session Structures ───────────────────

function payloadToSnapshot(payload) {
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload, BufferJSON?.reviver);
    } catch (_) {
      return null;
    }
  }

  if (!payload || typeof payload !== 'object') {
    return null;
  }

  // Already a database snapshot.
  const directSnapshot = validateSnapshot(payload);
  if (directSnapshot) return directSnapshot;

  // Wrapped snapshot.
  if (payload.snapshot) {
    const wrapped = validateSnapshot(payload.snapshot);
    if (wrapped) return wrapped;
  }

  // Exported multi-file auth folder.
  const files =
    payload.files ||
    payload.authFiles ||
    payload.sessionFiles ||
    payload.auth ||
    null;

  if (
    files &&
    typeof files === 'object' &&
    files['creds.json']
  ) {
    return filesToSnapshot(files);
  }

  // Legacy shape: { creds: <creds object>, keys: { <type>: { <id>: <value> } } }
  // Some exporters store keys as an array of { type, id, value } records.
  if (
    payload.creds &&
    typeof payload.creds === 'object' &&
    !Array.isArray(payload.creds)
  ) {
    const now = Date.now();
    const serializeStoredValue = (value) => {
      if (typeof value === 'string') {
        try {
          JSON.parse(value, BufferJSON?.reviver);
          return value;
        } catch (_) {}
      }
      return JSON.stringify(canonicalAuthJson(value));
    };
    const creds = [{
      key: 'creds',
      value: JSON.stringify(canonicalAuthJson(payload.creds)),
      updated_at: now
    }];
    const keys = [];

    if (Array.isArray(payload.keys)) {
      for (const row of payload.keys) {
        if (
          row &&
          typeof row.type === 'string' &&
          typeof row.id === 'string' &&
          Object.prototype.hasOwnProperty.call(row, 'value')
        ) {
          keys.push({
            type: row.type,
            id: row.id,
            value: serializeStoredValue(row.value),
            updated_at: Number(row.updated_at || now)
          });
        }
      }
    } else if (payload.keys && typeof payload.keys === 'object') {
      for (const [typeOrFilename, values] of Object.entries(payload.keys)) {
        // File-export maps can already contain the original key filename.
        if (typeOrFilename.endsWith('.json')) {
          const parsed = parseAuthKeyFilename(typeOrFilename);
          if (parsed && values && typeof values === 'object') {
            keys.push({
              type: parsed.type,
              id: parsed.id,
              value: JSON.stringify(canonicalAuthJson(values)),
              updated_at: now
            });
          }
          continue;
        }

        if (!AUTH_KEY_TYPES.includes(typeOrFilename) ||
            !values || typeof values !== 'object') {
          continue;
        }

        const entries = Array.isArray(values)
          ? values.map((row) => [String(row?.id ?? ''), row?.value])
          : Object.entries(values);

        for (const [id, value] of entries) {
          if (!id || !value || typeof value !== 'object') continue;
          keys.push({
            type: typeOrFilename,
            id,
            value: JSON.stringify(canonicalAuthJson(value)),
            updated_at: now
          });
        }
      }
    }

    return {
      creds,
      keys,
      meta: [
        { key: 'status', value: 'verified' },
        { key: 'source', value: 'ARYAN-X-legacy-session' }
      ]
    };
  }

  // Direct raw creds.json contents (older SESSION_ID exports).
  if (
    !Array.isArray(payload) &&
    typeof payload === 'object' &&
    !payload.sessionCreds &&
    !payload.sessionKeys &&
    !payload.creds &&
    !payload['creds.json']
  ) {
    return filesToSnapshot({ 'creds.json': payload });
  }

  return null;
}

// ─── SQLite Restoration ────────────────────────────────────────

function restoreSnapshotIntoSQLite(db, inputSnapshot) {
  if (!db) {
    throw new SessionServerError(
      'SQLite database is required'
    );
  }

  const snapshot = validateSnapshot(inputSnapshot);

  if (!snapshot) {
    throw new SessionServerError(
      'Invalid session snapshot',
      { code: 'session_state_missing' }
    );
  }

  const now = Date.now();

  const insertCred = db.prepare(`
    INSERT INTO session_creds
      (key, value, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = excluded.updated_at
  `);

  const insertKey = db.prepare(`
    INSERT INTO session_keys
      (type, id, value, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(type, id) DO UPDATE SET
      value = excluded.value,
      updated_at = excluded.updated_at
  `);

  const insertMeta = db.prepare(`
    INSERT INTO session_auth_meta (key, value)
    VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value
  `);

  const restore = db.transaction(() => {
    db.prepare('DELETE FROM session_creds').run();
    db.prepare('DELETE FROM session_keys').run();
    db.prepare('DELETE FROM session_auth_meta').run();

    for (const row of snapshot.creds) {
      insertCred.run(
        row.key,
        row.value,
        Number(row.updated_at || now)
      );
    }

    for (const row of snapshot.keys) {
      insertKey.run(
        row.type,
        row.id,
        row.value,
        Number(row.updated_at || now)
      );
    }

    for (const row of snapshot.meta) {
      insertMeta.run(row.key, row.value);
    }

    // Populate the same migration counters used by the native file-to-SQLite
    // importer. They are diagnostic/audit values, but allow startup validation
    // to verify that imported Signal key types are complete.
    const metaKeys = new Set(snapshot.meta.map((row) => row.key));
    const defaults = [
      ['source_key_files', String(snapshot.keys.length)],
      ['database_key_rows', String(snapshot.keys.length)],
      ['source_json_files', String(snapshot.creds.length + snapshot.keys.length)],
      ['pending_file_migration', '0'],
      ['migrated_at', String(now)]
    ];
    for (const [key, value] of defaults) {
      if (!metaKeys.has(key)) insertMeta.run(key, value);
    }
  });

  restore();

  return {
    credentialRows: snapshot.creds.length,
    keyRows: snapshot.keys.length,
    metaRows: snapshot.meta.length
  };
}

// ─── Legacy Session Restoration ────────────────────────────────

async function restoreLegacySession(db) {
  const sessionId = getConfiguredSession();

  if (!isLegacySession(sessionId)) {
    throw new SessionServerError(
      'Invalid legacy session format',
      { code: 'invalid_session' }
    );
  }

  const encoded = getLegacyPayload(sessionId);

  const payload = decodeSessionJSON(encoded);

  const snapshot = payloadToSnapshot(payload);

  if (!snapshot) {
    throw new SessionServerError(
      'Legacy session does not contain valid authentication data',
      { code: 'session_state_missing' }
    );
  }

  const restored = restoreSnapshotIntoSQLite(db, snapshot);

  state.offlineMode = true;
  state.leaseToken = null;
  state.leaseExpiresAt = 0;
  state.sessionId = null;
  state.sessionMeta = {
    format: 'legacy',
    source: 'local-base64'
  };

  return {
    ...restored,
    format: 'legacy',
    version: null,
    sessionId: null
  };
}

// ─── New Remote Session Restoration ────────────────────────────

async function fetchAndRestoreNewSession(db) {
  const handle = getConfiguredToken();

  if (!isNewSession(handle)) {
    throw new SessionServerError(
      'Invalid new ARYAN-X:~ Session ID',
      { code: 'invalid_session' }
    );
  }

  const serverUrl = getServerUrl();

  let response;

  try {
    response = await fetch(
      `${serverUrl}/session/${encodeURIComponent(handle)}`,
      {
        headers: {
          Accept: 'text/plain, application/json'
        },
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS)
      }
    );
  } catch (error) {
    throw new SessionServerError(
      `Session Server unreachable: ${error.message}`
    );
  }

  if (!response.ok) {
    const status = response.status;

    throw new SessionServerError(
      'This Session ID is unknown or unavailable',
      {
        status,
        code: [401, 403, 404].includes(status)
          ? 'session_revoked'
          : 'request_failed'
      }
    );
  }

  const responseText = (await response.text()).trim();

  if (!responseText) {
    throw new SessionServerError(
      'Session Server returned an empty response',
      { code: 'session_state_missing' }
    );
  }

  let payload;

  // Accept either a JSON response or a prefixed gzip/Base64 blob.
  if (
    responseText.startsWith('{') ||
    responseText.startsWith('[')
  ) {
    try {
      payload = JSON.parse(
        responseText,
        BufferJSON?.reviver
      );
    } catch (_) {
      throw new SessionServerError(
        'Session Server returned invalid JSON',
        { code: 'session_state_missing' }
      );
    }
  } else {
    let blob = responseText;

    const prefix = blob.match(/^ARYAN-X:~/);

    if (prefix) {
      blob = blob.slice(prefix[0].length);
    }

    payload = decodeSessionJSON(blob);
  }

  const snapshot = payloadToSnapshot(payload);

  if (!snapshot) {
    throw new SessionServerError(
      'Remote session does not contain valid authentication data',
      { code: 'session_state_missing' }
    );
  }

  const restored = restoreSnapshotIntoSQLite(db, snapshot);

  state.offlineMode = true;
  state.leaseToken = null;
  state.leaseExpiresAt = 0;
  state.sessionId = null;

  state.sessionMeta = {
    format: 'new',
    source: 'remote-session-server'
  };

  return {
    ...restored,
    format: 'new',
    version: null,
    sessionId: null
  };
}

// ─── Automatic Session Restoration ─────────────────────────────

async function fetchAndRestoreSnapshot(db) {
  if (db) state.lastDb = db;

  const format = getSessionFormat(getConfiguredSession());

  if (format === 'new') {
    return fetchAndRestoreNewSession(db);
  }

  if (format === 'legacy') {
    return restoreLegacySession(db);
  }

  throw new SessionServerError(
    'Invalid SESSION_ID. Expected ARYAN-X:~ handle or Aryan-x:~ Base64 data',
    { code: 'invalid_session' }
  );
}

// ─── Authentication ────────────────────────────────────────────

async function authenticate({ db = null } = {}) {
  if (state.revoked) {
    throw new SessionServerError(
      'Session was revoked',
      { code: 'session_revoked' }
    );
  }

  if (state.authPromise) return state.authPromise;

  if (db) state.lastDb = db;

  const sessionId = getConfiguredSession();
  const format = getSessionFormat(sessionId);

  if (format === 'invalid') {
    throw new SessionServerError(
      'No valid session configured in SESSION_ID',
      { code: 'invalid_session' }
    );
  }

  state.authPromise = Promise.resolve()
    .then(() => {
      state.leaseToken = sessionId;
      state.leaseExpiresAt =
        Date.now() + LEASE_DURATION_MS;

      state.everAuthenticated = true;

      return {
        session: null,
        format,
        lease: {
          token: format === 'new' ? sessionId : null,
          expiresAt: state.leaseExpiresAt
        }
      };
    })
    .finally(() => {
      state.authPromise = null;
    });

  return state.authPromise;
}

function isAuthenticated() {
  return Boolean(
    state.leaseToken &&
    Date.now() < state.leaseExpiresAt
  );
}

// ─── Revocation ────────────────────────────────────────────────

async function revokeSession(reason = 'whatsapp-logout') {
  if (state.revoked) {
    return {
      revoked: false,
      skipped: 'already-revoked'
    };
  }

  state.revoked = true;
  state.leaseToken = null;
  state.leaseExpiresAt = 0;

  return {
    revoked: true,
    localOnly: true,
    reason
  };
}

// ─── Status ────────────────────────────────────────────────────

function getStatus() {
  const sessionId = getConfiguredSession();

  return {
    tokenMode: isTokenModeActive(),
    sessionFormat: getSessionFormat(sessionId),
    serverConfigured: Boolean(getServerUrl()),
    authenticated: isAuthenticated(),
    sessionId: null,
    sessionMeta: state.sessionMeta,
    offlineMode: state.offlineMode,
    revoked: state.revoked
  };
}

// ─── Exports ───────────────────────────────────────────────────

module.exports = {
  HANDLE_PATTERN: NEW_HANDLE_PATTERN,

  DEFAULT_SESSION_SERVER_URL,

  isTeddyHandle,
  isNewSession,
  isLegacySession,
  getSessionFormat,
  describeHandleProblem,

  getServerUrl,
  getConfiguredToken,
  getConfiguredSession,
  getLegacyPayload,

  isTokenModeActive,
  markOfflineMode,

  sha256Hex,
  handleBotIdSuffix,

  authenticate,
  isAuthenticated,

  filesToSnapshot,
  payloadToSnapshot,
  restoreSnapshotIntoSQLite,
  validateSnapshot,

  decodeBase64Payload,
  decodeSessionJSON,

  restoreLegacySession,
  fetchAndRestoreNewSession,
  fetchAndRestoreSnapshot,

  SessionServerError,
  revokeSession,
  getStatus
};
