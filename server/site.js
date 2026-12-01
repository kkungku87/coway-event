// 사이트 설정 (/api/admin/site) — 대표만
// - 브랜드명·대표번호·사업자 정보 등을 DB(settings 'site')에 저장
// - 홈페이지(index·privacy·terms)를 보낼 때 [브랜드명] 같은 자리 표시를 서버에서 실제 값으로 바꿔서 보냄
//   (검색 로봇도 실제 값을 읽음. 값이 비어 있으면 자리 표시가 그대로 남음)

'use strict';
const fs = require('fs');
const path = require('path');
const express = require('express');

const DEF = {
  brand: '', domain: '', desc: '', tel: '', open: '09:00', close: '18:00', sat: '안 함', kakao: '',
  corp: '', ceo: '', bizno: '', mailorder: '', addr: '', privName: '', privTitle: '대표', privMail: '',
  chTalk: '', chHide: true, naverTalk: '', chatCode: '', ktGuide: false, photoOk: false
};
const LABEL = { brand: '브랜드명', domain: '도메인', desc: '검색 결과 설명문', tel: '대표번호', open: '상담 시작', close: '상담 종료', sat: '토요일 상담', kakao: '카카오톡 채널',
  corp: '상호', ceo: '대표자명', bizno: '사업자등록번호', mailorder: '통신판매업 신고번호', addr: '사업장 주소', privName: '개인정보 보호책임자', privTitle: '책임자 직책', privMail: '연락 이메일',
  chTalk: '채널톡 플러그인 키', chHide: '채널톡 사용 시 PC 카톡 버튼 숨김', naverTalk: '네이버 톡톡', chatCode: '기타 채팅 코드', ktGuide: 'KT 표기 가이드 확인', photoOk: '제품 사진 사용 허가' };
const MAX = { desc: 160, chatCode: 5000, addr: 120 };

function bizOk(v) {
  const d = v.replace(/\D/g, ''); if (d.length !== 10) return false;
  const w = [1, 3, 7, 1, 3, 7, 1, 3, 5];
  const s = w.reduce((a, x, i) => a + x * +d[i], 0) + Math.floor(+d[8] * 5 / 10);
  return (10 - s % 10) % 10 === +d[9];
}
const CHECK = {
  domain: v => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(v) || 'https:// 없이 example.co.kr 형식으로 적어 주세요',
  tel: v => { const d = v.replace(/\D/g, ''); return (/^1[5-8]\d{6}$/.test(d) || /^0\d{8,10}$/.test(d)) && /^[\d-]+$/.test(v) || '전화번호 형식이 아닙니다 (숫자와 - 만)'; },
  open: v => /^\d{2}:\d{2}$/.test(v) || '시간 형식이 아닙니다', close: v => /^\d{2}:\d{2}$/.test(v) || '시간 형식이 아닙니다',
  sat: v => ['안 함', '오전만', '종일'].includes(v) || '토요일 상담 값이 올바르지 않습니다',
  kakao: v => /^https:\/\/pf\.kakao\.com\/_[\w]+\/?(chat)?$/.test(v) || 'https://pf.kakao.com/_ 로 시작하는 채널 주소를 넣어 주세요',
  privMail: v => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) || '이메일 형식이 아닙니다',
  bizno: v => bizOk(v) || '사업자등록번호가 맞지 않습니다. 번호를 다시 확인하세요',
  chTalk: v => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v) || '8-4-4-4-12자리 형식의 플러그인 키입니다',
  naverTalk: v => /^https:\/\/talk\.naver\.com\/[\w/.-]+$/.test(v) || 'https://talk.naver.com/ 으로 시작하는 주소입니다',
  chatCode: v => /<script|<iframe/i.test(v) || '받은 설치 코드 전체(<script>…)를 붙여넣어 주세요'
};

// ── 요금 (원, 월) ── 저장값 = 홈페이지에 보이는 금액 그대로 (부가세 포함)
//   예전에는 부가세 별도로 저장했음 → 'vat' 표시가 없는 예전 저장값은 읽을 때 × 1.1 로 바꿔 씀 (정수기는 원래 포함가라 그대로)
const PRICE_DEF = {
  date: '2026-11-01',
  ho_post: 22000, ho_pre: 24200, board10: 22000, board15: 24200, ho_re: 16500,
  net100: 22000, net100f: 16500, net500: 33000, net500f: 22000, net1000: 38500, net1000f: 27500,
  cctv1: 13200, cctv2: 24200, cctv3: 35200, cctv4: 46200, aicall: 9900,
  pos: 38500, kiosk: 28600, water: 14900,
  d_cctv: 5500, d_ho: 11000, d_pos: 14300
};
const PRICE_LABEL = { date: '요금 기준일', ho_post: '하이오더 후불형', ho_pre: '하이오더 선불형', board10: '주방 알림판 10인치', board15: '주방 알림판 15인치', ho_re: '하이오더 재약정',
  net100: '인터넷 100M', net100f: '인터넷 100M 가족 결합', net500: '인터넷 500M', net500f: '인터넷 500M 가족 결합', net1000: '인터넷 1G', net1000f: '인터넷 1G 가족 결합',
  cctv1: 'CCTV 1대', cctv2: 'CCTV 2대', cctv3: 'CCTV 3대', cctv4: 'CCTV 4대', aicall: 'AI 전화', pos: '포스 세트', kiosk: '키오스크', water: '정수기 스탠드형',
  d_cctv: '결합 할인 인터넷+CCTV', d_ho: '결합 할인 인터넷+하이오더', d_pos: '결합 할인 하이오더+포스' };
const won = n => Number(n).toLocaleString('ko-KR');

// ── 광고·추적 ──
const EVENTS = ['call', 'kakao', 'lead', 'quote', 'chat'];
const EV_NAME = { call: '전화 클릭', kakao: '카톡 클릭', lead: '상담 신청 완료', quote: '견적 버튼 클릭', chat: '채팅 상담 열기' };
const ADS_DEF = {
  ga4: '', googleAds: '', meta: '', naver: '', karrot: '', kakao: '', etc: '', privacy: false,
  ev: {
    call: { gl: '', meta: 'Contact', naver: 'custom001', code: '' },
    kakao: { gl: '', meta: 'Contact', naver: 'custom002', code: '' },
    lead: { gl: '', meta: 'Lead', naver: 'lead', code: '' },
    quote: { gl: '', meta: '', naver: '', code: '' },
    chat: { gl: '', meta: 'Contact', naver: 'custom003', code: '' }
  }
};
const ADS_LABEL = { ga4: '구글 애널리틱스 4', googleAds: '구글 광고', meta: '메타 픽셀', naver: '네이버', karrot: '당근 픽셀 코드', kakao: '카카오 픽셀 코드', etc: '기타 head 코드', privacy: '방침 행태정보 항목 확인' };
const ADS_ID = {
  ga4: v => /^G-[A-Z0-9]{6,12}$/.test(v) || 'G- 로 시작하는 측정 ID입니다',
  googleAds: v => /^AW-\d{8,11}$/.test(v) || 'AW- 다음에 숫자가 오는 형식입니다',
  meta: v => /^\d{15,16}$/.test(v) || '숫자 15~16자리입니다',
  naver: v => /^s_[a-z0-9]{6,}$/i.test(v) || 's_ 로 시작하는 ID입니다'
};
const META_EV = ['', 'Contact', 'Lead', 'SubmitApplication', 'Schedule'];
const NAVER_EV = ['', 'lead', 'custom001', 'custom002', 'custom003'];
// 전환 이벤트용 코드: <script> 껍데기를 벗기고 자바스크립트만 남김
const jsOnly = s => String(s || '').replace(/<\/?script[^>]*>/gi, '').trim();
function priceView(p) {                         // 홈페이지에 넣을 값 (저장값 그대로 = 부가세 포함 · 계산된 값 포함)
  const [y, m] = p.date.split('-');
  return { ...p, pos_ho: p.pos - p.d_pos, d_ho_half: Math.round(p.d_ho / 2), dateLabel: `${y}년 ${Number(m)}월` };
}

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PAGES = { index: 'index.html', privacy: 'privacy.html', terms: 'terms.html', thanks: 'thanks.html' };

module.exports = function setupSite(app, pool, { requireAdminApi, audit }) {
  const dir = path.join(__dirname, 'public');
  const raw = {}; for (const [k, f] of Object.entries(PAGES)) raw[k] = fs.readFileSync(path.join(dir, f), 'utf8');

  let initP = null, cfg = null, cache = {};   // 초기화는 한 번만 (동시 요청은 같은 Promise를 기다림, 실패 시 다음에 재시도)
  const ensure = () => initP || (initP = pool.query(`CREATE TABLE IF NOT EXISTS settings (k VARCHAR(40) PRIMARY KEY, v TEXT NOT NULL, updated_at DATETIME NOT NULL) DEFAULT CHARSET=utf8mb4`)
    .catch(err => { initP = null; throw err; }));
  async function getCfg() {
    if (cfg) return cfg;
    await ensure();
    const [r] = await pool.execute('SELECT v FROM settings WHERE k = ?', ['site']);
    let v = {}; try { v = r[0] ? JSON.parse(r[0].v) : {}; } catch {}
    cfg = { ...DEF, ...v }; return cfg;
  }
  let ads = null;
  async function getAds() {
    if (ads) return ads;
    await ensure();
    const [r] = await pool.execute('SELECT v FROM settings WHERE k = ?', ['ads']);
    let v = {}; try { v = r[0] ? JSON.parse(r[0].v) : {}; } catch {}
    const ev = {}; for (const e of EVENTS) ev[e] = { ...ADS_DEF.ev[e], ...(v.ev?.[e] || {}) };
    ads = { ...ADS_DEF, ...v, ev }; return ads;
  }
  let price = null;
  async function getPrice() {
    if (price) return price;
    await ensure();
    const [r] = await pool.execute('SELECT v, updated_at FROM settings WHERE k = ?', ['price']);
    let v = {}; try { v = r[0] ? JSON.parse(r[0].v) : {}; } catch {}
    if (v.vat !== 'incl') for (const k of Object.keys(PRICE_DEF)) if (k !== 'date' && k !== 'water' && typeof v[k] === 'number') v[k] = Math.round(v[k] * 1.1);   // 예전(부가세 별도) 저장값
    delete v.vat;
    price = { ...PRICE_DEF, ...v }; return price;
  }

  // 자리 표시 → 실제 값
  function render(name, c, pr, ad) {
    let h = raw[name];
    const rep = (a, b) => { h = h.split(a).join(b); };
    // 광고·추적: 매체 ID·전환 설정, 직접 붙여넣는 코드
    if (name === 'index' || name === 'thanks') {
      const tc ={ ga4: ad.ga4, googleAds: ad.googleAds, meta: ad.meta, naver: ad.naver, events: {} };
      for (const e of EVENTS) tc.events[e] = { googleAdsLabel: ad.ev[e].gl, meta: ad.ev[e].meta, naver: ad.ev[e].naver };
      h = h.replace(/window\.TRACK_CONFIG = \{[\s\S]*?\n  \};/, () => 'window.TRACK_CONFIG = ' + JSON.stringify(tc).replace(/</g, '\\u003c') + ';');
      const head = [ad.karrot, ad.kakao, ad.etc].filter(Boolean).join('\n');
      if (head) { const at = '<!-- [직접 붙여넣기 · 공통 코드 (head)] 당근 비즈니스 픽셀, 카카오 모먼트 픽셀 등 -->'; const i = h.indexOf(at); if (i >= 0) h = h.slice(0, i + at.length) + '\n' + head + h.slice(i + at.length); }
      const SLOT = { call: '전화 클릭', kakao: '카톡 클릭', lead: '상담 신청 완료', quote: '견적 버튼 클릭', chat: '채팅 열기' };
      for (const e of EVENTS) {
        const code = jsOnly(ad.ev[e].code); if (!code) continue;
        const re = new RegExp(`/\\* \\[직접 붙여넣기 · ${SLOT[e]} 전환 코드\\][^*]*\\*/`);
        // 문자열로 넣고 new Function으로 실행 → 코드에 오타가 있어도 홈페이지 나머지 기능은 멀쩡함
        const js = JSON.stringify(code).replace(/</g, '\\u003c');
        h = h.replace(re, m => `${m} try { new Function(${js})(); } catch (err) { console.warn('전환 코드 오류 (${e})', err); } `);
      }
    }
    // 요금: <span data-pr="키">…</span> 안의 숫자와 window.PRICE_CONFIG
    const pv = priceView(pr);
    h = h.replace(/<span data-pr="(\w+)">[^<]*<\/span>/g, (m, k) => pv[k] === undefined ? m : `<span data-pr="${k}">${k === 'date' ? esc(pv.dateLabel) : won(pv[k])}</span>`);
    rep('window.PRICE_CONFIG = null;', 'window.PRICE_CONFIG = ' + JSON.stringify(pv).replace(/</g, '\\u003c') + ';');
    const put = (ph, val) => { if (!val) return; rep(`<mark>${ph}</mark>`, esc(val)); rep(ph, esc(val)); };
    if (c.privName) rep('개인정보 보호책임자 [대표자명]', '개인정보 보호책임자 ' + esc(c.privName));
    if (c.corp && c.corp !== c.brand) { rep('<b>[브랜드명]</b> · 대표', `<b>[브랜드명]</b> · 상호 ${esc(c.corp)} · 대표`); rep('<mark>[브랜드명]</mark> · 대표', `<mark>[브랜드명]</mark> · 상호 ${esc(c.corp)} · 대표`); }
    if (c.mailorder) { rep('사업자등록번호 [000-00-00000]', `사업자등록번호 [000-00-00000] · 통신판매업 ${esc(c.mailorder)}`); rep('사업자등록번호 <mark>[000-00-00000]</mark>', `사업자등록번호 <mark>[000-00-00000]</mark> · 통신판매업 ${esc(c.mailorder)}`); }
    if (c.tel) { rep('tel:000-0000-0000', 'tel:' + c.tel.replace(/\D/g, '')); rep('000-0000-0000', esc(c.tel)); }
    const sat = c.sat === '안 함' ? '' : ` · 토요일 ${c.sat === '오전만' ? '오전' : c.open + '–' + c.close}`;
    rep('평일 09:00–18:00', `평일 ${esc(c.open)}–${esc(c.close)}${sat}`);
    rep('data-open="09:00" data-close="18:00" data-sat="안 함"', `data-open="${esc(c.open)}" data-close="${esc(c.close)}" data-sat="${esc(c.sat)}"`);   // 완료 페이지의 '지금 상담 시간인지'
    if (c.desc) h = h.replace(/(<meta name="description" content=")[^"]*(")/, (m, a, b) => a + esc(c.desc) + b);
    if (c.kakao) rep('href="#" data-track="kakao"', `href="${esc(c.kakao)}" target="_blank" rel="noopener" data-track="kakao"`);
    if (c.chTalk) rep("channelTalk: '',", `channelTalk: '${c.chTalk}',`);
    if (c.naverTalk) rep("naverTalk: '',", `naverTalk: '${c.naverTalk}',`);
    if (!c.chHide) rep('hideKakaoWhenChat: true', 'hideKakaoWhenChat: false');
    if (c.chatCode) { const at = '<!-- [직접 붙여넣기 · 채팅 위젯 코드] 해피톡, 기타 채팅 서비스 설치 코드 -->'; const i = h.indexOf(at); if (i >= 0) h = h.slice(0, i + at.length) + '\n' + c.chatCode + h.slice(i + at.length); }
    put('[브랜드명]', c.brand); put('[대표번호]', c.tel); put('[도메인]', c.domain); put('[대표자명]', c.ceo);
    put('[000-00-00000]', c.bizno); put('[사업장 주소]', c.addr); put('[이메일]', c.privMail); put('[성명]', c.privName); put('[직책]', c.privTitle);
    return h;
  }
  // 다른 모듈(콘텐츠 등)이 홈페이지에 값을 더 넣을 수 있게 하는 훅. 날짜가 바뀌면 다시 만듦 (혜택 종료일 등)
  const hooks = []; let cacheDay = '';
  const addRender = fn => { hooks.push(fn); cache = {}; };
  const invalidate = () => { cache = {}; };
  async function page(name) {
    const d = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
    if (d !== cacheDay) { cache = {}; cacheDay = d; }
    if (!cache[name]) { let h = render(name, await getCfg(), await getPrice(), await getAds()); for (const f of hooks) h = await f(name, h); cache[name] = h; }
    return cache[name];
  }
  const send = name => async (req, res, next) => {
    try { res.set('Cache-Control', 'public, max-age=60').type('html').send(await page(name)); }
    catch (err) { console.error('site render', err.code || err.message); next(); }   // DB 문제면 원본 파일로
  };
  app.get(['/', '/index.html'], send('index'));
  app.get(['/privacy', '/privacy.html'], send('privacy'));
  app.get(['/terms', '/terms.html'], send('terms'));
  app.get(['/thanks', '/thanks.html'], (req, res, next) => { res.set('X-Robots-Tag', 'noindex, nofollow'); next(); }, async (req, res, next) => {
    try { res.set('Cache-Control', 'no-store').type('html').send(await page('thanks')); } catch (err) { console.error('site render', err.code || err.message); next(); }
  });

  // ── 설정 API (대표만) ──
  const api = express.Router();
  api.use(express.json({ limit: '20kb' }), requireAdminApi, (req, res, next) => req.admin.role === 'owner' ? next() : res.status(403).json({ ok: false, error: '사이트 설정은 대표만 바꿀 수 있습니다.' }));
  const wrap = fn => async (req, res) => { try { await fn(req, res); } catch (err) { console.error('site api', err.code || err.message); if (!res.headersSent) res.status(500).json({ ok: false, error: '서버 오류가 생겼습니다.' }); } };

  api.get('/', wrap(async (req, res) => res.json({ ok: true, cfg: await getCfg(), labels: LABEL })));
  api.post('/', wrap(async (req, res) => {
    const old = await getCfg(), b = req.body || {}, next = { ...old }, errors = [];
    for (const k of Object.keys(DEF)) {
      if (b[k] === undefined) continue;
      if (typeof DEF[k] === 'boolean') { next[k] = !!b[k]; continue; }
      const v = String(b[k]).trim().slice(0, MAX[k] || 80);
      if (k !== 'chatCode' && /[<>"\\`]/.test(v)) { errors.push(`${LABEL[k]}: < > " \\ \` 문자는 쓸 수 없습니다`); continue; }
      if (v && CHECK[k]) { const r = CHECK[k](v); if (r !== true) { errors.push(`${LABEL[k]}: ${r}`); continue; } }
      next[k] = k === 'domain' ? v.toLowerCase() : v;
    }
    if (errors.length) return res.status(400).json({ ok: false, error: errors.join('\n') });
    const changed = Object.keys(DEF).filter(k => next[k] !== old[k]);
    if (!changed.length) return res.json({ ok: true, changed: 0, cfg: old });
    await ensure();
    await pool.execute('REPLACE INTO settings (k, v, updated_at) VALUES (?, ?, ?)', ['site', JSON.stringify(next), new Date()]);
    cfg = next; cache = {};
    audit(req, req.admin, '사이트', `사이트 설정 변경: ${changed.map(k => LABEL[k]).join(', ')}`.slice(0, 300), changed.includes('chatCode') ? 1 : 0);
    res.json({ ok: true, changed: changed.length, cfg: next });
  }));
  app.use('/api/admin/site', api);

  // ── 요금 API (대표만) ──
  const papi = express.Router();
  papi.use(express.json({ limit: '10kb' }), requireAdminApi, (req, res, next) => req.admin.role === 'owner' ? next() : res.status(403).json({ ok: false, error: '요금은 대표만 바꿀 수 있습니다.' }));
  papi.get('/', wrap(async (req, res) => {
    const [r] = await pool.execute(`SELECT updated_at FROM settings WHERE k = 'price'`);
    res.json({ ok: true, price: await getPrice(), labels: PRICE_LABEL, updated: r[0]?.updated_at || null });
  }));
  papi.post('/', wrap(async (req, res) => {
    const old = await getPrice(), b = req.body || {}, next = { ...old }, errors = [];
    if (b.date !== undefined) { if (/^\d{4}-\d{2}-\d{2}$/.test(String(b.date))) next.date = String(b.date); else errors.push('요금 기준일 형식이 올바르지 않습니다'); }
    for (const k of Object.keys(PRICE_DEF)) {
      if (k === 'date' || b[k] === undefined) continue;
      const n = Number(b[k]);
      if (!Number.isInteger(n) || n < 0 || n > 10000000) { errors.push(`${PRICE_LABEL[k]}: 0원~1천만 원 사이 숫자로 입력해 주세요`); continue; }
      next[k] = n;
    }
    if (next.d_pos > next.pos) errors.push('하이오더+포스 결합 할인이 포스 세트 요금보다 클 수 없습니다');
    if (errors.length) return res.status(400).json({ ok: false, error: errors.join('\n') });
    const changed = Object.keys(PRICE_DEF).filter(k => next[k] !== old[k]);
    if (!changed.length) return res.json({ ok: true, changed: 0, price: old });
    await ensure();
    await pool.execute('REPLACE INTO settings (k, v, updated_at) VALUES (?, ?, ?)', ['price', JSON.stringify({ ...next, vat: 'incl' }), new Date()]);
    price = next; cache = {};
    const detail = changed.map(k => k === 'date' ? `기준일 ${old.date}→${next.date}` : `${PRICE_LABEL[k]} ${won(old[k])}→${won(next[k])}`).join(', ');
    audit(req, req.admin, '요금', `요금 변경 ${changed.length}건: ${detail}`.slice(0, 300), 1);
    res.json({ ok: true, changed: changed.length, price: next });
  }));
  app.use('/api/admin/price', papi);

  // ── 광고·추적 API (대표만) ──
  const aapi = express.Router();
  aapi.use(express.json({ limit: '40kb' }), requireAdminApi, (req, res, next) => req.admin.role === 'owner' ? next() : res.status(403).json({ ok: false, error: '광고 설정은 대표만 바꿀 수 있습니다.' }));
  aapi.get('/', wrap(async (req, res) => res.json({ ok: true, ads: await getAds() })));
  aapi.post('/', wrap(async (req, res) => {
    const old = await getAds(), b = req.body || {}, errors = [];
    const next = { ...old, ev: JSON.parse(JSON.stringify(old.ev)) };
    for (const k of ['ga4', 'googleAds', 'meta', 'naver']) {
      if (b[k] === undefined) continue;
      const v = String(b[k]).trim();
      if (v && ADS_ID[k](v) !== true) { errors.push(`${ADS_LABEL[k]}: ${ADS_ID[k](v)}`); continue; }
      next[k] = v;
    }
    for (const k of ['karrot', 'kakao', 'etc']) {
      if (b[k] === undefined) continue;
      const v = String(b[k]).trim();
      if (v.length > 10000) { errors.push(`${ADS_LABEL[k]}: 코드가 너무 깁니다`); continue; }
      if (v && !/<script|<img|<noscript/i.test(v)) { errors.push(`${ADS_LABEL[k]}: 광고센터에서 받은 코드 전체(<script>…)를 붙여넣어 주세요`); continue; }
      next[k] = v;
    }
    if (b.privacy !== undefined) next.privacy = !!b.privacy;
    for (const e of EVENTS) {
      const x = b.ev?.[e]; if (!x) continue;
      if (x.gl !== undefined) { const v = String(x.gl).trim(); if (v && !/^[\w-]{4,40}$/.test(v)) errors.push(`${EV_NAME[e]}: 구글 광고 전환 라벨 형식이 아닙니다`); else next.ev[e].gl = v; }
      if (x.meta !== undefined) { if (META_EV.includes(x.meta)) next.ev[e].meta = x.meta; else errors.push(`${EV_NAME[e]}: 메타 이벤트 값이 올바르지 않습니다`); }
      if (x.naver !== undefined) { if (NAVER_EV.includes(x.naver)) next.ev[e].naver = x.naver; else errors.push(`${EV_NAME[e]}: 네이버 전환 값이 올바르지 않습니다`); }
      if (x.code !== undefined) {
        const v = String(x.code).trim();
        if (v.length > 5000) errors.push(`${EV_NAME[e]}: 코드가 너무 깁니다`);
        else if (/<(img|iframe|noscript|div|a)\b/i.test(v)) errors.push(`${EV_NAME[e]}: 전환 코드에는 자바스크립트만 넣을 수 있습니다 (<img> 등 HTML 태그 불가)`);
        else next.ev[e].code = v;
      }
    }
    if (errors.length) return res.status(400).json({ ok: false, error: errors.join('\n') });
    const changed = [];
    for (const k of Object.keys(ADS_LABEL)) if (next[k] !== old[k]) changed.push(ADS_LABEL[k]);
    for (const e of EVENTS) for (const f of ['gl', 'meta', 'naver', 'code']) if (next.ev[e][f] !== old.ev[e][f]) changed.push(`${EV_NAME[e]} ${{ gl: '구글 라벨', meta: '메타', naver: '네이버', code: '직접 코드' }[f]}`);
    if (!changed.length) return res.json({ ok: true, changed: 0, ads: old });
    await ensure();
    await pool.execute('REPLACE INTO settings (k, v, updated_at) VALUES (?, ?, ?)', ['ads', JSON.stringify(next), new Date()]);
    ads = next; cache = {};
    const codeChanged = ['karrot', 'kakao', 'etc'].some(k => next[k] !== old[k]) || EVENTS.some(e => next.ev[e].code !== old.ev[e].code);
    audit(req, req.admin, '광고·추적', `광고 설정 변경 ${changed.length}건: ${changed.join(', ')}`.slice(0, 300), codeChanged ? 1 : 0);
    res.json({ ok: true, changed: changed.length, ads: next });
  }));
  app.use('/api/admin/ads', aapi);

  // 로그인·관리자 화면의 [브랜드명] 자리 (사이트 설정의 브랜드명)
  const adminRaw = {
    login: fs.readFileSync(path.join(dir, 'login.html'), 'utf8'),
    manage: fs.readFileSync(path.join(__dirname, 'views', 'manage.html'), 'utf8')
  };
  async function adminPage(name) {
    const brand = (await getCfg().catch(() => ({}))).brand;
    let h = adminRaw[name];
    if (!brand) return h;
    const b = esc(brand);
    if (name === 'login') return h.split('[브랜드명]').join(b);
    return h.replace('<title>상담 관리 | [브랜드명] 관리자</title>', `<title>${b} 관리자</title>`).replace('<span>[브랜드명]<small>관리자</small>', `<span>${b}<small>관리자</small>`);
  }
  return { page, adminPage, brand: async () => (await getCfg()).brand, cfg: getCfg, addRender, invalidate, getPrice };
};
