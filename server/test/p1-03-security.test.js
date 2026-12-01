// P1-03: 서버 보안 설정 검증
// - 프록시 단계 수(TRUST_PROXY_HOPS)를 정하면 X-Forwarded-For 위조로 IP를 바꿀 수 없어야 함
// - 관리자 인증·권한별 API 접근 (로그인 안 함 / 매니저 / 대표 / 다른 사이트)
// - NOTIFY_KEY를 나중에 넣어도 예전에 저장한 비밀값을 읽을 수 있어야 함
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { resetDb, startServer, client, totp, lead } = require('../testlib/helpers');

const OWNER = { email: 'owner@example.test', name: '테스트대표', password: 'Bluesky-7392!' };
const MGR = { email: 'mgr@example.test', name: '테스트매니저', password: 'Greenleaf-4815!' };

// 대표 계정 만들기 → 인증 앱 등록까지 마친 세션
let ownerSecret = '';
async function ownerLogin(base) {
  const c = client(base);
  let r = await c.req('POST', '/api/auth/setup', { setupKey: 'test-setup-key-123456', ...OWNER });
  if (r.status === 409) { r = await c.req('POST', '/api/auth/login', { email: OWNER.email, password: OWNER.password }); }
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  if (r.json.next === 'enroll') {
    const e = await c.req('GET', '/api/auth/enroll');
    ownerSecret = e.json.secret.replace(/\s/g, '');
    const t = await c.req('POST', '/api/auth/totp', { code: totp(ownerSecret) });
    assert.strictEqual(t.status, 200, JSON.stringify(t.json));
  } else if (r.json.next === 'totp') {
    // 같은 30초 번호는 다시 못 씀 → 다음 칸 번호(앞뒤 30초 허용)로 로그인
    const step = Math.floor(Date.now() / 30000) + 1;
    const t = await c.req('POST', '/api/auth/totp', { code: totp(ownerSecret, step) });
    assert.strictEqual(t.status, 200, JSON.stringify(t.json));
  }
  return c;
}

test('TRUST_PROXY_HOPS=1: X-Forwarded-For 앞부분을 바꿔도 같은 IP로 보고 신청 횟수를 제한함', async () => {
  await resetDb();
  const srv = await startServer({ TRUST_PROXY_HOPS: '1' });
  try {
    const codes = [];
    for (let i = 0; i < 7; i++) {
      // 프록시가 붙이는 마지막 값(실제 접속 IP)은 같고, 손님이 보낸 앞부분만 매번 다르게
      const r = await fetch(srv.base + '/api/leads', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `1.2.3.${i}, 203.0.113.9` },
        body: JSON.stringify({ name: '테스트' + i, phone: '010-0000-' + (1000 + i), region: '서울', type: '한식', agreePrivacy: true }) });
      codes.push(r.status);
    }
    assert.deepStrictEqual(codes, [200, 200, 200, 200, 200, 429, 429], srv.logs.join(''));
  } finally { await srv.stop(); }
});

test('관리자 API: 로그인 안 함 401, 다른 사이트 요청 403, 매니저는 대표 전용 기능 403', async () => {
  await resetDb();
  const srv = await startServer();
  try {
    const base = srv.base;
    // 시험 상담 1건
    assert.strictEqual((await lead(base, 1)).status, 200);

    // 로그인 안 함
    const anon = client(base);
    for (const u of ['/api/admin/leads', '/api/admin/staff', '/api/admin/site', '/api/admin/price', '/api/admin/ads', '/api/admin/traffic', '/api/admin/notify', '/api/admin/alimtalk', '/api/admin/logs', '/api/admin/content', '/api/admin/export/leads.csv']) {
      const r = await anon.req('GET', u);
      assert.strictEqual(r.status, 401, `${u} → ${r.status}`);
    }
    const page = await fetch(base + '/manage', { redirect: 'manual' });
    assert.strictEqual(page.status, 302);

    // 대표
    const owner = await ownerLogin(base);
    for (const u of ['/api/admin/leads', '/api/admin/staff', '/api/admin/site', '/api/admin/price', '/api/admin/ads', '/api/admin/traffic', '/api/admin/notify', '/api/admin/alimtalk', '/api/admin/logs', '/api/admin/content']) {
      const r = await owner.req('GET', u);
      assert.strictEqual(r.status, 200, `대표 ${u} → ${r.status} ${r.text.slice(0, 100)}`);
    }
    // 다른 사이트에서 보낸 요청 (쿠키가 있어도 Origin이 다르면 거절)
    const cross = await owner.req('GET', '/api/admin/leads', null, { Origin: 'https://evil.example' });
    assert.strictEqual(cross.status, 403);

    // 매니저 초대 → 링크로 비밀번호 정하기
    const inv = await owner.req('POST', '/api/admin/staff', { name: MGR.name, email: MGR.email, role: 'mgr' });
    assert.strictEqual(inv.status, 200, JSON.stringify(inv.json));
    const t = new URL(inv.json.link).searchParams.get('t');
    const mgr = client(base);
    const set = await mgr.req('POST', '/api/auth/token', { t, password: MGR.password });
    assert.strictEqual(set.status, 200, JSON.stringify(set.json));
    assert.strictEqual(set.json.next, 'done');            // 2단계 '선택' 정책 기본값

    const ok = await mgr.req('GET', '/api/admin/leads');
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(ok.json.leads.length, 0);           // 매니저는 본인 담당 상담만 보임
    assert.strictEqual((await mgr.req('GET', '/api/admin/content')).status, 200);
    for (const u of ['/api/admin/staff', '/api/admin/site', '/api/admin/price', '/api/admin/ads', '/api/admin/traffic', '/api/admin/notify', '/api/admin/alimtalk', '/api/admin/logs', '/api/admin/export/leads.csv', '/api/admin/export/logs.csv']) {
      const r = await mgr.req('GET', u);
      assert.strictEqual(r.status, 403, `매니저 ${u} → ${r.status}`);
    }
    const del = await mgr.req('POST', '/api/admin/leads/delete', { ids: [1] });
    assert.strictEqual(del.status, 403);
    const own = await mgr.req('POST', '/api/admin/staff', { name: '몰래', email: 'x@example.test', role: 'owner' });
    assert.strictEqual(own.status, 403);
    // 매니저가 대표 전용 콘텐츠(자주 묻는 질문)를 보내도 반영되지 않음
    await mgr.req('POST', '/api/admin/content', { faq: [{ q: '매니저가 바꾼 질문', a: '반영되면 안 됨' }] });
    const after = await owner.req('GET', '/api/admin/content');
    assert.ok(!JSON.stringify(after.json.content.faq).includes('매니저가 바꾼 질문'));

    // 로그아웃하면 같은 쿠키로 다시 못 들어옴
    const sid = mgr.cookie;
    await mgr.req('POST', '/api/auth/logout');
    const again = await fetch(base + '/api/admin/leads', { headers: { Cookie: sid, Origin: base } });
    assert.strictEqual(again.status, 401);
  } finally { await srv.stop(); }
});

test('NOTIFY_KEY를 나중에 넣어도 예전에 저장한 메일 앱 비밀번호·알림톡 키를 읽을 수 있음', async () => {
  await resetDb();
  let srv = await startServer();                       // NOTIFY_KEY 없음 (지금 카페24 상태)
  try {
    const owner = await ownerLogin(srv.base);
    const n = await owner.req('POST', '/api/admin/notify', { on: false, preset: 'gmail', user: 'sender@example.test', to: 'to@example.test', pass: 'testapppassword' });
    assert.strictEqual(n.status, 200, JSON.stringify(n.json));
    const a = await owner.req('POST', '/api/admin/alimtalk', { on: false, key: 'TESTKEY12345', secret: 'TESTSECRET123456' });
    assert.strictEqual(a.status, 200, JSON.stringify(a.json));
  } finally { await srv.stop(); }
  srv = await startServer({ NOTIFY_KEY: 'independent-notify-key-for-test-0123456789' });
  try {
    const owner = await ownerLogin(srv.base);
    const n = await owner.req('GET', '/api/admin/notify');
    assert.strictEqual(n.json.cfg.hasPass, true, '예전 메일 앱 비밀번호를 읽지 못함');
    const a = await owner.req('GET', '/api/admin/alimtalk');
    assert.deepStrictEqual([a.json.cfg.hasKey, a.json.cfg.hasSecret], [true, true], '예전 알림톡 키를 읽지 못함');
    // 새로 저장하면 NOTIFY_KEY로 암호화되고, 다시 읽을 수 있음
    const n2 = await owner.req('POST', '/api/admin/notify', { on: false, preset: 'gmail', user: 'sender@example.test', to: 'to@example.test', pass: 'newapppassword' });
    assert.strictEqual(n2.json.cfg.hasPass, true);
  } finally { await srv.stop(); }
});

test('IP를 바꿔 가며 보내도 전체 10분 100건을 넘으면 제한, 대표만 프록시 단계 확인 가능', async () => {
  await resetDb();
  const srv = await startServer();
  try {
    const codes = [];
    for (let i = 0; i < 102; i++) codes.push((await lead(srv.base, i)).status);   // 매번 다른 IP (X-Forwarded-For)
    assert.strictEqual(codes.filter(c => c === 200).length, 100);
    assert.deepStrictEqual(codes.slice(100), [429, 429]);
    const anon = client(srv.base);
    assert.strictEqual((await anon.req('GET', '/api/admin/traffic/ipcheck')).status, 401);
    const owner = await ownerLogin(srv.base);
    const r = await owner.req('GET', '/api/admin/traffic/ipcheck', null, { 'X-Forwarded-For': '198.51.100.7' });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.json.xff, ['198.51.100.7']);
  } finally { await srv.stop(); }
});
