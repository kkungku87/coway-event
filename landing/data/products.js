/* 코웨이 이벤트 페이지 · 제품·요금 데이터 (홈페이지와 서버가 함께 씀)
   - 요금: 파트너 요금표 '약정할인가'(VAT 포함). 수수료는 절대 넣지 않음
   - promo.kind: 'tenk' 할인 기간 월 1만원 / 'half' 반값 / 'none' 할인 없음
   - promo.months: {약정년수: 할인 개월}, care: {관리방식: {약정년수: 월요금}}
   - 매월 요금표가 바뀌면 이 파일만 바꾸면 홈페이지·상담 접수 금액이 함께 바뀝니다 */
(function (data) {
  const won = n => Number(n).toLocaleString('ko-KR') + '원';
  // 금액 계산: 홈페이지 화면과 서버 저장이 모두 이 함수 하나를 씀
  function quote(m, s) {
    const t = m.types[s.type];
    if (!t || !t.care[s.care] || t.care[s.care][s.years] == null) return null;
    const after = t.care[s.care][s.years];
    const months = m.promo.kind === 'none' ? 0 : (m.promo.months[s.years] || 0);
    const promo = !months ? after : m.promo.kind === 'tenk' ? 10000 : Math.round(after / 2 / 10) * 10;
    // 색상: 고른 색상의 사진(기능별로 다르면 그 기능 사진). 색상 정보가 없는 제품은 기본 사진
    const cs = (data.colors || {})[m.id] || [], ci = Math.min(Math.max(Number(s.color) || 0, 0), Math.max(cs.length - 1, 0)), c = cs[ci];
    const img = c ? (c.i[s.type] || c.i[0]) : t.img;
    return { model: m.name, code: t.code, kind: t.label, img, color: c ? c.n : '', colorIdx: c ? ci : null, years: s.years, care: data.care[s.care], careKey: s.care,
      months, promo, after, save: (after - promo) * months,
      promoName: !months ? '약정할인가' : (m.promo.kind === 'tenk' ? `${months}개월 월 1만원` : `${months}개월 반값`) };
  }
  data.quote = quote;
  data.won = won;
  if (typeof module !== 'undefined' && module.exports) module.exports = data; else window.PRODUCT_DATA = data;
})({
  version: '2026-12',
  basis: '2026년 12월',
  deadline: '2026-12-31T23:59:59+09:00',
  care: { self: '자가관리', sf: '서비스프리', basic: '베이직케어', special: '스페셜체인지', total: '토탈케어', once: '1회 서비스',
    v12: '방문 12개월', v6: '방문 6개월', v4: '방문 4개월', v2: '방문 2개월' },
  cats: [{ id: 'water', name: '정수기' }, { id: 'air', name: '공기청정기' }, { id: 'bidet', name: '비데' }, { id: 'bed', name: '매트리스' }, { id: 'chair', name: '안마의자' }],
  // 색상: 코웨이 본사 상세페이지의 색상 이름·색상값·색상별 사진 (i: [기능1 사진, 기능2 사진])
  colors: {
    cafe: [{ n: '퓨어 화이트', h: '#ffffff', i: ['img/c/cafe-0-0.webp'] }, { n: '페블 블랙', h: '#3c3c3c', i: ['img/c/cafe-0-1.webp'] }],
    dehum: [{ n: '포슬린 화이트', h: '#ffffff', i: ['img/c/dehum-0-0.webp'] }, { n: '샌드 베이지', h: '#d2c8be', i: ['img/c/dehum-0-1.webp'] }, { n: '페블 그레이', h: '#505055', i: ['img/c/dehum-0-2.webp'] }],
    doublecare: [{ n: '화이트', h: '#ffffff', i: ['img/c/doublecare-0-0.webp'] }],
    icemini: [{ n: '아이스 화이트', h: '#eaeaea', i: ['img/c/icemini-0-0.webp'] }, { n: '아이스 그레이', h: '#818181', i: ['img/c/icemini-0-1.webp'] }, { n: '아이스 블루', h: '#ccd8e7', i: ['img/c/icemini-0-2.webp'] }, { n: '아이스 핑크', h: '#eeddd9', i: ['img/c/icemini-0-3.webp'] }, { n: '아이스 베이지', h: '#efe1cd', i: ['img/c/icemini-0-4.webp'] }],
    icestd: [{ n: '아이스 화이트', h: '#eaeaea', i: ['img/c/icestd-0-0.webp', 'img/c/icestd-1-0.webp'] }, { n: '아이스 그레이', h: '#818181', i: ['img/c/icestd-0-1.webp', 'img/c/icestd-1-1.webp'] }, { n: '아이스 블루', h: '#ccd8e7', i: ['img/c/icestd-0-2.webp', 'img/c/icestd-1-2.webp'] }, { n: '아이스 핑크', h: '#eeddd9', i: ['img/c/icestd-0-3.webp', 'img/c/icestd-1-3.webp'] }],
    icon2: [{ n: '퓨어 화이트', h: '#ffffff', i: ['img/c/icon2-0-0.webp', 'img/c/icon2-1-0.webp'] }, { n: '페블 그레이', h: '#7a7a7a', i: ['img/c/icon2-0-1.webp', 'img/c/icon2-1-5.webp'] }, { n: '플래티넘 실버', h: '#cfd0d1', i: ['img/c/icon2-0-2.webp', 'img/c/icon2-1-1.webp'] }, { n: '블룸 핑크', h: '#eeddd9', i: ['img/c/icon2-0-3.webp', 'img/c/icon2-1-2.webp'] }, { n: '씨엘 블루', h: '#d0e3ed', i: ['img/c/icon2-0-4.webp', 'img/c/icon2-1-3.webp'] }, { n: '크림 베이지', h: '#efe1cd', i: ['img/c/icon2-0-5.webp', 'img/c/icon2-1-4.webp'] }],
    icon3: [{ n: '크림 베이지', h: '#efe1cd', i: ['img/c/icon3-0-0.webp', 'img/c/icon3-1-0.webp'] }, { n: '퓨어 화이트', h: '#ffffff', i: ['img/c/icon3-0-1.webp', 'img/c/icon3-1-1.webp'] }, { n: '페블 그레이', h: '#7a7a7a', i: ['img/c/icon3-0-2.webp', 'img/c/icon3-1-2.webp'] }, { n: '씨엘 블루', h: '#d0e3ed', i: ['img/c/icon3-0-3.webp', 'img/c/icon3-1-3.webp'] }, { n: '블룸 핑크', h: '#eeddd9', i: ['img/c/icon3-0-4.webp', 'img/c/icon3-1-4.webp'] }, { n: '플래티넘 실버', h: '#cfd0d1', i: ['img/c/icon3-0-5.webp', 'img/c/icon3-1-5.webp'] }],
    mannerplus: [{ n: '브론즈 베이지', h: '#d3c5b6', i: ['img/c/mannerplus-0-0.webp'] }, { n: '쿼츠 화이트', h: '#ffffff', i: ['img/c/mannerplus-0-1.webp'] }, { n: '스노위 실버', h: '#cec9c8', i: ['img/c/mannerplus-0-2.webp'] }, { n: '티탄 실버', h: '#777473', i: ['img/c/mannerplus-0-3.webp'] }],
    mineplus: [{ n: '샴페인 베이지', h: '#a69e98', i: ['img/c/mineplus-0-0.webp'] }, { n: '잉크 블랙', h: '#494a4e', i: ['img/c/mineplus-0-1.webp'] }, { n: '로즈 브라운', h: '#7c595e', i: ['img/c/mineplus-0-2.webp'] }, { n: '아틱 그레이', h: '#a4b2b6', i: ['img/c/mineplus-0-3.webp'] }],
    noble16: [{ n: '샌드 베이지', h: '#d2c8be', i: ['img/c/noble16-0-0.webp'] }, { n: '포슬린 화이트', h: '#ffffff', i: ['img/c/noble16-0-1.webp'] }, { n: '임페리얼 브라운', h: '#785046', i: ['img/c/noble16-0-2.webp'] }, { n: '페블 그레이', h: '#505055', i: ['img/c/noble16-0-3.webp'] }, { n: '가든 그레이', h: '#878c8c', i: ['img/c/noble16-0-4.webp'] }],
    pebble2: [{ n: '헤이지 블루', h: '#738395', i: ['img/c/pebble2-0-0.webp'] }, { n: '테라코타 핑크', h: '#b89d94', i: ['img/c/pebble2-0-1.webp'] }, { n: '에토프 베이지', h: '#ad9f90', i: ['img/c/pebble2-0-2.webp'] }, { n: '버터 옐로우', h: '#e4d9bf', i: ['img/c/pebble2-0-3.webp'] }, { n: '린넨 화이트', h: '#e3e1d9', i: ['img/c/pebble2-0-4.webp'] }, { n: '페더 화이트', h: '#e3e1d9', i: ['img/c/pebble2-0-5.webp'] }],
    pro: [{ n: '페블 블랙', h: '#3c3c3c', i: ['img/c/pro-0-0.webp'] }, { n: '포슬린 화이트', h: '#e7e7e7', i: ['img/c/pro-0-1.webp'] }, { n: '아이언 실버', h: '#d9d9d9', i: ['img/c/pro-0-2.webp'] }, { n: '브론즈 베이지', h: '#ccc1b8', i: ['img/c/pro-0-3.webp'] }, { n: '아이시 블루', h: '#6ba1d9', i: ['img/c/pro-0-4.webp'] }],
    slimic: [{ n: '쿼츠 화이트', h: '#ffffff', i: ['img/c/slimic-0-0.webp'] }, { n: '스노위 실버', h: '#cec9c8', i: ['img/c/slimic-0-1.webp'] }, { n: '브론즈 베이지', h: '#d3c5b6', i: ['img/c/slimic-0-2.webp'] }, { n: '티탄 실버', h: '#777473', i: ['img/c/slimic-0-3.webp'] }],
    sq11: [{ n: '퓨어 화이트', h: '#fcfcfc', i: ['img/c/sq11-0-0.webp'] }, { n: '샌드 베이지', h: '#d2c8be', i: ['img/c/sq11-0-1.webp'] }, { n: '세이지 그린', h: '#5aaaa0', i: ['img/c/sq11-0-2.webp'] }, { n: '페블 그레이', h: '#505055', i: ['img/c/sq11-0-3.webp'] }],
    sq25: [{ n: '샌드 베이지', h: '#d2c8be', i: ['img/c/sq25-0-0.webp'] }, { n: '퓨어 화이트', h: '#fcfcfc', i: ['img/c/sq25-0-1.webp'] }, { n: '세이지 그린', h: '#5aaaa0', i: ['img/c/sq25-0-2.webp'] }, { n: '페블 그레이', h: '#505055', i: ['img/c/sq25-0-3.webp'] }],
    style: [{ n: '화이트', h: '#ffffff', i: ['img/c/style-0-0.webp'] }],
    switch: [{ n: '다크 그레이', h: '#2b3338', i: ['img/c/switch-0-0.webp'] }, { n: '포슬린 화이트', h: '#e7e7e7', i: ['img/c/switch-0-1.webp'] }, { n: '크림 베이지', h: '#c9b1a9', i: ['img/c/switch-0-2.webp'] }, { n: '트러플 실버', h: '#a6a6a6', i: ['img/c/switch-0-3.webp'] }],
    waterstand: [{ n: '포슬린 화이트', h: '#e7e7e7', i: ['img/c/waterstand-0-0.webp'] }]
  },
  models: [
    { id: 'icon3', cat: 'water', name: '아이콘 정수기 3', promo: { kind: 'tenk', months: { 3: 3, 5: 6, 6: 9, 7: 12 } }, top: 1, types: [
      { code: 'CP-7220N', label: '냉정수', fn: ['냉수', '정수'], img: 'img/icon3.webp', care: { self: { 3: 33900, 5: 30900, 6: 28900, 7: 26900 }, v4: { 3: 36900, 5: 33900, 6: 31900, 7: 29900 } } },
      { code: 'CHP-7220N', label: '냉온정수', fn: ['냉수', '온수', '정수'], img: 'img/icon3.webp', care: { self: { 3: 35900, 5: 32900, 6: 30900, 7: 28900 }, v4: { 3: 38900, 5: 35900, 6: 33900, 7: 31900 } } }] },
    { id: 'icon2', cat: 'water', name: '아이콘 정수기 2', promo: { kind: 'tenk', months: { 3: 3, 5: 6, 6: 9, 7: 12 } }, types: [
      { code: 'CP-7211N_V2', label: '냉정수', fn: ['냉수', '정수'], img: 'img/icon2.webp', care: { self: { 3: 32900, 5: 29900, 6: 27900, 7: 25900 }, v4: { 3: 35900, 5: 32900, 6: 30900, 7: 28900 } } },
      { code: 'CHP-7211N_V2', label: '냉온정수', fn: ['냉수', '온수', '정수'], img: 'img/icon2.webp', care: { self: { 3: 34900, 5: 31900, 6: 29900, 7: 27900 }, v4: { 3: 37900, 5: 34900, 6: 32900, 7: 30900 } } }] },
    { id: 'icemini', cat: 'water', name: '아이콘 얼음정수기 미니', promo: { kind: 'half', months: { 3: 3, 5: 6, 6: 9, 7: 12 } }, top: 2, types: [
      { code: 'CHPI-7430N', label: '얼음냉온정수', fn: ['얼음', '냉수', '온수', '정수'], img: 'img/icemini.webp', care: { self: { 3: 47900, 5: 44900, 6: 42900, 7: 40900 }, v4: { 3: 49900, 5: 46900, 6: 44900, 7: 42900 }, v2: { 3: 52900, 5: 49900, 6: 47900, 7: 45900 } } }] },
    { id: 'icestd', cat: 'water', name: '아이콘 얼음정수기 스탠다드', promo: { kind: 'half', months: { 3: 3, 5: 6, 6: 9, 7: 12 } }, types: [
      { code: 'CPI-7410N', label: '얼음냉정수', fn: ['얼음', '냉수', '정수'], img: 'img/icestd.webp', care: { v4: { 3: 49900, 5: 45900, 6: 43900, 7: 41900 }, v2: { 3: 52900, 5: 48900, 6: 46900, 7: 44900 } } },
      { code: 'CHPI-7410N', label: '얼음냉온정수', fn: ['얼음', '냉수', '온수', '정수'], img: 'img/icestd.webp', care: { v4: { 3: 53900, 5: 49900, 6: 47900, 7: 45900 }, v2: { 3: 56900, 5: 52900, 6: 50900, 7: 48900 } } }] },
    { id: 'pro', cat: 'water', name: '아이콘 프로 정수기', promo: { kind: 'half', months: { 3: 3, 5: 6, 6: 9, 7: 12 } }, types: [
      { code: 'CHP-7212N', label: '냉온정수', fn: ['냉수', '온수', '정수'], img: 'img/pro.webp', care: { self: { 3: 36900, 5: 33900, 6: 31900, 7: 29900 }, v4: { 3: 39900, 5: 36900, 6: 34900, 7: 32900 } } }] },
    { id: 'cafe', cat: 'water', name: '카페 얼음정수기', promo: { kind: 'none' }, perk: '커피 추출', types: [
      { code: 'CHPCI-8400N', label: '커피얼음냉온정수', fn: ['커피', '얼음', '냉수', '온수', '정수'], img: 'img/cafe.webp', care: { v4: { 3: 61900, 5: 57900, 6: 55900, 7: 53900 }, v2: { 3: 64900, 5: 61900, 6: 59900, 7: 57900 } } }] },
    { id: 'waterstand', cat: 'water', name: '워터스탠드 12 플러스', promo: { kind: 'half', months: { 3: 3, 5: 6, 6: 9 } }, types: [
      { code: 'CHP-5730L', label: '냉온정수', fn: ['냉수', '온수', '정수'], img: 'img/waterstand.webp', care: { v4: { 3: 30900, 5: 28400, 6: 25900 }, v2: { 3: 32900, 5: 30400, 6: 27900 } } }] },   // 코웨이 본사·11월 렌탈료표 기준 (12월 파트너표와 다름)
    { id: 'switch', cat: 'water', name: '스위치 정수기', promo: { kind: 'half', months: { 3: 3, 5: 3, 6: 3, 7: 3 } }, types: [
      { code: 'P-2200N', label: '정수', fn: ['정수'], img: 'img/switch.webp', care: { self: { 3: 19900, 5: 17900, 6: 16900, 7: 15900 }, v6: { 3: 21900, 5: 19900, 6: 18900, 7: 17900 } } }] },

    { id: 'sq25', cat: 'air', name: '스퀘어핏 공기청정기 25평형', promo: { kind: 'tenk', months: { 3: 3, 5: 6, 6: 9, 7: 12 } }, top: 3, types: [
      { code: 'AP-2425H', label: '82㎡', fn: ['공기청정'], img: 'img/sq25.webp', care: { self: { 3: 30900, 5: 28400, 6: 26900, 7: 25400 }, v4: { 3: 32900, 5: 30400, 6: 28900, 7: 27400 }, v2: { 3: 34900, 5: 32400, 6: 30900, 7: 29400 } } }] },
    { id: 'sq11', cat: 'air', name: '스퀘어핏 공기청정기 11평형', promo: { kind: 'tenk', months: { 3: 3, 5: 6, 6: 9, 7: 12 } }, types: [
      { code: 'AP-1125G', label: '38㎡', fn: ['공기청정'], img: 'img/sq11.webp', care: { self: { 3: 21900, 5: 19400, 6: 17900, 7: 16400 }, v4: { 3: 23900, 5: 21400, 6: 19900, 7: 18400 }, v2: { 3: 25900, 5: 23400, 6: 21900, 7: 20400 } } }] },
    { id: 'noble16', cat: 'air', name: '노블 공기청정기2 16평형', promo: { kind: 'tenk', months: { 3: 3, 5: 6, 6: 9, 7: 12 } }, types: [
      { code: 'AP-1623M', label: '53㎡', fn: ['공기청정'], img: 'img/noble16.webp', care: { self: { 3: 34900, 5: 32900, 6: 31900, 7: 30900 }, v6: { 3: 37900, 5: 35900, 6: 34900, 7: 33900 }, v4: { 3: 39400, 5: 37400, 6: 36400, 7: 35400 } } }] },
    { id: 'dehum', cat: 'air', name: '노블 제습공기청정기 9평형', promo: { kind: 'tenk', months: { 3: 3, 5: 6, 6: 9, 7: 12 } }, types: [
      { code: 'APD-1025E', label: '33㎡', fn: ['공기청정', '제습'], img: 'img/dehum.webp', care: { self: { 3: 44900, 5: 41900, 6: 39900, 7: 37900 }, v6: { 3: 47900, 5: 44900, 6: 42900, 7: 40900 }, v4: { 3: 49400, 5: 46400, 6: 44400, 7: 42400 } } }] },

    { id: 'style', cat: 'bidet', name: '스타일 비데', promo: { kind: 'tenk', months: { 3: 3, 5: 6, 6: 9, 7: 12 } }, types: [
      { code: 'BAS40-B', label: '기본형', fn: ['세정', '건조'], img: 'img/style.webp', care: { self: { 3: 20900, 5: 19400, 6: 18400, 7: 17400 }, v4: { 3: 22900, 5: 21400, 6: 20400, 7: 19400 }, v2: { 3: 24900, 5: 23400, 6: 22400, 7: 21400 } } }] },
    { id: 'doublecare', cat: 'bidet', name: '더블케어 비데', promo: { kind: 'tenk', months: { 3: 3, 5: 6, 6: 9, 7: 12 } }, types: [
      { code: 'BAS37-C', label: '리모컨형', fn: ['세정', '건조', '살균'], img: 'img/doublecare.webp', care: { self: { 3: 26900, 5: 25400, 6: 24400, 7: 23400 }, v4: { 3: 28900, 5: 27400, 6: 26400, 7: 25400 }, v2: { 3: 30900, 5: 29400, 6: 28400, 7: 27400 } } }] },   // 7년: 본사 기준 추가
    { id: 'mannerplus', cat: 'bidet', name: '더매너 비데 플러스', promo: { kind: 'tenk', months: { 3: 3, 5: 6, 6: 9, 7: 12 } }, types: [
      { code: 'BAS51-A', label: '리모컨형', fn: ['세정', '건조', '살균'], img: 'img/mannerplus.webp', care: { self: { 3: 32900, 5: 30900, 6: 29900, 7: 28900 }, v4: { 3: 34900, 5: 32900, 6: 31900, 7: 30900 }, v2: { 3: 36900, 5: 34900, 6: 33900, 7: 32900 } } }] },   // 본사 기준
    { id: 'slimic', cat: 'bidet', name: '슬리믹 비데', promo: { kind: 'tenk', months: { 3: 3, 5: 6, 6: 9, 7: 12 } }, types: [
      { code: 'BAS49-A', label: '리모컨형', fn: ['세정', '건조'], img: 'img/slimic.webp', care: { self: { 3: 24900, 5: 22900, 6: 21900, 7: 20900 }, v4: { 3: 26900, 5: 24900, 6: 23900, 7: 22900 }, v2: { 3: 28900, 5: 26900, 6: 25900, 7: 24900 } } }] },

    { id: 'modi', cat: 'bed', name: 'BEREX 모디 매트리스 (슈퍼싱글)', promo: { kind: 'none' }, wide: true, types: [
      { code: 'CMSS-SE02', label: '슈퍼싱글', fn: ['매트리스'], img: 'img/modi.webp', care: { sf: { 5: 25900, 7: 18900, 9: 14900 }, basic: { 5: 29900, 7: 22900, 9: 18900 }, special: { 5: 29900, 7: 22900, 9: 18900 }, total: { 5: 33900, 7: 26900, 9: 22900 } } }] },   // 본사 기준
    { id: 'hybrid4', cat: 'bed', name: 'BEREX 하이브리드 4 매트리스 (슈퍼싱글)', promo: { kind: 'none' }, wide: true, types: [
      { code: 'CMSS-PR04', label: '슈퍼싱글', fn: ['매트리스'], img: 'img/hybrid4.webp', care: { sf: { 5: 35900, 7: 27900, 9: 22900 }, basic: { 5: 39900, 7: 31900, 9: 26900 }, special: { 5: 40900, 7: 32900, 9: 27900 }, total: { 5: 44900, 7: 36900, 9: 31900 } } }] },

    { id: 'pebble2', cat: 'chair', name: 'BEREX 페블체어 2', promo: { kind: 'none' }, types: [
      { code: 'MC-C02AT', label: '안마의자', fn: ['안마'], img: 'img/pebble2.webp', care: { sf: { 5: 58900 }, once: { 5: 63900 }, v12: { 5: 66900 } } }] },
    { id: 'mineplus', cat: 'chair', name: 'BEREX 마인 플러스', promo: { kind: 'none' }, perk: '타사 안마의자 보상', types: [
      { code: 'MC-B02', label: '안마의자', fn: ['안마'], img: 'img/mineplus.webp', care: { sf: { 5: 44900 }, once: { 5: 49900 }, v6: { 5: 56900 } } }] }
  ],
  banners: [
    { key: 'icon', cls: '', model: 'icon3', eyebrow: '12월 연말 특가', title: '아이콘 정수기<span class="big">최대 15개월 월 1만원</span>', sticker: '<small>최대</small><span>15개월</span><small>월 1만원</small>' },
    { key: 'ice', cls: 'ice', model: 'icemini', eyebrow: '얼음정수기 특가', title: '아이콘 얼음정수기<span class="big">최대 15개월 반값</span>', sticker: '<small>최대</small><span>15개월</span><small>반값</small>' },
    { key: 'air', cls: 'air', model: 'sq25', eyebrow: '공기청정기 · 비데', title: '겨울 실내 공기도<span class="big">12개월 월 1만원</span>', sticker: '<small>12개월</small><span>월 1만원</span><small>공기청정기</small>' }
  ]
});
