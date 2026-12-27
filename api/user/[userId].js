const fs = require('fs');
const path = require('path');
const os = require('os');
const { mergeDeletedParties, mergeSavedParties } = require('../../lib/user-merge');

// Persistent storage: Upstash Redis via Vercel Marketplace integration.
// The integration sets KV_REST_API_URL / KV_REST_API_TOKEN on the project
// (UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN are also accepted).
// Without those env vars the handler falls back to the ephemeral tmp dir,
// which is per-instance on Vercel and loses data — that fallback exists only
// so the app keeps working before the integration is connected.
const REDIS_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
const REDIS_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
const USE_REDIS = Boolean(REDIS_URL && REDIS_TOKEN);

const DATA_DIR = path.join(os.tmpdir(), 'pokemon-champions-users');

function safeUserId(id) {
  return id.replace(/[^a-zA-Z0-9_-]/g, '').substring(0, 32);
}

function getUserFilePath(userId) {
  return path.join(DATA_DIR, safeUserId(userId) + '.json');
}

function emptyData() {
  return { party: [], savedParties: [], deletedParties: [], battleLogs: [], memo: '', partyName: '', account: null };
}

async function redisCommand(args) {
  const res = await fetch(REDIS_URL, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + REDIS_TOKEN,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(args),
  });
  if (!res.ok) throw new Error('Redis request failed: ' + res.status);
  const json = await res.json();
  return json.result;
}

function readTmp(userId) {
  try {
    const filePath = getUserFilePath(userId);
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (e) {
    return null;
  }
}

function writeTmp(userId, data) {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(getUserFilePath(userId), JSON.stringify(data, null, 2), 'utf8');
    return true;
  } catch (e) {
    console.error('tmp write failed:', e);
    return false;
  }
}

// Returns { data, storage } where storage is 'redis' or 'tmp'.
async function readUser(userId) {
  if (USE_REDIS) {
    try {
      const raw = await redisCommand(['GET', 'user:' + userId]);
      if (raw) return { data: JSON.parse(raw), storage: 'redis' };
      // Nothing in Redis yet: migrate whatever this instance still has in tmp.
      const tmp = readTmp(userId);
      if (tmp) {
        await redisCommand(['SET', 'user:' + userId, JSON.stringify(tmp)]);
        return { data: tmp, storage: 'redis' };
      }
      return { data: emptyData(), storage: 'redis' };
    } catch (e) {
      console.error('Redis read failed, falling back to tmp:', e);
    }
  }
  return { data: readTmp(userId) || emptyData(), storage: 'tmp' };
}

async function writeUser(userId, data) {
  if (USE_REDIS) {
    try {
      await redisCommand(['SET', 'user:' + userId, JSON.stringify(data)]);
      writeTmp(userId, data); // best-effort cache
      return 'redis';
    } catch (e) {
      console.error('Redis write failed, falling back to tmp:', e);
    }
  }
  if (!writeTmp(userId, data)) throw new Error('Failed to save user data');
  return 'tmp';
}

function sendJson(res, status, obj) {
  if (res.status) res.status(status);
  else res.statusCode = status;
  if (res.json) res.json(obj);
  else {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(obj));
  }
}

module.exports = async function handler(req, res) {
  // GitHub Pages（別オリジン）からもログインAPIを使えるようにする
  if (res.setHeader) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }
  if (req.method === 'OPTIONS') {
    if (res.status) res.status(204);
    else res.statusCode = 204;
    if (res.end) res.end();
    return;
  }
  try {
    const userId = safeUserId((req.query?.userId || req.params?.userId || '') + '');
    if (!userId) {
      sendJson(res, 400, { error: 'Invalid user ID' });
      return;
    }

    if (req.method === 'GET') {
      const { data, storage } = await readUser(userId);
      sendJson(res, 200, { ...emptyData(), ...data, storage });
    } else if (req.method === 'POST') {
      const { data: existing } = await readUser(userId);
      const body = req.body || {};
      const deletedParties = mergeDeletedParties(existing.deletedParties, body.deletedParties);
      const data = {
        party: body.party !== undefined ? body.party : (existing.party || []),
        // Union-merge instead of replacing: a stale client cannot drop parties
        // it does not know about, and tombstones keep deletions deleted.
        savedParties: body.savedParties !== undefined
          ? mergeSavedParties(existing.savedParties, body.savedParties, deletedParties)
          : mergeSavedParties(existing.savedParties, [], deletedParties),
        deletedParties,
        battleLogs: body.battleLogs !== undefined ? body.battleLogs : (existing.battleLogs || []),
        memo: body.memo !== undefined ? body.memo : (existing.memo || ''),
        partyName: body.partyName !== undefined ? body.partyName : (existing.partyName || ''),
        account: body.account !== undefined ? body.account : (existing.account || null),
        updatedAt: new Date().toISOString(),
      };
      const storage = await writeUser(userId, data);
      sendJson(res, 200, { success: true, storage });
    } else {
      sendJson(res, 405, { error: 'Method not allowed' });
    }
  } catch (e) {
    console.error('Handler error:', e);
    try {
      sendJson(res, 500, { error: 'Server error' });
    } catch (e2) {}
  }
};
