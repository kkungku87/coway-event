// 콘텐츠 (/api/admin/content) — 영상 · 함께하는 브랜드(사진·로고 줄) · 자주 묻는 질문 · 제품 사진 · 브랜드 문구(제목·테이블 수)
// - 대표: 전부 / 매니저: 함께하는 브랜드만
// - (예전 '설치 사례'·'혜택 배너'는 홈페이지에서 빠짐. 저장돼 있던 값은 그대로 두고 쓰지 않음)
// - 사진은 /app/user_data/uploads 에 저장 (카페24에서 다시 올려도 지워지지 않는 곳) → /uploads/파일명 으로 보여 줌
// - 홈페이지(index)에 넣는 일은 site.js의 렌더 훅으로 처리

'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');

const ytId = u => (String(u || '').match(/(?:youtu\.be\/|[?&]v=|shorts\/|embed\/|live\/)([\w-]{11})/) || [])[1] || '';
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const s = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const won = n => Number(n).toLocaleString('ko-KR');
const UP_RE = /^\/uploads\/[a-f0-9]{24}\.(jpg|png|webp)$/;
const BRAND_RE = /^\/images\/brands\/(cards|logos|site)\/[\w.-]+\.(jpg|png|svg|webp)$/;   // 기본으로 들어 있는 브랜드 사진·로고

// 함께하는 매장 기본 목록 — index.html 의 기본값과 같게 유지
const B = '/images/brands/';
const DEF_BRANDS = {
  shots: [['서가앤쿡', 'seogaandcook'], ['교촌치킨', 'kyochon'], ['위찜', 'wezzim'], ['바른치킨', 'barun', 'site/barun.svg'], ['김복남맥주', 'kimboknam'], ['도야짬뽕', 'doya-jjamppong'],
    ['육대장', 'yukdaejang', 'site/yukdaejang.png'], ['부산면관', 'busan-myeongwan'], ['진주댁', 'jinjudaek'], ['다사랑치킨', 'dasarang', 'site/dasarang.png'], ['행복한우동가게', 'happy-udon'], ['쌈마이대패', 'ssammai'],
    ['카츠공방', 'katsukb', 'site/katsukb-text.png'], ['충만치킨', 'choongman'], ['제주 곤이칼국수', 'goni-kalguksu'], ['신포우리만두', 'sinpo', 'site/sinpo.png'], ['K-TREE', 'ktree'], ['일일향', 'ililhyang'], ['바로그집', 'barogeujip']]
    .map(([name, p, l]) => ({ name, photo: B + 'cards/' + p + '.jpg', logo: l ? B + l : '', on: true })),
  logos: [['교촌치킨', 'site/kyochon.png', 0, .88], ['충만치킨', 'logos/choongman.png', 0, 1.1], ['서가앤쿡', 'logos/seogaandcook.png'], ['부산면관', 'logos/busan-myeongwan.png'], ['육대장', 'site/yukdaejang.png'],
    ['위찜', 'logos/wezzim.png'], ['도야짬뽕', 'logos/doya-jjamppong.png'], ['바른치킨', 'site/barun-dark.svg'], ['전주현대옥', 'logos/hyundaiok.png'], ['진주댁', 'logos/jinjudaek.png'],
    ['김복남맥주', 'logos/kimboknam.png', 0, 1.1], ['토끼정', 'site/tokkijung-dark.png'], ['일일향', 'logos/ililhyang.png'], ['바로그집', 'logos/barogeujip.png'], ['쌈마이대패', 'logos/ssammai.png'],
    ['다사랑치킨', 'site/dasarang.png'], ['신포우리만두', 'logos/sinpo.png', 0, 1.15], ['가츠몽', 'logos/katsumong.png'], ['육회바른연어', 'logos/yukhoe-salmon.png', 0, 1.15], ['Roost Place', 'logos/roost.png', 0, .92],
    ['호맥', 'site/homac.png', 0, .9], ['제주 곤이칼국수', 'logos/goni-kalguksu.png'], ['도야족발', 'logos/jindoya-jokbal.png'], ['행복한우동가게', 'logos/happy-udon.png'], ['the pho', 'logos/thepho.png'],
    ['월간맥주', 'site/monthlybeer-dark.png'], ['전설낙곱새', 'logos/legend-nakgopsae.png'], ['눈꽃대패', 'logos/nunkkot-daepae.png'], ['복터진집', 'logos/boktujinjip.png'], ['이루다제면소', 'logos/iruda.png', 0, 1.1],
    ['카츠공방', 'site/katsukb.png'], ['도도랑', 'logos/dodorang.png'], ['단골손님', 'logos/dangol.png'], ['마장동고기집', 'logos/majangdong.png'], ['리얼펍', 'logos/realpub.png'],
    ['야소정', 'logos/yasojeong.png', 0, .92], ['석호네닭발', 'logos/seokhone-dakbal.png'], ['내조국국밥', 'logos/naejoguk-gukbap.png'], ['제주일품', 'logos/jeju-ilpum.png'], ['삼대국수회관', 'logos/samdae-guksu.png'],
    ['BUUK', 'logos/buuk.png'], ['이지비', 'logos/izibi.png'], ['술마다 대박나는집', 'logos/sulmada.png', 0, .9]]
    .map(([name, l, dark, k]) => ({ name, logo: B + l, dark: !!dark, k: k || 1, on: true }))
};

// 기본 자주 묻는 질문 (요금 숫자는 요금·패키지 값으로 채움)
const defaultFaq = pr => [
  ['KT 하이오더 월 요금은 얼마인가요?', `태블릿 1대 기준 후불형 월 ${won(pr.ho_post)}원, 선불형 월 ${won(pr.ho_pre)}원입니다(36개월 약정, 부가세 포함). 주방 알림판은 별도이며, 설치비·출장비·보증금은 0원입니다.`],
  ['테이블이 몇 개부터 설치할 수 있나요?', '태블릿 5대, 주방 알림판 1대 이상부터 가입할 수 있습니다. 테이블이 적은 매장은 상담 때 맞는 방법을 안내해 드립니다.'],
  ['약정 중에 해지하면 위약금이 있나요?', '네, 약정 기간 중 해지하면 남은 기간에 따라 위약금이 발생합니다. 정확한 금액은 계약서 기준으로 상담 때 미리 안내해 드립니다.'],
  ['지금 쓰는 포스와 연동되나요?', '국내에서 많이 쓰는 주요 포스와 연동됩니다. 쓰고 계신 포스 이름을 알려 주시면 연동 여부를 먼저 확인해 드립니다.'],
  ['고장이 나면 누가 와서 고쳐 주나요?', '먼저 담당 매니저가 카카오톡이나 전화로 원격 해결을 돕고, 방문이 필요하면 KT 지역센터 기사 방문을 바로 접수해 드립니다.'],
  ['설치는 얼마나 걸리나요?', '견적 확정 후 매장 일정에 맞춰 설치합니다. 기기 설치와 메뉴 등록, 직원 사용법 안내까지 하루 안에 마무리하는 것을 목표로 합니다.'],
  ['다른 테이블오더를 쓰고 있는데 바꿀 수 있나요?', '바꿀 수 있습니다. 기존 업체의 남은 약정과 위약금을 먼저 확인한 뒤, 손해가 없는 전환 시점을 함께 정해 드립니다.'],
  ['외국어 메뉴도 되나요?', '네, 손님이 화면에서 언어를 바꾸면 영어·중국어·일본어 등으로 메뉴가 표시됩니다.']
].map(([q, a]) => ({ q, a }));

const DEF = {
  video: { channel: '', list: [
    { cat: '설치 사례', title: '테이블오더 설치 과정 한눈에 보기', desc: '상담부터 설치·메뉴 세팅까지 실제 매장에서 진행되는 과정입니다.', url: '' },
    { cat: '사장님 인터뷰', title: '도입 후 달라진 매장 운영', desc: '하이오더를 쓰는 사장님이 직접 말하는 변화입니다.', url: '' },
    { cat: '사용 방법', title: '손님은 이렇게 주문해요', desc: '메뉴 고르기부터 결제·직원 호출까지 손님 입장에서 보여 드립니다.', url: '' }
  ] },
  brands: DEF_BRANDS,
  brandHead: { eyebrow: '함께하는 매장', title: '전국에서 하이오더로 주문받는 테이블', count: 250000, desc: '동네 맛집부터 전국 프랜차이즈까지,\n이미 많은 사장님이 하이오더와 함께하고 있어요', note: '* KT 하이오더 전체 기준' },
  faq: null,                     // null = 기본 질문 (요금 자동)
  photo: { permit: false, hero: '', stand: '', island: '' }
};

module.exports = function setupContent(app, pool, { requireAdminApi, audit, getPrice, addRender, invalidate }) {
  // ── 사진 저장 폴더 ──
  const UP_DIR = (() => {
    for (const d of ['/app/user_data/uploads', path.join(__dirname, 'user_data', 'uploads')]) {
      try { fs.mkdirSync(d, { recursive: true }); fs.accessSync(d, fs.constants.W_OK); return d; } catch {}
    }
    return null;
  })();
  if (UP_DIR) app.use('/uploads', express.static(UP_DIR, { maxAge: '30d', immutable: true, index: false, dotfiles: 'deny' }));

  let initP = null, content = null;   // 초기화는 한 번만 (동시 요청은 같은 Promise를 기다림, 실패 시 다음에 재시도)
  const ensure = () => initP || (initP = init().catch(err => { initP = null; throw err; }));
  async function init() {
    await pool.query(`CREATE TABLE IF NOT EXISTS settings (k VARCHAR(40) PRIMARY KEY, v TEXT NOT NULL, updated_at DATETIME NOT NULL) DEFAULT CHARSET=utf8mb4`);
    await pool.query(`ALTER TABLE settings MODIFY v MEDIUMTEXT NOT NULL`).catch(() => {});
  }
  async function getContent() {
    if (content) return content;
    await ensure();
    const [r] = await pool.execute('SELECT v FROM settings WHERE k = ?', ['content']);
    let v = {}; try { v = r[0] ? JSON.parse(r[0].v) : {}; } catch {}
    content = { ...JSON.parse(JSON.stringify(DEF)), ...v };
    return content;
  }

  // ── 홈페이지에 넣기 ──
  addRender(async (name, h) => {
    if (name !== 'index') return h;
    const c = await getContent(), pr = await getPrice();
    const cfg = {
      video: { channel: c.video.channel, list: c.video.list.map(v => ({ id: ytId(v.url), cat: v.cat, title: v.title, desc: v.desc })) },
      faq: (c.faq || defaultFaq(pr)).map(f => [f.q, f.a]),
      brands: { shots: c.brands.shots.filter(x => x.on && x.photo), logos: c.brands.logos.filter(x => x.on && x.logo) }
    };
    h = h.replace('window.CONTENT_CONFIG = null;', 'window.CONTENT_CONFIG = ' + JSON.stringify(cfg).replace(/</g, '\\u003c') + ';');
    // 제품 사진
    const P = c.photo;
    if (P.hero) h = h.replace('<div class="hero-photo"><img src="images/hiorder-stand.png"', `<div class="hero-photo"><img src="${esc(P.hero)}"`);
    if (P.stand) h = h.replace('<img src="images/hiorder-stand.png" alt="KT 하이오더 스탠드형', `<img src="${esc(P.stand)}" alt="KT 하이오더 스탠드형`);
    if (P.island) h = h.replace('<img src="images/hiorder-island.png"', `<img src="${esc(P.island)}"`);
    // 함께하는 매장: 제목 · 테이블 수 · 설명 (검색엔진도 읽도록 서버에서 글자로 넣음)
    const hd = c.brandHead;
    const head = [hd.eyebrow ? `<p class="eyebrow">${esc(hd.eyebrow)}</p>` : '', `<h2>${esc(hd.title)}</h2>`,
      hd.count ? `<p class="bw-num"><span id="bwCount">${won(hd.count)}</span><small>+</small></p>` : '',
      hd.desc ? `<p class="d">${esc(hd.desc).replace(/\n/g, '<br>')}</p>` : '', hd.note ? `<p class="bw-note">${esc(hd.note)}</p>` : ''].filter(Boolean).join('\n      ');
    h = h.replace(/<!--bw-head-->[\s\S]*?<!--\/bw-head-->/, `<!--bw-head-->\n      ${head}\n    <!--/bw-head-->`);
    return h;
  });

  // ── 관리자 API ──
  const api = express.Router();
  api.use(requireAdminApi);
  const wrap = fn => async (req, res) => { try { await fn(req, res); } catch (err) { console.error('content api', err.code || err.message); if (!res.headersSent) res.status(500).json({ ok: false, error: '서버 오류가 생겼습니다.' }); } };
  const owner = req => req.admin.role === 'owner';

  api.get('/', express.json(), wrap(async (req, res) => {
    const c = await getContent(), pr = await getPrice();
    res.json({ ok: true, content: { ...c, faq: c.faq || defaultFaq(pr) }, faqDefault: !c.faq, uploads: !!UP_DIR, role: req.admin.role });
  }));

  // 사진 올리기 (브라우저에서 줄여서 보냄, 최대 5MB)
  api.post('/upload', express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '5mb' }), wrap(async (req, res) => {
    if (!UP_DIR) return res.status(503).json({ ok: false, error: '사진을 저장할 폴더가 없습니다.' });
    const b = req.body;
    if (!Buffer.isBuffer(b) || b.length < 100) return res.status(400).json({ ok: false, error: 'JPG·PNG·WEBP 사진만 올릴 수 있습니다.' });
    const ext = b[0] === 0xff && b[1] === 0xd8 ? 'jpg' : b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'png' : b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP' ? 'webp' : '';
    if (!ext) return res.status(400).json({ ok: false, error: '사진 파일이 아닙니다.' });
    const name = crypto.randomBytes(12).toString('hex') + '.' + ext;
    fs.writeFileSync(path.join(UP_DIR, name), b);
    audit(req, req.admin, '콘텐츠', `사진 올리기 (${Math.round(b.length / 1024)}KB)`);
    res.json({ ok: true, url: '/uploads/' + name });
  }));

  api.post('/', express.json({ limit: '200kb' }), wrap(async (req, res) => {
    const old = await getContent(), b = req.body || {}, next = JSON.parse(JSON.stringify(old)), errors = [], changed = [];
    const img = v => { v = s(v, 60); return !v || UP_RE.test(v) ? v : null; };
    const bimg = v => { v = s(v, 80); return !v || UP_RE.test(v) || BRAND_RE.test(v) ? v : null; };
    // 함께하는 브랜드 (매니저도 가능)
    if (b.brands && (Array.isArray(b.brands.shots) || Array.isArray(b.brands.logos))) {
      const shots = (Array.isArray(b.brands.shots) ? b.brands.shots : []).slice(0, 40).map((x, i) => {
        const o = { name: s(x.name, 30), photo: bimg(x.photo), logo: bimg(x.logo), on: x.on !== false };
        if (o.photo === null || o.logo === null) { errors.push(`사진 카드 ${i + 1}: 사진 주소가 올바르지 않습니다`); o.photo = o.photo || ''; o.logo = o.logo || ''; }
        if (!o.name) errors.push(`사진 카드 ${i + 1}: 상호를 적어 주세요`);
        if (!o.photo) errors.push(`사진 카드 ${i + 1}${o.name ? ` (${o.name})` : ''}: 매장 사진을 올려 주세요`);
        return o;
      });
      const logos = (Array.isArray(b.brands.logos) ? b.brands.logos : []).slice(0, 90).map((x, i) => {
        const o = { name: s(x.name, 30), logo: bimg(x.logo), dark: !!x.dark, k: Math.min(1.4, Math.max(.7, Math.round((Number(x.k) || 1) * 100) / 100)), on: x.on !== false };
        if (o.logo === null) { errors.push(`로고 ${i + 1}: 로고 주소가 올바르지 않습니다`); o.logo = ''; }
        if (!o.name) errors.push(`로고 ${i + 1}: 상호를 적어 주세요`);
        if (!o.logo) errors.push(`로고 ${i + 1}${o.name ? ` (${o.name})` : ''}: 로고 이미지를 올려 주세요`);
        return o;
      });
      const nb = { shots, logos };
      if (JSON.stringify(nb) !== JSON.stringify(old.brands)) { next.brands = nb; changed.push(`함께하는 브랜드: 사진 ${shots.filter(x => x.on).length}장 · 로고 ${logos.filter(x => x.on).length}개`); }
    }
    if (owner(req)) {
      if (b.video) {
        const ch = s(b.video.channel, 120);
        if (ch && !/^https:\/\/(www\.)?youtube\.com\/\S+$/.test(ch)) errors.push('유튜브 채널 주소 형식이 아닙니다');
        const list = (Array.isArray(b.video.list) ? b.video.list : []).slice(0, 6).map((v, i) => {
          const o = { cat: s(v.cat, 20), title: s(v.title, 60), desc: s(v.desc, 120), url: s(v.url, 120) };
          if (o.url && !ytId(o.url)) errors.push(`영상 ${i + 1}: 유튜브 영상 주소가 아닙니다`);
          return o;
        });
        const nv = { channel: ch, list };
        if (JSON.stringify(nv) !== JSON.stringify(old.video)) { next.video = nv; changed.push(`영상 ${list.filter(v => ytId(v.url)).length}개`); }
      }
      if (Array.isArray(b.faq)) {
        const list = b.faq.slice(0, 30).map((f, i) => { const o = { q: s(f.q, 120), a: s(f.a, 800) }; if (!o.q || !o.a) errors.push(`질문 ${i + 1}: 질문과 답변을 모두 적어 주세요`); return o; });
        const pr = await getPrice();
        const same = JSON.stringify(list) === JSON.stringify(old.faq || defaultFaq(pr));
        if (b.faqReset) { if (old.faq) { next.faq = null; changed.push('자주 묻는 질문: 기본으로 되돌림'); } }
        else if (!same) { next.faq = list; changed.push(`자주 묻는 질문 ${list.length}개`); }
      }
      if (b.photo) {
        const p = { permit: !!b.photo.permit, hero: img(b.photo.hero), stand: img(b.photo.stand), island: img(b.photo.island) };
        for (const k of ['hero', 'stand', 'island']) if (p[k] === null) { errors.push('제품 사진 주소가 올바르지 않습니다'); p[k] = old.photo[k] || ''; }
        if (JSON.stringify(p) !== JSON.stringify(old.photo)) { next.photo = p; changed.push('제품 사진'); }
      }
      if (b.brandHead) {
        const x = b.brandHead;
        const p = { eyebrow: s(x.eyebrow, 30), title: s(x.title, 60), count: Math.min(99999999, Math.max(0, parseInt(x.count, 10) || 0)), desc: s(x.desc, 160), note: s(x.note, 60) };
        if (!p.title) errors.push('브랜드 문구: 제목을 적어 주세요');
        if (JSON.stringify(p) !== JSON.stringify(old.brandHead)) { next.brandHead = p; changed.push('브랜드 문구'); }
      }
    }
    if (errors.length) return res.status(400).json({ ok: false, error: errors.join('\n') });
    if (!changed.length) return res.json({ ok: true, changed: 0 });
    await ensure();
    await pool.execute('REPLACE INTO settings (k, v, updated_at) VALUES (?, ?, ?)', ['content', JSON.stringify(next), new Date()]);
    content = next; invalidate();
    audit(req, req.admin, '콘텐츠', `콘텐츠 변경: ${changed.join(', ')}`.slice(0, 300));
    res.json({ ok: true, changed: changed.length });
  }));
  app.use('/api/admin/content', api);
};
