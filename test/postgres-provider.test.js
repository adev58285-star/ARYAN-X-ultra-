'use strict';
const assert = require('assert');
const pg = require('../utils/aryanDb/pgAdapter');

// Allowed providers
assert.strictEqual(pg.detectProvider('postgres://u:p@ep-cool-123.eu-central-1.aws.neon.tech/db?sslmode=require', {}), 'neon');
assert.strictEqual(pg.detectProvider('postgresql://u:p@db.abcdefgh.supabase.co:5432/postgres', {}), 'supabase');
assert.strictEqual(pg.detectProvider('postgres://postgres.ref:p@aws-0-eu-central-1.pooler.supabase.com:6543/postgres', {}), 'supabase');
assert.strictEqual(pg.detectProvider('postgres://u:p@ec2-1-2-3-4.compute-1.amazonaws.com:5432/db', { DYNO: 'web.1' }), 'heroku');
assert.strictEqual(pg.detectProvider('postgres://u:p@host.heroku.com/db', {}), 'heroku');

// Everything else -> SQLite only
for (const url of [
  'postgres://u:p@localhost:5432/db',
  'postgres://u:p@db.example.com/db',
  'postgres://u:p@ec2-1.compute.amazonaws.com/db',
  'postgres://u:p@containers-us-west.railway.app/db',
  'postgres://u:p@neon.tech.evil.com/db',
  '', 'not-a-url',
]) assert.strictEqual(pg.detectProvider(url, {}), null, url);

// Neon/Supabase URLs: sslmode/channel_binding stripped, TLS applied
const neon = pg.normalizePgConfig('postgres://u:p@ep-x.neon.tech/db?sslmode=require&channel_binding=require');
assert(!/sslmode|channel_binding/.test(neon.connectionString));
assert(neon.ssl && neon.ssl.rejectUnauthorized === false);

console.log('postgres-provider tests passed');
