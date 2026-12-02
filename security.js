// security.js — NEW ENTRY POINT for the Worker.
// Every request passes through here before it reaches worker.js.
// wrangler.toml:  main = "security.js"
// Secret (required): wrangler secret put SESSION_SECRET   (32+ random characters)
// Variable (optional): ALLOWED_ORIGINS = "https://app.example.com,https://other.example.com"

import app from './worker.js';

const TOKEN_TTL = 7 * 24 * 3600;
const PBKDF2_ITERATIONS = 100000; // maximum the Workers runtime accepts
const MAX_JSON_CHARS = 128 * 1024;
const MAX_UPLOAD = 100 * 1024 * 1024;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new HttpError(status, message); };
const jsonResponse = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

// ---------------- crypto ----------------
const enc = new TextEncoder();
const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const b64url = (bytes) => b64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const sha256 = (s) => crypto.subtle.digest('SHA-256', enc.encode(s));

async function safeEqual(a, b) {
  const [x, y] = (await Promise.all([sha256(a), sha256(b)])).map((v) => new Uint8Array(v));
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
}

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return ['pbkdf2', PBKDF2_ITERATIONS, b64(salt), b64(await pbkdf2(password, salt, PBKDF2_ITERATIONS))].join('$');
}

export async function verifyPassword(password, stored) {
  if (typeof stored !== 'string' || !stored) return { ok: false };
  const parts = stored.split('$');
  if (parts.length === 4 && parts[0] === 'pbkdf2') {
    const hash = b64(await pbkdf2(password, unb64(parts[2]), Number(parts[1])));
    return { ok: await safeEqual(hash, parts[3]) };
  }
  // Old plaintext row: accept once, then the caller re-hashes it.
  return { ok: await safeEqual(password, stored), legacy: true };
}

function hmacKey(env) {
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) {
    console.error('SESSION_SECRET is missing or shorter than 32 characters');
    fail(500, 'Server is not configured');
  }
  return crypto.subtle.importKey('raw', enc.encode(env.SESSION_SECRET),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
// Changes whenever the password changes, which revokes older tokens.
const passwordVersion = async (stored) => b64url(await sha256(stored)).slice(0, 16);

export async function signToken(env, email, stored) {
  const body = b64url(enc.encode(JSON.stringify({
    email, pv: await passwordVersion(stored), exp: Math.floor(Date.now() / 1000) + TOKEN_TTL
  })));
  return body + '.' + b64url(await crypto.subtle.sign('HMAC', await hmacKey(env), enc.encode(body)));
}

async function authenticate(request, env) {
  const match = /^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(request.headers.get('Authorization') || '');
  if (!match) return null;
  const key = await hmacKey(env);
  let claims;
  try {
    if (!(await crypto.subtle.verify('HMAC', key, unb64(match[2]), enc.encode(match[1])))) return null;
    claims = JSON.parse(new TextDecoder().decode(unb64(match[1])));
  } catch { return null; }
  if (!claims.exp || claims.exp < Date.now() / 1000) return null;
  const user = await env.DB.prepare('SELECT email, password, display_name, active FROM users WHERE email = ?')
    .bind(claims.email).first();
  if (!user || user.active === 0 || claims.pv !== (await passwordVersion(user.password))) return null;
  return { email: user.email, name: user.display_name || user.email.split('@')[0] };
}

// ---------------- rate limiting ----------------
async function rateLimit(env, key, max, windowSeconds) {
  const now = Math.floor(Date.now() / 1000);
  const row = await env.DB.prepare(
    'INSERT INTO rate_limits (key, count, reset_at) VALUES (?1, 1, ?2) ' +
    'ON CONFLICT(key) DO UPDATE SET ' +
    'count = CASE WHEN reset_at <= ?3 THEN 1 ELSE count + 1 END, ' +
    'reset_at = CASE WHEN reset_at <= ?3 THEN ?2 ELSE reset_at END ' +
    'RETURNING count'
  ).bind(key, now + windowSeconds, now).first();
  if (row.count > max) fail(429, 'Too many requests. Please try again later.');
}

// ---------------- input validation ----------------
const LIMITS = {
  email: 254, password: 128, current_password: 128, new_password: 128, display_name: 50,
  bio: 500, caption: 2200, content: 10000, text: 5000, title: 200, description: 2000,
  notes: 5000, name: 255, author: 100, emoji: 16, mood: 50, category: 50, privacy: 10,
  type: 100, message: 4000, room: 600, identity: 254, participant: 254, participants: 2000,
  partner_id: 254, to_uid: 254, user_email: 254, color: 40, text_color: 40,
  background: 2048, wallpaper: 2048, date: 10, time: 8, priority: 10, expires_at: 30,
  video_url: 2048, image_url: 2048, avatar_url: 2048, url: 2048, source_url: 2048,
  thumbnail: 2048, author_avatar: 2048
};
const URL_FIELDS = ['video_url', 'image_url', 'avatar_url', 'url', 'source_url', 'thumbnail', 'author_avatar'];

export function isSafeUrl(value) {
  if (/[\s"'<>`\\\u0000-\u001f]/.test(value)) return false;
  if (value.startsWith('/files/')) return true;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' ||
      (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname));
  } catch { return false; }
}

function validate(body) {
  for (const [key, value] of Object.entries(body)) {
    if (value === null || !Object.hasOwn(LIMITS, key)) continue;
    if (typeof value !== 'string') fail(400, key + ' must be text');
    if (value.length > LIMITS[key]) fail(400, key + ' is too long');
    if (value && URL_FIELDS.includes(key) && !isSafeUrl(value)) fail(400, key + ' must be an https URL');
  }
  if (body.tags !== undefined && !(Array.isArray(body.tags) && body.tags.length <= 20 &&
      body.tags.every((t) => typeof t === 'string' && t.length <= 50))) fail(400, 'Invalid tags');
  if (body.members !== undefined && !(Array.isArray(body.members) && body.members.length <= 100 &&
      body.members.every((m) => typeof m === 'string' && m.length <= 254))) fail(400, 'Invalid members');
  if (body.history !== undefined && !(Array.isArray(body.history) && body.history.length <= 20 &&
      body.history.every((t) => t && typeof t.content === 'string' && t.content.length <= 4000))) {
    fail(400, 'Invalid history');
  }
}

async function readJson(request) {
  if (Number(request.headers.get('Content-Length') || 0) > MAX_JSON_CHARS * 4) fail(413, 'Request too large');
  const raw = await request.text();
  if (raw.length > MAX_JSON_CHARS) fail(413, 'Request too large');
  if (!raw) return {};
  let body;
  try { body = JSON.parse(raw); } catch { fail(400, 'Invalid JSON'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'Invalid JSON body');
  return body;
}

// ---------------- object-level authorization ----------------
const list = (value) => {
  try { const v = JSON.parse(value || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
};

async function chatMember(env, chatId, email) {
  const chat = await env.DB.prepare('SELECT members FROM chats WHERE id = ?').bind(chatId).first();
  if (!chat || !list(chat.members).includes(email)) fail(403, 'You are not part of this chat');
}

async function findGroup(env, id) {
  const group = await env.DB.prepare('SELECT creator, privacy, members FROM groups WHERE id = ?').bind(id).first();
  if (!group) fail(404, 'Community not found');
  return group;
}

async function groupAccess(env, id, email, method) {
  const g = await findGroup(env, id);
  if (g.creator === email || list(g.members).includes(email)) return;
  if (method === 'GET' && g.privacy === 'public') return;
  fail(403, 'You are not a member of this community');
}

async function statusOwner(env, id, email) {
  const s = await env.DB.prepare('SELECT uid FROM statuses WHERE id = ?').bind(id).first();
  if (!s) fail(404, 'Status not found');
  if (s.uid !== email) fail(403, 'You can only change your own status');
}

// ADJUST THIS if your app names LiveKit rooms differently.
// Allowed: a chat ID you belong to, or "group_<id>" for a group you belong to.
async function canJoinRoom(env, room, email) {
  const g = /^group_(\d+)$/.exec(room);
  if (g) {
    const group = await findGroup(env, g[1]);
    return group.creator === email || list(group.members).includes(email);
  }
  const chat = await env.DB.prepare('SELECT members FROM chats WHERE id = ?').bind(room).first();
  return !!chat && list(chat.members).includes(email);
}

// ---------------- route table (anything not listed is refused) ----------------
// public: no login needed.  uid/author/creator/from: fields we overwrite with the logged-in user.
const R = (methods, pattern, options = {}) => ({ methods: methods.split(' '), pattern, ...options });
const ME = { uid: 'email' };
const ME_AUTHOR = { uid: 'email', author: 'name' };

const ROUTES = [
  R('GET', /^\/$/, { public: true }),
  R('GET', /^\/files\/[^/]+$/, { public: true }),
  R('POST', /^\/ai$/, { limit: [20, 60] }),
  R('GET', /^\/reels$/, { public: true }),
  R('POST', /^\/reels$/, { set: ME_AUTHOR, limit: [10, 60] }),
  R('GET', /^\/reels\/\d+\/comments$/, { public: true }),
  R('POST', /^\/reels\/\d+\/view$/, { public: true, set: ME, limit: [120, 60] }),
  R('POST', /^\/reels\/\d+\/(like|unlike|save)$/, { set: ME }),
  R('POST', /^\/reels\/\d+\/comment$/, { set: ME_AUTHOR, limit: [20, 60] }),
  R('PATCH DELETE', /^\/reels\/\d+$/, { set: ME }),
  R('POST', /^\/users\/[^/]+\/(follow|unfollow)$/, { set: ME }),
  R('GET', /^\/users\/[^/]+\/(followers|following|follow-status)$/),
  R('POST', /^\/status\/\d+\/(view|like|unlike|react)$/, { set: ME }),
  R('POST', /^\/status\/\d+\/reply$/, { set: ME_AUTHOR, limit: [20, 60] }),
  R('GET', /^\/status\/\d+$/),
  R('PUT DELETE', /^\/status\/(\d+)$/, { check: (env, m, user) => statusOwner(env, m[1], user.email) }),
  R('GET', /^\/status$/),
  R('POST', /^\/status$/, { set: ME_AUTHOR, limit: [10, 60] }),
  R('GET', /^\/(verify|users)$/),
  R('PUT', /^\/profile$/),
  R('GET PUT', /^\/settings$/),
  R('POST', /^\/account\/deactivate$/),
  R('GET', /^\/posts$/),
  R('POST', /^\/posts$/, { set: ME_AUTHOR, limit: [10, 60] }),
  R('DELETE', /^\/posts\/\d+$/),
  R('POST', /^\/posts\/\d+\/like$/, { set: ME }),
  R('GET', /^\/posts\/\d+\/comments$/),
  R('POST', /^\/posts\/\d+\/comments$/, { set: ME_AUTHOR, limit: [20, 60] }),
  R('GET', /^\/chats$/),
  R('POST', /^\/chats$/, { limit: [20, 60] }),
  R('GET', /^\/chats\/([^/]+)\/messages$/, { check: (env, m, u) => chatMember(env, m[1], u.email) }),
  R('POST', /^\/chats\/([^/]+)\/messages$/,
    { set: ME_AUTHOR, limit: [60, 60], check: (env, m, u) => chatMember(env, m[1], u.email) }),
  R('PATCH DELETE', /^\/chats\/([^/]+)\/messages\/\d+$/,
    { set: ME, check: (env, m, u) => chatMember(env, m[1], u.email) }),
  R('GET', /^\/groups$/),
  R('POST', /^\/groups$/, { set: { creator: 'email', creator_name: 'name' }, limit: [5, 60] }),
  R('GET', /^\/groups\/\d+$/),
  R('PUT DELETE', /^\/groups\/\d+$/, { set: ME }),
  R('POST', /^\/groups\/\d+\/(join|leave|request|approve-member|decline-member|add-member|remove-member)$/, { set: ME }),
  R('GET', /^\/groups\/(\d+)\/messages$/, { check: (env, m, u) => groupAccess(env, m[1], u.email, 'GET') }),
  R('POST', /^\/groups\/(\d+)\/messages$/,
    { set: ME_AUTHOR, limit: [60, 60], check: (env, m, u) => groupAccess(env, m[1], u.email, 'POST') }),
  R('PATCH DELETE', /^\/groups\/(\d+)\/messages\/\d+$/,
    { set: ME, check: (env, m, u) => groupAccess(env, m[1], u.email, 'WRITE') }),
  R('GET', /^\/vault$/),
  R('POST', /^\/vault$/),
  R('PUT DELETE', /^\/vault\/\d+$/),
  R('GET', /^\/notifications$/),
  R('POST', /^\/notifications$/, { set: { from_name: 'name' }, limit: [20, 60] }),
  R('PUT', /^\/notifications\/\d+\/read$/),
  R('DELETE', /^\/notifications\/\d+$/),
  R('POST', /^\/(livekit-token|livekit\/token)$/, { limit: [30, 60] }),
  R('POST', /^\/upload$/, { upload: true, limit: [10, 60] }),
  R('GET POST', /^\/(events|collections|saved)$/),
  R('PATCH DELETE', /^\/(events|collections|saved)\/\d+$/)
];

// ---------------- uploads ----------------
// HTML, SVG, XML and JavaScript are deliberately absent: they can run scripts.
const UPLOAD_TYPES = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov',
  'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/ogg': 'ogg', 'audio/webm': 'weba', 'audio/wav': 'wav',
  'application/pdf': 'pdf', 'text/plain': 'txt', 'application/zip': 'zip',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx'
};

async function cleanUpload(request) {
  if (Number(request.headers.get('Content-Length') || 0) > MAX_UPLOAD + 1024 * 1024) fail(413, 'File too large');
  let form;
  try { form = await request.formData(); } catch { fail(400, 'Invalid upload'); }
  const file = form.get('file');
  if (!file || typeof file === 'string') fail(400, 'No file uploaded');
  if (file.size > MAX_UPLOAD) fail(413, 'File too large');
  const type = file.type.split(';')[0].toLowerCase();
  if (!Object.hasOwn(UPLOAD_TYPES, type)) fail(415, 'This file type is not allowed');
  const clean = new FormData();
  clean.append('file', new File([file], 'upload.' + UPLOAD_TYPES[type], { type }));
  return clean;
}

// ---------------- signup / login / password (replace the old handlers) ----------------
const EMAIL_RE = /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;

async function handleAuth(path, request, env, user, ip) {
  const body = await readJson(request);
  validate(body);

  if (path === '/account/password') {
    if (!user) fail(401, 'Please sign in again');
    await rateLimit(env, 'pw:' + user.email, 5, 900);
    const { current_password, new_password } = body;
    if (!current_password || !new_password) fail(400, 'Current and new password are required');
    if (new_password.length < 8) fail(400, 'New password must be at least 8 characters');
    const row = await env.DB.prepare('SELECT password FROM users WHERE email = ?').bind(user.email).first();
    if (!(await verifyPassword(current_password, row.password)).ok) fail(401, 'Current password is incorrect');
    const hash = await hashPassword(new_password);
    await env.DB.prepare('UPDATE users SET password = ? WHERE email = ?').bind(hash, user.email).run();
    return jsonResponse({ success: true, token: await signToken(env, user.email, hash) });
  }

  const typed = (body.email || '').trim();
  const email = typed.toLowerCase();
  const password = body.password || '';
  if (!email || !password) fail(400, 'Email and password are required');
  await rateLimit(env, 'auth-ip:' + ip, 30, 900);

  if (path === '/signup') {
    await rateLimit(env, 'signup:' + ip, 5, 3600);
    if (!EMAIL_RE.test(email)) fail(400, 'Enter a valid email address');
    if (password.length < 8) fail(400, 'Password must be at least 8 characters');
    const exists = await env.DB.prepare('SELECT 1 FROM users WHERE lower(email) = ?').bind(email).first();
    if (exists) fail(409, 'Email already registered.');
    const name = (body.display_name || '').trim() || email.split('@')[0];
    const hash = await hashPassword(password);
    await env.DB.prepare('INSERT INTO users (email, password, display_name) VALUES (?, ?, ?)')
      .bind(email, hash, name).run();
    return jsonResponse({ token: await signToken(env, email, hash), user: { email, display_name: name } });
  }

  await rateLimit(env, 'login:' + ip + ':' + email, 8, 900);
  const find = (e) => env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(e).first();
  const row = (await find(typed)) || (await find(email));
  // Same message for unknown email and wrong password.
  const result = row ? await verifyPassword(password, row.password) : (await hashPassword(password), { ok: false });
  if (!result.ok || row.active === 0) fail(401, 'Invalid email or password.');
  let stored = row.password;
  if (result.legacy) {
    stored = await hashPassword(password);
    await env.DB.prepare('UPDATE users SET password = ? WHERE email = ?').bind(stored, row.email).run();
  }
  return jsonResponse({
    token: await signToken(env, row.email, stored),
    user: { email: row.email, display_name: row.display_name || row.email.split('@')[0] }
  });
}

// ---------------- the gate ----------------
async function guard(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const user = await authenticate(request, env);

  if (method === 'POST' && (path === '/signup' || path === '/login')) {
    return { response: await handleAuth(path, request, env, user, ip) };
  }
  if (method === 'PUT' && path === '/account/password') {
    return { response: await handleAuth(path, request, env, user, ip) };
  }

  let match;
  const route = ROUTES.find((r) => r.methods.includes(method) && (match = r.pattern.exec(path)));
  if (!route) fail(404, 'Not found');
  if (!route.public && !user) fail(401, 'Please sign in again');
  if (route.limit) {
    await rateLimit(env, route.pattern.source + ':' + (user ? user.email : ip), ...route.limit);
  }
  if (route.check) await route.check(env, match, user);

  // The uid query parameter always means "me".
  url.searchParams.delete('uid');
  if (user) url.searchParams.set('uid', user.email);

  // worker.js reads identity from this header. It is rebuilt ONLY after the signature check,
  // so worker.js must never be deployed as the entry point on its own.
  const headers = new Headers(request.headers);
  headers.delete('Authorization');
  headers.delete('Content-Length');
  if (user) headers.set('Authorization', 'Bearer ' + b64(enc.encode(JSON.stringify({ email: user.email }))
    ));

  let body;
  if (route.upload) {
    body = await cleanUpload(request);
    headers.delete('Content-Type'); // regenerated with a new multipart boundary
  } else if (method !== 'GET') {
    const data = await readJson(request);
    validate(data);
    delete data.uid;
    if (user) for (const [field, source] of Object.entries(route.set || {})) data[field] = user[source];

    if (path === '/posts' && data.anonymous) data.author = 'Anonymous';

    if (path === '/chats' && method === 'POST') {
      const partner = data.partner_id && data.partner_id !== user.email &&
        (await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(data.partner_id).first());
      if (!partner) fail(400, 'Unknown chat partner');
    }
    if (path === '/livekit-token' || path === '/livekit/token') {
      if (!data.room || !(await canJoinRoom(env, data.room, user.email))) fail(403, 'You cannot join this room');
      data.identity = data.participant = user.email;
      data.name = user.name;
    }
    if (path === '/settings') {
      for (const v of Object.values(data)) {
        if (!['boolean', 'number', 'string'].includes(typeof v) || String(v).length > 40) fail(400, 'Invalid setting');
      }
    }
    body = JSON.stringify(data);
    headers.set('Content-Type', 'application/json');
  }

  return { user, path, request: new Request(url.toString(), { method, headers, body }) };
}

// ---------------- response filtering ----------------
async function redact(response, path, method, user) {
  if (method !== 'GET' || !response.ok || !/^\/(posts|groups(\/\d+)?)$/.test(path)) return response;
  let data = await response.json();
  if (path === '/posts') {
    data = data.map((p) => (p.anonymous && p.uid !== user.email ? { ...p, uid: null, author: 'Anonymous' } : p));
  } else {
    const clean = (g) => {
      if (g.creator === user.email) return g;
      const hide = g.privacy !== 'public' && !(g.members || []).includes(user.email);
      const mine = (items) => (items || []).filter((e) => e === user.email);
      return {
        ...g,
        members: hide ? [] : g.members,
        member_ids: hide ? [] : g.member_ids || g.members,
        pending_members: mine(g.pending_members),
        invited_members: mine(g.invited_members)
      };
    };
    data = Array.isArray(data) ? data.map(clean) : clean(data);
  }
  return new Response(JSON.stringify(data), { status: response.status, headers: response.headers });
}

// ---------------- security headers ----------------
async function harden(response, request, env) {
  const url = new URL(request.url);
  if (response.status >= 500) {
    console.error('5xx from', url.pathname, await response.clone().text());
    response = jsonResponse({ error: 'Something went wrong. Please try again.' }, response.status);
  }
  const headers = new Headers(response.headers);
  let body = response.body;

  headers.delete('Access-Control-Allow-Origin');
  const origin = request.headers.get('Origin');
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (origin && (origin === url.origin || allowed.includes(origin))) {
    headers.set('Access-Control-Allow-Origin', origin);
  }
  headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  headers.append('Vary', 'Origin');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('Strict-Transport-Security', 'max-age=31536000');

  const type = headers.get('Content-Type') || '';
  if (url.pathname.startsWith('/files/')) {
    // Also protects files that were uploaded before this fix.
    headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
    const base = type.split(';')[0].toLowerCase();
    if (!/^(image|video|audio)\//.test(base) || base === 'image/svg+xml') {
      headers.set('Content-Disposition', 'attachment');
    }
  } else if (type.startsWith('text/html')) {
    const nonce = b64(crypto.getRandomValues(new Uint8Array(16)));
    body = (await response.text()).replace('<script>', '<script nonce="' + nonce + '">');
    headers.set('Content-Security-Policy', [
      "default-src 'self'",
      "script-src 'nonce-" + nonce + "'",
      "style-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com https://fonts.googleapis.com",
      "font-src https://cdnjs.cloudflare.com https://fonts.gstatic.com",
      "img-src 'self' https: data:",
      "media-src 'self' https: blob:",
      "connect-src 'self'",
      "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'"
    ].join('; '));
    headers.set('Cache-Control', 'no-store');
  } else {
    headers.set('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    headers.set('Cache-Control', 'no-store');
  }
  return new Response(body, { status: response.status, headers });
}

let ready = false;

export default {
  async fetch(request, env, ctx) {
    let response;
    try {
      if (request.method === 'OPTIONS') {
        response = new Response(null, { status: 204, headers: { 'Access-Control-Max-Age': '86400' } });
      } else {
        if (!ready) {
          // Let worker.js create/patch its tables before we query them.
          await app.fetch(new Request(new URL('/', request.url).toString()), env, ctx);
          await env.DB.prepare(
            'CREATE TABLE IF NOT EXISTS rate_limits (key TEXT PRIMARY KEY, count INTEGER, reset_at INTEGER)'
          ).run();
          ready = true;
        }
        const result = await guard(request, env);
        response = result.response ||
          (await redact(await app.fetch(result.request, env, ctx), result.path, request.method, result.user));
      }
    } catch (error) {
      if (!(error instanceof HttpError)) console.error('Security layer error:', error);
      response = jsonResponse(
        { error: error instanceof HttpError ? error.message : 'Something went wrong' },
        error instanceof HttpError ? error.status : 500
      );
    }
    return harden(response, request, env);
  }
};