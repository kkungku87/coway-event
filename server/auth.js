// 관리자 로그인: 이메일 + 비밀번호 → 인증 앱 6자리(TOTP, 구글 OTP 등)
// - 비밀번호는 scrypt로 암호화해 저장 (원문 저장 안 함)
// - 세션 쿠키: HttpOnly · Secure · SameSite=Strict, 1시간 미사용 시 만료, 최대 12시간
// - 2단계 인증 정책(대표가 직원 계정 화면에서 선택): '필수' = 모두 인증 앱 등록 / '선택' = 각자 켜고 끔 (켠 사람은 로그인 때 6자리)
// - 5번 틀리면 계정 15분 잠금, IP당 15분에 20번까지
// - 첫 대표 계정은 관리자가 0명일 때만, 설정 키(환경변수 ADMIN_PASSWORD)를 알아야 만들 수 있음
'use strict';
const crypto = require('crypto');
const express = require('express');
const QRCode = require('qrcode');

const IDLE_MS = 60 * 60e3, MAX_MS = 12 * 3600e3, LOCK_MS = 15 * 60e3, MAX_FAIL = 5;
const ISSUER = '하이오더 관리자';

// ── 비밀번호 ──
const scrypt = (pw, salt) => new Promise((ok, no) => crypto.scrypt(pw, salt, 64, { N: 16384, r: 8, p: 1 }, (e, k) => e ? no(e) : ok(k)));
async function hashPw(pw) { const salt = crypto.randomBytes(16); return `scrypt$${salt.toString('hex')}$${(await scrypt(pw, salt)).toString('hex')}`; }
async function checkPw(pw, stored) {
  const [alg, salt, hex] = String(stored || '').split('$');
  if (alg !== 'scrypt') { await scrypt(pw, 'dummy-salt-for-timing'); return false; }
  const a = await scrypt(pw, Buffer.from(salt, 'hex')), b = Buffer.from(hex, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function pwProblem(pw, email) {
  if (typeof pw !== 'string' || pw.length < 10) return '비밀번호는 10자 이상이어야 합니다.';
  if (!/[a-z]/i.test(pw) || !/\d/.test(pw)) return '비밀번호에 영문과 숫자를 모두 넣어 주세요.';
  if (!/[^a-z0-9]/i.test(pw)) return '비밀번호에 특수문자를 하나 이상 넣어 주세요.';
  const id = String(email || '').split('@')[0].toLowerCase();
  if (id.length >= 3 && pw.toLowerCase().includes(id)) return '비밀번호에 이메일 아이디를 넣지 마세요.';
  return '';
}

// ── 인증 앱 (TOTP, RFC 6238) ──
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function b32enc(buf) { let bits = '', out = ''; for (const x of buf) bits += x.toString(2).padStart(8, '0'); for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]; return out; }
function b32dec(s) { let bits = ''; for (const c of s.replace(/=+$/, '')) bits += B32.indexOf(c).toString(2).padStart(5, '0'); const out = []; for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(out); }
function totpAt(secret, step) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', b32dec(secret)).update(msg).digest(), o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
function totpCheck(secret, code, lastStep) {          // 앞뒤 30초 허용, 같은 번호 재사용 금지
  if (!/^\d{6}$/.test(String(code || ''))) return 0;
  const now = Math.floor(Date.now() / 30000);
  for (const s of [now, now - 1, now + 1]) if (s > (lastStep || 0) && totpAt(secret, s) === code) return s;
  return 0;
}

module.exports = function setupAuth(app, pool) {
  // 초기화는 한 번만: 동시에 여러 요청이 와도 같은 Promise를 기다림 (실패하면 다음 요청 때 다시 시도)
  let initP = null;
  const ensure = () => initP || (initP = init().catch(err => { initP = null; throw err; }));
  async function init() {
    await pool.query(`CREATE TABLE IF NOT EXISTS admins (
      id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, email VARCHAR(120) NOT NULL UNIQUE, name VARCHAR(30) NOT NULL,
      role VARCHAR(10) NOT NULL DEFAULT 'mgr', pw_hash VARCHAR(200) NOT NULL, totp_secret VARCHAR(64) NULL,
      totp_on TINYINT(1) NOT NULL DEFAULT 0, totp_last BIGINT NOT NULL DEFAULT 0, status VARCHAR(10) NOT NULL DEFAULT 'on',
      fails TINYINT UNSIGNED NOT NULL DEFAULT 0, locked_until DATETIME NULL, last_login DATETIME NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP) DEFAULT CHARSET=utf8mb4`);
    await pool.query(`CREATE TABLE IF NOT EXISTS admin_sessions (
      token_hash CHAR(64) PRIMARY KEY, admin_id INT UNSIGNED NOT NULL, mfa_ok TINYINT(1) NOT NULL DEFAULT 0,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, last_seen DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      ip VARCHAR(45) NULL, INDEX idx_admin (admin_id)) DEFAULT CHARSET=utf8mb4`);
    await pool.query(`CREATE TABLE IF NOT EXISTS audit_log (
      id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      admin_id INT UNSIGNED NULL, who VARCHAR(60) NULL, cat VARCHAR(20) NOT NULL, msg VARCHAR(300) NOT NULL,
      flag TINYINT(1) NOT NULL DEFAULT 0, ip VARCHAR(45) NULL, INDEX idx_created (created_at)) DEFAULT CHARSET=utf8mb4`);
    // 초대·비밀번호 재설정 링크 (한 번만, 24시간)
    await pool.query(`CREATE TABLE IF NOT EXISTS admin_tokens (
      token_hash CHAR(64) PRIMARY KEY, admin_id INT UNSIGNED NOT NULL, kind VARCHAR(10) NOT NULL,
      created_at DATETIME NOT NULL, expires_at DATETIME NOT NULL, INDEX idx_admin (admin_id)) DEFAULT CHARSET=utf8mb4`);
  }
  const audit = (req, admin, cat, msg, flag = 0) =>
    pool.execute('INSERT INTO audit_log (created_at, admin_id, who, cat, msg, flag, ip) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [new Date(), admin?.id || null, admin?.name || null, cat, msg.slice(0, 300), flag ? 1 : 0, (req.ip || '').slice(0, 45)]).catch(() => {});

  // ── 쿠키 세션 ──
  const sha = t => crypto.createHash('sha256').update(t).digest('hex');
  const cookie = req => { const m = (req.get('cookie') || '').match(/(?:^|;\s*)sid=([A-Za-z0-9_-]{20,})/); return m ? m[1] : ''; };
  function setCookie(res, token) { res.append('Set-Cookie', `sid=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${MAX_MS / 1000}`); }
  function clearCookie(res) { res.append('Set-Cookie', 'sid=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0'); }
  async function newSession(req, res, adminId, mfa) {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = new Date();   // 시각은 서버(Node)에서 정해 DB에 넣음 → DB 서버 시간대와 무관하게 일정
    await pool.execute('INSERT INTO admin_sessions (token_hash, admin_id, mfa_ok, created_at, last_seen, ip) VALUES (?, ?, ?, ?, ?, ?)', [sha(token), adminId, mfa ? 1 : 0, now, now, (req.ip || '').slice(0, 45)]);
    setCookie(res, token);
  }
  async function current(req) {
    const t = cookie(req); if (!t) return null;
    await ensure();
    const [rows] = await pool.execute(
      // 주의: admins에도 created_at이 있어 a.* 가 세션 시작 시각을 덮어씀 → 세션 시각은 별도 이름(s_start, s_seen)으로 읽음
      `SELECT a.*, s.token_hash, s.mfa_ok, s.created_at AS s_start, s.last_seen AS s_seen FROM admin_sessions s JOIN admins a ON a.id = s.admin_id WHERE s.token_hash = ?`, [sha(t)]);
    const s = rows[0]; if (!s) return null;
    const now = Date.now();
    if (s.status !== 'on' || now - new Date(s.s_seen) > IDLE_MS || now - new Date(s.s_start) > MAX_MS) {
      await pool.execute('DELETE FROM admin_sessions WHERE token_hash = ?', [s.token_hash]); return null;
    }
    if (now - new Date(s.s_seen) > 60e3) pool.execute('UPDATE admin_sessions SET last_seen = ? WHERE token_hash = ?', [new Date(), s.token_hash]).catch(() => {});
    return s;
  }

  // 다른 사이트에서 보낸 요청 차단 (SameSite 쿠키 + Origin 확인)
  function sameOrigin(req, res, next) {
    const o = req.get('origin');
    let host = ''; try { host = o ? new URL(o).host : ''; } catch {}
    if (o && host !== req.get('host')) return res.status(403).json({ ok: false, error: '허용되지 않은 요청입니다.' });
    next();
  }
  const ipHits = new Map();
  function ipLimit(req, res, next) {
    const now = Date.now(), list = (ipHits.get(req.ip) || []).filter(t => now - t < 15 * 60e3); list.push(now); ipHits.delete(req.ip); ipHits.set(req.ip, list);
    // 기록이 너무 많으면 오래된 IP부터 지움 (예전에는 전부 지워서, IP를 많이 바꿔 보내면 제한이 풀렸음)
    if (ipHits.size > 5000) for (const k of ipHits.keys()) { if (ipHits.size <= 4000) break; ipHits.delete(k); }
    if (list.length > 20) return res.status(429).json({ ok: false, error: '시도가 너무 많습니다. 15분 뒤에 다시 시도해 주세요.' });
    next();
  }
  const api = express.Router();
  api.use(express.json({ limit: '5kb' }), sameOrigin, (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  const wrap = fn => (req, res) => fn(req, res).catch(err => { console.error('auth error', err.code || err.message); if (!res.headersSent) res.status(500).json({ ok: false, error: '서버 오류가 생겼습니다. 잠시 후 다시 시도해 주세요.' }); });

  // ── 2단계 인증 정책 (settings 'security') ──
  let policy = null, policyAt = 0;
  async function getPolicy() {
    if (policy && Date.now() - policyAt < 30e3) return policy;
    await pool.query(`CREATE TABLE IF NOT EXISTS settings (k VARCHAR(40) PRIMARY KEY, v TEXT NOT NULL, updated_at DATETIME NOT NULL) DEFAULT CHARSET=utf8mb4`);
    const [r] = await pool.execute('SELECT v FROM settings WHERE k = ?', ['security']);
    let v = {}; try { v = r[0] ? JSON.parse(r[0].v) : {}; } catch {}
    policy = { require2fa: v.require2fa === true }; policyAt = Date.now();      // 저장한 적 없으면 '선택' (11월 28일 대표 요청)
    return policy;
  }
  async function setPolicy(p) {
    await getPolicy();
    await pool.execute('REPLACE INTO settings (k, v, updated_at) VALUES (?, ?, ?)', ['security', JSON.stringify({ require2fa: !!p.require2fa }), new Date()]);
    policy = { require2fa: !!p.require2fa }; policyAt = Date.now();
  }
  // 비밀번호까지 맞은 뒤: 인증 앱을 켠 사람 → 6자리 / 필수 정책인데 안 켠 사람 → 등록 / 선택 정책이고 안 켠 사람 → 바로 로그인
  async function afterPassword(req, res, a, how) {
    const p = await getPolicy();
    if (a.totp_on) { await newSession(req, res, a.id, false); return 'totp'; }
    if (p.require2fa) { await newSession(req, res, a.id, false); return 'enroll'; }
    await newSession(req, res, a.id, true);
    await pool.execute('UPDATE admins SET last_login = ? WHERE id = ?', [new Date(), a.id]);
    audit(req, a, '로그인', `${how} (2단계 인증 안 씀 · 선택 정책)`);
    return 'done';
  }

  // 화면이 어떤 단계를 보여 줄지
  api.get('/state', wrap(async (req, res) => {
    await ensure();
    const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM admins');
    const s = await current(req);
    res.json({ ok: true, setupNeeded: n === 0, step: !s ? 'login' : s.mfa_ok ? 'done' : s.totp_on ? 'totp' : 'enroll', name: s?.name || '' });
  }));

  // 첫 대표 계정 만들기 (관리자가 0명일 때만)
  api.post('/setup', ipLimit, wrap(async (req, res) => {
    await ensure();
    const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM admins');
    if (n > 0) return res.status(409).json({ ok: false, error: '이미 대표 계정이 있습니다. 로그인해 주세요.' });
    const key = process.env.ADMIN_PASSWORD || '', given = String(req.body.setupKey || '');
    if (key.length < 12) return res.status(503).json({ ok: false, error: '설정 키(ADMIN_PASSWORD)가 아직 카페24 환경변수에 없습니다.' });
    const a = Buffer.from(given), b = Buffer.from(key);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) { audit(req, null, '로그인', '첫 계정 만들기 실패: 설정 키 불일치', 1); return res.status(401).json({ ok: false, error: '설정 키가 맞지 않습니다.' }); }
    const email = String(req.body.email || '').trim().toLowerCase(), name = String(req.body.name || '').trim().slice(0, 30);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 120) return res.status(400).json({ ok: false, error: '이메일 형식을 확인해 주세요.' });
    if (!name) return res.status(400).json({ ok: false, error: '이름을 입력해 주세요.' });
    const p = pwProblem(req.body.password, email); if (p) return res.status(400).json({ ok: false, error: p });
    const [r] = await pool.execute('INSERT INTO admins (email, name, role, pw_hash, totp_secret, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [email, name, 'owner', await hashPw(req.body.password), b32enc(crypto.randomBytes(20)), new Date()]);
    await newSession(req, res, r.insertId, false);
    audit(req, { id: r.insertId, name }, '직원·보안', '첫 대표 계정 만들기', 1);
    res.json({ ok: true, next: 'enroll' });
  }));

  // 로그인 1단계: 이메일 + 비밀번호
  api.post('/login', ipLimit, wrap(async (req, res) => {
    await ensure();
    const email = String(req.body.email || '').trim().toLowerCase(), pw = String(req.body.password || '');
    const [[a]] = await pool.execute('SELECT * FROM admins WHERE email = ?', [email]);
    const fail = msg => res.status(401).json({ ok: false, error: msg || '이메일 또는 비밀번호가 맞지 않습니다.' });
    if (!a) { await checkPw(pw, ''); audit(req, null, '로그인', `로그인 실패 · 없는 계정`, 1); return fail(); }   // 계정 유무를 알려 주지 않음
    if (a.status !== 'on') { audit(req, a, '로그인', '로그인 차단 · 정지된 계정', 1); return fail('사용할 수 없는 계정입니다. 대표에게 문의해 주세요.'); }
    if (a.locked_until && new Date(a.locked_until) > new Date()) return fail(`여러 번 잘못 입력해 잠겼습니다. ${Math.ceil((new Date(a.locked_until) - Date.now()) / 60000)}분 뒤에 다시 시도해 주세요.`);
    if (!(await checkPw(pw, a.pw_hash))) {
      const n = a.fails + 1, lock = n >= MAX_FAIL;
      await pool.execute('UPDATE admins SET fails = ?, locked_until = ? WHERE id = ?', [lock ? 0 : n, lock ? new Date(Date.now() + LOCK_MS) : null, a.id]);
      audit(req, a, '로그인', `로그인 실패 · 비밀번호 오류 (${lock ? '잠금' : n + '/' + MAX_FAIL})`, 1);
      return fail(lock ? '5번 잘못 입력해 계정이 15분 동안 잠겼습니다.' : `이메일 또는 비밀번호가 맞지 않습니다. (${n}/${MAX_FAIL}회)`);
    }
    await pool.execute('UPDATE admins SET fails = 0, locked_until = NULL WHERE id = ?', [a.id]);
    res.json({ ok: true, next: await afterPassword(req, res, a, '로그인') });
  }));

  // 인증 앱 등록용 QR (처음 한 번)
  api.get('/enroll', wrap(async (req, res) => {
    const s = await current(req); if (!s) return res.status(401).json({ ok: false, error: '다시 로그인해 주세요.' });
    if (s.totp_on) return res.status(409).json({ ok: false, error: '이미 인증 앱이 등록되어 있습니다.' });
    const uri = `otpauth://totp/${encodeURIComponent(ISSUER + ':' + s.email)}?secret=${s.totp_secret}&issuer=${encodeURIComponent(ISSUER)}&algorithm=SHA1&digits=6&period=30`;
    res.json({ ok: true, qr: await QRCode.toDataURL(uri, { margin: 1, width: 220 }), secret: s.totp_secret.replace(/(.{4})/g, '$1 ').trim(), email: s.email });
  }));

  // 로그인 2단계 / 앱 등록 확인: 6자리
  api.post('/totp', ipLimit, wrap(async (req, res) => {
    const s = await current(req); if (!s) return res.status(401).json({ ok: false, error: '시간이 지났습니다. 다시 로그인해 주세요.' });
    const step = totpCheck(s.totp_secret, String(req.body.code || ''), s.totp_last);
    if (!step) {
      const n = s.fails + 1, lock = n >= MAX_FAIL;
      await pool.execute('UPDATE admins SET fails = ?, locked_until = ? WHERE id = ?', [lock ? 0 : n, lock ? new Date(Date.now() + LOCK_MS) : null, s.id]);
      audit(req, s, '로그인', `인증번호 오류 (${lock ? '잠금' : n + '/' + MAX_FAIL})`, 1);
      if (lock) await pool.execute('DELETE FROM admin_sessions WHERE admin_id = ?', [s.id]);
      return res.status(401).json({ ok: false, error: lock ? '5번 잘못 입력해 계정이 15분 동안 잠겼습니다.' : '인증번호가 맞지 않습니다. 앱에 보이는 최신 6자리를 입력해 주세요.' });
    }
    const first = !s.totp_on;
    await pool.execute('UPDATE admins SET totp_on = 1, totp_last = ?, fails = 0, last_login = ? WHERE id = ?', [step, new Date(), s.id]);
    // 2단계를 통과하면 세션을 새로 발급 (세션 고정 공격 방지)
    await pool.execute('DELETE FROM admin_sessions WHERE token_hash = ?', [s.token_hash]);
    await newSession(req, res, s.id, true);
    audit(req, s, '로그인', first ? '인증 앱 등록 · 로그인' : '로그인 (2단계 인증)');
    res.json({ ok: true, next: 'done' });
  }));

  // ── 초대 · 비밀번호 재설정 링크 ──
  const TOKEN_MS = 24 * 3600e3;
  async function issueToken(adminId, kind) {
    await ensure();
    const token = crypto.randomBytes(32).toString('base64url'), now = new Date();
    await pool.execute('DELETE FROM admin_tokens WHERE admin_id = ?', [adminId]);
    await pool.execute('INSERT INTO admin_tokens (token_hash, admin_id, kind, created_at, expires_at) VALUES (?, ?, ?, ?, ?)', [sha(token), adminId, kind, now, new Date(now.getTime() + TOKEN_MS)]);
    return token;
  }
  async function findToken(t) {
    if (!/^[A-Za-z0-9_-]{30,60}$/.test(String(t || ''))) return null;
    await ensure();
    const [[row]] = await pool.execute(`SELECT t.kind, t.expires_at, a.* FROM admin_tokens t JOIN admins a ON a.id = t.admin_id WHERE t.token_hash = ?`, [sha(t)]);
    if (!row || new Date(row.expires_at) < new Date() || row.status === 'off') return null;
    return row;
  }
  const BAD_LINK = '링크가 만료됐거나 이미 사용됐습니다. 대표에게 새 링크를 요청해 주세요.';
  api.get('/token', ipLimit, wrap(async (req, res) => {
    const a = await findToken(req.query.t);
    if (!a) return res.status(404).json({ ok: false, error: BAD_LINK });
    res.json({ ok: true, kind: a.kind, name: a.name, email: a.email });
  }));
  api.post('/token', ipLimit, wrap(async (req, res) => {
    const a = await findToken(req.body.t);
    if (!a) return res.status(404).json({ ok: false, error: BAD_LINK });
    const p = pwProblem(req.body.password, a.email); if (p) return res.status(400).json({ ok: false, error: p });
    await pool.execute(`UPDATE admins SET pw_hash = ?, status = 'on', fails = 0, locked_until = NULL WHERE id = ?`, [await hashPw(req.body.password), a.id]);
    await pool.execute('DELETE FROM admin_tokens WHERE admin_id = ?', [a.id]);
    await pool.execute('DELETE FROM admin_sessions WHERE admin_id = ?', [a.id]);      // 다른 곳의 로그인은 모두 끊음
    audit(req, a, '직원·보안', a.kind === 'invite' ? '초대 링크로 계정 만들기' : '재설정 링크로 비밀번호 변경', 1);
    res.json({ ok: true, next: await afterPassword(req, res, a, a.kind === 'invite' ? '첫 로그인' : '비밀번호 변경 후 로그인') });
  }));

  // ── 내 계정 2단계 인증 (로그인한 사람 본인) ──
  async function me(req, res) {
    const s = await current(req);
    if (!s || !s.mfa_ok) { res.status(401).json({ ok: false, error: '로그인이 끊겼습니다. 다시 로그인해 주세요.' }); return null; }
    return s;
  }
  api.get('/me', wrap(async (req, res) => {
    const s = await me(req, res); if (!s) return;
    const p = await getPolicy();
    res.json({ ok: true, name: s.name, role: s.role, totp: !!s.totp_on, require2fa: p.require2fa, idleMin: IDLE_MS / 60e3 });
  }));
  // 끄기: 선택 정책일 때만, 지금 앱에 보이는 6자리로 본인 확인
  api.post('/2fa/off', ipLimit, wrap(async (req, res) => {
    const s = await me(req, res); if (!s) return;
    if ((await getPolicy()).require2fa) return res.status(400).json({ ok: false, error: '지금은 2단계 인증이 필수라 끌 수 없습니다. 대표가 직원 계정 화면에서 정책을 바꿔야 합니다.' });
    if (!s.totp_on) return res.json({ ok: true });
    const step = totpCheck(s.totp_secret, String(req.body.code || ''), s.totp_last);
    if (!step) { audit(req, s, '로그인', '2단계 인증 끄기 실패 · 인증번호 오류', 1); return res.status(401).json({ ok: false, error: '인증번호가 맞지 않습니다. 앱에 보이는 최신 6자리를 입력해 주세요.' }); }
    await pool.execute('UPDATE admins SET totp_on = 0, totp_secret = ?, totp_last = 0 WHERE id = ?', [b32enc(crypto.randomBytes(20)), s.id]);
    audit(req, s, '직원·보안', '내 2단계 인증 끄기', 1);
    res.json({ ok: true });
  }));

  api.post('/logout', wrap(async (req, res) => {
    const s = await current(req);
    if (s) { await pool.execute('DELETE FROM admin_sessions WHERE token_hash = ?', [s.token_hash]); audit(req, s, '로그인', '로그아웃'); }
    clearCookie(res); res.json({ ok: true });
  }));

  app.use('/api/auth', api);

  // 관리자 화면 보호: 로그인 + 2단계 인증을 마친 사람만
  async function requireAdmin(req, res, next) {
    try {
      const s = await current(req);
      if (!s || !s.mfa_ok) return res.redirect(302, '/login');
      req.admin = s; next();
    } catch (err) { console.error('session check failed', err.code || err.message); res.status(500).type('text').send('서버 오류'); }
  }
  // 관리자용 API 보호: 로그인 + 2단계 인증 + 다른 사이트 요청 차단 (화면 이동 대신 JSON 응답)
  async function requireAdminApi(req, res, next) {
    res.set('Cache-Control', 'no-store');
    sameOrigin(req, res, async () => {
      try {
        const s = await current(req);
        if (!s || !s.mfa_ok) return res.status(401).json({ ok: false, error: '로그인이 끊겼습니다. 다시 로그인해 주세요.' });
        req.admin = s; next();
      } catch (err) { console.error('session check failed', err.code || err.message); if (!res.headersSent) res.status(500).json({ ok: false, error: '서버 오류' }); }
    });
  }
  const newTotpSecret = () => b32enc(crypto.randomBytes(20));
  return { requireAdmin, requireAdminApi, audit, ensure, issueToken, newTotpSecret, TOKEN_MS, getPolicy, setPolicy, IDLE_MS };
};
