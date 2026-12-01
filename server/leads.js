// 관리자 화면 · 상담 관리 API (/api/admin/leads)
// - 대표: 모든 상담 / 매니저: 본인 담당 상담만
// - 목록·상세에는 전화번호를 가려서 보냄. 전체 번호는 '번호 보기'를 누를 때만 보내고 기록을 남김
// - 엑셀(CSV) 내려받기와 삭제는 대표만, 모두 기록

'use strict';
const express = require('express');

const STATUS = { new: '신규', contact: '연락함', quote: '견적 발송', won: '계약 완료', hold: '보류·종료' };
const mask = p => String(p || '').replace(/^(\d{3})-?(\d{3,4})-?(\d{4})$/, '$1-****-$3');
const fmtPhone = p => String(p || '').replace(/^(\d{3})-?(\d{3,4})-?(\d{4})$/, '$1-$2-$3');

module.exports = function setupLeads(app, pool, { requireAdminApi, audit, ensureLeadsTable }) {
  // 초기화는 한 번만: 동시에 여러 요청이 와도 같은 Promise를 기다림 (실패하면 다음 요청 때 다시 시도)
  let initP = null;
  const ensure = () => initP || (initP = init().catch(err => { initP = null; throw err; }));
  async function init() {
    await ensureLeadsTable();
    const [cols] = await pool.query(`SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leads'`);
    const has = new Set(cols.map(c => c.COLUMN_NAME));
    if (!has.has('owner_id')) await pool.query('ALTER TABLE leads ADD COLUMN owner_id INT UNSIGNED NULL, ADD INDEX idx_owner (owner_id)');
    if (!has.has('next_at')) await pool.query('ALTER TABLE leads ADD COLUMN next_at DATE NULL');
    if (!has.has('updated_at')) await pool.query('ALTER TABLE leads ADD COLUMN updated_at DATETIME NULL');
    if (!has.has('src_from')) await pool.query('ALTER TABLE leads ADD COLUMN src_from VARCHAR(40) NULL');
    if (!has.has('est')) await pool.query('ALTER TABLE leads ADD COLUMN est INT UNSIGNED NULL');
    // '보신 구성'에 직접 구성 대수까지 담기 위해 40 → 120자
    const [len] = await pool.query(`SELECT CHARACTER_MAXIMUM_LENGTH AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND COLUMN_NAME = 'src_from'`);
    if (len[0] && len[0].n < 120) await pool.query('ALTER TABLE leads MODIFY COLUMN src_from VARCHAR(120) NULL');
    await pool.query(`CREATE TABLE IF NOT EXISTS lead_log (
      id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, lead_id INT UNSIGNED NOT NULL, created_at DATETIME NOT NULL,
      who VARCHAR(30) NULL, msg VARCHAR(500) NOT NULL, INDEX idx_lead (lead_id)) DEFAULT CHARSET=utf8mb4`);
  }
  const log = (leadId, who, msg) => pool.execute('INSERT INTO lead_log (lead_id, created_at, who, msg) VALUES (?, ?, ?, ?)', [leadId, new Date(), who, msg.slice(0, 500)]);

  const SELECT = `SELECT l.id, l.created_at, l.store, l.phone, l.region, l.biz_type, l.tables_cnt, l.install_when, l.products, l.agree_mkt,
      l.landing, l.referrer, l.keyword, l.campaign, l.medium, l.device, l.ip, l.status, l.owner_id, a.name AS owner_name,
      DATE_FORMAT(l.next_at, '%Y-%m-%d') AS next_at, l.memo, l.updated_at, l.src_from, l.est
    FROM leads l LEFT JOIN admins a ON a.id = l.owner_id`;
  const isOwner = req => req.admin.role === 'owner';
  const scope = req => isOwner(req) ? { where: '1=1', args: [] } : { where: 'l.owner_id = ?', args: [req.admin.id] };
  const shape = (r, req) => ({
    id: r.id, at: r.created_at, store: r.store, phone: mask(r.phone), region: r.region, type: r.biz_type,
    tables: r.tables_cnt, when: r.install_when, products: r.products ? [r.products] : [], mkt: !!r.agree_mkt,   // 렌탈: '모델코드 · 할인 조건' 한 줄 (금액에 쉼표가 있어 나누지 않음)
    landing: r.landing, ref: r.referrer, kw: r.keyword, camp: r.campaign, medium: r.medium, dev: r.device, ip: isOwner(req) ? r.ip : undefined,
    status: STATUS[r.status] ? r.status : 'new', ownerId: r.owner_id, owner: r.owner_name || '', next: r.next_at || '', memo: r.memo || '',
    src: r.src_from || '', est: r.est || null
  });
  async function findLead(req, id) {
    const s = scope(req);
    const [rows] = await pool.execute(`${SELECT} WHERE l.id = ? AND ${s.where}`, [id, ...s.args]);
    return rows[0] || null;
  }

  const api = express.Router();
  api.use(express.json({ limit: '10kb' }), requireAdminApi);
  const wrap = fn => async (req, res) => {
    try { await ensure(); await fn(req, res); }
    catch (err) { console.error('leads api', err.code || err.message); if (!res.headersSent) res.status(500).json({ ok: false, error: '서버 오류가 생겼습니다. 잠시 후 다시 시도해 주세요.' }); }
  };
  const idOf = req => { const n = Number(req.params.id); return Number.isInteger(n) && n > 0 ? n : 0; };

  // 목록 + 로그인한 사람 정보 + 담당자 목록
  api.get('/', wrap(async (req, res) => {
    const s = scope(req);
    const [rows] = await pool.execute(`${SELECT} WHERE ${s.where} ORDER BY l.id DESC LIMIT 1000`, s.args);
    const [staff] = await pool.query(`SELECT id, name FROM admins WHERE status = 'on' ORDER BY role = 'owner' DESC, name`);
    res.json({ ok: true, me: { id: req.admin.id, name: req.admin.name, email: req.admin.email, role: req.admin.role }, staff, leads: rows.map(r => shape(r, req)) });
  }));

  // 여러 건 한 번에 삭제 (대표만, 되돌릴 수 없음) — '/:id' 보다 먼저 있어야 함
  api.post('/delete', wrap(async (req, res) => {
    if (!isOwner(req)) return res.status(403).json({ ok: false, error: '삭제는 대표만 할 수 있습니다.' });
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(n => Number.isInteger(n) && n > 0))];
    if (!ids.length) return res.status(400).json({ ok: false, error: '삭제할 상담을 골라 주세요.' });
    if (ids.length > 200) return res.status(400).json({ ok: false, error: '한 번에 200건까지 삭제할 수 있습니다.' });
    const marks = ids.map(() => '?').join(',');
    const [rows] = await pool.query(`SELECT id, store FROM leads WHERE id IN (${marks})`, ids);
    if (!rows.length) return res.status(404).json({ ok: false, error: '상담을 찾을 수 없습니다.' });
    const found = rows.map(r => r.id), fm = found.map(() => '?').join(',');
    await pool.query(`DELETE FROM lead_log WHERE lead_id IN (${fm})`, found);
    await pool.query(`DELETE FROM leads WHERE id IN (${fm})`, found);
    audit(req, req.admin, '상담', `상담 ${rows.length}건 삭제: ${rows.map(r => `#${r.id} ${r.store}`).join(', ')}`.slice(0, 300), 1);
    res.json({ ok: true, deleted: rows.length });
  }));

  // 상세 + 진행 기록
  api.get('/:id', wrap(async (req, res) => {
    const r = await findLead(req, idOf(req));
    if (!r) return res.status(404).json({ ok: false, error: '상담을 찾을 수 없습니다.' });
    const [logs] = await pool.execute('SELECT created_at AS t, who, msg FROM lead_log WHERE lead_id = ? ORDER BY id', [r.id]);
    res.json({ ok: true, lead: shape(r, req), log: logs });
  }));

  // 전체 전화번호 보기 (기록 남김)
  api.post('/:id/phone', wrap(async (req, res) => {
    const r = await findLead(req, idOf(req));
    if (!r) return res.status(404).json({ ok: false, error: '상담을 찾을 수 없습니다.' });
    await log(r.id, req.admin.name, '전체 번호 확인');
    audit(req, req.admin, '상담', `전화번호 확인: #${r.id} ${r.store}`, 1);
    res.json({ ok: true, phone: fmtPhone(r.phone) });
  }));

  // 상태·담당·다음 연락일·메모 저장
  api.post('/:id', wrap(async (req, res) => {
    const r = await findLead(req, idOf(req));
    if (!r) return res.status(404).json({ ok: false, error: '상담을 찾을 수 없습니다.' });
    const b = req.body || {}, changes = [], set = {};
    if (b.status !== undefined && b.status !== r.status) {
      if (!STATUS[b.status]) return res.status(400).json({ ok: false, error: '상태 값이 올바르지 않습니다.' });
      set.status = b.status; changes.push(`상태 ${STATUS[r.status] || r.status} → ${STATUS[b.status]}`);
    }
    if (b.ownerId !== undefined) {
      const to = b.ownerId === null || b.ownerId === '' ? null : Number(b.ownerId);
      if (to !== r.owner_id) {
        if (!isOwner(req)) return res.status(403).json({ ok: false, error: '담당자는 대표만 바꿀 수 있습니다.' });
        let name = '없음';
        if (to !== null) { const [a] = await pool.execute(`SELECT name FROM admins WHERE id = ? AND status = 'on'`, [to]); if (!a[0]) return res.status(400).json({ ok: false, error: '담당자를 찾을 수 없습니다.' }); name = a[0].name; }
        set.owner_id = to; changes.push(`담당 ${r.owner_name || '없음'} → ${name}`);
      }
    }
    if (b.next !== undefined && (b.next || '') !== (r.next_at || '')) {
      if (b.next && !/^\d{4}-\d{2}-\d{2}$/.test(b.next)) return res.status(400).json({ ok: false, error: '다음 연락일 형식이 올바르지 않습니다.' });
      set.next_at = b.next || null; changes.push(`다음 연락일 ${b.next || '없음'}`);
    }
    if (typeof b.memo === 'string') {
      const m = b.memo.trim().slice(0, 2000);
      if (m !== (r.memo || '')) { set.memo = m || null; if (m) changes.push(`메모: ${m.length > 80 ? m.slice(0, 80) + '…' : m}`); else changes.push('메모 지움'); }
    }
    if (!changes.length) return res.json({ ok: true, changed: 0 });
    set.updated_at = new Date();
    const keys = Object.keys(set);
    await pool.execute(`UPDATE leads SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`, [...keys.map(k => set[k]), r.id]);
    await log(r.id, req.admin.name, changes.join(' / '));
    audit(req, req.admin, '상담', `상담 수정: #${r.id} ${r.store} · ${changes.join(' / ')}`.slice(0, 300));
    res.json({ ok: true, changed: changes.length });
  }));

  // 삭제 (대표만, 되돌릴 수 없음)
  api.delete('/:id', wrap(async (req, res) => {
    if (!isOwner(req)) return res.status(403).json({ ok: false, error: '삭제는 대표만 할 수 있습니다.' });
    const r = await findLead(req, idOf(req));
    if (!r) return res.status(404).json({ ok: false, error: '상담을 찾을 수 없습니다.' });
    await pool.execute('DELETE FROM lead_log WHERE lead_id = ?', [r.id]);
    await pool.execute('DELETE FROM leads WHERE id = ?', [r.id]);
    audit(req, req.admin, '상담', `상담 삭제: #${r.id} ${r.store} (${r.created_at ? new Date(r.created_at).toISOString().slice(0, 10) : ''} 접수)`, 1);
    res.json({ ok: true });
  }));

  // 엑셀(CSV) 내려받기 (대표만, 전화번호 포함 → 기록)
  app.get('/api/admin/export/leads.csv', requireAdminApi, wrap(async (req, res) => {
    if (!isOwner(req)) return res.status(403).json({ ok: false, error: '내려받기는 대표만 할 수 있습니다.' });
    const [rows] = await pool.query(`${SELECT} ORDER BY l.id DESC`);
    const cell = v => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const kst = d => d ? new Date(d).toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }).slice(0, 16) : '';
    const head = ['번호', '접수', '고객', '연락처', '카테고리', '제품', '약정(년)', '관리 방식', '모델·할인 조건', '마케팅 동의', '상태', '담당', '다음 연락', '메모', '유입 도메인', '검색어', '캠페인', '기기', '신청 위치·요금표', '이후 월 요금', '처음 들어온 주소'];
    const body = rows.map(r => [r.id, kst(r.created_at), r.store, fmtPhone(r.phone), r.region, r.biz_type, r.tables_cnt, r.install_when, r.products, r.agree_mkt ? '예' : '아니오',
      STATUS[r.status] || r.status, r.owner_name, r.next_at, r.memo, r.referrer, r.keyword, r.campaign, r.device, r.src_from, r.est, r.landing].map(cell).join(','));
    audit(req, req.admin, '내려받기', `상담 목록 엑셀 내려받기 (${rows.length}건)`, 1);
    const name = `상담목록_${new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' })}.csv`;
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="leads.csv"; filename*=UTF-8''${encodeURIComponent(name)}` });
    res.send('﻿' + [head.join(','), ...body].join('\r\n'));
  }));

  app.use('/api/admin/leads', api);

  // 새 상담 접수 시 기록 첫 줄
  return { ensure, onCreated: (id, srcLabel) => ensure().then(() => log(id, null, `상담 신청 접수${srcLabel ? ` (${srcLabel})` : ''}`)).catch(() => {}),
    note: (id, msg) => ensure().then(() => log(id, null, msg)).catch(() => {}) };   // 자동 기록 (고객 알림톡 결과 등)
};
