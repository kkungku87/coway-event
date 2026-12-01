// 테스트 도우미: 테스트 전용 DB를 비우고, 서버를 별도 프로세스로 띄워 HTTP로 검사합니다.
// 운영 DB·실제 고객정보는 쓰지 않습니다. 아래 환경변수로 테스트 DB를 지정합니다.
//   TEST_DB_HOST (기본 127.0.0.1)  TEST_DB_PORT (기본 3307)  TEST_DB_USER (기본 root)
//   TEST_DB_PASSWORD               TEST_DB_NAME (기본 hiorder_test)
'use strict';
const { spawn } = require('child_process');
const path = require('path');
const mysql = require('mysql2/promise');

const DB = {
  host: process.env.TEST_DB_HOST || '127.0.0.1',
  port: Number(process.env.TEST_DB_PORT || 3307),
  user: process.env.TEST_DB_USER || 'root',
  password: process.env.TEST_DB_PASSWORD || '',
  database: process.env.TEST_DB_NAME || 'hiorder_test'
};
if (!/test/i.test(DB.database)) throw new Error('테스트 DB 이름에는 test가 들어가야 합니다 (운영 DB 보호)');

async function resetDb() {
  const c = await mysql.createConnection({ host: DB.host, port: DB.port, user: DB.user, password: DB.password });
  await c.query(`DROP DATABASE IF EXISTS \`${DB.database}\``);
  await c.query(`CREATE DATABASE \`${DB.database}\` CHARACTER SET utf8mb4`);
  await c.end();
}
const conn = () => mysql.createConnection({ ...DB, timezone: '+09:00' });

// 카페24에 올라가는 것과 같은 구조(서버 파일 + views/ + public/)를 임시 폴더에 만들어 실행 (deploy/build.ps1과 같은 배치)
const fs = require('fs'), os = require('os');
const ROOT = path.join(__dirname, '..', '..');   // 저장소 루트 (server/testlib → ../..)
let appDir = '';
function stageApp() {
  if (appDir) return appDir;
  appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hiorder-test-'));
  for (const f of fs.readdirSync(path.join(ROOT, 'server'))) if (f.endsWith('.js')) fs.copyFileSync(path.join(ROOT, 'server', f), path.join(appDir, f));
  fs.cpSync(path.join(ROOT, 'server', 'views'), path.join(appDir, 'views'), { recursive: true });
  fs.mkdirSync(path.join(appDir, 'public'));
  for (const f of ['index.html', 'privacy.html', 'terms.html', 'login.html', 'thanks.html']) fs.copyFileSync(path.join(ROOT, f), path.join(appDir, 'public', f));
  process.on('exit', () => { try { fs.rmSync(appDir, { recursive: true, force: true }); } catch {} });
  return appDir;
}

let nextPort = 3900 + Math.floor(Math.random() * 500);
async function startServer(extraEnv = {}) {
  const port = nextPort++;
  const logs = [];
  const p = spawn(process.execPath, [path.join(stageApp(), 'server.js')], {
    env: { ...process.env, NODE_PATH: path.join(ROOT, 'server', 'node_modules'), PORT: String(port), DB_HOST: DB.host, DB_PORT: String(DB.port), DB_USER: DB.user,
      DB_PASSWORD: DB.password, DB_NAME: DB.database, ADMIN_PASSWORD: 'test-setup-key-123456', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  p.stdout.on('data', d => logs.push(String(d))); p.stderr.on('data', d => logs.push(String(d)));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (p.exitCode !== null) throw new Error('서버가 시작하자마자 꺼짐:\n' + logs.join(''));
    try { const r = await fetch(base + '/api/health'); if (r.status === 200 || r.status === 503) break; } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  return { base, port, logs, proc: p, stop: () => new Promise(r => { if (p.exitCode !== null) return r(); p.once('exit', r); p.kill(); }) };
}

// 상담 신청 한 건 (X-Forwarded-For로 IP를 바꿔 10분 5건 제한을 피함)
const lead = (base, i, extra = {}) => fetch(base + '/api/leads', {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.0.${Math.floor(i / 250)}.${(i % 250) + 1}` },
  body: JSON.stringify({ name: `테스트매장${i}`, phone: `010-0000-${String(1000 + i).slice(-4)}`, region: '서울', type: '한식', agreePrivacy: true, ...extra })
});

// 관리자 세션 (쿠키를 직접 들고 다님). Origin을 서버 주소로 맞춰 보냄
function client(base) {
  let cookie = '';
  const req = async (method, url, body, headers = {}) => {
    const r = await fetch(base + url, { method, redirect: 'manual',
      headers: { Origin: base, ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
    for (const c of sc) { const m = /^sid=([^;]*)/.exec(c); if (m) cookie = m[1] ? `sid=${m[1]}` : ''; }
    let json = null; const text = await r.text(); try { json = JSON.parse(text); } catch {}
    return { status: r.status, json, text, headers: r.headers };
  };
  return { req, get cookie() { return cookie; } };
}

// TOTP 6자리 (auth.js와 같은 계산)
const crypto = require('crypto');
function b32dec(s) { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = '', out = []; for (const c of s.replace(/=+$/, '').toUpperCase()) bits += A.indexOf(c).toString(2).padStart(5, '0'); for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(out); }
function totp(secret, step = Math.floor(Date.now() / 30000)) {
  const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', b32dec(secret)).update(b).digest(), o = h[h.length - 1] & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1e6)).padStart(6, '0');
}

module.exports = { DB, resetDb, conn, startServer, lead, client, totp };
