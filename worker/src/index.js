export const DAY_MS = 86400000;
export const MAX_NOTE_LENGTH = 120;
export const MAX_NOTES = 500;
export const MAX_BODY_BYTES = 65536;
export const MAX_IMPORT_BYTES = 524288;
const RATE_LIMIT_PRUNE_AGE_MS = 3600000;
const ADD_NOTE_LIMIT = 15;
const ADD_NOTE_WINDOW_MS = 10 * 60 * 1000;
const CHECKIN_LIMIT = 60;
const CHECKIN_WINDOW_MS = 60 * 1000;
const AUTHOR_KEY_RE = /^[A-Za-z0-9_-]{16,128}$/;

export const DEFAULT_NOTES = [
  'keep mornings unhurried before the first screen',
  'walk without headphones once a week',
  'drink water before coffee every single day',
  'call someone I miss instead of only texting',
  'spend one Sunday a month completely offline without checking a single feed',
  'finish the half-written projects before starting new ones',
  'read twenty pages before sleep instead of scrolling',
  'cook one slow meal from scratch each week',
  'arrive five minutes early and just wait',
  'treat rest as part of the work',
  'protect one quiet hour every evening',
  'write down small good things before they fade',
  'stop apologizing for needing space',
  'listen all the way through before replying',
  'take the longer walk home when the weather is kind',
  'keep fewer tabs open in my browser and my head',
  'learn one song on an instrument all the way through',
  'say no cleanly without over-explaining',
  'stretch for ten minutes when the afternoon drags',
  'buy fewer things and repair the ones I already love',
  'watch the sky change color at least once a week',
  'leave my phone in another room overnight',
  'send a handwritten postcard for no occasion',
  'sit in a cafe with a notebook and nothing else',
  'let unfinished conversations breathe instead of rushing',
  'keep a small plant alive all year long',
  'go to bed before midnight on weeknights',
  'walk in the rain instead of waiting it out',
  'ask better questions instead of waiting to speak',
  'sleep an extra hour before chasing the day',
  'say yes to the unplanned coffee',
  'leave room for afternoons with no schedule',
  'notice when enough is already enough',
  'make something with my hands that never goes online',
  'keep my desk clear before closing the laptop',
  'forgive myself faster for slow days',
  'take photos of ordinary light, not just landmarks',
  'learn the names of the trees on my street',
  'eat lunch away from every screen',
  'speak more gently to myself when tired',
  'carry a paperback everywhere I go',
  'let silence sit comfortably between friends',
];

const BAD_WORDS = [
  'fuck', 'shit', 'bitch', 'asshole', 'bastard', 'cunt', 'dick', 'pussy',
  'whore', 'slut', 'cock', 'fag', 'faggot', 'nigger', 'nigga', 'retard',
  'motherfucker', 'bullshit', 'dumbass', 'jackass', 'twat', 'wanker', 'prick',
];
const BAD_SET = new Set(BAD_WORDS);

function normalizeLeet(word) {
  return word
    .toLowerCase()
    .replace(/0/g, 'o')
    .replace(/[1!|]/g, 'i')
    .replace(/3/g, 'e')
    .replace(/[4@]/g, 'a')
    .replace(/[5$]/g, 's')
    .replace(/7/g, 't')
    .replace(/[^a-z]/g, '');
}

function isProfaneToken(token) {
  const clean = normalizeLeet(token);
  if (!clean || clean.length < 3) return false;
  if (BAD_SET.has(clean)) return true;
  for (let i = 0; i < BAD_WORDS.length; i++) {
    const root = BAD_WORDS[i];
    if (clean.startsWith(root)) {
      const rest = clean.slice(root.length);
      if (/^(s|es|ed|ing|er|ers|y|ish|face|head|bag|hole|tard)?$/.test(rest)) {
        return true;
      }
    }
  }
  return false;
}

export function censorText(input) {
  const str = String(input || '').replace(/\s+/g, ' ').trim();
  if (!str) return { text: '', censored: false };
  let censored = false;
  const result = str.replace(/\b[A-Za-z0-9@$!|*']+\b/g, (token) => {
    if (isProfaneToken(token)) {
      censored = true;
      return token.length <= 2 ? '**' : token[0] + '*'.repeat(token.length - 1);
    }
    return token;
  });
  return { text: result, censored };
}

function getCorsHeaders(request, env) {
  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Author-Key',
    'Access-Control-Max-Age': '86400',
  };

  const origin = request.headers.get('Origin');
  if (!origin) return headers;

  const configured = String(env.ALLOWED_ORIGINS || 'https://2027.watch,https://www.2027.watch,https://sorryaboutyourcats.github.io')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (origin === 'null') {
    headers['Access-Control-Allow-Origin'] = '*';
    return headers;
  }

  const isLocalhost = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  if (configured.includes(origin) || isLocalhost) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Vary'] = 'Origin';
  }

  return headers;
}

function jsonResponse(data, status, corsHeaders, extraHeaders) {
  const headers = new Headers(corsHeaders);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      headers.set(k, v);
    }
  }
  return new Response(JSON.stringify(data), { status, headers });
}

function formatNote(now, canCheckIn) {
  return (row) => ({
    id: row.id,
    text: row.text,
    lastCheckedInAt:
      row.last_checked_in_at && now - row.last_checked_in_at < DAY_MS
        ? row.last_checked_in_at
        : null,
    canCheckIn: Boolean(canCheckIn),
  });
}

async function listNotes(db, now, requesterAuthorHash) {
  const { results } = await db
    .prepare('SELECT id, text, last_checked_in_at, author_hash FROM notes ORDER BY sort_order ASC, id DESC LIMIT ?')
    .bind(MAX_NOTES)
    .all();
  const rows = results || [];
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const owner = await isOwner(row.author_hash, requesterAuthorHash);
    out.push(formatNote(now, owner)(row));
  }
  return out;
}

async function readJsonBody(request, maxBytes) {
  const contentLengthHeader = request.headers.get('Content-Length');
  if (contentLengthHeader) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      return { ok: false, status: 413, error: 'Request body too large' };
    }
  }

  if (!request.body) {
    return { ok: false, status: 400, error: 'Request body is required' };
  }

  const reader = request.body.getReader();
  const chunks = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          return { ok: false, status: 413, error: 'Request body too large' };
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) {
    return { ok: false, status: 400, error: 'Request body is required' };
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    merged.set(chunks[i], offset);
    offset += chunks[i].byteLength;
  }

  try {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(merged);
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, status: 400, error: 'Expected a JSON object' };
    }
    return { ok: true, data };
  } catch {
    return { ok: false, status: 400, error: 'Invalid JSON body' };
  }
}

async function timingSafeBytesEqual(a, b) {
  if (typeof crypto.subtle.timingSafeEqual === 'function') {
    return crypto.subtle.timingSafeEqual(a, b);
  }
  const { timingSafeEqual } = await import('node:crypto');
  return timingSafeEqual(new Uint8Array(a), new Uint8Array(b));
}

async function timingSafeStringEqual(a, b) {
  if (!a || !b || typeof a !== 'string' || typeof b !== 'string') {
    return false;
  }
  const encoder = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ]);
  return timingSafeBytesEqual(hashA, hashB);
}

async function computeAuthorHash(request, env) {
  const raw = (request.headers.get('X-Author-Key') || '').trim();
  if (!AUTHOR_KEY_RE.test(raw)) return null;
  const salt = env.IP_SALT || 'wall-2027-fallback-salt';
  return sha256Hex(`author:${raw}:${salt}`);
}

async function isOwner(rowAuthorHash, requesterAuthorHash) {
  if (!rowAuthorHash || !requesterAuthorHash) return false;
  return timingSafeStringEqual(rowAuthorHash, requesterAuthorHash);
}

async function verifyAdmin(request, env) {
  const expected = env.ADMIN_TOKEN;
  if (!expected || typeof expected !== 'string') {
    return { ok: false, status: 503, error: 'Admin authentication is not configured' };
  }

  const authHeader = request.headers.get('Authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  if (!match) {
    return { ok: false, status: 401, error: 'Unauthorized' };
  }
  const provided = match[1].trim();
  if (!provided) {
    return { ok: false, status: 401, error: 'Unauthorized' };
  }

  const equal = await timingSafeStringEqual(provided, expected);
  if (!equal) {
    return { ok: false, status: 401, error: 'Unauthorized' };
  }
  return { ok: true };
}

async function sha256Hex(str) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

async function checkRateLimit(request, env, ctx, action, limit, windowMs) {
  const now = Date.now();
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const salt = env.IP_SALT || 'wall-2027-fallback-salt';
  const ipHash = await sha256Hex(`${ip}:${salt}`);
  const bucketKey = `${action}:${ipHash}`;

  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (bucket_key, count, window_start)
     VALUES (?, 1, ?)
     ON CONFLICT(bucket_key) DO UPDATE SET
       count = CASE WHEN (? - rate_limits.window_start) >= ? THEN 1 ELSE rate_limits.count + 1 END,
       window_start = CASE WHEN (? - rate_limits.window_start) >= ? THEN ? ELSE rate_limits.window_start END
     RETURNING count, window_start`,
  )
    .bind(bucketKey, now, now, windowMs, now, windowMs, now)
    .first();

  const count = row ? Number(row.count) : 1;
  const windowStart = row ? Number(row.window_start) : now;

  if (count === 1 && ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(
      env.DB.prepare('DELETE FROM rate_limits WHERE window_start < ?')
        .bind(now - RATE_LIMIT_PRUNE_AGE_MS)
        .run()
        .catch(() => {}),
    );
  }

  if (count > limit) {
    const remainingMs = Math.max(0, windowMs - (now - windowStart));
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil(remainingMs / 1000)) };
  }
  return { allowed: true, retryAfterSec: 0 };
}

function validateNoteText(raw) {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Note text must be a string' };
  }
  const normalized = raw.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return { ok: false, error: 'Note text cannot be empty' };
  }
  if (normalized.length > MAX_NOTE_LENGTH) {
    return { ok: false, error: `Note text must be ${MAX_NOTE_LENGTH} characters or fewer` };
  }
  const { text, censored } = censorText(normalized);
  if (!text) {
    return { ok: false, error: 'Note text cannot be empty' };
  }
  if (text.length > MAX_NOTE_LENGTH) {
    return { ok: false, error: `Note text must be ${MAX_NOTE_LENGTH} characters or fewer` };
  }
  return { ok: true, text, censored };
}

function parsePositiveId(raw) {
  if (!/^\d+$/.test(raw)) return null;
  const num = Number(raw);
  if (!Number.isSafeInteger(num) || num <= 0) return null;
  return num;
}

async function seedDefaultNotes(db, now) {
  const statements = [
    db.prepare('DELETE FROM notes'),
    ...DEFAULT_NOTES.map((text, idx) =>
      db
        .prepare(
          'INSERT INTO notes (text, sort_order, last_checked_in_at, author_hash, created_at, updated_at) VALUES (?, ?, NULL, NULL, ?, ?)',
        )
        .bind(text, idx, now, now),
    ),
  ];
  await db.batch(statements);
}

async function handleExistingNote(db, existing, censored, now, requesterAuthorHash) {
  const owner = await isOwner(existing.author_hash, requesterAuthorHash);
  if (owner) {
    await db
      .prepare('UPDATE notes SET last_checked_in_at = ?, updated_at = ? WHERE id = ?')
      .bind(now, now, existing.id)
      .run();
    return {
      status: 200,
      payload: {
        note: { id: existing.id, text: existing.text, lastCheckedInAt: now, canCheckIn: true },
        censored,
        existed: true,
      },
    };
  }
  return {
    status: 200,
    payload: {
      note: formatNote(now, false)(existing),
      censored,
      existed: true,
    },
  };
}

async function upsertNote(db, text, censored, now, requesterAuthorHash) {
  const existing = await db
    .prepare('SELECT id, text, last_checked_in_at, author_hash FROM notes WHERE text = ?')
    .bind(text)
    .first();

  if (existing) {
    return handleExistingNote(db, existing, censored, now, requesterAuthorHash);
  }

  const countRow = await db.prepare('SELECT COUNT(*) AS count FROM notes').first();
  if ((countRow ? Number(countRow.count) : 0) >= MAX_NOTES) {
    return {
      status: 409,
      payload: { error: 'Wall has reached its note limit' },
    };
  }

  try {
    const inserted = await db
      .prepare(
        `INSERT INTO notes (text, sort_order, last_checked_in_at, author_hash, created_at, updated_at)
         VALUES (?, COALESCE((SELECT MIN(sort_order) - 1 FROM notes), 0), ?, ?, ?, ?)
         RETURNING id, text, last_checked_in_at, author_hash`,
      )
      .bind(text, now, requesterAuthorHash, now, now)
      .first();

    return {
      status: 201,
      payload: {
        note: formatNote(now, Boolean(requesterAuthorHash))(inserted),
        censored,
        existed: false,
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.toLowerCase().includes('unique')) {
      const raceRow = await db
        .prepare('SELECT id, text, last_checked_in_at, author_hash FROM notes WHERE text = ?')
        .bind(text)
        .first();
      if (raceRow) {
        return handleExistingNote(db, raceRow, censored, now, requesterAuthorHash);
      }
    }
    throw err;
  }
}

export default {
  async fetch(request, env, ctx) {
    const corsHeaders = getCorsHeaders(request, env);
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    const path = url.pathname;

    if (method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    try {
      if ((path === '/' || path === '/api/health') && method === 'GET') {
        await env.DB.prepare('SELECT 1 AS ok').first();
        return jsonResponse(
          { ok: true, service: 'wall-2027', serverTime: Date.now() },
          200,
          corsHeaders,
          { 'Cache-Control': 'no-store' },
        );
      }

      if (path === '/api/wall' && method === 'GET') {
        const now = Date.now();
        const requesterAuthorHash = await computeAuthorHash(request, env);
        const notes = await listNotes(env.DB, now, requesterAuthorHash);
        return jsonResponse({ notes, serverTime: now }, 200, corsHeaders, {
          'Cache-Control': 'no-store',
        });
      }

      if (path === '/api/notes' && method === 'POST') {
        const rl = await checkRateLimit(request, env, ctx, 'add_note', ADD_NOTE_LIMIT, ADD_NOTE_WINDOW_MS);
        if (!rl.allowed) {
          return jsonResponse(
            { error: 'Too many notes added. Please wait a bit.' },
            429,
            corsHeaders,
            { 'Retry-After': String(rl.retryAfterSec) },
          );
        }

        const parsed = await readJsonBody(request, MAX_BODY_BYTES);
        if (!parsed.ok) {
          return jsonResponse({ error: parsed.error }, parsed.status, corsHeaders);
        }

        const checked = validateNoteText(parsed.data.text);
        if (!checked.ok) {
          return jsonResponse({ error: checked.error }, 400, corsHeaders);
        }

        const now = Date.now();
        const requesterAuthorHash = await computeAuthorHash(request, env);
        const res = await upsertNote(env.DB, checked.text, checked.censored, now, requesterAuthorHash);
        console.log(
          JSON.stringify({
            event: 'note_added',
            existed: Boolean(res.payload.existed),
            censored: checked.censored,
            status: res.status,
          }),
        );
        return jsonResponse(res.payload, res.status, corsHeaders);
      }

      if (path === '/api/checkins' && method === 'POST') {
        const rl = await checkRateLimit(request, env, ctx, 'checkin', CHECKIN_LIMIT, CHECKIN_WINDOW_MS);
        if (!rl.allowed) {
          return jsonResponse(
            { error: 'Too many check-ins. Please slow down.' },
            429,
            corsHeaders,
            { 'Retry-After': String(rl.retryAfterSec) },
          );
        }

        const requesterAuthorHash = await computeAuthorHash(request, env);
        if (!requesterAuthorHash) {
          return jsonResponse(
            { error: "Only the note's creator can check in", notOwner: true },
            403,
            corsHeaders,
          );
        }

        const parsed = await readJsonBody(request, MAX_BODY_BYTES);
        if (!parsed.ok) {
          return jsonResponse({ error: parsed.error }, parsed.status, corsHeaders);
        }

        const rawId = parsed.data.id;
        const hasValidId = typeof rawId === 'number' && Number.isSafeInteger(rawId) && rawId > 0;
        let existing = null;

        if (hasValidId) {
          existing = await env.DB.prepare(
            'SELECT id, text, last_checked_in_at, author_hash FROM notes WHERE id = ?',
          )
            .bind(rawId)
            .first();
        } else if (typeof parsed.data.text === 'string') {
          const normalized = parsed.data.text.replace(/\s+/g, ' ').trim();
          if (!normalized || normalized.length > MAX_NOTE_LENGTH) {
            return jsonResponse({ error: 'Invalid note text' }, 400, corsHeaders);
          }
          existing = await env.DB.prepare(
            'SELECT id, text, last_checked_in_at, author_hash FROM notes WHERE text = ?',
          )
            .bind(normalized)
            .first();
        } else {
          return jsonResponse({ error: 'Provide a note id or text' }, 400, corsHeaders);
        }

        if (!existing) {
          return jsonResponse({ error: 'Note not found' }, 404, corsHeaders);
        }

        const owner = await isOwner(existing.author_hash, requesterAuthorHash);
        if (!owner) {
          return jsonResponse(
            { error: "Only the note's creator can check in", notOwner: true },
            403,
            corsHeaders,
          );
        }

        const now = Date.now();
        const updated = await env.DB.prepare(
          'UPDATE notes SET last_checked_in_at = ?, updated_at = ? WHERE id = ? RETURNING id, text, last_checked_in_at, author_hash',
        )
          .bind(now, now, existing.id)
          .first();

        return jsonResponse(
          { ok: true, note: formatNote(now, true)(updated), serverTime: now },
          200,
          corsHeaders,
        );
      }

      if (path === '/api/admin/verify' && method === 'POST') {
        const auth = await verifyAdmin(request, env);
        if (!auth.ok) {
          return jsonResponse({ error: auth.error }, auth.status, corsHeaders);
        }
        return jsonResponse({ ok: true }, 200, corsHeaders);
      }

      if (path === '/api/admin/notes' && method === 'POST') {
        const auth = await verifyAdmin(request, env);
        if (!auth.ok) {
          return jsonResponse({ error: auth.error }, auth.status, corsHeaders);
        }

        const parsed = await readJsonBody(request, MAX_BODY_BYTES);
        if (!parsed.ok) {
          return jsonResponse({ error: parsed.error }, parsed.status, corsHeaders);
        }

        const checked = validateNoteText(parsed.data.text);
        if (!checked.ok) {
          return jsonResponse({ error: checked.error }, 400, corsHeaders);
        }

        const now = Date.now();
        const requesterAuthorHash = await computeAuthorHash(request, env);
        const res = await upsertNote(env.DB, checked.text, checked.censored, now, requesterAuthorHash);
        console.log(
          JSON.stringify({
            event: 'admin_note_added',
            existed: Boolean(res.payload.existed),
            censored: checked.censored,
            status: res.status,
          }),
        );
        return jsonResponse(res.payload, res.status, corsHeaders);
      }

      const adminNoteMatch = /^\/api\/admin\/notes\/([^/]+)$/.exec(path);
      if (adminNoteMatch && method === 'PATCH') {
        const auth = await verifyAdmin(request, env);
        if (!auth.ok) {
          return jsonResponse({ error: auth.error }, auth.status, corsHeaders);
        }

        const noteId = parsePositiveId(adminNoteMatch[1]);
        if (!noteId) {
          return jsonResponse({ error: 'Invalid note id' }, 400, corsHeaders);
        }

        const parsed = await readJsonBody(request, MAX_BODY_BYTES);
        if (!parsed.ok) {
          return jsonResponse({ error: parsed.error }, parsed.status, corsHeaders);
        }

        const checked = validateNoteText(parsed.data.text);
        if (!checked.ok) {
          return jsonResponse({ error: checked.error }, 400, corsHeaders);
        }

        const now = Date.now();
        const requesterAuthorHash = await computeAuthorHash(request, env);
        try {
          const updated = await env.DB.prepare(
            'UPDATE notes SET text = ?, updated_at = ? WHERE id = ? RETURNING id, text, last_checked_in_at, author_hash',
          )
            .bind(checked.text, now, noteId)
            .first();

          if (!updated) {
            return jsonResponse({ error: 'Note not found' }, 404, corsHeaders);
          }

          const owner = await isOwner(updated.author_hash, requesterAuthorHash);
          console.log(JSON.stringify({ event: 'admin_note_updated', id: noteId, censored: checked.censored }));
          return jsonResponse(
            { note: formatNote(now, owner)(updated), censored: checked.censored },
            200,
            corsHeaders,
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (msg.toLowerCase().includes('unique')) {
            return jsonResponse({ error: 'A note with that text already exists' }, 409, corsHeaders);
          }
          throw err;
        }
      }

      if (adminNoteMatch && method === 'DELETE') {
        const auth = await verifyAdmin(request, env);
        if (!auth.ok) {
          return jsonResponse({ error: auth.error }, auth.status, corsHeaders);
        }

        const noteId = parsePositiveId(adminNoteMatch[1]);
        if (!noteId) {
          return jsonResponse({ error: 'Invalid note id' }, 400, corsHeaders);
        }

        const deleted = await env.DB.prepare('DELETE FROM notes WHERE id = ? RETURNING id')
          .bind(noteId)
          .first();
        if (!deleted) {
          return jsonResponse({ error: 'Note not found' }, 404, corsHeaders);
        }

        const now = Date.now();
        const countRow = await env.DB.prepare('SELECT COUNT(*) AS count FROM notes').first();
        let reseeded = false;
        if ((countRow ? Number(countRow.count) : 0) === 0) {
          await seedDefaultNotes(env.DB, now);
          reseeded = true;
        }

        const requesterAuthorHash = await computeAuthorHash(request, env);
        const notes = await listNotes(env.DB, now, requesterAuthorHash);
        console.log(JSON.stringify({ event: 'admin_note_deleted', id: noteId, reseeded }));
        return jsonResponse({ ok: true, reseeded, notes, serverTime: now }, 200, corsHeaders);
      }

      if (path === '/api/admin/notes' && method === 'PUT') {
        const auth = await verifyAdmin(request, env);
        if (!auth.ok) {
          return jsonResponse({ error: auth.error }, auth.status, corsHeaders);
        }

        const parsed = await readJsonBody(request, MAX_IMPORT_BYTES);
        if (!parsed.ok) {
          return jsonResponse({ error: parsed.error }, parsed.status, corsHeaders);
        }

        const rawNotes = parsed.data.notes;
        if (!Array.isArray(rawNotes) || rawNotes.length === 0) {
          return jsonResponse({ error: 'Expected a non-empty notes array' }, 400, corsHeaders);
        }

        const seen = new Set();
        const cleaned = [];
        for (let i = 0; i < rawNotes.length && cleaned.length < MAX_NOTES; i++) {
          const item = rawNotes[i];
          const rawText = typeof item === 'string' ? item : item && typeof item.text === 'string' ? item.text : '';
          const normalized = rawText.replace(/\s+/g, ' ').trim();
          if (!normalized || normalized.length > MAX_NOTE_LENGTH) continue;
          const { text } = censorText(normalized);
          if (!text || text.length > MAX_NOTE_LENGTH || seen.has(text)) continue;
          seen.add(text);
          cleaned.push(text);
        }

        if (!cleaned.length) {
          return jsonResponse({ error: 'No valid notes to import' }, 400, corsHeaders);
        }

        const requesterAuthorHash = await computeAuthorHash(request, env);
        const existingRes = await env.DB.prepare('SELECT text, last_checked_in_at, author_hash FROM notes').all();
        const existingMeta = new Map();
        for (const row of existingRes.results || []) {
          existingMeta.set(row.text, {
            lastCheckedInAt: row.last_checked_in_at ?? null,
            authorHash: row.author_hash ?? null,
          });
        }

        const now = Date.now();
        const statements = [
          env.DB.prepare('DELETE FROM notes'),
          ...cleaned.map((text, idx) => {
            const prev = existingMeta.get(text);
            const preservedCheckIn = prev ? prev.lastCheckedInAt : null;
            const preservedAuthor = prev ? prev.authorHash : requesterAuthorHash;
            return env.DB.prepare(
              'INSERT INTO notes (text, sort_order, last_checked_in_at, author_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
            ).bind(text, idx, preservedCheckIn, preservedAuthor, now, now);
          }),
        ];
        await env.DB.batch(statements);

        const notes = await listNotes(env.DB, now, requesterAuthorHash);
        console.log(JSON.stringify({ event: 'admin_notes_imported', count: cleaned.length }));
        return jsonResponse({ ok: true, notes, serverTime: now }, 200, corsHeaders);
      }

      if (path === '/api/admin/reset' && method === 'POST') {
        const auth = await verifyAdmin(request, env);
        if (!auth.ok) {
          return jsonResponse({ error: auth.error }, auth.status, corsHeaders);
        }

        const now = Date.now();
        await seedDefaultNotes(env.DB, now);
        const requesterAuthorHash = await computeAuthorHash(request, env);
        const notes = await listNotes(env.DB, now, requesterAuthorHash);
        console.log(JSON.stringify({ event: 'admin_wall_reset', count: notes.length }));
        return jsonResponse({ ok: true, notes, serverTime: now }, 200, corsHeaders);
      }

      return jsonResponse({ error: 'Not found' }, 404, corsHeaders);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(JSON.stringify({ event: 'unhandled_error', method, path, error: message }));
      return jsonResponse({ error: 'Internal server error' }, 500, corsHeaders);
    }
  },
};
