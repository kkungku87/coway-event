// P0-01: DB 초기화 동시 실행 방지
// 새 DB(표 없음)·기존 DB(옛 구조) 모두에서, 서버가 막 켜진 직후 상담 신청이 동시에 몰려도 모두 저장돼야 함
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { resetDb, conn, startServer, lead } = require('../testlib/helpers');

const N = 30;

async function burst(base) {
  const rs = await Promise.all(Array.from({ length: N }, (_, i) => lead(base, i).then(async r => ({ s: r.status, b: await r.text() }))));
  return { ok: rs.filter(r => r.s === 200).length, bad: rs.filter(r => r.s !== 200) };
}

test('새 DB: 서버 시작 직후 동시 상담 신청 30건이 모두 저장됨', async () => {
  await resetDb();
  const srv = await startServer();
  try {
    const { ok, bad } = await burst(srv.base);
    const c = await conn(); const [[{ n }]] = await c.query('SELECT COUNT(*) AS n FROM leads'); await c.end();
    assert.deepStrictEqual({ ok, saved: n, bad: bad.slice(0, 3) }, { ok: N, saved: N, bad: [] }, '서버 로그:\n' + srv.logs.join(''));
  } finally { await srv.stop(); }
});

test('시작할 때 DB가 없어도 서버는 켜지고, DB가 생기면 다음 요청에서 초기화를 다시 시도함', async () => {
  const c0 = await require('mysql2/promise').createConnection({ host: require('../testlib/helpers').DB.host, port: require('../testlib/helpers').DB.port, user: require('../testlib/helpers').DB.user, password: require('../testlib/helpers').DB.password });
  await c0.query('DROP DATABASE IF EXISTS `hiorder_test`');
  const srv = await startServer();
  try {
    const h1 = await fetch(srv.base + '/api/health');
    assert.strictEqual(h1.status, 503);
    const r1 = await lead(srv.base, 900);
    assert.strictEqual(r1.status, 500);                       // DB가 없으니 저장 실패 (서버는 살아 있음)
    await c0.query('CREATE DATABASE `hiorder_test` CHARACTER SET utf8mb4');
    const r2 = await lead(srv.base, 901);
    assert.strictEqual(r2.status, 200, srv.logs.join(''));     // 실패한 초기화를 기억하지 않고 다시 시도
    assert.strictEqual(srv.proc.exitCode, null);
  } finally { await srv.stop(); await c0.end(); }
});

test('기존 DB(옛 leads 표, 새 컬럼 없음): 동시 신청 30건이 모두 저장되고 컬럼이 한 번씩만 추가됨', async () => {
  await resetDb();
  const c = await conn();
  // 2026-11-27 첫 버전 구조 (owner_id·next_at·updated_at·src_from·est 없음)
  await c.query(`CREATE TABLE leads (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    store VARCHAR(60) NOT NULL, phone VARCHAR(20) NOT NULL, region VARCHAR(20) NOT NULL, biz_type VARCHAR(30) NOT NULL,
    tables_cnt SMALLINT UNSIGNED NULL, install_when VARCHAR(30) NULL, products VARCHAR(200) NULL, agree_privacy TINYINT(1) NOT NULL,
    agree_mkt TINYINT(1) NOT NULL DEFAULT 0, landing VARCHAR(500) NULL, referrer VARCHAR(120) NULL, keyword VARCHAR(120) NULL,
    campaign VARCHAR(120) NULL, medium VARCHAR(60) NULL, device VARCHAR(10) NULL, ip VARCHAR(45) NULL, user_agent VARCHAR(300) NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'new', owner VARCHAR(30) NULL, memo TEXT NULL) DEFAULT CHARSET=utf8mb4`);
  await c.query(`INSERT INTO leads (store, phone, region, biz_type, agree_privacy) VALUES ('기존 시험 상담', '010-0000-0000', '서울', '한식', 1)`);
  const srv = await startServer();
  try {
    const { ok, bad } = await burst(srv.base);
    const [[{ n }]] = await c.query('SELECT COUNT(*) AS n FROM leads');
    const [cols] = await c.query(`SELECT COLUMN_NAME AS c, CHARACTER_MAXIMUM_LENGTH AS len FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND COLUMN_NAME IN ('owner_id','next_at','updated_at','src_from','est')`);
    assert.deepStrictEqual({ ok, saved: n, bad: bad.slice(0, 3) }, { ok: N, saved: N + 1, bad: [] }, '서버 로그:\n' + srv.logs.join(''));
    assert.strictEqual(cols.length, 5);
    assert.strictEqual(Number(cols.find(x => x.c === 'src_from').len), 120);
  } finally { await srv.stop(); await c.end(); }
});
