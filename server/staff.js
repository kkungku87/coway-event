// 관리자 화면 · 직원 계정 API (/api/admin/staff) — 대표만
// - 초대: 계정을 '초대 대기'로 만들고 24시간짜리 링크를 돌려줌 (대표가 카톡·문자로 전달)
// - 비밀번호 재설정 링크, 인증 앱(2단계) 초기화, 권한 변경, 퇴사 처리(정지 + 상담 인계), 다시 사용, 삭제
// - 대표는 최소 1명 남아야 하고, 자기 자신의 권한·정지·삭제는 할 수 없음 (스스로 잠기는 사고 방지)

'use strict';
const express = require('express');

const ROLE = { owner: '대표', mgr: '매니저' };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OPEN = `status NOT IN ('won', 'hold')`;

module.exports = function setupStaff(app, pool, { requireAdminApi, audit, ensure, issueToken, newTotpSecret, TOKEN_MS, ensureLeads, getPolicy, setPolicy }) {
  const api = express.Router();
  api.use(express.json({ limit: '5kb' }), requireAdminApi, (req, res, next) =>
    req.admin.role === 'owner' ? next() : res.status(403).json({ ok: false, error: '직원 계정은 대표만 관리할 수 있습니다.' }));
  const wrap = fn => async (req, res) => {
    try { await ensure(); await ensureLeads(); await fn(req, res); }
    catch (err) { console.error('staff api', err.code || err.message); if (!res.headersSent) res.status(500).json({ ok: false, error: '서버 오류가 생겼습니다. 잠시 후 다시 시도해 주세요.' }); }
  };
  const link = (req, t) => `${req.protocol}://${req.get('host')}/login?t=${t}`;
  const ownersOn = async () => { const [[{ n }]] = await pool.query(`SELECT COUNT(*) AS n FROM admins WHERE role = 'owner' AND status = 'on'`); return n; };
  async function target(req, res) {
    const id = Number(req.params.id);
    const [[a]] = await pool.execute('SELECT * FROM admins WHERE id = ?', [Number.isInteger(id) ? id : 0]);
    if (!a) { res.status(404).json({ ok: false, error: '계정을 찾을 수 없습니다.' }); return null; }
    return a;
  }
  const notSelf = (req, res, a, what) => { if (a.id === req.admin.id) { res.status(400).json({ ok: false, error: `본인 계정은 ${what}할 수 없습니다. 다른 대표에게 요청해 주세요.` }); return false; } return true; };
  const leadLog = (id, who, msg) => pool.execute('INSERT INTO lead_log (lead_id, created_at, who, msg) VALUES (?, ?, ?, ?)', [id, new Date(), who, msg.slice(0, 500)]);

  // 진행 중 상담을 다른 직원에게 넘김 (to가 없으면 담당 없음으로)
  async function handOver(req, a, toId, why) {
    let toName = '없음';
    if (toId) {
      const [[t]] = await pool.execute(`SELECT id, name FROM admins WHERE id = ? AND status = 'on'`, [toId]);
      if (!t || t.id === a.id) throw Object.assign(new Error('bad'), { user: '넘겨받을 직원을 다시 골라 주세요.' });
      toName = t.name;
    }
    const [rows] = await pool.execute(`SELECT id FROM leads WHERE owner_id = ? AND ${OPEN}`, [a.id]);
    if (rows.length) {
      await pool.execute(`UPDATE leads SET owner_id = ?, updated_at = ? WHERE owner_id = ? AND ${OPEN}`, [toId || null, new Date(), a.id]);
      for (const r of rows) await leadLog(r.id, req.admin.name, `담당 ${a.name} → ${toName} (${why} 인계)`);
    }
    return { n: rows.length, toName };
  }

  // 목록
  api.get('/', wrap(async (req, res) => {
    const [rows] = await pool.query(`SELECT a.id, a.name, a.email, a.role, a.status, a.totp_on, a.last_login, a.created_at, a.locked_until,
        (SELECT COUNT(*) FROM leads l WHERE l.owner_id = a.id AND l.${OPEN}) AS open_leads,
        (SELECT MAX(t.expires_at) FROM admin_tokens t WHERE t.admin_id = a.id) AS link_until
      FROM admins a ORDER BY FIELD(a.status, 'on', 'wait', 'off'), a.id`);
    res.json({ ok: true, me: req.admin.id, require2fa: (await getPolicy()).require2fa, staff: rows.map(r => ({
      id: r.id, name: r.name, email: r.email, role: r.role, status: r.status, totp: !!r.totp_on, last: r.last_login, created: r.created_at,
      locked: !!(r.locked_until && new Date(r.locked_until) > new Date()), open: Number(r.open_leads), linkUntil: r.link_until
    })) });
  }));

  // 2단계 인증 정책: 필수 / 선택
  api.post('/policy', wrap(async (req, res) => {
    const want = req.body.require2fa === true, old = (await getPolicy()).require2fa;
    if (want === old) return res.json({ ok: true, require2fa: want });
    await setPolicy({ require2fa: want });
    audit(req, req.admin, '직원·보안', `2단계 인증 정책 변경: ${old ? '필수' : '선택'} → ${want ? '필수' : '선택'}`, 1);
    res.json({ ok: true, require2fa: want });
  }));

  // 초대
  api.post('/', wrap(async (req, res) => {
    const name = String(req.body.name || '').trim().slice(0, 30), email = String(req.body.email || '').trim().toLowerCase(), role = req.body.role === 'owner' ? 'owner' : 'mgr';
    if (!name) return res.status(400).json({ ok: false, error: '이름을 입력해 주세요.' });
    if (!EMAIL.test(email) || email.length > 120) return res.status(400).json({ ok: false, error: '이메일 형식을 확인해 주세요.' });
    const [[dup]] = await pool.execute('SELECT name, email FROM admins WHERE email = ? OR name = ?', [email, name]);
    if (dup) return res.status(409).json({ ok: false, error: dup.email === email ? '이미 등록된 이메일입니다.' : '같은 이름의 직원이 있습니다. 구분되는 이름을 써 주세요 (예: 김민수B).' });
    const [r] = await pool.execute(`INSERT INTO admins (email, name, role, pw_hash, totp_secret, status, created_at) VALUES (?, ?, ?, '!', ?, 'wait', ?)`,
      [email, name, role, newTotpSecret(), new Date()]);
    const t = await issueToken(r.insertId, 'invite');
    audit(req, req.admin, '직원·보안', `직원 초대: ${name} (${ROLE[role]})`, role === 'owner' ? 1 : 0);
    res.json({ ok: true, link: link(req, t), hours: TOKEN_MS / 3600e3 });
  }));

  // 초대 링크 다시 만들기 / 비밀번호 재설정 링크
  api.post('/:id/link', wrap(async (req, res) => {
    const a = await target(req, res); if (!a) return;
    if (a.status === 'off') return res.status(400).json({ ok: false, error: '정지된 계정입니다. 먼저 [다시 사용]을 눌러 주세요.' });
    const kind = a.status === 'wait' ? 'invite' : 'reset';
    const t = await issueToken(a.id, kind);
    audit(req, req.admin, '직원·보안', kind === 'invite' ? `초대 링크 다시 만들기: ${a.name}` : `비밀번호 재설정 링크 만들기: ${a.name}`, 1);
    res.json({ ok: true, link: link(req, t), kind, hours: TOKEN_MS / 3600e3 });
  }));

  // 인증 앱(2단계) 초기화: 다음 로그인 때 새 휴대폰으로 다시 등록
  api.post('/:id/reset-2fa', wrap(async (req, res) => {
    const a = await target(req, res); if (!a) return;
    if (!notSelf(req, res, a, '2단계 인증 초기화')) return;
    await pool.execute('UPDATE admins SET totp_on = 0, totp_secret = ?, totp_last = 0, fails = 0, locked_until = NULL WHERE id = ?', [newTotpSecret(), a.id]);
    await pool.execute('DELETE FROM admin_sessions WHERE admin_id = ?', [a.id]);
    audit(req, req.admin, '직원·보안', `2단계 인증 초기화: ${a.name}`, 1);
    res.json({ ok: true });
  }));

  // 잠금 풀기
  api.post('/:id/unlock', wrap(async (req, res) => {
    const a = await target(req, res); if (!a) return;
    await pool.execute('UPDATE admins SET fails = 0, locked_until = NULL WHERE id = ?', [a.id]);
    audit(req, req.admin, '직원·보안', `로그인 잠금 해제: ${a.name}`);
    res.json({ ok: true });
  }));

  // 권한 변경
  api.post('/:id/role', wrap(async (req, res) => {
    const a = await target(req, res); if (!a) return;
    if (!notSelf(req, res, a, '권한 변경')) return;
    const role = req.body.role === 'owner' ? 'owner' : 'mgr';
    if (role === a.role) return res.json({ ok: true });
    if (a.role === 'owner' && a.status === 'on' && await ownersOn() <= 1) return res.status(400).json({ ok: false, error: '대표는 최소 1명 있어야 합니다.' });
    await pool.execute('UPDATE admins SET role = ? WHERE id = ?', [role, a.id]);
    audit(req, req.admin, '직원·보안', `권한 변경: ${a.name} ${ROLE[a.role]} → ${ROLE[role]}`, 1);
    res.json({ ok: true });
  }));

  // 퇴사 처리 (정지) · 초대 취소
  api.post('/:id/off', wrap(async (req, res) => {
    const a = await target(req, res); if (!a) return;
    if (!notSelf(req, res, a, '정지')) return;
    if (a.status === 'wait') {
      await pool.execute('DELETE FROM admin_tokens WHERE admin_id = ?', [a.id]);
      await pool.execute('DELETE FROM admins WHERE id = ?', [a.id]);
      audit(req, req.admin, '직원·보안', `초대 취소: ${a.name}`);
      return res.json({ ok: true });
    }
    if (a.role === 'owner' && a.status === 'on' && await ownersOn() <= 1) return res.status(400).json({ ok: false, error: '대표는 최소 1명 있어야 합니다.' });
    let h;
    try { h = await handOver(req, a, req.body.to ? Number(req.body.to) : null, '퇴사'); } catch (e) { if (e.user) return res.status(400).json({ ok: false, error: e.user }); throw e; }
    await pool.execute(`UPDATE admins SET status = 'off' WHERE id = ?`, [a.id]);
    await pool.execute('DELETE FROM admin_sessions WHERE admin_id = ?', [a.id]);
    await pool.execute('DELETE FROM admin_tokens WHERE admin_id = ?', [a.id]);
    audit(req, req.admin, '직원·보안', `퇴사 처리(정지): ${a.name}${h.n ? ` · 상담 ${h.n}건 ${h.toName}에게 인계` : ''}`, 1);
    res.json({ ok: true, moved: h.n, to: h.toName });
  }));

  // 다시 사용
  api.post('/:id/on', wrap(async (req, res) => {
    const a = await target(req, res); if (!a) return;
    if (a.status !== 'off') return res.json({ ok: true });
    await pool.execute(`UPDATE admins SET status = 'on', fails = 0, locked_until = NULL WHERE id = ?`, [a.id]);
    audit(req, req.admin, '직원·보안', `계정 정지 해제: ${a.name}`, 1);
    res.json({ ok: true });
  }));

  // 삭제 (매니저만, 되돌릴 수 없음. 기록은 이름으로 남음)
  api.delete('/:id', wrap(async (req, res) => {
    const a = await target(req, res); if (!a) return;
    if (!notSelf(req, res, a, '삭제')) return;
    if (a.role === 'owner') return res.status(400).json({ ok: false, error: '대표 계정은 삭제할 수 없습니다. 먼저 매니저로 바꾸거나 정지해 주세요.' });
    if (String(req.body.confirm || '').trim() !== a.name) return res.status(400).json({ ok: false, error: '확인용 이름이 일치하지 않습니다.' });
    let h;
    try { h = await handOver(req, a, req.body.to ? Number(req.body.to) : null, '계정 삭제'); } catch (e) { if (e.user) return res.status(400).json({ ok: false, error: e.user }); throw e; }
    await pool.execute('UPDATE leads SET owner_id = NULL WHERE owner_id = ?', [a.id]);        // 끝난 상담의 담당 표시도 정리
    await pool.execute('DELETE FROM admin_sessions WHERE admin_id = ?', [a.id]);
    await pool.execute('DELETE FROM admin_tokens WHERE admin_id = ?', [a.id]);
    await pool.execute('DELETE FROM admins WHERE id = ?', [a.id]);
    audit(req, req.admin, '직원·보안', `계정 삭제: ${a.name} (${a.email})${h.n ? ` · 상담 ${h.n}건 ${h.toName}에게 인계` : ''} · 기록은 보존`, 1);
    res.json({ ok: true, moved: h.n, to: h.toName });
  }));

  app.use('/api/admin/staff', api);
};
