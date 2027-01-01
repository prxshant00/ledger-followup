import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import type { AppDatabase } from './db.js';
import { digest, iso, limit, liveReady, randomToken } from './pilot-core.js';
import { isValidEmail } from './csv.js';

const sessionLifetime = 8 * 3600_000;
const invitationLifetime = 24 * 3600_000;
const configured = () => (process.env.LEDGER_ADMIN_PASSWORD || '').length >= 12;
const fail = (res: Response, code: number, error: string) => res.status(code).json({ error });
const emailOf = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : '');
const validPassword = (v: unknown): v is string =>
  typeof v === 'string' && v.trim().length >= 12 && v.length <= 256;
const passwordHint = 'Choose a password of 12 to 256 characters.';
// Local setups without a durable master key fail closed after process restart:
// they require a new administrator login, but keep client sessions intact.
const localCredentialKey = crypto.randomBytes(32);

function syncAdminCredential(db: AppDatabase) {
  const masterKey = Buffer.from(process.env.LEDGER_MASTER_KEY || '', 'base64');
  const fingerprint = crypto.createHmac('sha256', masterKey.length === 32 ? masterKey : localCredentialKey)
    .update('ledger-admin-credential-v1\0').update(process.env.LEDGER_ADMIN_PASSWORD || '').digest('hex');
  const previous = db.prepare('SELECT fingerprint FROM pilot_admin_credential WHERE id=1').get();
  if (previous?.fingerprint !== fingerprint) {
    // The triggers atomically revoke all existing admin sessions on initial
    // migration and every detected credential change, including password reuse.
    db.prepare(`INSERT INTO pilot_admin_credential(id,fingerprint) VALUES (1,?)
      ON CONFLICT(id) DO UPDATE SET fingerprint=excluded.fingerprint
      WHERE pilot_admin_credential.fingerprint<>excluded.fingerprint`).run(fingerprint);
  }
}

function sessionToken(req: Request) {
  const cookie = (req.headers.cookie || '')
    .split(';')
    .map((x) => x.trim())
    .find((x) => x.startsWith('ledger_session='));
  return cookie?.slice('ledger_session='.length) || '';
}
function sessionHash(req: Request) {
  return digest(sessionToken(req));
}
// Old administrator tokens must not survive a credential rotation. The token
// remains random and the database never stores either it or the password.
function adminSessionHash(token: string) {
  return crypto.createHmac('sha256', process.env.LEDGER_ADMIN_PASSWORD || '')
    .update('ledger-admin-session-v1\0').update(token).digest('hex');
}
function originAllowed(req: Request) {
  const origin = req.get('origin');
  if (!origin) return false;
  try {
    const u = new URL(origin);
    const publicOrigin = process.env.LEDGER_PUBLIC_URL ? new URL(process.env.LEDGER_PUBLIC_URL).origin : '';
    return (
      origin === publicOrigin ||
      (!publicOrigin &&
        ['localhost', '127.0.0.1'].includes(u.hostname) &&
        ['http:', 'https:'].includes(u.protocol))
    );
  } catch {
    return false;
  }
}
function clientIp(req: Request) {
  return req.ip || req.socket.remoteAddress || 'unknown';
}

function derive(password: string, salt = crypto.randomBytes(16).toString('hex')) {
  return new Promise<string>((resolve, reject) => {
    crypto.scrypt(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }, (err, key) => {
      if (err) reject(err);
      else resolve(salt + ':' + key.toString('hex'));
    });
  });
}
async function matches(password: string, stored?: string) {
  const candidate = await derive(password, stored?.split(':')[0]);
  return !!stored && candidate.length===stored.length && crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(stored));
}

function endSession(db: AppDatabase, req: Request) {
  const hash = sessionHash(req);
  db.prepare('DELETE FROM pilot_sessions WHERE hash=?').run(adminSessionHash(sessionToken(req)));
  db.prepare('DELETE FROM client_sessions WHERE hash=?').run(hash);
}
function beginSession(db: AppDatabase, req: Request, res: Response, memberId?: number) {
  endSession(db, req);
  const token = randomToken();
  const expires = Date.now() + sessionLifetime;
  if (memberId !== undefined) {
    db.prepare('INSERT INTO client_sessions(hash,expires,member_id) VALUES (?,?,?)').run(
      digest(token),
      expires,
      memberId
    );
    db.prepare('UPDATE client_members SET last_login=? WHERE id=?').run(iso(), memberId);
  } else {
    db.prepare('INSERT INTO pilot_sessions(hash,expires) VALUES (?,?)').run(adminSessionHash(token), expires);
  }
  const secure =
    process.env.NODE_ENV === 'production' || !!process.env.LEDGER_PUBLIC_URL?.startsWith('https://');
  res.cookie('ledger_session', token, {
    httpOnly: true,
    secure,
    sameSite: 'strict',
    maxAge: sessionLifetime,
    path: '/',
  });
  return res.json({ ok: true });
}

type Client = {
  id: number;
  businessId: number;
  businessName: string;
  email: string;
  timeZone: string;
  paused: number;
  sample: number;
  live: number;
};
function currentClient(db: AppDatabase, req: Request) {
  if (!configured()) return undefined;
  return db
    .prepare(
      `SELECT m.id,m.email,m.business_id AS businessId,b.name AS businessName,
    b.time_zone AS timeZone,b.is_paused AS paused,b.is_sample AS sample,COALESCE(p.live,0) AS live
    FROM client_sessions s JOIN client_members m ON m.id=s.member_id
    JOIN businesses b ON b.id=m.business_id LEFT JOIN pilot_settings p ON p.business_id=b.id
    WHERE s.hash=? AND s.expires>? AND m.password_hash IS NOT NULL`
    )
    .get(sessionHash(req), Date.now()) as Client | undefined;
}
function isAdmin(db: AppDatabase, req: Request) {
  return (
    configured() &&
    !!db.prepare('SELECT 1 FROM pilot_sessions WHERE hash=? AND expires>?').get(adminSessionHash(sessionToken(req)), Date.now())
  );
}

// Only these business-scoped operations are shared with the client UI.
// The v1 integration API authenticates separately, with its own bearer key.
function clientCanAccess(req: Request, businessId: number) {
  const match = /^\/(pilot\/)?businesses\/([1-9]\d*)(\/.*)$/.exec(req.path);
  if (!match || match[2] !== String(businessId)) return false;
  const path = match[3];
  if (match[1]) {
    if (req.method === 'GET') return /^\/(leads|leads\/[1-9]\d*\/timeline|lead-report|recovery-desk|recovery-sprints|recovery-sprints\/[1-9]\d*|quotes\/[1-9]\d*\/review-plan|approvals)$/.test(path);
    if (req.method === 'PATCH') return /^\/leads\/[1-9]\d*$/.test(path);
    if (req.method === 'POST')
      return /^\/(leads|leads\/[1-9]\d*\/(reply|opt-out|note|manual-callback)|quotes\/[1-9]\d*\/(reply|opt-out|review-plan))$/.test(path);
  } else {
    if (req.method === 'GET')
      return /^\/(quotes|quotes\/[1-9]\d*\/messages|report|report\/export-csv)$/.test(path);
    if (req.method === 'POST')
      return /^\/quotes\/[1-9]\d*\/status$/.test(path) && ['won', 'lost'].includes(req.body?.status);
  }
  return false;
}

export function installSignIn(app: Express, db: AppDatabase) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS pilot_admin_credential (
      id INTEGER PRIMARY KEY CHECK(id=1),
      fingerprint TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS pilot_revoke_admin_sessions_on_initial_credential
      AFTER INSERT ON pilot_admin_credential BEGIN DELETE FROM pilot_sessions; END;
    CREATE TRIGGER IF NOT EXISTS pilot_revoke_admin_sessions_on_credential_change
      AFTER UPDATE OF fingerprint ON pilot_admin_credential
      WHEN OLD.fingerprint<>NEW.fingerprint BEGIN DELETE FROM pilot_sessions; END;
    CREATE TABLE IF NOT EXISTS client_members (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT, invitation_hash TEXT UNIQUE, invitation_expires INTEGER,
      created_at TEXT NOT NULL, last_login TEXT
    );
    CREATE INDEX IF NOT EXISTS client_business ON client_members(business_id);
    CREATE TABLE IF NOT EXISTS client_sessions (
      hash TEXT PRIMARY KEY, member_id INTEGER NOT NULL REFERENCES client_members(id) ON DELETE CASCADE,
      expires INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS client_session_member ON client_sessions(member_id);
  `);
  db.prepare('DELETE FROM client_sessions WHERE expires<=?').run(Date.now());
  syncAdminCredential(db);
  app.use('/api', (req, _res, next) => {
    // Keep the public health endpoint's dedicated failure handling intact.
    if (req.path !== '/health') syncAdminCredential(db);
    next();
  });
  app.get('/api/pilot/session', (req, res) => {
    const client = currentClient(db, req);
    const admin = isAdmin(db, req);
    res.json({
      authenticated: admin || !!client,
      configured: configured(),
      role: client ? 'client' : admin ? 'admin' : null,
      client: client ? { ...client, live: !client.sample && !!client.live && liveReady(), paused: !!client.paused, sample:!!client.sample } : null,
    });
  });
  app.post('/api/pilot/login', (req, res) => {
    if (!originAllowed(req)) return fail(res, 403, 'Invalid origin.');
    if (!limit(db, 'login:' + clientIp(req), 10, 300) || !limit(db,'admin-login-global',60,300))
      return fail(res, 429, 'Too many attempts. Try again later.');
    const password = process.env.LEDGER_ADMIN_PASSWORD || '';
    if (!configured()) return fail(res, 503, 'Administrator password is not configured.');
    const input = req.body?.password;
    if (
      typeof input !== 'string' ||
      input.length > 1024 ||
      !crypto.timingSafeEqual(Buffer.from(digest(input)), Buffer.from(digest(password)))
    )
      return fail(res, 401, 'Invalid password.');
    return beginSession(db, req, res);
  });
  app.post('/api/pilot/logout', (req, res) => {
    if (!originAllowed(req)) return fail(res, 403, 'Invalid origin.');
    endSession(db, req);
    res.clearCookie('ledger_session', { path: '/' });
    return res.json({ ok: true });
  });
  app.post(['/api/client/login', '/api/client/activate', '/api/client/password'], (req, res, next) => {
    if (!originAllowed(req)) return fail(res, 403, 'Invalid origin.');
    if (!limit(db, 'client-auth:' + clientIp(req), 20, 300) || !limit(db,'client-auth-global',120,300))
      return fail(res, 429, 'Too many attempts. Try again later.');
    if (!configured()) return fail(res, 503, 'Workspace sign-in is unavailable.');
    next();
  });
  app.post('/api/client/activate', async (req, res) => {
    const { token, password } = req.body || {};
    const email = emailOf(req.body?.email);
    if (!validPassword(password)) return fail(res, 400, passwordHint);
    const invalid = () =>
      fail(res, 400, 'Check your invited email and link. Ask your administrator for a new link if needed.');
    if (typeof token !== 'string' || !/^[\w-]{43}$/.test(token) || !email) return invalid();
    const hash = digest(token);
    const member = db
      .prepare('SELECT id FROM client_members WHERE email=? AND invitation_hash=? AND invitation_expires>?')
      .get(email, hash, Date.now()) as { id: number } | undefined;
    if (!member) return invalid();
    const passwordHash = await derive(password);
    // Consume once, even if a reset, revocation or second activation happened during scrypt.
    const update = db
      .prepare(
        `UPDATE client_members SET password_hash=?, invitation_hash=NULL, invitation_expires=NULL
      WHERE id=? AND invitation_hash=? AND invitation_expires>?`
      )
      .run(passwordHash, member.id, hash, Date.now());
    if (!update.changes) return invalid();
    return beginSession(db, req, res, member.id);
  });
  app.post('/api/client/login', async (req, res) => {
    const { password } = req.body || {};
    const email = emailOf(req.body?.email);
    const invalid = () => fail(res, 401, 'Email or password is incorrect.');
    if (!validPassword(password) || !email || email.length > 254) return invalid();
    const member = db
      .prepare('SELECT id,password_hash FROM client_members WHERE email=? AND password_hash IS NOT NULL')
      .get(email) as { id: number; password_hash: string } | undefined;
    if (
      !(await matches(password, member?.password_hash)) ||
      !member ||
      !db
        .prepare('SELECT 1 FROM client_members WHERE id=? AND password_hash=?')
        .get(member.id, member.password_hash)
    )
      return invalid();
    return beginSession(db, req, res, member.id);
  });
  app.post('/api/client/password', async (req, res) => {
    const client = currentClient(db, req);
    if (!client) return fail(res, 401, 'Client login required.');
    const { currentPassword, password } = req.body || {};
    if (!validPassword(password) || password === currentPassword)
      return fail(res, 400, 'Use a different password. ' + passwordHint);
    const row = db.prepare('SELECT password_hash FROM client_members WHERE id=?').get(client.id) as {
      password_hash: string;
    };
    if (!validPassword(currentPassword) || !(await matches(currentPassword, row.password_hash)))
      return fail(res, 400, 'Current password is incorrect.');
    const hash = await derive(password);
    if (
      !currentClient(db, req) ||
      !db
        .prepare('UPDATE client_members SET password_hash=? WHERE id=? AND password_hash=?')
        .run(hash, client.id, row.password_hash).changes
    )
      return fail(res, 401, 'Sign in again.');
    db.prepare('DELETE FROM client_sessions WHERE member_id=?').run(client.id);
    return beginSession(db, req, res, client.id);
  });
}

// Register after public and bearer-key endpoints, before all workspace routes.
export function installWorkspaceAccess(app: Express, db: AppDatabase) {
  app.use('/api', (req, res, next) => {
    const client = currentClient(db, req);
    if (!client && !isAdmin(db, req)) return fail(res, 401, 'Sign in to continue.');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !originAllowed(req))
      return fail(res, 403, 'Invalid origin.');
    if (client && !clientCanAccess(req, client.businessId))
      return fail(res, 403, 'Client access is restricted to your own workspace.');
    if (client) res.locals.clientId = client.id;
    next();
  });

  const base = '/api/pilot/businesses/:id/members';
  app.use(base, (req, res, next) => {
    if (
      !/^[1-9]\d*$/.test(String(req.params.id)) ||
      !db.prepare('SELECT 1 FROM businesses WHERE id=?').get(Number(req.params.id))
    )
      return fail(res, 404, 'Business not found.');
    next();
  });
  app.get(base, (req, res) => {
    res.json(
      db
        .prepare(
          `SELECT id,email,created_at AS createdAt,last_login AS lastLogin,invitation_expires AS expiresAt,
      CASE WHEN password_hash IS NOT NULL THEN 'active' WHEN invitation_expires>? THEN 'invited' ELSE 'expired' END AS state
      FROM client_members WHERE business_id=? ORDER BY email`
        )
        .all(Date.now(), Number(req.params.id))
    );
  });
  app.post(base, (req, res) => {
    const email = emailOf(req.body?.email);
    if (email.length > 254 || !isValidEmail(email)) return fail(res, 400, 'Enter a valid email address.');
    const token = randomToken();
    const expiresAt = Date.now() + invitationLifetime;
    const result = db
      .prepare(
        `INSERT INTO client_members(business_id,email,invitation_hash,invitation_expires,created_at)
      VALUES (?,?,?,?,?) ON CONFLICT(email) DO NOTHING`
      )
      .run(Number(req.params.id), email, digest(token), expiresAt, iso());
    if (!result.changes)
      return fail(
        res,
        409,
        'This email already belongs to a workspace. Use Reset access for existing members.'
      );
    return res.status(201).json({ id: Number(result.lastInsertRowid), token, expiresAt });
  });
  app.use(base + '/:memberId', (req, res, next) => {
    if (!/^[1-9]\d*$/.test(String(req.params.memberId)) || !Number.isSafeInteger(Number(req.params.memberId)))
      return fail(res, 404, 'Member not found.');
    next();
  });
  app.post(base + '/:memberId/reset', (req, res) => {
    const token = randomToken();
    const expiresAt = Date.now() + invitationLifetime;
    const id = Number(req.params.memberId);
    const result = db
      .prepare(
        `UPDATE client_members SET password_hash=NULL, invitation_hash=?,invitation_expires=?
      WHERE business_id=? AND id=?`
      )
      .run(digest(token), expiresAt, Number(req.params.id), id);
    if (!result.changes) return fail(res, 404, 'Member not found.');
    db.prepare('DELETE FROM client_sessions WHERE member_id=?').run(id);
    return res.json({ id, token, expiresAt });
  });
  app.delete(base + '/:memberId', (req, res) => {
    const result = db
      .prepare('DELETE FROM client_members WHERE business_id=? AND id=?')
      .run(Number(req.params.id), Number(req.params.memberId));
    return result.changes ? res.json({ ok: true }) : fail(res, 404, 'Member not found.');
  });
}
