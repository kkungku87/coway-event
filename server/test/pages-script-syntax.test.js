// 화면 파일 안 <script> 문법 검사 (홈페이지·로그인·완료·방침·약관·관리자)
// 실행하지는 않고 문법만 확인 (오타 하나로 화면 전체 스크립트가 멈추는 것을 막기 위함)
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const FILES = ['index.html', 'login.html', 'thanks.html', 'privacy.html', 'terms.html', 'server/views/manage.html'];

for (const f of FILES) {
  test(`${f}: 인라인 스크립트 문법`, () => {
    const html = fs.readFileSync(path.join(ROOT, f), 'utf8');
    const re = /<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi;
    let m, n = 0;
    while ((m = re.exec(html))) {
      const attrs = m[1] || '', code = m[2];
      if (/\ssrc=/i.test(attrs) || /type=["']?(application\/(ld\+)?json|text\/template)/i.test(attrs) || !code.trim()) continue;
      n++;
      const line = html.slice(0, m.index).split('\n').length;
      try { new vm.Script(code, { filename: `${f}:${line}` }); }
      catch (e) { assert.fail(`${f} ${line}행 스크립트 문법 오류: ${e.message}`); }
    }
    assert.ok(n > 0 || /privacy|terms/.test(f), `${f}에서 스크립트를 찾지 못함`);
  });
}
