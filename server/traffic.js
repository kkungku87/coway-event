// 접속 현황 + IP 차단
// - 홈페이지가 열릴 때 방문 1건을 기록 (같은 창에서 다시 열면 '본 페이지' +1), 전화·카톡·상담 신청을 누르면 그 방문에 표시
//   이름·전화번호는 기록하지 않음. IP는 서버가 직접 기록. 6개월 지나면 자동 삭제 (개인정보처리방침과 같음)
// - IP 차단: '상담 신청만' 또는 '홈페이지 접속 전체'. 관리자·로그인 화면은 막지 않음 (대표가 스스로 잠기지 않게)

'use strict';
const express = require('express');

const KEEP_DAYS = 183;                       // 6개월
const BOT = /bot|crawl|spider|slurp|facebookexternalhit|preview|headless|curl|wget|python|monitor/i;
const ACT_RANK = { '': 0, kakao: 1, call: 2, lead: 3 };
const ipNum = ip => ip.split('.').reduce((a, x) => a * 256 + Number(x), 0);
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const cleanIp = ip => String(ip || '').replace(/^::ffff:/, '');
const str = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

module.exports = function setupTraffic(app, pool) {
  let initP = null;   // 초기화는 한 번만 (동시 요청은 같은 Promise를 기다림, 실패 시 다음에 재시도)
  const ensure = () => initP || (initP = init().catch(err => { initP = null; throw err; }));
  async function init() {
    await pool.query(`CREATE TABLE IF NOT EXISTS visits (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, vid VARCHAR(32) NOT NULL, at DATETIME NOT NULL, last_at DATETIME NOT NULL,
      ip VARCHAR(45) NOT NULL, dev VARCHAR(10) NULL, ref VARCHAR(120) NULL, kw VARCHAR(120) NULL, kw_src VARCHAR(20) NULL,
      camp VARCHAR(120) NULL, land VARCHAR(300) NULL, pages SMALLINT UNSIGNED NOT NULL DEFAULT 1, act VARCHAR(10) NOT NULL DEFAULT '',
      INDEX idx_at (at), INDEX idx_ip (ip), INDEX idx_vid (vid)) DEFAULT CHARSET=utf8mb4`);
    await pool.query(`CREATE TABLE IF NOT EXISTS ip_blocks (
      id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, cidr VARCHAR(20) NOT NULL, scope VARCHAR(10) NOT NULL, reason VARCHAR(100) NULL,
      until DATETIME NULL, by_name VARCHAR(30) NULL, created_at DATETIME NOT NULL) DEFAULT CHARSET=utf8mb4`);
  }

  // ── 차단 목록 (메모리에 들고 있다가 바뀌면 다시 읽음) ──
  let blocks = [], loadedAt = 0;
  async function loadBlocks(force) {
    if (!force && Date.now() - loadedAt < 60e3) return blocks;
    await ensure();
    const [rows] = await pool.query('SELECT * FROM ip_blocks WHERE until IS NULL OR until > ? ORDER BY id DESC', [new Date()]);
    blocks = rows; loadedAt = Date.now(); return blocks;
  }
  function match(ip, cidr) {
    ip = cleanIp(ip); if (!IPV4.test(ip)) return false;
    const [base, bits] = cidr.split('/');
    if (!bits) return base === ip;
    const b = Number(bits), mask = b === 0 ? 0 : (~0 << (32 - b)) >>> 0;
    return ((ipNum(ip) & mask) >>> 0) === ((ipNum(base) & mask) >>> 0);
  }
  const findBlock = (ip, scope) => blocks.find(b => (b.until === null || new Date(b.until) > new Date()) && (scope === 'lead' ? true : b.scope === 'all') && match(ip, b.cidr));
  async function blocked(ip, scope) { try { await loadBlocks(); } catch { return null; } return findBlock(ip, scope) || null; }

  // 홈페이지 접속 전체 차단 (관리자·로그인·상태 확인은 제외)
  const OPEN = /^\/(login|manage|api\/auth|api\/admin|api\/health)/;
  async function guard(req, res, next) {
    if (OPEN.test(req.path)) return next();
    try { await loadBlocks(); } catch { return next(); }
    if (!findBlock(req.ip, 'all')) return next();
    res.status(403).type('html').send('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>접속 제한</title><div style="font-family:sans-serif;max-width:420px;margin:80px auto;padding:0 20px;text-align:center;color:#1B2432"><h1 style="font-size:20px">접속이 제한되었습니다</h1><p style="color:#5B6472;line-height:1.6">이 네트워크에서는 홈페이지를 이용할 수 없습니다. 잘못 막혔다면 전화로 알려 주세요.</p></div>');
  }

  // ── 방문 기록 받기 (홈페이지 스크립트가 보냄) ──
  const hits = new Map();
  function tooMany(ip) {
    const now = Date.now(), list = (hits.get(ip) || []).filter(t => now - t < 10 * 60e3);
    list.push(now); hits.delete(ip); hits.set(ip, list);
    if (hits.size > 5000) for (const k of hits.keys()) { if (hits.size <= 4000) break; hits.delete(k); }   // 오래된 IP부터 정리
    return list.length > 120;
  }
  function kwSource(s) {
    const ref = s.ref, paid = !!s.camp || /cpc|paid|ad/i.test(s.medium || '');
    if (/naver\.com$/.test(ref) || /네이버 광고/.test(s.medium || '') || /^naver/.test(s.medium || '')) return s.kw ? (paid ? '네이버 광고' : '네이버 검색') : '';
    if (/google\./.test(ref) || /^google/.test(s.medium || '')) return paid ? '구글 광고' : '구글 검색';
    return s.kw ? (paid ? '광고' : '검색') : '';
  }
  app.post('/api/v', express.json({ limit: '4kb', type: () => true }), async (req, res) => {
    res.status(204).end();                    // 손님 화면은 기다리지 않음
    try {
      const ip = cleanIp(req.ip), ua = req.get('user-agent') || '', b = req.body || {};
      if (BOT.test(ua) || !ua || tooMany(ip)) return;
      const vid = str(b.vid, 32); if (!/^[a-z0-9]{8,32}$/i.test(vid)) return;
      const act = ACT_RANK[b.act] ? b.act : '';
      await ensure();
      const [[row]] = await pool.execute('SELECT id, act FROM visits WHERE vid = ? AND ip = ? AND at > ? ORDER BY id DESC LIMIT 1', [vid, ip, new Date(Date.now() - 12 * 3600e3)]);
      if (row) {
        if (act) { if (ACT_RANK[act] > ACT_RANK[row.act || '']) await pool.execute('UPDATE visits SET act = ?, last_at = ? WHERE id = ?', [act, new Date(), row.id]); }
        else await pool.execute('UPDATE visits SET pages = LEAST(pages + 1, 999), last_at = ? WHERE id = ?', [new Date(), row.id]);
        return;
      }
      const s = b.src || {};
      const src = { ref: str(s.referrer, 120) || '(직접 방문)', kw: str(s.keyword, 120), camp: str(s.campaign, 120), medium: str(s.medium, 60) };
      let kw = src.kw, ks = kwSource(src);
      if (!kw && ks === '구글 검색') kw = '(알 수 없음)';
      const now = new Date();
      await pool.execute('INSERT INTO visits (vid, at, last_at, ip, dev, ref, kw, kw_src, camp, land, act) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [vid, now, now, ip.slice(0, 45), str(s.device, 10) || null, src.ref, kw || null, ks || null, src.camp || null, str(s.landing, 300) || null, act]);
    } catch (err) { console.error('visit log', err.code || err.message); }
  });

  // 6개월 지난 방문 기록 · 끝난 차단 정리 (하루 4번)
  async function cleanup() {
    try {
      await ensure();
      await pool.execute('DELETE FROM visits WHERE at < ?', [new Date(Date.now() - KEEP_DAYS * 864e5)]);
      await pool.execute('DELETE FROM ip_blocks WHERE until IS NOT NULL AND until < ?', [new Date()]);
    } catch (err) { console.error('visit cleanup', err.code || err.message); }
  }
  setTimeout(cleanup, 60e3); setInterval(cleanup, 6 * 3600e3).unref();

  // ── 관리자 API (대표만) — auth가 준비된 뒤 server.js에서 연결 ──
  function mountAdmin({ requireAdminApi, audit }) {
    const api = express.Router();
    api.use(express.json({ limit: '5kb' }), requireAdminApi, (req, res, next) => req.admin.role === 'owner' ? next() : res.status(403).json({ ok: false, error: '접속 현황은 대표만 볼 수 있습니다.' }));
    const wrap = fn => async (req, res) => { try { await ensure(); await fn(req, res); } catch (err) { console.error('traffic api', err.code || err.message); if (!res.headersSent) res.status(500).json({ ok: false, error: '서버 오류가 생겼습니다.' }); } };
    const MAX = 30000;

    api.get('/', wrap(async (req, res) => {
      const days = [1, 7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 7;
      const kstMid = (() => { const k = new Date(Date.now() + 9 * 3600e3); return new Date(Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate()) - 9 * 3600e3); })();
      const from = new Date(kstMid.getTime() - (days - 1) * 864e5);
      const [rows] = await pool.execute(`SELECT at, ip, dev, ref, kw, kw_src, camp, land, pages, act FROM visits WHERE at >= ? ORDER BY id DESC LIMIT ${MAX}`, [from]);
      const [bl] = await pool.query('SELECT id, cidr, scope, reason, until, by_name, created_at FROM ip_blocks ORDER BY id DESC');
      const [[{ first }]] = await pool.query('SELECT MIN(at) AS first FROM visits');
      res.json({ ok: true, from, first, capped: rows.length === MAX, myIp: cleanIp(req.ip),
        visits: rows.map(r => [r.at, r.ip, r.dev || '', r.ref || '(직접 방문)', r.kw || '', r.kw_src || '', r.camp || '', r.land || '', r.pages, r.act || '']),
        blocks: bl.map(b => ({ ...b, active: b.until === null || new Date(b.until) > new Date() })) });
    }));

    api.post('/block', wrap(async (req, res) => {
      const ip = cleanIp(str(req.body.ip, 45)), range = req.body.range === '/24';
      if (!IPV4.test(ip)) return res.status(400).json({ ok: false, error: 'IP 형식이 맞지 않습니다. (예: 45.133.27.9)' });
      const cidr = range ? ip.split('.').slice(0, 3).join('.') + '.0/24' : ip;
      const scope = req.body.scope === 'all' ? 'all' : 'lead';
      const days = [7, 30, 0].includes(Number(req.body.days)) ? Number(req.body.days) : 30;
      if (match(req.ip, cidr) && scope === 'all') return res.status(400).json({ ok: false, error: '지금 대표님이 쓰는 인터넷(IP)이 포함되어 있어 홈페이지 전체 차단은 할 수 없습니다.' });
      const [[dup]] = await pool.execute('SELECT id FROM ip_blocks WHERE cidr = ? AND (until IS NULL OR until > ?)', [cidr, new Date()]);
      if (dup) return res.status(409).json({ ok: false, error: '이미 차단된 IP입니다.' });
      await pool.execute('INSERT INTO ip_blocks (cidr, scope, reason, until, by_name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [cidr, scope, str(req.body.reason, 100) || null, days ? new Date(Date.now() + days * 864e5) : null, req.admin.name, new Date()]);
      await loadBlocks(true);
      audit(req, req.admin, '접속·차단', `IP 차단: ${cidr} · ${scope === 'all' ? '홈페이지 접속 전체' : '상담 신청만'} · ${days ? days + '일' : '영구'}${req.body.reason ? ' · ' + str(req.body.reason, 60) : ''}`, 1);
      res.json({ ok: true, cidr });
    }));

    api.delete('/block/:id', wrap(async (req, res) => {
      const [[b]] = await pool.execute('SELECT cidr FROM ip_blocks WHERE id = ?', [Number(req.params.id) || 0]);
      if (!b) return res.status(404).json({ ok: false, error: '차단 항목을 찾을 수 없습니다.' });
      await pool.execute('DELETE FROM ip_blocks WHERE id = ?', [Number(req.params.id)]);
      await loadBlocks(true);
      audit(req, req.admin, '접속·차단', `IP 차단 해제: ${b.cidr}`, 1);
      res.json({ ok: true });
    }));
    // 프록시 단계 확인 (TRUST_PROXY_HOPS 값을 정할 때 대표가 한 번 열어 봄). 대표 본인의 접속 정보만 보여 줌
    api.get('/ipcheck', (req, res) => {
      const chain = String(req.get('x-forwarded-for') || '').split(',').map(s => s.trim()).filter(Boolean);
      res.json({ ok: true, ip: cleanIp(req.ip), xff: chain, xffCount: chain.length, peer: cleanIp(req.socket.remoteAddress),
        trustProxy: req.app.get('trust proxy'), hint: '내 실제 IP가 xff 목록의 끝에서 몇 번째인지(맨 끝 = 1)가 TRUST_PROXY_HOPS 값입니다.' });
    });
    app.use('/api/admin/traffic', api);
  }

  return { guard, blocked, mountAdmin };
};
