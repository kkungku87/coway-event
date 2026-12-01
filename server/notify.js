// 상담 접수 메일 알림
// - 설정은 관리자 화면(/manage/notify)에서 대표가 직접 입력 → DB settings 테이블에 저장
// - 메일 앱 비밀번호는 암호화해서 저장 (열쇠는 DB 밖 환경변수에서 만듦 → DB만 유출돼서는 풀 수 없음)
// - 알림 메일에는 고객 이름·전화번호를 넣지 않음 (메일 회사로 개인정보가 넘어가지 않게). 내용은 관리자 화면에서 확인.

'use strict';
const crypto = require('crypto');
const express = require('express');
const nodemailer = require('nodemailer');

const PRESETS = {
  gmail: { host: 'smtp.gmail.com', port: 465 },
  naver: { host: 'smtp.naver.com', port: 465 },
  daum:  { host: 'smtp.daum.net',  port: 465 },
  worksmobile: { host: 'smtp.worksmobile.com', port: 465 }
};
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

module.exports = function setupNotify(app, pool, { requireAdmin, requireAdminApi, audit }) {
  let brandOf = async () => '';     // 사이트 설정의 브랜드명 (server.js에서 연결)
  // 암호화 키: NOTIFY_KEY가 있으면 그것으로 저장. 읽을 때는 NOTIFY_KEY → (예전 방식) DB_PASSWORD 순서로 시도해,
  // NOTIFY_KEY를 나중에 넣어도 이미 저장한 앱 비밀번호를 계속 읽을 수 있음 (다시 저장하면 새 키로 바뀜)
  const kdf = s => crypto.createHash('sha256').update('hiorder-notify:' + s).digest();
  const KEYS = [process.env.NOTIFY_KEY && kdf(process.env.NOTIFY_KEY), kdf(process.env.DB_PASSWORD || '')].filter(Boolean), KEY = KEYS[0];
  const enc = t => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', KEY, iv); const d = Buffer.concat([c.update(t, 'utf8'), c.final()]); return [iv, c.getAuthTag(), d].map(b => b.toString('base64')).join('.'); };
  const dec1 = (s, k) => { try { const [iv, tag, d] = s.split('.').map(x => Buffer.from(x, 'base64')); const c = crypto.createDecipheriv('aes-256-gcm', k, iv); c.setAuthTag(tag); return Buffer.concat([c.update(d), c.final()]).toString('utf8'); } catch { return null; } };
  const dec = s => { for (const k of KEYS) { const v = dec1(s, k); if (v !== null) return v; } return null; };

  let initP = null;   // 초기화는 한 번만 (동시 요청은 같은 Promise를 기다림, 실패 시 다음에 재시도)
  const ensure = () => initP || (initP = pool.query(`CREATE TABLE IF NOT EXISTS settings (k VARCHAR(40) PRIMARY KEY, v TEXT NOT NULL, updated_at DATETIME NOT NULL) DEFAULT CHARSET=utf8mb4`)
    .catch(err => { initP = null; throw err; }));
  async function getCfg() {
    await ensure();
    const [r] = await pool.execute('SELECT v FROM settings WHERE k = ?', ['notify']);
    try { return r[0] ? JSON.parse(r[0].v) : null; } catch { return null; }
  }
  const putCfg = async cfg => { await ensure(); await pool.execute('REPLACE INTO settings (k, v, updated_at) VALUES (?, ?, ?)', ['notify', JSON.stringify(cfg), new Date()]); };

  function transport(cfg) {
    const pass = cfg.pass ? dec(cfg.pass) : null;
    if (!pass) throw new Error('앱 비밀번호를 다시 입력해 주세요.');
    return nodemailer.createTransport({ host: cfg.host, port: cfg.port, secure: cfg.port === 465, auth: { user: cfg.user, pass },
      connectionTimeout: 10e3, greetingTimeout: 10e3, socketTimeout: 15e3 });
  }
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const when = d => d.toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit' });

  function leadMail(lead, cfg) {
    const rows = [['접수', when(lead.at)], ['카테고리 · 제품', `${lead.region} · ${lead.bizType}`], ['약정', lead.tables ? lead.tables + '년' : '-'], ['관리 방식', lead.when || '-'],
      ['모델 · 할인 조건', lead.products || '-'], ['유입', [lead.referrer, lead.keyword && `"${lead.keyword}"`, lead.campaign].filter(Boolean).join(' · ') || '-'], ['기기', lead.device || '-']];
    const link = (cfg.site || '') + '/manage';
    return {
      subject: `[상담 접수] ${lead.region} · ${lead.bizType}`,
      text: `새 상담 신청이 들어왔습니다.\n\n${rows.map(r => `${r[0]}: ${r[1]}`).join('\n')}\n\n고객 이름·연락처는 관리자 화면에서 확인하세요: ${link}\n(개인정보 보호를 위해 메일에는 넣지 않습니다)`,
      html: `<div style="font-family:'Malgun Gothic',sans-serif;max-width:480px;color:#1B2432">
<h2 style="font-size:18px;margin:0 0 12px">새 상담 신청이 들어왔습니다</h2>
<table style="border-collapse:collapse;width:100%;font-size:14px">${rows.map(r => `<tr><td style="padding:7px 10px;border-bottom:1px solid #E3E6EB;color:#5B6472;width:96px">${esc(r[0])}</td><td style="padding:7px 10px;border-bottom:1px solid #E3E6EB">${esc(r[1])}</td></tr>`).join('')}</table>
<p style="margin:18px 0"><a href="${esc(link)}" style="display:inline-block;background:#E4002B;color:#fff;text-decoration:none;font-weight:700;padding:11px 18px;border-radius:8px">관리자 화면에서 연락처 보기</a></p>
<p style="font-size:12px;color:#8A93A0">개인정보 보호를 위해 고객 이름·연락처는 메일에 넣지 않습니다.</p></div>`
    };
  }

  async function send(cfg, mail) {
    const brand = await brandOf().catch(() => '');
    await transport(cfg).sendMail({ from: { name: `${brand || '[브랜드명]'} 홈페이지`, address: cfg.user }, to: cfg.to.join(', '), ...mail });
  }
  async function markResult(err) {
    const cfg = await getCfg(); if (!cfg) return;
    cfg.last = { at: new Date().toISOString(), ok: !err, error: err ? String(err.message || err).slice(0, 200) : '' };
    await putCfg(cfg);
  }

  // 상담 저장 직후 호출 (응답을 기다리게 하지 않음)
  function onLead(lead) {
    (async () => {
      const cfg = await getCfg();
      if (!cfg || !cfg.on || !cfg.to?.length) return;
      try { await send(cfg, leadMail(lead, cfg)); await markResult(null); }
      catch (err) { console.error('notify mail failed', err.code || err.message); await markResult(err); }
    })().catch(err => console.error('notify error', err.code || err.message));
  }

  // ── 설정 API (대표만) ──
  const api = express.Router();
  api.use(express.json({ limit: '5kb' }), requireAdminApi, (req, res, next) => req.admin.role === 'owner' ? next() : res.status(403).json({ ok: false, error: '대표만 바꿀 수 있습니다.' }));
  const wrap = fn => (req, res) => fn(req, res).catch(err => { console.error('notify api', err.code || err.message); if (!res.headersSent) res.status(500).json({ ok: false, error: '서버 오류가 생겼습니다.' }); });
  const view = cfg => cfg ? { on: !!cfg.on, preset: cfg.preset, host: cfg.host, port: cfg.port, user: cfg.user, to: cfg.to, hasPass: !!(cfg.pass && dec(cfg.pass)), last: cfg.last || null } : null;

  api.get('/', wrap(async (req, res) => res.json({ ok: true, cfg: view(await getCfg()) })));

  api.post('/', wrap(async (req, res) => {
    const b = req.body || {}, old = await getCfg() || {};
    const preset = PRESETS[b.preset] ? b.preset : 'custom';
    const host = preset === 'custom' ? String(b.host || '').trim().toLowerCase() : PRESETS[preset].host;
    const port = preset === 'custom' ? Number(b.port) : PRESETS[preset].port;
    const user = String(b.user || '').trim();
    const to = String(b.to || '').split(/[,\s;]+/).map(s => s.trim()).filter(Boolean);
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) return res.status(400).json({ ok: false, error: '메일 서버 주소를 확인해 주세요.' });
    if (![465, 587].includes(port)) return res.status(400).json({ ok: false, error: '포트는 465 또는 587만 쓸 수 있습니다.' });
    if (!EMAIL.test(user) || user.length > 120) return res.status(400).json({ ok: false, error: '보내는 메일 주소를 확인해 주세요.' });
    if (!to.length || to.length > 5 || !to.every(t => EMAIL.test(t) && t.length <= 120)) return res.status(400).json({ ok: false, error: '받는 메일은 1~5개, 쉼표로 나눠 입력해 주세요.' });
    const pass = typeof b.pass === 'string' ? b.pass.replace(/\s/g, '') : '';
    if (pass.length > 200) return res.status(400).json({ ok: false, error: '앱 비밀번호가 너무 깁니다.' });
    if (!pass && !old.pass) return res.status(400).json({ ok: false, error: '앱 비밀번호를 입력해 주세요.' });
    const cfg = { on: b.on !== false, preset, host, port, user, to, pass: pass ? enc(pass) : old.pass, site: `${req.protocol}://${req.get('host')}`, last: old.last || null };
    await putCfg(cfg);
    audit(req, req.admin, '설정', `상담 알림 메일 설정 변경 (${cfg.on ? '켜짐' : '꺼짐'}, 받는 곳 ${to.length}곳${pass ? ', 앱 비밀번호 변경' : ''})`, pass ? 1 : 0);
    res.json({ ok: true, cfg: view(cfg) });
  }));

  api.post('/test', wrap(async (req, res) => {
    const cfg = await getCfg();
    if (!cfg) return res.status(400).json({ ok: false, error: '먼저 설정을 저장해 주세요.' });
    const sample = { at: new Date(), region: '정수기', bizType: '아이콘 정수기 3', tables: 7, when: '자가관리', products: 'CP-7220N · 12개월 월 1만원 월 10,000원', referrer: '테스트', device: 'PC' };
    const mail = leadMail(sample, cfg);
    try {
      await send(cfg, { ...mail, subject: '[테스트] ' + mail.subject });
      await markResult(null); audit(req, req.admin, '설정', '상담 알림 테스트 메일 발송 성공');
      res.json({ ok: true, message: `${cfg.to.join(', ')} 으로 테스트 메일을 보냈습니다. 받은편지함(또는 스팸함)을 확인해 주세요.` });
    } catch (err) {
      await markResult(err); audit(req, req.admin, '설정', '상담 알림 테스트 메일 실패');
      const m = String(err.message || '');
      const hint = /auth|535|534|login|credentials|Username and Password/i.test(m) ? '메일 주소나 앱 비밀번호가 맞지 않습니다. 일반 로그인 비밀번호가 아니라 "앱 비밀번호"를 넣어야 합니다.'
        : /timeout|ETIMEDOUT|ECONNREFUSED|ENOTFOUND/i.test(m) ? '메일 서버에 연결하지 못했습니다. 메일 서비스 종류와 SMTP 사용 설정을 확인해 주세요.' : '메일을 보내지 못했습니다.';
      res.status(400).json({ ok: false, error: hint, detail: m.slice(0, 160) });
    }
  }));
  app.use('/api/admin/notify', api);

  // ── 설정 화면 ──
  app.get('/manage/notify', (req, res, next) => { res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' }); next(); }, requireAdmin, (req, res) => {
    res.type('html').send(PAGE.replace('{{NAME}}', esc(req.admin.name)).replace('{{OWNER}}', req.admin.role === 'owner' ? '1' : ''));
  });

  return { onLead, useBrand: fn => { brandOf = fn; } };
};

const PAGE = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>상담 알림 설정</title>
<style>
*{box-sizing:border-box}body{font-family:Pretendard,-apple-system,"Malgun Gothic",sans-serif;margin:0;background:#F5F6F8;color:#1B2432}
header{background:#1B2432;color:#fff;padding:14px 20px;font-weight:800;display:flex;align-items:center;gap:12px}header a{color:#fff;opacity:.8;font-weight:500;font-size:13px;text-decoration:none}
main{padding:20px 16px;max-width:640px;margin:0 auto}.card{background:#fff;border:1px solid #E3E6EB;border-radius:14px;padding:20px;margin-bottom:14px}
h2{font-size:17px;margin:0 0 6px}p.d{font-size:13.5px;color:#5B6472;margin:0 0 16px;line-height:1.6}
label.l{display:block;font-size:13px;font-weight:700;margin:14px 0 6px}input[type=text],input[type=email],input[type=password],input[type=number]{width:100%;height:44px;border:1px solid #D5D9E0;border-radius:9px;padding:0 12px;font:inherit;font-size:15px}
input:focus{outline:2px solid #E4002B33;border-color:#E4002B}.seg{display:flex;flex-wrap:wrap;gap:6px}.seg label{border:1px solid #D5D9E0;border-radius:999px;padding:8px 13px;font-size:13.5px;cursor:pointer}
.seg input{display:none}.seg input:checked+span{color:#E4002B;font-weight:700}.seg label:has(input:checked){border-color:#E4002B;background:#FFF1F3}
.row{display:flex;gap:8px}.row>*{flex:1}.sw{display:flex;align-items:center;gap:8px;font-weight:700;font-size:14px}
.btns{display:flex;gap:8px;margin-top:18px;flex-wrap:wrap}button{height:44px;border-radius:9px;padding:0 18px;font:inherit;font-weight:700;font-size:14.5px;cursor:pointer;border:1px solid #D5D9E0;background:#fff}
button.p{background:#E4002B;border-color:#E4002B;color:#fff}button:disabled{opacity:.5;cursor:default}
.msg{white-space:pre-line;margin-top:14px;padding:11px 13px;border-radius:9px;font-size:13.5px;line-height:1.55;display:none}.msg.ok{display:block;background:#E8F5EC;color:#1E6B34}.msg.err{display:block;background:#FDECEE;color:#A1001F}
.guide{font-size:13.5px;line-height:1.7;color:#3A4350}.guide ol{padding-left:20px;margin:6px 0}.guide b{color:#1B2432}.hint{font-size:12.5px;color:#8A93A0;margin-top:5px}
.stat{font-size:13px;color:#5B6472}.stat b.ok{color:#1E8E3E}.stat b.err{color:#E4002B}
</style></head><body>
<header>상담 알림 설정<span style="margin-left:auto"></span><a href="/manage/alimtalk">고객 알림톡</a><a href="/manage">‹ 상담 목록</a></header>
<main>
<div class="card"><h2>상담이 들어오면 메일로 알려 드립니다</h2>
<p class="d">고객이 홈페이지에서 상담을 신청하면 카테고리·제품·약정 조건을 메일로 바로 보냅니다. <b>고객 이름과 전화번호는 메일에 넣지 않습니다</b> (개인정보 보호). 메일의 버튼을 누르면 관리자 화면에서 확인할 수 있습니다.</p>
<div class="stat" id="stat"></div></div>

<form class="card" id="f" autocomplete="off">
<div class="sw"><input type="checkbox" id="on" checked> <label for="on">알림 메일 보내기</label></div>
<label class="l">보내는 메일 서비스</label>
<div class="seg" id="presets">
<label><input type="radio" name="preset" value="gmail" checked><span>Gmail·구글 워크스페이스</span></label>
<label><input type="radio" name="preset" value="naver"><span>네이버 메일</span></label>
<label><input type="radio" name="preset" value="worksmobile"><span>네이버 웍스</span></label>
<label><input type="radio" name="preset" value="daum"><span>다음·카카오 메일</span></label>
<label><input type="radio" name="preset" value="custom"><span>기타 (직접 입력)</span></label></div>
<div class="row" id="custom" hidden><div><label class="l" for="host">SMTP 서버</label><input type="text" id="host" placeholder="smtp.example.com"></div><div style="flex:.5"><label class="l" for="port">포트</label><input type="number" id="port" value="465"></div></div>
<div class="guide card" id="guide" style="margin:14px 0 0;background:#FAFBFC"></div>
<label class="l" for="user">보내는 메일 주소 (로그인 아이디)</label><input type="email" id="user" placeholder="name@company.com">
<label class="l" for="pass">앱 비밀번호</label><input type="password" id="pass" autocomplete="new-password" placeholder="메일 로그인 비밀번호가 아닌 '앱 비밀번호'">
<div class="hint" id="passHint">암호화해서 저장하며, 저장한 뒤에는 다시 보여 주지 않습니다.</div>
<label class="l" for="to">받는 메일 (여러 개면 쉼표로, 최대 5개)</label><input type="text" id="to" placeholder="대표 메일, 직원 메일">
<div class="hint">보내는 주소와 같아도 됩니다. 휴대폰 메일 앱 알림을 켜 두면 바로 확인할 수 있습니다.</div>
<div class="btns"><button class="p" type="submit" id="save">저장</button><button type="button" id="test">테스트 메일 보내기</button></div>
<div class="msg" id="msg"></div>
</form>
</main>
<script>
const OWNER = '{{OWNER}}' === '1';
const $ = id => document.getElementById(id);
const GUIDE = {
  gmail: '<b>Gmail 앱 비밀번호 만드는 법</b><ol><li>구글 계정 → 보안 → <b>2단계 인증</b>을 켭니다 (이미 켜져 있으면 건너뜀)</li><li>구글 계정 검색창에 <b>"앱 비밀번호"</b> 검색 → 이름에 "홈페이지 알림" 입력 → 만들기</li><li>나오는 <b>16자리</b>를 아래 "앱 비밀번호"에 붙여넣기</li></ol>',
  naver: '<b>네이버 메일 설정법</b><ol><li>네이버 메일 → 환경설정 → <b>POP3/IMAP 설정</b> → IMAP/SMTP 사용 <b>"사용함"</b></li><li>네이버 내정보 → 보안설정 → 2단계 인증 → <b>애플리케이션 비밀번호</b> 생성</li><li>생성된 비밀번호를 아래에 붙여넣기 (2단계 인증을 안 쓰면 네이버 비밀번호)</li></ol>',
  worksmobile: '<b>네이버 웍스 설정법</b><ol><li>웍스 메일 → 환경설정 → <b>IMAP/SMTP 사용</b> 켜기 (관리자가 허용해야 할 수 있음)</li><li>내 정보 → 보안 → <b>외부 앱 비밀번호</b> 생성</li><li>생성된 비밀번호를 아래에 붙여넣기</li></ol>',
  daum: '<b>다음·카카오 메일 설정법</b><ol><li>다음 메일 → 환경설정 → <b>IMAP/SMTP</b> → 사용함</li><li>카카오 계정 → 보안 → 2단계 인증 → <b>앱 비밀번호</b> 생성</li><li>생성된 비밀번호를 아래에 붙여넣기</li></ol>',
  custom: '<b>기타 메일</b><ol><li>메일 회사(카페24 메일, 하이웍스 등) 안내에서 <b>SMTP 서버 주소와 포트</b>를 확인해 입력</li><li>보안(SSL) 포트 465 또는 587을 사용</li></ol>'
};
const preset = () => document.querySelector('[name=preset]:checked').value;
function syncPreset(){ $('guide').innerHTML = GUIDE[preset()]; $('custom').hidden = preset() !== 'custom'; }
document.querySelectorAll('[name=preset]').forEach(r => r.onchange = syncPreset); syncPreset();
function say(t, ok){ $('msg').className = 'msg ' + (ok ? 'ok' : 'err'); $('msg').textContent = t; }
async function call(path, body){
  const r = await fetch('/api/admin/notify' + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const d = await r.json().catch(() => ({ ok: false, error: '서버에 연결할 수 없습니다.' }));
  if (r.status === 401) { location.href = '/login?reason=idle'; throw new Error(d.error); }
  if (!d.ok) { const e = new Error(d.error); e.detail = d.detail; throw e; }
  return d;
}
function fill(c){
  const st = $('stat');
  if (!c) { st.innerHTML = '아직 설정하지 않았습니다. 아래에서 설정한 뒤 <b>테스트 메일</b>로 확인해 주세요.'; return; }
  $('on').checked = c.on; const p = document.querySelector('[name=preset][value="' + c.preset + '"]'); if (p) p.checked = true; syncPreset();
  $('host').value = c.host || ''; $('port').value = c.port || 465; $('user').value = c.user || ''; $('to').value = (c.to || []).join(', ');
  $('pass').placeholder = c.hasPass ? '저장되어 있음 (바꿀 때만 입력)' : "메일 로그인 비밀번호가 아닌 '앱 비밀번호'";
  const last = c.last ? new Date(c.last.at).toLocaleString('ko-KR') : '';
  st.innerHTML = '현재 상태: <b class="' + (c.on ? 'ok' : 'err') + '">' + (c.on ? '알림 켜짐' : '알림 꺼짐') + '</b>' + (c.last ? ' · 마지막 발송 ' + last + ' <b class="' + (c.last.ok ? 'ok">성공' : 'err">실패') + '</b>' : '');
  if (c.last && !c.last.ok) { const s = document.createElement('div'); s.style.marginTop = '6px'; s.textContent = '실패 이유: ' + c.last.error; st.appendChild(s); }
}
if (!OWNER) { document.querySelectorAll('#f input,#f button').forEach(x => x.disabled = true); say('알림 설정은 대표만 바꿀 수 있습니다.', false); }
else call('').then(d => fill(d.cfg)).catch(e => say(e.message, false));
$('f').onsubmit = async e => { e.preventDefault(); $('save').disabled = true;
  try { const d = await call('', { on: $('on').checked, preset: preset(), host: $('host').value, port: Number($('port').value), user: $('user').value, pass: $('pass').value, to: $('to').value });
    $('pass').value = ''; fill(d.cfg); say('저장했습니다. "테스트 메일 보내기"로 실제로 오는지 확인해 주세요.', true); }
  catch (err) { say(err.message, false); } finally { $('save').disabled = false; } };
$('test').onclick = async () => { $('test').disabled = true; say('보내는 중… (최대 20초)', true);
  try { const d = await call('/test', {}); say(d.message, true); } catch (err) { say(err.message + (err.detail ? '\\n(' + err.detail + ')' : ''), false); }
  finally { $('test').disabled = false; call('').then(d => fill(d.cfg)).catch(() => {}); } };
</script></body></html>`;
