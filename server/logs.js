// 관리자 화면 · 기록 API (/api/admin/logs) — 대표만, 읽기 전용
// - 기록(audit_log)은 화면에서 수정·삭제할 수 없음 (개인정보처리시스템 접속기록: 최소 1년 보관)
// - 기록을 보거나 내려받는 것도 다시 기록에 남음

'use strict';
const express = require('express');

module.exports = function setupLogs(app, pool, { requireAdminApi, audit, ensure }) {
  const ownerOnly = (req, res, next) => req.admin.role === 'owner' ? next() : res.status(403).json({ ok: false, error: '기록은 대표만 볼 수 있습니다.' });
  const api = express.Router();
  api.use(requireAdminApi, ownerOnly);
  const wrap = fn => async (req, res) => {
    try { await ensure(); await fn(req, res); }
    catch (err) { console.error('logs api', err.code || err.message); if (!res.headersSent) res.status(500).json({ ok: false, error: '서버 오류가 생겼습니다. 잠시 후 다시 시도해 주세요.' }); }
  };
  // 기간: 1=오늘(한국 시간 0시부터), 7·30일, 0=전체
  function since(days) {
    if (!days) return new Date(0);
    const kstNow = new Date(Date.now() + 9 * 3600e3);                 // 한국 시간 기준 오늘 0시
    const midnight = Date.UTC(kstNow.getUTCFullYear(), kstNow.getUTCMonth(), kstNow.getUTCDate()) - 9 * 3600e3;
    return days === 1 ? new Date(midnight) : new Date(Date.now() - days * 864e5);
  }
  const daysOf = req => [0, 1, 7, 30, 90, 365].includes(Number(req.query.days)) ? Number(req.query.days) : 7;

  api.get('/', wrap(async (req, res) => {
    const from = since(daysOf(req));
    const [rows] = await pool.execute('SELECT id, created_at AS t, who, cat, msg, flag, ip FROM audit_log WHERE created_at >= ? ORDER BY id DESC LIMIT 3000', [from]);
    const week = new Date(Date.now() - 7 * 864e5);
    const [[sum]] = await pool.execute(`SELECT
        SUM(msg LIKE '전화번호 확인%') AS phone,
        SUM(cat = '내려받기') AS dl,
        SUM(cat = '로그인' AND flag = 1) AS fail,
        SUM(cat = '직원·보안' AND flag = 1) AS sec
      FROM audit_log WHERE created_at >= ?`, [week]);
    const [[{ total, first }]] = await pool.query('SELECT COUNT(*) AS total, MIN(created_at) AS first FROM audit_log');
    res.json({ ok: true, rows, capped: rows.length === 3000, total, first,
      week: { phone: Number(sum.phone || 0), dl: Number(sum.dl || 0), fail: Number(sum.fail || 0), sec: Number(sum.sec || 0) } });
  }));

  // 엑셀(CSV) 내려받기
  app.get('/api/admin/export/logs.csv', requireAdminApi, ownerOnly, wrap(async (req, res) => {
    const days = daysOf(req), from = since(days);
    const [rows] = await pool.execute('SELECT created_at, who, cat, msg, flag, ip FROM audit_log WHERE created_at >= ? ORDER BY id DESC', [from]);
    const cell = v => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const kst = d => new Date(d).toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' });
    const body = rows.map(r => [kst(r.created_at), r.who || '(로그인 전)', r.cat, r.msg, r.flag ? '주의' : '', r.ip].map(cell).join(','));
    audit(req, req.admin, '내려받기', `기록 내려받기 (${days ? days === 1 ? '오늘' : days + '일' : '전체'}, ${rows.length}건)`, 1);
    const name = `관리자기록_${new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' })}.csv`;
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="logs.csv"; filename*=UTF-8''${encodeURIComponent(name)}` });
    res.send('﻿' + [['시각', '사람', '분류', '내용', '주의', '접속 IP'].join(','), ...body].join('\r\n'));
  }));

  app.use('/api/admin/logs', api);
};
