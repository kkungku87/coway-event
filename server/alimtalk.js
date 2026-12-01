// 상담 신청 고객에게 '접수 확인' 카카오 알림톡 보내기 (발송 업체: 솔라피 SOLAPI)
// - 설정은 관리자 화면(/manage/alimtalk)에서 대표가 입력 → DB settings 'alimtalk' 에 저장
// - API 키·비밀키는 암호화해서 저장 (열쇠는 DB 밖 환경변수에서 만듦), 저장한 뒤에는 화면에 다시 보여 주지 않음
// - 고객 이름·전화번호는 발송에만 쓰고, 발송 기록(settings 'alimtalk_log')에는 지역·업종·결과만 남김
// - 같은 번호로 24시간 안에 이미 보냈으면 다시 보내지 않음
// - 문구(템플릿)는 카카오 심사를 통과한 것만 보낼 수 있음 → 이 파일의 TEMPLATE 과 솔라피에 등록한 문구가 글자까지 같아야 함

'use strict';
const crypto = require('crypto');
const express = require('express');

const API = 'https://api.solapi.com';
const VARS = ['고객명', '지역', '업종', '관심상품', '접수시각', '연락안내', '상담시간', '대표번호'];
// 솔라피 › 카카오 › 알림톡 템플릿에 등록할 문구 (A안). 브랜드명은 등록할 때의 사이트 설정 값이 글자로 들어감
const TEMPLATE = brand => `[${brand}] 상담 신청 접수 안내

#{고객명} 님, 코웨이 렌탈 상담을 신청해 주셔서 감사합니다.

▶ 접수 내용
· 제품: #{지역} · #{업종}
· 조건: #{관심상품}
· 접수 시각: #{접수시각}

▶ 안내
담당 매니저가 #{연락안내} 전화로 연락드립니다.
상담 시간: #{상담시간}

급하신 경우 #{대표번호}로 전화 주세요.`;

const digits = v => String(v || '').replace(/\D/g, '');
const telOk = v => /^01[016789]\d{7,8}$/.test(digits(v)) || /^0\d{8,10}$/.test(digits(v)) || /^1[5-8]\d{6}$/.test(digits(v));
const DOW = ['일', '월', '화', '수', '목', '금', '토'];
const toMin = t => { const [h, m] = String(t || '').split(':').map(Number); return h * 60 + (m || 0); };

// 상담 시간 안내 (사이트 설정의 상담 시간 기준 · 공휴일은 따지지 않음)
function hoursText(c) {
  const sat = c.sat === '오전만' ? ' · 토요일 오전' : c.sat === '종일' ? ` · 토요일 ${c.open}–${c.close}` : '';
  return `평일 ${c.open}–${c.close}${sat}`;
}
function contactText(c, at) {
  const k = new Date(at.getTime() + 9 * 3600e3), day = k.getUTCDay(), now = k.getUTCHours() * 60 + k.getUTCMinutes();
  let start = toMin(c.open), end = toMin(c.close);
  if (day === 6) { if (c.sat === '오전만') end = Math.min(end, 12 * 60); else if (c.sat !== '종일') start = end = 0; }
  if (day === 0) start = end = 0;
  if (end > start && now >= start && now < end) return '30분 안에';
  if (end > start && now < start) return '오늘 오전 중에';
  return '다음 영업일 오전에';
}
const whenText = at => { const k = new Date(at.getTime() + 9 * 3600e3); return `${k.getUTCMonth() + 1}월 ${k.getUTCDate()}일(${DOW[k.getUTCDay()]}) ${String(k.getUTCHours()).padStart(2, '0')}:${String(k.getUTCMinutes()).padStart(2, '0')}`; };

module.exports = function setupAlimtalk(app, pool, { requireAdmin, requireAdminApi, audit, siteCfg, leadNote }) {
  // 암호화 키: NOTIFY_KEY가 있으면 그것으로 저장. 읽을 때는 NOTIFY_KEY → (예전 방식) DB_PASSWORD 순서로 시도 (notify.js와 같은 방식)
  const kdf = s => crypto.createHash('sha256').update('hiorder-alimtalk:' + s).digest();
  const KEYS = [process.env.NOTIFY_KEY && kdf(process.env.NOTIFY_KEY), kdf(process.env.DB_PASSWORD || '')].filter(Boolean), KEY = KEYS[0];
  const enc = t => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', KEY, iv); const d = Buffer.concat([c.update(t, 'utf8'), c.final()]); return [iv, c.getAuthTag(), d].map(b => b.toString('base64')).join('.'); };
  const dec1 = (s, k) => { try { const [iv, tag, d] = s.split('.').map(x => Buffer.from(x, 'base64')); const c = crypto.createDecipheriv('aes-256-gcm', k, iv); c.setAuthTag(tag); return Buffer.concat([c.update(d), c.final()]).toString('utf8'); } catch { return null; } };
  const dec = s => { for (const k of KEYS) { const v = dec1(s, k); if (v !== null) return v; } return null; };

  let initP = null;   // 초기화는 한 번만 (동시 요청은 같은 Promise를 기다림, 실패 시 다음에 재시도)
  const ensure = () => initP || (initP = pool.query(`CREATE TABLE IF NOT EXISTS settings (k VARCHAR(40) PRIMARY KEY, v TEXT NOT NULL, updated_at DATETIME NOT NULL) DEFAULT CHARSET=utf8mb4`)
    .catch(err => { initP = null; throw err; }));
  const getK = async k => { await ensure(); const [r] = await pool.execute('SELECT v FROM settings WHERE k = ?', [k]); try { return r[0] ? JSON.parse(r[0].v) : null; } catch { return null; } };
  const putK = async (k, v) => { await ensure(); await pool.execute('REPLACE INTO settings (k, v, updated_at) VALUES (?, ?, ?)', [k, JSON.stringify(v), new Date()]); };
  const getCfg = () => getK('alimtalk');
  // 발송 기록: 최근 30건 (개인정보 없이)
  async function record(entry) {
    const L = (await getK('alimtalk_log').catch(() => null)) || [];
    L.unshift({ at: new Date().toISOString(), ...entry });
    await putK('alimtalk_log', L.slice(0, 30));
  }

  // ── 솔라피로 보내기 ──
  function authHeader(apiKey, secret) {
    const date = new Date().toISOString();
    const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    const salt = Array.from(crypto.randomBytes(32), b => abc[b % abc.length]).join('');
    const signature = crypto.createHmac('sha256', secret).update(date + salt).digest('hex');
    return `HMAC-SHA256 apiKey=${apiKey}, date=${date}, salt=${salt}, signature=${signature}`;
  }
  async function post(cfg, path, body) {
    const apiKey = cfg.key && dec(cfg.key), secret = cfg.secret && dec(cfg.secret);
    if (!apiKey || !secret) throw Object.assign(new Error('API 키·비밀키를 다시 입력해 주세요.'), { code: 'NO_KEY' });
    const r = await fetch(API + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: authHeader(apiKey, secret) }, body: JSON.stringify(body), signal: AbortSignal.timeout(12e3) });
    const d = await r.json().catch(() => ({}));
    return { status: r.status, d };
  }
  async function sendOne(cfg, to, vars) {
    const message = { to: digits(to), from: digits(cfg.from), kakaoOptions: { pfId: cfg.pfId, templateId: cfg.templateId, variables: Object.fromEntries(VARS.map(k => [`#{${k}}`, String(vars[k] ?? '-').slice(0, 60) || '-'])), disableSms: !cfg.sms } };
    const body = { messages: [message], allowDuplicates: false, showMessageList: true };
    let res = await post(cfg, '/messages/v4/send-many/fast', body);
    if (res.status === 404) res = await post(cfg, '/messages/v4/send-many/detail', body);   // 예전 주소
    const { status, d } = res;
    if (status < 200 || status >= 300) throw Object.assign(new Error(d.errorMessage || `발송 업체 응답 오류 (${status})`), { code: d.errorCode || 'HTTP_' + status });
    const failed = d.failedMessageList || [];
    if (failed.length) throw Object.assign(new Error(failed[0].statusMessage || '발송 실패'), { code: failed[0].statusCode || 'FAILED' });
    return { messageId: d.messageList?.[0]?.messageId || '', groupId: d.groupInfo?.groupId || '' };
  }
  // 오류를 사장님이 알아보기 쉬운 말로
  const plain = err => {
    const m = `${err.code || ''} ${err.message || ''}`;
    if (/NO_KEY|Unauthorized|InvalidApiKey|Signature|HTTP_401|HTTP_403/i.test(m)) return 'API 키나 비밀키가 맞지 않습니다. 솔라피 › 개발/연동 › API Key 관리에서 다시 확인해 주세요.';
    if (/pfId|PfId|발신프로필|senderKey/i.test(m)) return '카카오 채널(발신 프로필 ID)이 맞지 않습니다. 솔라피에 채널을 연결했는지 확인해 주세요.';
    if (/template|템플릿/i.test(m)) return '템플릿 ID가 맞지 않거나 아직 카카오 심사 중입니다.';
    if (/from|발신번호|sender/i.test(m)) return '문자 대체 발신번호가 솔라피에 등록되지 않았습니다.';
    if (/balance|잔액|point|충전/i.test(m)) return '솔라피 잔액이 부족합니다. 충전해 주세요.';
    if (/timeout|abort|fetch failed|ENOTFOUND|ECONN/i.test(m)) return '발송 업체에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.';
    return '보내지 못했습니다.';
  };
  const ready2 = cfg => cfg && cfg.on && cfg.key && cfg.secret && cfg.pfId && cfg.templateId && cfg.from;
  async function varsFor(lead) {
    const c = await siteCfg();
    return {
      고객명: lead.store, 지역: lead.region, 업종: lead.bizType,
      관심상품: (lead.products || '').split(',').filter(Boolean).join(', ') || '상담 때 안내',
      접수시각: whenText(lead.at), 연락안내: contactText(c, lead.at), 상담시간: hoursText(c), 대표번호: c.tel || '-'
    };
  }

  // 상담 저장 직후 호출 (고객 응답을 기다리게 하지 않음)
  function onLead(lead) {
    (async () => {
      const cfg = await getCfg();
      if (!ready2(cfg)) return;
      const base = { lead: lead.id, region: lead.region, bizType: lead.bizType };
      // 같은 번호로 24시간 안에 이미 보냈으면 건너뜀
      const [dup] = await pool.execute(
        `SELECT COUNT(*) AS n FROM leads l JOIN lead_log g ON g.lead_id = l.id
          WHERE REPLACE(l.phone, '-', '') = ? AND l.id <> ? AND g.msg LIKE '고객 알림톡 보냄%' AND g.created_at > ?`,
        [digits(lead.phone), lead.id, new Date(Date.now() - 24 * 3600e3)]).catch(() => [[{ n: 0 }]]);
      if (dup[0].n > 0) { await record({ ...base, result: 'skip' }); await leadNote(lead.id, '고객 알림톡 생략 (24시간 안에 같은 번호로 이미 보냄)'); return; }
      try {
        await sendOne(cfg, lead.phone, await varsFor(lead));
        await record({ ...base, result: 'ok' });
        await leadNote(lead.id, `고객 알림톡 보냄 (접수 확인${cfg.sms ? ', 못 받으면 문자로' : ''})`);
      } catch (err) {
        console.error('alimtalk failed', err.code || '', err.message);
        await record({ ...base, result: 'fail', error: plain(err), detail: String(err.message || '').slice(0, 120) });
        await leadNote(lead.id, `고객 알림톡 실패: ${plain(err)}`);
      }
    })().catch(err => console.error('alimtalk error', err.code || err.message));
  }

  // ── 설정 API (대표만) ──
  const api = express.Router();
  api.use(express.json({ limit: '5kb' }), requireAdminApi, (req, res, next) => req.admin.role === 'owner' ? next() : res.status(403).json({ ok: false, error: '대표만 바꿀 수 있습니다.' }));
  const wrap = fn => (req, res) => fn(req, res).catch(err => { console.error('alimtalk api', err.code || err.message); if (!res.headersSent) res.status(500).json({ ok: false, error: '서버 오류가 생겼습니다.' }); });
  const view = cfg => ({ on: !!cfg?.on, pfId: cfg?.pfId || '', templateId: cfg?.templateId || '', from: cfg?.from || '', sms: cfg ? !!cfg.sms : true,
    hasKey: !!(cfg?.key && dec(cfg.key)), hasSecret: !!(cfg?.secret && dec(cfg.secret)), saved: !!cfg });
  async function info(req) {
    const c = await siteCfg();
    const host = c.domain ? `https://${c.domain}` : `${req.protocol}://${req.get('host')}`;
    return { template: TEMPLATE(c.brand || '[브랜드명]'), button: { name: '요금·견적 다시 보기', url: `${host}/#pricing` }, brandMissing: !c.brand, telMissing: !c.tel, vars: VARS };
  }

  api.get('/', wrap(async (req, res) => res.json({ ok: true, cfg: view(await getCfg()), log: (await getK('alimtalk_log')) || [], ...(await info(req)) })));

  api.post('/', wrap(async (req, res) => {
    const b = req.body || {}, old = await getCfg() || {};
    const s = (v, n) => String(v ?? '').trim().slice(0, n);
    const key = s(b.key, 100), secret = s(b.secret, 200), pfId = s(b.pfId, 60), templateId = s(b.templateId, 60), from = digits(b.from).slice(0, 12);
    if (key && !/^[\w-]{8,100}$/.test(key)) return res.status(400).json({ ok: false, error: 'API 키 형식이 아닙니다. 솔라피에서 복사한 그대로 붙여넣어 주세요.' });
    if (secret && !/^[\w-]{8,200}$/.test(secret)) return res.status(400).json({ ok: false, error: 'API 비밀키 형식이 아닙니다.' });
    if (pfId && !/^[\w-]{6,60}$/.test(pfId)) return res.status(400).json({ ok: false, error: '발신 프로필 ID 형식이 아닙니다 (예: KA01PF…).' });
    if (templateId && !/^[\w-]{6,60}$/.test(templateId)) return res.status(400).json({ ok: false, error: '템플릿 ID 형식이 아닙니다 (예: KA01TP…).' });
    if (from && !telOk(from)) return res.status(400).json({ ok: false, error: '발신번호 형식이 아닙니다.' });
    const cfg = { on: !!b.on, key: key ? enc(key) : old.key || '', secret: secret ? enc(secret) : old.secret || '', pfId, templateId, from, sms: !!b.sms };
    if (cfg.on && !ready2(cfg)) return res.status(400).json({ ok: false, error: '켜려면 API 키·비밀키, 발신 프로필 ID, 템플릿 ID, 발신번호를 모두 넣어 주세요.' });
    await putK('alimtalk', cfg);
    audit(req, req.admin, '설정', `고객 알림톡 설정 변경 (${cfg.on ? '켜짐' : '꺼짐'}${key || secret ? ', API 키 변경' : ''})`, key || secret ? 1 : 0);
    res.json({ ok: true, cfg: view(cfg) });
  }));

  // 테스트: 입력한 휴대폰 번호로 예시 내용 발송 (번호는 저장하지 않음)
  api.post('/test', wrap(async (req, res) => {
    const cfg = await getCfg(), to = digits(req.body?.to);
    if (!cfg?.key || !cfg?.secret || !cfg?.pfId || !cfg?.templateId || !cfg?.from) return res.status(400).json({ ok: false, error: '먼저 API 키·비밀키, 발신 프로필 ID, 템플릿 ID, 발신번호를 저장해 주세요. (켜지 않아도 테스트할 수 있습니다)' });
    if (!/^01[016789]\d{7,8}$/.test(to)) return res.status(400).json({ ok: false, error: '테스트로 받을 휴대폰 번호를 확인해 주세요.' });
    const vars = await varsFor({ store: '테스트', region: '서울', bizType: '고깃집', products: '하이오더,인터넷', at: new Date() });
    try {
      await sendOne(cfg, to, vars);
      audit(req, req.admin, '설정', '고객 알림톡 테스트 발송 성공');
      res.json({ ok: true, message: '테스트 알림톡을 보냈습니다. 휴대폰 카카오톡을 확인해 주세요. (몇 초~1분 걸릴 수 있습니다)' });
    } catch (err) {
      audit(req, req.admin, '설정', '고객 알림톡 테스트 발송 실패');
      res.status(400).json({ ok: false, error: plain(err), detail: String(err.message || '').slice(0, 160) });
    }
  }));
  app.use('/api/admin/alimtalk', api);

  // ── 설정 화면 ──
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  app.get('/manage/alimtalk', (req, res, next) => { res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' }); next(); }, requireAdmin, (req, res) => {
    res.type('html').send(PAGE.replace('{{OWNER}}', req.admin.role === 'owner' ? '1' : '').replace('{{NAME}}', esc(req.admin.name)));
  });

  return { onLead };
};

const PAGE = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>고객 알림톡 설정</title>
<style>
*{box-sizing:border-box}body{font-family:Pretendard,-apple-system,"Malgun Gothic",sans-serif;margin:0;background:#F5F6F8;color:#1B2432}
header{background:#1B2432;color:#fff;padding:14px 20px;font-weight:800;display:flex;align-items:center;gap:12px}header a{color:#fff;opacity:.8;font-weight:500;font-size:13px;text-decoration:none}
main{padding:20px 16px;max-width:720px;margin:0 auto}.card{background:#fff;border:1px solid #E3E6EB;border-radius:14px;padding:20px;margin-bottom:14px}
h2{font-size:17px;margin:0 0 6px}p.d{font-size:13.5px;color:#5B6472;margin:0 0 14px;line-height:1.6}
label.l{display:block;font-size:13px;font-weight:700;margin:14px 0 6px}input[type=text],input[type=password],input[type=tel]{width:100%;height:44px;border:1px solid #D5D9E0;border-radius:9px;padding:0 12px;font:inherit;font-size:15px}
input:focus{outline:2px solid #E4002B33;border-color:#E4002B}.row{display:flex;gap:10px}.row>*{flex:1;min-width:0}.sw{display:flex;align-items:center;gap:8px;font-weight:700;font-size:14.5px}.sw input{width:18px;height:18px;accent-color:#E4002B}
.btns{display:flex;gap:8px;margin-top:18px;flex-wrap:wrap}button{height:44px;border-radius:9px;padding:0 18px;font:inherit;font-weight:700;font-size:14.5px;cursor:pointer;border:1px solid #D5D9E0;background:#fff}
button.p{background:#E4002B;border-color:#E4002B;color:#fff}button:disabled{opacity:.5;cursor:default}
.msg{white-space:pre-line;margin-top:14px;padding:11px 13px;border-radius:9px;font-size:13.5px;line-height:1.55;display:none}.msg.ok{display:block;background:#E8F5EC;color:#1E6B34}.msg.err{display:block;background:#FDECEE;color:#A1001F}
.hint{font-size:12.5px;color:#8A93A0;margin-top:5px;line-height:1.5}.stat{font-size:13.5px;color:#5B6472}.stat b.ok{color:#1E8E3E}.stat b.err{color:#E4002B}
.steps{font-size:13.5px;line-height:1.75;color:#3A4350;padding-left:20px;margin:0}.steps b{color:#1B2432}
pre{white-space:pre-wrap;background:#FAFBFC;border:1px solid #E3E6EB;border-radius:10px;padding:14px;font:inherit;font-size:13.5px;line-height:1.65;margin:8px 0 0}
.kv{font-size:13.5px;display:grid;grid-template-columns:auto 1fr;gap:6px 12px;margin-top:10px}.kv dt{color:#5B6472}.kv dd{margin:0;font-weight:600;word-break:break-all}
.warn{background:#FFF7E0;border-radius:9px;padding:10px 12px;font-size:13px;color:#7A5300;margin-top:10px}
ul.log{list-style:none;margin:0;padding:0;font-size:13.5px}ul.log li{display:flex;justify-content:space-between;gap:10px;padding:9px 0;border-bottom:1px solid #EEF0F3}
.r-ok{color:#1E8E3E;font-weight:800}.r-fail{color:#E4002B;font-weight:800}.r-skip{color:#8A93A0;font-weight:700}
</style></head><body>
<header>고객 알림톡 설정<span style="margin-left:auto"></span><a href="/manage/notify">상담 알림 메일</a><a href="/manage">‹ 상담 목록</a></header>
<main>
<div class="card"><h2>상담 신청 고객에게 접수 확인 알림톡을 보냅니다</h2>
<p class="d">고객이 홈페이지에서 상담을 신청하면 몇 초 안에 고객 카카오톡으로 '접수 확인' 메시지가 갑니다. 같은 번호로 24시간 안에 다시 신청하면 한 번만 보냅니다. 결과는 상담 상세의 기록에도 남습니다.</p>
<div class="stat" id="stat">불러오는 중…</div></div>

<div class="card"><h2>처음 한 번만 준비하기</h2>
<ol class="steps">
<li><b>카카오톡 채널</b>을 만들고 비즈니스 인증을 받습니다 (카카오 비즈니스 › 채널, 사업자등록증 필요).</li>
<li><b>솔라피(solapi.com)</b>에 가입하고 잔액을 충전합니다. 문자 대체를 쓰려면 <b>발신번호</b>도 등록합니다.</li>
<li>솔라피 › 카카오 › <b>채널 연결</b> → 연결이 끝나면 <b>발신 프로필 ID</b>(KA01PF…)가 생깁니다.</li>
<li>솔라피 › 카카오 › <b>알림톡 템플릿 등록</b>: 아래 문구와 버튼을 <b>글자 하나 바꾸지 말고</b> 그대로 넣고 심사를 신청합니다 (영업일 1~3일). 승인되면 <b>템플릿 ID</b>(KA01TP…)가 생깁니다.</li>
<li>솔라피 › 개발/연동 › <b>API Key 관리</b>에서 API 키와 비밀키를 만들어 아래 설정에 붙여넣고, <b>테스트 보내기</b>로 확인한 뒤 켭니다.</li>
</ol>
<div class="warn" id="miss" hidden></div>
<label class="l">템플릿 문구 (심사 신청용) <button type="button" id="copyT" style="height:30px;padding:0 10px;font-size:12.5px;margin-left:6px">복사</button></label>
<pre id="tpl"></pre>
<dl class="kv" id="btnInfo"></dl>
<div class="hint">템플릿 종류는 '기본형', 카테고리는 '상담 신청/접수 안내'처럼 정보 안내용을 고릅니다. 광고 문구를 넣으면 반려됩니다. 문구를 바꾸면 심사를 다시 받아야 하니, 바꾸고 싶으면 먼저 말씀해 주세요.</div>
</div>

<form class="card" id="f" autocomplete="off">
<h2>설정</h2>
<div class="sw"><input type="checkbox" id="on"><label for="on">고객 알림톡 보내기</label></div>
<div class="row"><div><label class="l" for="key">API 키</label><input type="password" id="key" autocomplete="new-password"></div>
<div><label class="l" for="secret">API 비밀키</label><input type="password" id="secret" autocomplete="new-password"></div></div>
<div class="hint">암호화해서 저장하며, 저장한 뒤에는 다시 보여 주지 않습니다. 채팅·메일로 다른 사람에게 보내지 마세요.</div>
<div class="row"><div><label class="l" for="pfId">발신 프로필 ID</label><input type="text" id="pfId" placeholder="KA01PF…"></div>
<div><label class="l" for="templateId">템플릿 ID</label><input type="text" id="templateId" placeholder="KA01TP…"></div></div>
<label class="l" for="from">발신번호 (솔라피에 등록한 번호)</label><input type="tel" id="from" placeholder="대표번호와 같게 권장">
<div class="sw" style="margin-top:14px"><input type="checkbox" id="sms"><label for="sms">카카오톡으로 못 받으면 같은 내용을 문자로 보내기 (문자 요금 별도)</label></div>
<div class="btns"><button class="p" type="submit" id="save">저장</button></div>
<div class="msg" id="msg"></div>
<label class="l" for="testTo" style="margin-top:22px">테스트로 받을 내 휴대폰 번호</label>
<div class="row"><input type="tel" id="testTo" placeholder="010-0000-0000" style="flex:1"><button type="button" id="test" style="flex:none">테스트 보내기</button></div>
<div class="hint">예시 내용(고객명 '테스트')으로 1건 보냅니다. 번호는 저장하지 않습니다. 켜지 않아도 테스트할 수 있습니다.</div>
<div class="msg" id="tmsg"></div>
</form>

<div class="card"><h2>최근 발송 결과</h2><ul class="log" id="log"><li>불러오는 중…</li></ul>
<div class="hint">'보냄'은 솔라피가 접수했다는 뜻입니다. 실제 도착·문자 대체 여부는 솔라피 › 발송 내역에서 확인할 수 있습니다.</div></div>
</main>
<script>
const OWNER = '{{OWNER}}' === '1';
const $ = id => document.getElementById(id);
const H = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
function say(el, t, ok){ $(el).className = 'msg ' + (ok ? 'ok' : 'err'); $(el).textContent = t; }
async function call(path, body){
  const r = await fetch('/api/admin/alimtalk' + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const d = await r.json().catch(() => ({ ok: false, error: '서버에 연결할 수 없습니다.' }));
  if (r.status === 401) { location.href = '/login?reason=idle'; throw new Error(d.error); }
  if (!d.ok) { const e = new Error(d.error); e.detail = d.detail; throw e; }
  return d;
}
const fmt = s => new Date(s).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const RES = { ok: ['r-ok', '보냄 ✓'], fail: ['r-fail', '실패'], skip: ['r-skip', '생략 (24시간 안에 보냄)'] };
function fill(d){
  const c = d.cfg;
  $('on').checked = c.on; $('pfId').value = c.pfId; $('templateId').value = c.templateId; $('from').value = c.from; $('sms').checked = c.sms;
  $('key').placeholder = c.hasKey ? '저장되어 있음 (바꿀 때만 입력)' : '솔라피에서 만든 API Key';
  $('secret').placeholder = c.hasSecret ? '저장되어 있음 (바꿀 때만 입력)' : '솔라피에서 만든 API Secret';
  const ready = c.hasKey && c.hasSecret && c.pfId && c.templateId && c.from;
  $('stat').innerHTML = '현재 상태: <b class="' + (c.on ? 'ok' : 'err') + '">' + (c.on ? '보내는 중' : '꺼짐') + '</b>' + (c.on ? '' : ready ? ' · 준비 완료, 테스트 후 켜 주세요' : ' · 아래 준비 단계를 먼저 진행해 주세요');
  if (d.template) {
    $('tpl').textContent = d.template;
    $('btnInfo').innerHTML = '<dt>버튼 종류</dt><dd>웹링크</dd><dt>버튼 이름</dt><dd>' + H(d.button.name) + '</dd><dt>모바일·PC 링크</dt><dd>' + H(d.button.url) + '</dd>';
    const miss = [d.brandMissing && '사이트 설정의 브랜드명', d.telMissing && '사이트 설정의 대표번호'].filter(Boolean);
    $('miss').hidden = !miss.length; $('miss').textContent = miss.length ? '심사 신청 전에 ' + miss.join('과 ') + '을(를) 먼저 입력해 주세요. 문구에 그대로 들어갑니다.' : '';
  }
  if (d.log) $('log').innerHTML = d.log.length ? d.log.map(x => { const r = RES[x.result] || ['', x.result]; return '<li><span>' + fmt(x.at) + ' · ' + H(x.region) + ' · ' + H(x.bizType) + (x.error ? '<br><small style="color:#A1001F">' + H(x.error) + '</small>' : '') + '</span><span class="' + r[0] + '">' + r[1] + '</span></li>'; }).join('') : '<li>아직 보낸 알림톡이 없습니다.</li>';
}
if (!OWNER) { document.querySelectorAll('#f input,#f button').forEach(x => x.disabled = true); $('stat').textContent = '고객 알림톡 설정은 대표만 볼 수 있습니다.'; }
else call('').then(fill).catch(e => { $('stat').textContent = e.message; });
$('copyT').onclick = () => navigator.clipboard.writeText($('tpl').textContent).then(() => { $('copyT').textContent = '복사됨'; setTimeout(() => $('copyT').textContent = '복사', 1500); });
$('f').onsubmit = async e => { e.preventDefault(); $('save').disabled = true;
  try { const d = await call('', { on: $('on').checked, key: $('key').value, secret: $('secret').value, pfId: $('pfId').value, templateId: $('templateId').value, from: $('from').value, sms: $('sms').checked });
    $('key').value = ''; $('secret').value = ''; const all = await call(''); fill(all); say('msg', d.cfg.on ? '저장했습니다. 이제 상담이 들어오면 고객에게 알림톡이 갑니다.' : '저장했습니다. 테스트로 확인한 뒤 "고객 알림톡 보내기"를 켜 주세요.', true); }
  catch (err) { say('msg', err.message, false); } finally { $('save').disabled = false; } };
$('test').onclick = async () => { $('test').disabled = true; say('tmsg', '보내는 중…', true);
  try { const d = await call('/test', { to: $('testTo').value }); say('tmsg', d.message, true); } catch (err) { say('tmsg', err.message + (err.detail ? '\\n(' + err.detail + ')' : ''), false); }
  finally { $('test').disabled = false; } };
</script></body></html>`;
