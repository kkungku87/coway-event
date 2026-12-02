// 코웨이 렌탈 이벤트 페이지 서버 (KT 하이오더 대리점 서버 구조 재사용)
// - public/ 폴더의 홈페이지를 보여 줌
// - POST /api/leads : 상담 신청을 MySQL에 저장
// - /login, /api/auth/* : 관리자 로그인 (이메일·비밀번호 + 인증 앱) → auth.js
// - GET  /manage    : 관리자 화면 views/manage.html (로그인 + 2단계 인증 필요)
// - /api/admin/leads : 상담 관리 API → leads.js · /manage/notify : 메일 알림 설정 → notify.js
//
// 환경변수
//   DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD : 카페24가 자동으로 넣어 줌
//   ADMIN_PASSWORD : 첫 대표 계정을 만들 때 쓰는 설정 키 (카페24 웹콘솔에서 대표님이 직접 설정, 12자 이상)
//   PORT           : 서버 포트 (없으면 3000)
//   상담 알림 메일 설정은 환경변수가 아니라 관리자 화면 /manage/notify 에서 대표가 직접 입력 (notify.js)

'use strict';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const mysql = require('mysql2/promise');

const app = express();
// 카페24 프록시 뒤에서 실제 접속 IP 사용.
// TRUST_PROXY_HOPS(앞단 프록시 개수)를 넣으면 X-Forwarded-For의 마지막 N개만 믿음 → 손님이 앞부분을 꾸며도 IP가 바뀌지 않음.
// 넣지 않으면 예전과 같이 모두 믿음(true): 이 경우 X-Forwarded-For 위조로 IP 제한을 피할 수 있으므로 값 확인 후 설정 권장
//   (대표 로그인 후 /api/admin/traffic/ipcheck 에서 프록시 단계 확인)
const HOPS = /^\d{1,2}$/.test(process.env.TRUST_PROXY_HOPS || '') ? Number(process.env.TRUST_PROXY_HOPS) : null;
app.set('trust proxy', HOPS === null ? true : HOPS);
if (HOPS === null) console.warn('TRUST_PROXY_HOPS 미설정: X-Forwarded-For를 모두 믿음 (IP 위조 가능)');
app.disable('x-powered-by');

// ── 보안 헤더 ──
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
  });
  next();
});

// ── DB ──
const pool = mysql.createPool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 3306),
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  charset: 'utf8mb4',
  waitForConnections: true,
  connectionLimit: 5,                    // 무료 공간 동시 연결 25개 이내
  timezone: '+09:00'
});

// ── 접속 현황 · IP 차단 (방문 기록 /api/v, 차단된 IP는 여기서 바로 막음) ──
const traffic = require('./traffic')(app, pool);
app.use(traffic.guard);

// 초기화는 한 번만: 동시에 여러 요청이 와도 같은 Promise를 기다림 (실패하면 다음 요청 때 다시 시도)
let dbInitP = null;
const ensureDb = () => dbInitP || (dbInitP = initDb().catch(err => { dbInitP = null; throw err; }));
async function initDb() {
  await pool.query(`CREATE TABLE IF NOT EXISTS leads (
    id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    store         VARCHAR(60)  NOT NULL,
    phone         VARCHAR(20)  NOT NULL,
    region        VARCHAR(20)  NOT NULL,
    biz_type      VARCHAR(30)  NOT NULL,
    tables_cnt    SMALLINT UNSIGNED NULL,
    install_when  VARCHAR(30)  NULL,
    products      VARCHAR(200) NULL,
    agree_privacy TINYINT(1)   NOT NULL,
    agree_mkt     TINYINT(1)   NOT NULL DEFAULT 0,
    landing       VARCHAR(500) NULL,
    referrer      VARCHAR(120) NULL,
    keyword       VARCHAR(120) NULL,
    campaign      VARCHAR(120) NULL,
    medium        VARCHAR(60)  NULL,
    device        VARCHAR(10)  NULL,
    ip            VARCHAR(45)  NULL,
    user_agent    VARCHAR(300) NULL,
    status        VARCHAR(20)  NOT NULL DEFAULT 'new',
    owner         VARCHAR(30)  NULL,
    memo          TEXT NULL,
    INDEX idx_created (created_at),
    INDEX idx_status (status)
  ) DEFAULT CHARSET=utf8mb4`);
}

// ── 상담 신청 접수 ──
const hits = new Map();                  // IP별 신청 횟수 (10분에 5건까지)
let allHits = [];                        // 전체 신청 횟수 (10분에 100건까지: IP를 바꿔 가며 몰아 넣는 것 방지)
const WIN = 10 * 60e3, PER_IP = 5, ALL = 100;
function tooMany(ip) {
  const now = Date.now(), list = (hits.get(ip) || []).filter(t => now - t < WIN);
  list.push(now); hits.delete(ip); hits.set(ip, list);
  // 기록이 너무 많으면 오래된 IP부터 지움 (예전에는 전부 지워서, IP를 많이 바꿔 보내면 제한이 풀렸음)
  if (hits.size > 5000) for (const k of hits.keys()) { if (hits.size <= 4000) break; hits.delete(k); }
  allHits = allHits.filter(t => now - t < WIN); allHits.push(now);
  return list.length > PER_IP || allHits.length > ALL;
}
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
// 홈페이지와 같은 요금 파일. 고객이 고른 제품·약정·관리로 서버가 금액을 다시 계산해 저장 (화면에서 보낸 금액은 믿지 않음)
const PD = require('./public/data/products.js');
const CAT_NAME = Object.fromEntries(PD.cats.map(c => [c.id, c.name]));
const FROM = ['빠른 신청서', '신청 창'];

// 상담 표의 칸 쓰임 (하이오더용 표를 렌탈에 맞춰 씀)
//   store=고객 이름 · region=카테고리 · biz_type=제품명 · tables_cnt=약정(년) · install_when=관리 방식
//   products=모델코드·색상·할인 조건 · est=할인 후(이후) 월요금 · src_from=신청 위치·요금표 기준
app.post('/api/leads', express.json({ limit: '10kb' }), async (req, res) => {
  const b = req.body || {}, ip = req.ip || '';
  if (str(b.website, 100)) return res.json({ ok: true });          // 스팸 봇 함정 칸: 조용히 무시
  if (tooMany(ip)) return res.status(429).json({ ok: false, error: '잠시 후 다시 시도해 주세요.' });
  if (await traffic.blocked(ip, 'lead')) return res.status(403).json({ ok: false, error: '이 네트워크에서는 온라인 신청이 제한되어 있습니다. 전화로 상담해 주세요.' });

  const name = str(b.name, 60), phone = str(b.phone, 20).replace(/[^\d-]/g, '');
  const errors = [];
  if (!name) errors.push('이름');
  if (!/^01[016789]-?\d{3,4}-?\d{4}$/.test(phone)) errors.push('휴대폰 번호');
  if (b.agreePrivacy !== true) errors.push('개인정보 수집·이용 동의');
  if (errors.length) return res.status(400).json({ ok: false, error: `${errors.join(', ')}을(를) 확인해 주세요.` });

  let m = null, q = null;
  const pk = b.pick && typeof b.pick === 'object' ? b.pick : null;
  if (pk) {
    m = PD.models.find(x => x.id === str(pk.id, 30)) || null;
    if (m) q = PD.quote(m, { type: Number.parseInt(pk.type, 10) || 0, years: Number.parseInt(pk.years, 10), care: str(pk.care, 20), color: Number.parseInt(pk.color, 10) || 0 });
    if (!q) m = null;                                               // 없는 조합이면 '추천 요청'으로 받음
  }
  const category = m ? CAT_NAME[m.cat] || '기타' : '추천 요청';
  const model = m ? m.name.slice(0, 30) : '상담사 추천';
  const cond = q ? `${q.code}${q.color ? ` · ${q.color}` : ''} · ${q.months ? `${q.promoName} 월 ${q.promo.toLocaleString('ko-KR')}원` : '약정할인가'}`.slice(0, 200) : null;   // 모델코드 · 색상 · 할인 조건
  const srcFrom = `${FROM.includes(b.from) ? b.from : '신청서'} · ${PD.version} 요금표`;
  const s = b.source || {};
  try {
    await ensureDb(); await leadsAdmin.ensure();
    const [ins] = await pool.execute(
      `INSERT INTO leads (created_at, store, phone, region, biz_type, tables_cnt, install_when, products, agree_privacy, agree_mkt,
        landing, referrer, keyword, campaign, medium, device, ip, user_agent, src_from, est)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [new Date(), name, phone, category, model, q ? q.years : null, q ? q.care : null, cond,
       str(s.landing, 500) || null, str(s.referrer, 120) || null, str(s.keyword, 120) || null,
       str(s.campaign, 120) || null, str(s.medium, 60) || null, str(s.device, 10) || null,
       ip.slice(0, 45), str(req.get('user-agent'), 300) || null, srcFrom, q ? q.after : null]
    );
    res.json({ ok: true });
    leadsAdmin.onCreated(ins.insertId, srcFrom);
    notifyLead({ at: new Date(), region: category, bizType: model, tables: q ? q.years : null, when: q ? q.care : '',
      products: cond || '', referrer: str(s.referrer, 120), keyword: str(s.keyword, 120), campaign: str(s.campaign, 120), device: str(s.device, 10) });
    try { alimtalk.onLead({ id: ins.insertId, at: new Date(), store: name, phone, region: category, bizType: model, products: cond || '' }); } catch (err) { console.error('alimtalk', err.message); }
  } catch (err) {
    console.error('lead insert failed', err.code || err.message);
    if (!res.headersSent) res.status(500).json({ ok: false, error: '저장 중 문제가 생겼습니다. 전화로 상담해 주세요.' });
  }
});

app.get('/api/health', async (req, res) => {
  try { await pool.query('SELECT 1'); res.json({ ok: true, db: true }); }
  catch { res.status(503).json({ ok: false, db: false }); }
});

// ── 관리자 로그인 ──
const auth = require('./auth')(app, pool);
const { requireAdmin, audit } = auth;
traffic.mountAdmin(auth);                                     // 접속 현황 API (/api/admin/traffic)
const notify = require('./notify')(app, pool, auth);         // 상담 접수 메일 알림 (/manage/notify)
const { onLead } = notify;
function notifyLead(lead) { try { onLead(lead); } catch (err) { console.error('notify', err.message); } }
const leadsAdmin = require('./leads')(app, pool, { ...auth, ensureLeadsTable: ensureDb });   // 상담 관리 API
require('./staff')(app, pool, { ...auth, ensureLeads: leadsAdmin.ensure });                  // 직원 계정 API
require('./logs')(app, pool, auth);                                                           // 기록 API
const site = require('./site')(app, pool, auth);                                              // 사이트 설정 + 홈페이지에 값 넣기 (/, /privacy, /terms)
notify.useBrand(site.brand);                                                                  // 알림 메일 보내는 사람 이름
const alimtalk = require('./alimtalk')(app, pool, { ...auth, siteCfg: site.cfg, leadNote: leadsAdmin.note });   // 고객 접수 확인 알림톡 (/manage/alimtalk)
require('./content')(app, pool, { ...auth, getPrice: site.getPrice, addRender: site.addRender, invalidate: site.invalidate });   // 콘텐츠 (영상·사례·FAQ·사진·배너)
const noStore = (req, res, next) => { res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' }); next(); };
// async 처리 함수의 오류를 아래 공통 오류 처리로 넘김 (Express 4는 async 오류를 스스로 잡지 못함)
const ah = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
app.get(['/login', '/login.html'], noStore, ah(async (req, res) => res.type('html').send(await site.adminPage('login'))));

// ── 관리자 화면 (/manage) ──
// 시안(admin.html) 중 실제 데이터에 연결된 화면만 담은 페이지. 로그인 + 2단계 인증을 마친 사람에게만 보냄
app.get('/manage', noStore, requireAdmin, ah(async (req, res) => {
  audit(req, req.admin, '로그인', '관리자 화면 열람');
  res.type('html').send(await site.adminPage('manage'));
}));

// ── 홈페이지 (정적 파일) ──
// 사진(img/)은 7일 동안 브라우저에 저장해 재방문 시 다시 받지 않음. 요금 파일(data/) 등 나머지는 10분 (요금 변경이 빨리 반영되게)
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'], index: 'index.html', maxAge: '10m',
  setHeaders: (res, p) => { if (/[\\/]img[\\/]/.test(p)) res.set('Cache-Control', 'public, max-age=604800'); } }));
app.use(async (req, res) => {
  try { res.status(404).type('html').send(await site.page('index')); }
  catch { if (!res.headersSent) res.status(404).sendFile(path.join(__dirname, 'public', 'index.html')); }
});

// ── 공통 오류 처리 (마지막에 둠) ──
// 잘못된 JSON(400)·너무 큰 요청(413) 같은 요청 오류와 놓친 서버 오류를 받아, 내부 정보(파일 경로·코드 위치) 없이 응답
app.use((err, req, res, next) => {
  const status = Number.isInteger(err.status || err.statusCode) && (err.status || err.statusCode) >= 400 && (err.status || err.statusCode) < 600 ? (err.status || err.statusCode) : 500;
  if (status >= 500) console.error('server error', req.method, req.path, err.code || err.message);
  if (res.headersSent) { req.socket?.destroy(); return; }       // 이미 응답을 보내는 중이면 두 번 보내지 않고 연결만 정리
  const msg = status === 413 ? '보낸 내용이 너무 큽니다.' : status < 500 ? '요청 형식이 올바르지 않습니다.' : '서버 오류가 생겼습니다. 잠시 후 다시 시도해 주세요.';
  if (req.path.startsWith('/api/')) return res.status(status).json({ ok: false, error: msg });
  res.status(status).type('text').send(msg);
});

// 처리하지 못한 비동기 오류가 생겨도 서버가 꺼지지 않게 기록만 남김 (요청 처리 중 오류는 위 공통 처리로 감)
process.on('unhandledRejection', err => console.error('unhandledRejection', err?.code || err?.message || err));
process.on('uncaughtException', err => console.error('uncaughtException', err?.code || err?.message || err, err?.stack?.split('\n')[1]?.trim() || ''));

const PORT = Number(process.env.PORT || 3000);
// 서버를 열기 전에 표 만들기·컬럼 추가를 끝냄 (상담·관리자 표). 실패해도 서버는 열고, 첫 요청 때 다시 시도
(async () => {
  try { await ensureDb(); await auth.ensure(); await leadsAdmin.ensure(); }
  catch (err) { console.error('DB 초기화 실패 (첫 요청 때 다시 시도):', err.code || err.message); }
  app.listen(PORT, () => console.log(`server on :${PORT}`));
})();
