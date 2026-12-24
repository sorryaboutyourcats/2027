import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import worker, { DAY_MS, DEFAULT_NOTES } from '../src/index.js';

const AUTHOR_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const AUTHOR_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

function createMockD1(initialNotes = []) {
  let nextId = 1;
  let notes = initialNotes.map((n, idx) => ({
    id: nextId++,
    text: typeof n === 'string' ? n : n.text,
    sort_order: typeof n === 'string' ? idx : (n.sort_order ?? idx),
    last_checked_in_at: typeof n === 'string' ? null : (n.last_checked_in_at ?? null),
    author_hash: typeof n === 'string' ? null : (n.author_hash ?? null),
    created_at: Date.now(),
    updated_at: Date.now(),
  }));
  const rateLimits = new Map();

  function sortNotes(list) {
    return [...list].sort((a, b) => (a.sort_order - b.sort_order) || (b.id - a.id));
  }

  function makeStatement(sql, params = []) {
    const normalizedSql = sql.replace(/\s+/g, ' ').trim();

    async function execFirst() {
      if (normalizedSql === 'SELECT 1 AS ok') {
        return { ok: 1 };
      }
      if (normalizedSql === 'SELECT COUNT(*) AS count FROM notes') {
        return { count: notes.length };
      }
      if (normalizedSql === 'SELECT id, text, last_checked_in_at, author_hash FROM notes WHERE text = ?') {
        const row = notes.find((n) => n.text === params[0]);
        return row ? { id: row.id, text: row.text, last_checked_in_at: row.last_checked_in_at, author_hash: row.author_hash } : null;
      }
      if (normalizedSql === 'SELECT id, text, last_checked_in_at, author_hash FROM notes WHERE id = ?') {
        const row = notes.find((n) => n.id === params[0]);
        return row ? { id: row.id, text: row.text, last_checked_in_at: row.last_checked_in_at, author_hash: row.author_hash } : null;
      }
      if (normalizedSql.startsWith('INSERT INTO notes (text, sort_order, last_checked_in_at, author_hash, created_at, updated_at) VALUES (?, COALESCE((SELECT MIN(sort_order) - 1 FROM notes), 0), ?, ?, ?, ?)')) {
        const [text, lastCheckedInAt, authorHash, createdAt, updatedAt] = params;
        if (notes.some((n) => n.text === text)) {
          throw new Error('UNIQUE constraint failed: notes.text');
        }
        const minOrder = notes.length ? Math.min(...notes.map((n) => n.sort_order)) - 1 : 0;
        const row = {
          id: nextId++,
          text,
          sort_order: minOrder,
          last_checked_in_at: lastCheckedInAt,
          author_hash: authorHash,
          created_at: createdAt,
          updated_at: updatedAt,
        };
        notes.push(row);
        return { id: row.id, text: row.text, last_checked_in_at: row.last_checked_in_at, author_hash: row.author_hash };
      }
      if (normalizedSql.startsWith('UPDATE notes SET last_checked_in_at = ?, updated_at = ? WHERE id = ? RETURNING')) {
        const [ts, updatedAt, id] = params;
        const row = notes.find((n) => n.id === id);
        if (!row) return null;
        row.last_checked_in_at = ts;
        row.updated_at = updatedAt;
        return { id: row.id, text: row.text, last_checked_in_at: row.last_checked_in_at, author_hash: row.author_hash };
      }
      if (normalizedSql.startsWith('UPDATE notes SET text = ?, updated_at = ? WHERE id = ? RETURNING')) {
        const [text, updatedAt, id] = params;
        const row = notes.find((n) => n.id === id);
        if (!row) return null;
        if (notes.some((n) => n.text === text && n.id !== id)) {
          throw new Error('UNIQUE constraint failed: notes.text');
        }
        row.text = text;
        row.updated_at = updatedAt;
        return { id: row.id, text: row.text, last_checked_in_at: row.last_checked_in_at, author_hash: row.author_hash };
      }
      if (normalizedSql === 'DELETE FROM notes WHERE id = ? RETURNING id') {
        const idx = notes.findIndex((n) => n.id === params[0]);
        if (idx === -1) return null;
        const [removed] = notes.splice(idx, 1);
        return { id: removed.id };
      }
      if (normalizedSql.startsWith('INSERT INTO rate_limits')) {
        const [bucketKey, nowInsert, nowCheck, windowMs] = params;
        const existing = rateLimits.get(bucketKey);
        if (!existing || nowCheck - existing.window_start >= windowMs) {
          const next = { bucket_key: bucketKey, count: 1, window_start: nowInsert };
          rateLimits.set(bucketKey, next);
          return { count: next.count, window_start: next.window_start };
        }
        existing.count += 1;
        return { count: existing.count, window_start: existing.window_start };
      }
      throw new Error(`Unhandled first SQL: ${normalizedSql}`);
    }

    async function execAll() {
      if (normalizedSql === 'SELECT id, text, last_checked_in_at, author_hash FROM notes ORDER BY sort_order ASC, id DESC LIMIT ?') {
        const limit = params[0];
        return {
          results: sortNotes(notes)
            .slice(0, limit)
            .map((r) => ({ id: r.id, text: r.text, last_checked_in_at: r.last_checked_in_at, author_hash: r.author_hash })),
        };
      }
      if (normalizedSql === 'SELECT text, last_checked_in_at, author_hash FROM notes') {
        return {
          results: notes.map((r) => ({ text: r.text, last_checked_in_at: r.last_checked_in_at, author_hash: r.author_hash })),
        };
      }
      throw new Error(`Unhandled all SQL: ${normalizedSql}`);
    }

    async function execRun() {
      if (normalizedSql === 'DELETE FROM notes') {
        notes = [];
        return { success: true };
      }
      if (normalizedSql === 'DELETE FROM rate_limits WHERE window_start < ?') {
        const cutoff = params[0];
        for (const [k, v] of rateLimits.entries()) {
          if (v.window_start < cutoff) rateLimits.delete(k);
        }
        return { success: true };
      }
      if (normalizedSql === 'UPDATE notes SET last_checked_in_at = ?, updated_at = ? WHERE id = ?') {
        const [ts, updatedAt, id] = params;
        const row = notes.find((n) => n.id === id);
        if (row) {
          row.last_checked_in_at = ts;
          row.updated_at = updatedAt;
        }
        return { success: true };
      }
      if (normalizedSql === 'INSERT INTO notes (text, sort_order, last_checked_in_at, author_hash, created_at, updated_at) VALUES (?, ?, NULL, NULL, ?, ?)') {
        const [text, sortOrder, createdAt, updatedAt] = params;
        if (notes.some((n) => n.text === text)) {
          throw new Error('UNIQUE constraint failed: notes.text');
        }
        notes.push({
          id: nextId++,
          text,
          sort_order: sortOrder,
          last_checked_in_at: null,
          author_hash: null,
          created_at: createdAt,
          updated_at: updatedAt,
        });
        return { success: true };
      }
      if (normalizedSql === 'INSERT INTO notes (text, sort_order, last_checked_in_at, author_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)') {
        const [text, sortOrder, lastCheckedInAt, authorHash, createdAt, updatedAt] = params;
        if (notes.some((n) => n.text === text)) {
          throw new Error('UNIQUE constraint failed: notes.text');
        }
        notes.push({
          id: nextId++,
          text,
          sort_order: sortOrder,
          last_checked_in_at: lastCheckedInAt,
          author_hash: authorHash,
          created_at: createdAt,
          updated_at: updatedAt,
        });
        return { success: true };
      }
      throw new Error(`Unhandled run SQL: ${normalizedSql}`);
    }

    return {
      bind(...boundParams) {
        return makeStatement(sql, boundParams);
      },
      first: execFirst,
      all: execAll,
      run: execRun,
    };
  }

  return {
    prepare(sql) {
      return makeStatement(sql);
    },
    async batch(statements) {
      const results = [];
      for (const stmt of statements) {
        results.push(await stmt.run());
      }
      return results;
    },
  };
}

function makeEnv(initialNotes = DEFAULT_NOTES, overrides = {}) {
  return {
    DB: createMockD1(initialNotes),
    ALLOWED_ORIGINS: 'https://2027.watch,https://www.2027.watch,https://sorryaboutyourcats.github.io',
    ADMIN_TOKEN: 'super-secret-test-token',
    IP_SALT: 'test-salt',
    ...overrides,
  };
}

function makeCtx() {
  const pending = [];
  return {
    waitUntil(promise) {
      pending.push(promise);
    },
    pending,
  };
}

async function call(env, path, options = {}) {
  const ctx = makeCtx();
  const req = new Request(`https://wall-2027.sorryaboutyourcats.workers.dev${path}`, options);
  const res = await worker.fetch(req, env, ctx);
  await Promise.allSettled(ctx.pending);
  return res;
}

describe('wall-2027 worker', () => {
  it('returns health check and wall notes with 24h check-in expiry and never exposes author_hash', async () => {
    const now = Date.now();
    const env = makeEnv([
      { text: 'fresh note', sort_order: 0, last_checked_in_at: now - 1000 },
      { text: 'expired note', sort_order: 1, last_checked_in_at: now - DAY_MS - 5000 },
    ]);

    const health = await call(env, '/api/health');
    assert.equal(health.status, 200);
    const healthJson = await health.json();
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.service, 'wall-2027');

    const wall = await call(env, '/api/wall');
    assert.equal(wall.status, 200);
    assert.equal(wall.headers.get('Cache-Control'), 'no-store');
    const wallJson = await wall.json();
    assert.equal(wallJson.notes.length, 2);
    assert.ok(wallJson.notes[0].lastCheckedInAt);
    assert.equal(wallJson.notes[0].canCheckIn, false);
    assert.equal('author_hash' in wallJson.notes[0], false);
    assert.equal(wallJson.notes[1].lastCheckedInAt, null);
  });

  it('handles CORS including X-Author-Key for allowed origins, localhost, null, and rejects unlisted origins', async () => {
    const env = makeEnv(['one']);

    const allowedApex = await call(env, '/api/notes', {
      method: 'OPTIONS',
      headers: { Origin: 'https://2027.watch' },
    });
    assert.equal(allowedApex.status, 204);
    assert.equal(allowedApex.headers.get('Access-Control-Allow-Origin'), 'https://2027.watch');
    assert.match(allowedApex.headers.get('Access-Control-Allow-Headers') || '', /X-Author-Key/);

    const allowedWww = await call(env, '/api/notes', {
      method: 'OPTIONS',
      headers: { Origin: 'https://www.2027.watch' },
    });
    assert.equal(allowedWww.status, 204);
    assert.equal(allowedWww.headers.get('Access-Control-Allow-Origin'), 'https://www.2027.watch');

    const allowed = await call(env, '/api/notes', {
      method: 'OPTIONS',
      headers: { Origin: 'https://sorryaboutyourcats.github.io' },
    });
    assert.equal(allowed.status, 204);
    assert.equal(allowed.headers.get('Access-Control-Allow-Origin'), 'https://sorryaboutyourcats.github.io');
    assert.match(allowed.headers.get('Access-Control-Allow-Headers') || '', /X-Author-Key/);

    const localhost = await call(env, '/api/wall', {
      headers: { Origin: 'http://localhost:8000' },
    });
    assert.equal(localhost.headers.get('Access-Control-Allow-Origin'), 'http://localhost:8000');

    const fileOrigin = await call(env, '/api/wall', {
      headers: { Origin: 'null' },
    });
    assert.equal(fileOrigin.headers.get('Access-Control-Allow-Origin'), '*');

    const untrusted = await call(env, '/api/wall', {
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(untrusted.headers.get('Access-Control-Allow-Origin'), null);
  });

  it('adds notes, censors profanity, validates, rate-limits, and guards duplicate check-ins by ownership', async () => {
    const env = makeEnv(['existing unowned note']);

    const created = await call(env, '/api/notes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '1.2.3.4',
        'X-Author-Key': AUTHOR_A,
      },
      body: JSON.stringify({ text: '  run more   often  ' }),
    });
    assert.equal(created.status, 201);
    const createdJson = await created.json();
    assert.equal(createdJson.note.text, 'run more often');
    assert.equal(createdJson.note.canCheckIn, true);
    assert.equal(createdJson.existed, false);
    assert.equal(createdJson.censored, false);
    const firstCheckIn = createdJson.note.lastCheckedInAt;

    const censored = await call(env, '/api/notes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '1.2.3.4',
        'X-Author-Key': AUTHOR_A,
      },
      body: JSON.stringify({ text: 'no more sh1t excuses' }),
    });
    assert.equal(censored.status, 201);
    const censoredJson = await censored.json();
    assert.equal(censoredJson.note.text, 'no more s*** excuses');
    assert.equal(censoredJson.censored, true);

    // Duplicate POST from Author B must NOT refresh Author A's check-in timestamp
    const dupByOther = await call(env, '/api/notes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '1.2.3.4',
        'X-Author-Key': AUTHOR_B,
      },
      body: JSON.stringify({ text: 'run more often' }),
    });
    assert.equal(dupByOther.status, 200);
    const dupByOtherJson = await dupByOther.json();
    assert.equal(dupByOtherJson.existed, true);
    assert.equal(dupByOtherJson.note.canCheckIn, false);
    assert.equal(dupByOtherJson.note.lastCheckedInAt, firstCheckIn);

    // Duplicate POST from Author A DOES refresh check-in
    const dupByOwner = await call(env, '/api/notes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '1.2.3.4',
        'X-Author-Key': AUTHOR_A,
      },
      body: JSON.stringify({ text: 'run more often' }),
    });
    assert.equal(dupByOwner.status, 200);
    const dupByOwnerJson = await dupByOwner.json();
    assert.equal(dupByOwnerJson.existed, true);
    assert.equal(dupByOwnerJson.note.canCheckIn, true);
    assert.ok(dupByOwnerJson.note.lastCheckedInAt >= firstCheckIn);

    // Duplicate POST on unowned note must NOT set check-in
    const dupUnowned = await call(env, '/api/notes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '1.2.3.4',
        'X-Author-Key': AUTHOR_B,
      },
      body: JSON.stringify({ text: 'existing unowned note' }),
    });
    assert.equal(dupUnowned.status, 200);
    const dupUnownedJson = await dupUnowned.json();
    assert.equal(dupUnownedJson.existed, true);
    assert.equal(dupUnownedJson.note.canCheckIn, false);
    assert.equal(dupUnownedJson.note.lastCheckedInAt, null);

    const empty = await call(env, '/api/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
      body: JSON.stringify({ text: '   ' }),
    });
    assert.equal(empty.status, 400);

    const tooLong = await call(env, '/api/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
      body: JSON.stringify({ text: 'a'.repeat(121) }),
    });
    assert.equal(tooLong.status, 400);

    // 7 requests from 1.2.3.4 so far; exhaust up to 15, then verify 16th is 429
    for (let i = 0; i < 8; i++) {
      const r = await call(env, '/api/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
        body: JSON.stringify({ text: `note ${i}` }),
      });
      assert.equal(r.status, 201);
    }
    const limited = await call(env, '/api/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
      body: JSON.stringify({ text: 'one too many' }),
    });
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get('Retry-After')) >= 1);
  });

  it('enforces creator-only check-ins via X-Author-Key and rejects others and unowned defaults', async () => {
    const env = makeEnv(['seeded default']);

    const createdRes = await call(env, '/api/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Author-Key': AUTHOR_A },
      body: JSON.stringify({ text: 'author A resolution' }),
    });
    assert.equal(createdRes.status, 201);
    const createdJson = await createdRes.json();
    const noteId = createdJson.note.id;
    const origCheckIn = createdJson.note.lastCheckedInAt;

    // GET /api/wall ownership view for A, B, and anonymous
    const wallA = await (await call(env, '/api/wall', { headers: { 'X-Author-Key': AUTHOR_A } })).json();
    assert.equal(wallA.notes[0].canCheckIn, true);
    assert.equal(wallA.notes[1].canCheckIn, false);
    assert.equal('author_hash' in wallA.notes[0], false);

    const wallB = await (await call(env, '/api/wall', { headers: { 'X-Author-Key': AUTHOR_B } })).json();
    assert.equal(wallB.notes[0].canCheckIn, false);
    assert.equal(wallB.notes[1].canCheckIn, false);

    const wallAnon = await (await call(env, '/api/wall')).json();
    assert.equal(wallAnon.notes[0].canCheckIn, false);

    // No key -> 403
    const noKey = await call(env, '/api/checkins', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: noteId }),
    });
    assert.equal(noKey.status, 403);
    assert.equal((await noKey.json()).notOwner, true);

    // Wrong owner (Author B) -> 403 and timestamp unchanged
    const wrongOwner = await call(env, '/api/checkins', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Author-Key': AUTHOR_B },
      body: JSON.stringify({ id: noteId }),
    });
    assert.equal(wrongOwner.status, 403);
    assert.equal((await wrongOwner.json()).notOwner, true);
    const afterWrong = await (await call(env, '/api/wall')).json();
    assert.equal(afterWrong.notes[0].lastCheckedInAt, origCheckIn);

    // Unowned seeded default -> 403
    const defaultCheckIn = await call(env, '/api/checkins', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Author-Key': AUTHOR_A },
      body: JSON.stringify({ text: 'seeded default' }),
    });
    assert.equal(defaultCheckIn.status, 403);
    assert.equal((await defaultCheckIn.json()).notOwner, true);

    // Valid owner by id -> 200
    const byId = await call(env, '/api/checkins', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Author-Key': AUTHOR_A },
      body: JSON.stringify({ id: noteId }),
    });
    assert.equal(byId.status, 200);
    const byIdJson = await byId.json();
    assert.equal(byIdJson.note.canCheckIn, true);
    assert.ok(byIdJson.note.lastCheckedInAt >= origCheckIn);

    // Valid owner by text -> 200
    const byText = await call(env, '/api/checkins', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Author-Key': AUTHOR_A },
      body: JSON.stringify({ text: 'author A resolution' }),
    });
    assert.equal(byText.status, 200);

    // Unknown note -> 404
    const missing = await call(env, '/api/checkins', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Author-Key': AUTHOR_A },
      body: JSON.stringify({ text: 'does not exist' }),
    });
    assert.equal(missing.status, 404);
  });

  it('enforces admin auth, preserves author_hash on PATCH and PUT import, and supports reset', async () => {
    const env = makeEnv(['first note']);
    const authHeaderA = {
      'Content-Type': 'application/json',
      Authorization: 'Bearer super-secret-test-token',
      'X-Author-Key': AUTHOR_A,
    };
    const authHeaderB = {
      'Content-Type': 'application/json',
      Authorization: 'Bearer super-secret-test-token',
      'X-Author-Key': AUTHOR_B,
    };

    const unauth = await call(env, '/api/admin/verify', { method: 'POST' });
    assert.equal(unauth.status, 401);

    const wrong = await call(env, '/api/admin/verify', {
      method: 'POST',
      headers: { Authorization: 'Bearer wrong-token' },
    });
    assert.equal(wrong.status, 401);

    const okVerify = await call(env, '/api/admin/verify', {
      method: 'POST',
      headers: { Authorization: 'Bearer super-secret-test-token' },
    });
    assert.equal(okVerify.status, 200);

    const added = await call(env, '/api/admin/notes', {
      method: 'POST',
      headers: authHeaderA,
      body: JSON.stringify({ text: 'second note' }),
    });
    assert.equal(added.status, 201);
    const addedJson = await added.json();
    assert.equal(addedJson.note.canCheckIn, true);
    const secondId = addedJson.note.id;

    // Author B (admin) edits Author A's note -> original author_hash (A) must be preserved
    const patched = await call(env, `/api/admin/notes/${secondId}`, {
      method: 'PATCH',
      headers: authHeaderB,
      body: JSON.stringify({ text: 'updated second note' }),
    });
    assert.equal(patched.status, 200);
    const patchedJson = await patched.json();
    assert.equal(patchedJson.note.text, 'updated second note');
    assert.equal(patchedJson.note.canCheckIn, false); // B is not the creator

    const wallA = await (await call(env, '/api/wall', { headers: { 'X-Author-Key': AUTHOR_A } })).json();
    assert.equal(wallA.notes.find((n) => n.id === secondId).canCheckIn, true);

    const conflict = await call(env, `/api/admin/notes/${secondId}`, {
      method: 'PATCH',
      headers: authHeaderA,
      body: JSON.stringify({ text: 'first note' }),
    });
    assert.equal(conflict.status, 409);

    // Import by Author B keeps Author A's ownership on 'updated second note' and assigns B to 'brand new imported'
    const imported = await call(env, '/api/admin/notes', {
      method: 'PUT',
      headers: authHeaderB,
      body: JSON.stringify({ notes: ['updated second note', 'brand new imported'] }),
    });
    assert.equal(imported.status, 200);
    const importedJson = await imported.json();
    assert.equal(importedJson.notes[0].text, 'updated second note');
    assert.equal(importedJson.notes[0].canCheckIn, false);
    assert.ok(importedJson.notes[0].lastCheckedInAt);
    assert.equal(importedJson.notes[1].text, 'brand new imported');
    assert.equal(importedJson.notes[1].canCheckIn, true);

    const checkA = await (await call(env, '/api/wall', { headers: { 'X-Author-Key': AUTHOR_A } })).json();
    assert.equal(checkA.notes[0].canCheckIn, true);
    assert.equal(checkA.notes[1].canCheckIn, false);

    // Delete both to verify auto-reseed
    const del1 = await call(env, `/api/admin/notes/${checkA.notes[0].id}`, {
      method: 'DELETE',
      headers: authHeaderA,
    });
    assert.equal(del1.status, 200);
    const del1Json = await del1.json();
    assert.equal(del1Json.reseeded, false);

    const delLast = await call(env, `/api/admin/notes/${del1Json.notes[0].id}`, {
      method: 'DELETE',
      headers: authHeaderA,
    });
    assert.equal(delLast.status, 200);
    const delLastJson = await delLast.json();
    assert.equal(delLastJson.reseeded, true);
    assert.equal(delLastJson.notes.length, DEFAULT_NOTES.length);

    const reset = await call(env, '/api/admin/reset', {
      method: 'POST',
      headers: authHeaderA,
    });
    assert.equal(reset.status, 200);
    const resetJson = await reset.json();
    assert.equal(resetJson.notes.length, DEFAULT_NOTES.length);
    assert.equal(resetJson.notes[0].lastCheckedInAt, null);
    assert.equal(resetJson.notes[0].canCheckIn, false);
  });
});
