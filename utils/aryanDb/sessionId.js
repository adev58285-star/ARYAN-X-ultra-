'use strict';

/**
 * Base64 SESSION_ID support.
 *
 * Accepted forms (the payload is identical in every form):
 *   <base64>
 *   Aryan:~<base64>
 *   Aryran:~<base64>   (common typo, accepted deliberately)
 *
 * The decoded payload may be plain JSON or gzip-compressed JSON containing
 * either Baileys creds directly, { creds }, { files: { 'creds.json': ... } },
 * or a SQLite auth snapshot ({ sessionCreds, sessionKeys, sessionAuthMeta }).
 * Legacy short ARYAN-X~ handles are handled by sessionServer.js, not here.
 */

const crypto = require('crypto');
const zlib = require('zlib');

const PREFIX_RE = /^(?:ARYAN-X~|aryan(?::?~|:)|aryran(?::?~|:))/i;
const LEGACY_HANDLE_RE = /^ARYAN-X:?~?:?[A-Za-z0-9]{4,32}$/i;
const BASE64_RE = /^[A-Za-z0-9+/=_-]+$/;

function clean(value) {
  let raw = String(value || '').trim();
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
    raw = raw.slice(1, -1).trim();
  }
  return raw.replace(/\s+/g, '');
}

function splitPrefix(value) {
  const raw = clean(value);
  const match = raw.match(PREFIX_RE);
  return {
    raw,
    prefix: match ? match[0] : '',
    payload: match ? raw.slice(match[0].length) : raw,
  };
}

function isLegacyHandle(value) {
  return LEGACY_HANDLE_RE.test(clean(value));
}

function looksLikeBase64Payload(payload) {
  // Real creds JSON is far longer than a legacy handle. The length floor also
  // stops short random strings being treated as sessions.
  return payload.length >= 40 && BASE64_RE.test(payload);
}

function isBase64SessionId(value) {
  const { payload } = splitPrefix(value);
  return looksLikeBase64Payload(payload) && decodeSessionId(value) !== null;
}

function isSupportedSessionId(value) {
  return isLegacyHandle(value) || isBase64SessionId(value);
}

function decodePayload(payload) {
  const normalized = payload.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  let bytes = Buffer.from(padded, 'base64');
  if (!bytes.length) return null;
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = zlib.gunzipSync(bytes);
  return JSON.parse(bytes.toString('utf8'));
}

function isCreds(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) && (
    value.noiseKey || value.signedIdentityKey || value.registrationId || value.me || value.registered === true
  ));
}

function snapshotFromDecoded(decoded) {
  if (!decoded || typeof decoded !== 'object') return null;

  if (Array.isArray(decoded.sessionCreds)) {
    const creds = decoded.sessionCreds;
    const keys = Array.isArray(decoded.sessionKeys) ? decoded.sessionKeys : [];
    const meta = Array.isArray(decoded.sessionAuthMeta) ? decoded.sessionAuthMeta : [];
    if (!creds.some((row) => row?.key === 'creds' && typeof row.value === 'string')) return null;
    return {
      creds,
      keys,
      meta: meta.length ? meta : [
        { key: 'status', value: 'verified' },
        { key: 'source', value: 'base64-session-id' },
      ],
    };
  }

  const files = decoded.files && typeof decoded.files === 'object' ? decoded.files : null;
  const creds = files?.['creds.json'] || decoded.creds || (isCreds(decoded) ? decoded : null);
  if (!isCreds(creds)) return null;

  return {
    files: { ...(files || {}), 'creds.json': creds },
    creds: [{ key: 'creds', value: JSON.stringify(creds), updated_at: Date.now() }],
    keys: [],
    meta: [
      { key: 'status', value: 'verified' },
      { key: 'source', value: 'base64-session-id' },
    ],
  };
}

function decodeSessionId(value) {
  const { payload } = splitPrefix(value);
  if (!looksLikeBase64Payload(payload)) return null;
  try {
    return snapshotFromDecoded(decodePayload(payload));
  } catch (_) {
    return null;
  }
}

function fingerprintSessionId(value) {
  const { payload } = splitPrefix(value);
  // Prefixless, Aryan:~ and Aryran:~ forms of one session share a fingerprint.
  const identity = looksLikeBase64Payload(payload) ? payload.replace(/=+$/, '') : clean(value).toLowerCase();
  return crypto.createHash('sha256').update(identity).digest('hex');
}

function encodeSessionId(creds, { prefix = 'ARYAN-X~', gzip = true } = {}) {
  const json = Buffer.from(JSON.stringify(creds), 'utf8');
  const bytes = gzip ? zlib.gzipSync(json) : json;
  return `${prefix}${bytes.toString('base64')}`;
}

module.exports = {
  PREFIX_RE,
  clean,
  splitPrefix,
  isLegacyHandle,
  isBase64SessionId,
  isSupportedSessionId,
  decodeSessionId,
  fingerprintSessionId,
  encodeSessionId,
};
