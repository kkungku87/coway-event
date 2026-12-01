// P0-02: 비동기 오류 처리
// DB에 연결할 수 없을 때도 서버 프로세스가 꺼지지 않고, 요청마다 알맞은 오류 응답을 줘야 함
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { resetDb, startServer, lead } = require('../testlib/helpers');

const alive = srv => srv.proc.exitCode === null;
const wait = ms => new Promise(r => setTimeout(r, ms));

test('DB 연결 불가: 페이지·API 요청이 와도 서버가 꺼지지 않음', async () => {
  // 아무것도 없는 포트를 DB로 지정 → 모든 DB 작업이 실패
  const srv = await startServer({ DB_PORT: '1', DB_HOST: '127.0.0.1' });
  try {
    const res = {};
    const hit = async (name, url, opt) => { try { const r = await fetch(srv.base + url, { redirect: 'manual', ...opt }); res[name] = r.status; } catch (e) { res[name] = 'ERR ' + e.cause?.code; } };
    await hit('health', '/api/health');
    await hit('home', '/');
    await hit('login', '/login');
    await hit('manage', '/manage', { headers: { Cookie: 'sid=' + 'a'.repeat(43) } });
    await hit('authState', '/api/auth/state');
    await hit('visit', '/api/v', { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 test' }, body: JSON.stringify({ vid: 'abcdefgh1234' }) });
    res.lead = (await lead(srv.base, 1)).status;
    await wait(300);
    assert.ok(alive(srv), '서버가 꺼짐. 응답: ' + JSON.stringify(res) + '\n로그:\n' + srv.logs.join(''));
    assert.strictEqual(res.health, 503);
    assert.strictEqual(res.home, 200);           // DB가 없어도 원본 홈페이지는 보여 줌
    assert.ok([200, 500, 503].includes(res.login), 'login ' + res.login);   // 로그인 화면은 DB 없이도 원본으로 보여 줌
    assert.ok([500, 503].includes(res.manage), 'manage ' + res.manage);
    assert.strictEqual(res.authState, 500);
    assert.strictEqual(res.lead, 500);
  } finally { await srv.stop(); }
});

test('잘못된 JSON을 보내면 400 JSON 응답 (서버 내부 정보 노출 없음)', async () => {
  await resetDb();
  const srv = await startServer();
  try {
    const r = await fetch(srv.base + '/api/leads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"name": 잘못된' });
    const text = await r.text();
    assert.strictEqual(r.status, 400);
    assert.match(r.headers.get('content-type') || '', /json/);
    assert.doesNotMatch(text, /at \w+ \(|node_modules|SyntaxError/, '응답에 내부 정보가 보임: ' + text.slice(0, 200));
    const big = await fetch(srv.base + '/api/leads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'x'.repeat(20000) }) });
    assert.strictEqual(big.status, 413);
    assert.doesNotMatch(await big.text(), /node_modules|PayloadTooLargeError/);
    assert.ok(alive(srv));
  } finally { await srv.stop(); }
});
