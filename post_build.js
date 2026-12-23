// X 出勤投稿：文と画像（図形の一覧）を作る部品。純粋な関数だけ（シートも画面も触らない）
//  - この1つのファイルを、GAS の本体（定期の作成）と画面（画像を描く）の両方で使う。tools/build.mjs が写す
//  - 元：widec-cast-system の作りかけ（lib/xShopPost.ts・2026-12-02）を GAS 用の普通の JS に直した
//  - 1店1日2件：①開店前「本日の出勤」全員 ②夜「このあとの出勤」＝区切りの時刻より後まで居る人
//  - 文の一番上の「書き出し」と一番下の「締めの一言」は店ごとに「店の設定」で変えられる。
//    既定は書き出しなし・締めは「ご来店お待ちしております！」。イベントの行は文に入れない（2026-12-02 オーナー指示）
//  - 画像は 1080×1350（X の縦長の比率 4:5）。上に日付と営業時間、その下にキャストの写真を並べ、
//    写真の下に名前、その下に今日のシフト（2026-12-02 オーナー指示）。写真が無い人は名前の頭文字の札
//  - 文には X の ID（@）を入れる（2026-12-02 オーナー指示）
/* eslint-disable no-var */
var XPB = (function () {
  var SLOT_LABEL = { open: '開店前', late: '夜', thanks: '閉店後' };
  // 閉店後の回（2026-12-04 オーナー「本日もご来店ありがとうございました・本日の出勤メンバーはこちら」）。書き出しが空ならこの言葉
  var DEFAULT_THANKS = '本日もご来店ありがとうございました！', THANKS_LEAD = '本日の出勤メンバーはこちら';
  var DEFAULT_LATE_FROM = '22:00'; // 22時より後まで居る人を夜に載せる（2026-12-02 オーナー。一度 23時にして戻した）
  var DEFAULT_CLOSER = 'ご来店お待ちしております！'; // 2026-12-03 オーナー（前は「ご来店お待ちしてます」）
  var DEFAULT_HEADLINE = '【日付】 【店名】';
  var DAILY_LEAD = '🍽️ 日替わり：'; // 今日の日替わりメニュー（2026-12-23 オーナー）。その日の開店前と夜だけ。閉店後は次の営業日の分なので載せない
  var X_LIMIT = 280;
  var DOW = ['日', '月', '火', '水', '木', '金', '土'];

  function dowOf(ymd) {
    var p = ymd.split('-').map(Number);
    return DOW[new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay()];
  }
  function dowIndex(ymd) { var p = ymd.split('-').map(Number); return new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay(); }
  /** 'HH:MM' → 分（24時より後もそのまま。OPEN は 0・LAST は最後） */
  function toMin(t) {
    var s = String(t == null ? '' : t).trim().toUpperCase();
    if (s === 'OPEN') return 0;
    if (s === 'LAST') return 99 * 60;
    var m = /^(\d{1,2}):(\d{2})$/.exec(s);
    return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
  }
  /** お客様向けの時刻（26:00 → 2:00。OPEN・LAST はそのまま） */
  function publicTime(t) {
    var s = String(t == null ? '' : t).trim();
    var m = /^(\d{1,2}):(\d{2})$/.exec(s);
    if (!m) return s;
    var h = Number(m[1]);
    return (h >= 24 ? h - 24 : h) + ':' + m[2];
  }
  /** 店舗マスタの営業時間 '18:00-29:00' → '18:00〜5:00'（読めなければ ''） */
  function publicHours(s) {
    var m = /^\s*(\d{1,2}:\d{2})\s*[-－〜~]\s*(\d{1,2}:\d{2})\s*$/.exec(String(s == null ? '' : s));
    return m ? publicTime(m[1]) + '〜' + publicTime(m[2]) : '';
  }
  /** 店舗マスタの営業時間 '18:00-29:00' → {open:'18:00', close:'29:00'}（読めなければ null） */
  function splitHours(s) {
    var m = /^\s*(\d{1,2}:\d{2})\s*[-－〜~]\s*(\d{1,2}:\d{2})\s*$/.exec(String(s == null ? '' : s));
    return m ? { open: m[1], close: m[2] } : null;
  }
  /** 開店前の準備の時間を載せない（2026-12-04 オーナー Yes「OPEN前の作業時間も反映されちゃう」）
   *  開店より前の出勤は開店の時刻に揃える。揃えるのは開店の3時間前まで（もっと早い人は昼営業の日かもしれないので触らず early で知らせる）
   *  開店より前に帰る人・OPEN などの文字の時刻・退の無い行はそのまま。返す物：{entries, early: 開店の3時間以上前から入る人がいる}
   *  all＝店の画面で営業時間を変えた日。店が決めた時刻なので、3時間の決まりなしに全員そろえる（2026-12-04 オーナー） */
  var PREP_MAX = 180;
  function clampToOpen(entries, openT, all) {
    var op = toMin(openT), early = false;
    if (isNaN(op) || !/^\d{1,2}:\d{2}$/.test(String(openT))) return { entries: entries || [], early: false };
    var out = (entries || []).map(function (e) {
      var st = String(e.start == null ? '' : e.start).trim(), s = toMin(st), en = toMin(e.end);
      if (!/^\d{1,2}:\d{2}$/.test(st) || isNaN(s) || isNaN(en) || !String(e.name == null ? '' : e.name).trim() || s >= op) return e; // 退の無い行（休みなど）・名前の無い行は見ない
      if (!all && op - s >= PREP_MAX) { early = true; return e; }
      if (en <= op) return e;
      var c = {}; for (var k in e) c[k] = e[k];
      c.start = openT; c.realStart = st;
      return c;
    });
    return { entries: out, early: early };
  }
  /** X の ID を '@abc' の形に（URL・全角の＠・空白を取る。読めなければ ''） */
  function xHandle(v) {
    var s = String(v == null ? '' : v).trim().replace(/^https?:\/\/(www\.)?(x|twitter)\.com\//i, '').replace(/[?#].*$/, '').replace(/^[@＠]/, '').replace(/\/.*$/, '');
    return /^[A-Za-z0-9_]{1,15}$/.test(s) ? '@' + s : '';
  }

  /** その回に載せる人。名前の無い行・時刻の読めない行・同じ人の重なり・載せない名前は外し、来る順に並べる
   *  entries: [{name, start, end, id?, xId?, photo?}]（start・end は 'HH:MM'・'OPEN'・'LAST'） */
  function pickMembers(entries, slot, lateFrom, hidden) {
    var cut = toMin(lateFrom || DEFAULT_LATE_FROM);
    var hide = {};
    (hidden || []).forEach(function (n) { hide[norm(n)] = true; });
    var seen = {};
    return (entries || [])
      .filter(function (e) { return norm(e.name) && !hide[norm(e.name)] && !isNaN(toMin(e.start)) && !isNaN(toMin(e.end)); })
      .filter(function (e) { return slot === 'open' || toMin(e.end) > cut; })
      .sort(function (a, b) { return toMin(a.start) - toMin(b.start) || toMin(a.end) - toMin(b.end) || String(a.name).localeCompare(String(b.name), 'ja'); })
      .filter(function (e) { var k = e.id || norm(e.name); if (seen[k]) return false; seen[k] = true; return true; })
      .map(function (e) {
        return { name: String(e.name).trim(), label: dispName(e.name), start: publicTime(e.start), end: publicTime(e.end), short: shortTime(e.start) + '-' + shortTime(e.end), id: e.id || '', castName: e.castName || '', staffId: e.staffId || '', xId: xHandle(e.xId), photo: e.photo || '', photoId: e.photoId || '', photoKnown: !!e.photoKnown, photoCount: e.photoCount || 0, photoPinned: !!e.photoPinned };
      });
  }
  function norm(s) { return String(s == null ? '' : s).replace(/[\s　]/g, ''); }
  /** 投稿に出す名前：シフト表の「あき（もふる）」の（）を外す（出張の元のブランドは書かない。2026-12-03 オーナー） */
  function dispName(s) { var t = String(s == null ? '' : s).replace(/\s*[（(][^）)]*[）)]\s*/g, '').trim(); return t || String(s || '').trim(); }

  /** 店・日・回で決まる番号（同じ日の同じ店なら何度開いても同じ文。店が違えば書き出しも違う） */
  function seedOf(s) {
    var h = 2166136261;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    return h >>> 0;
  }

  /** X の文字数（日本語などは2、半角は1。URL は23。上限 280） */
  function xLength(text) {
    var n = 0;
    var s = String(text || '').replace(/https?:\/\/\S+/g, function () { n += 23; return ''; });
    for (var i = 0; i < s.length; i++) {
      var c = s.codePointAt(i);
      if (c > 0xffff) i++;
      var one = (c <= 0x10ff) || (c >= 0x2000 && c <= 0x200d) || (c >= 0x2010 && c <= 0x201f) || (c >= 0x2032 && c <= 0x2037);
      n += one ? 1 : 2;
    }
    return n;
  }

  /** ハッシュタグ（{brand}・{shop}・{area} を差し込む。空白で区切り、# を付ける） */
  function buildTags(tpl, p) {
    return String(tpl || '')
      .replace(/\{brand\}/g, p.brand || '').replace(/\{shop\}/g, String(p.shopName || '').replace(/店$/, '')).replace(/\{area\}/g, p.area || '')
      .replace(/\{[a-z]+\}/g, '')
      .split(/[\s　]+/).filter(function (x) { return x && x !== '#'; })
      .map(function (h) { return h.charAt(0) === '#' || h.charAt(0) === '＃' ? '#' + h.slice(1) : '#' + h; })
      .join(' ');
  }
  function defaultTags(brand) { return brand === '濃いめ' ? '#{brand} #{area}居酒屋' : '#{brand} #{area}コンカフェ'; }

  /** 文の中の短い時刻（文字を減らす。2026-12-03 オーナー）：19:00 → 19・19:30 → 19.5・29:00 → 5・24:00 → 24。OPEN・LAST はそのまま */
  function shortTime(t) {
    var s = String(t == null ? '' : t).trim();
    var m = /^(\d{1,2}):(\d{2})$/.exec(s);
    if (!m) return s;
    var h = Number(m[1]), mi = Number(m[2]);
    if (h > 24) h -= 24;
    var frac = { 0: '', 15: '.25', 30: '.5', 45: '.75' }[mi];
    return frac === undefined ? h + ':' + m[2] : h + frac;
  }
  /** 2つの回の人が同じか（名前の並びで比べる） */
  function sameNames(a, b) {
    var f = function (l) { return (l || []).map(function (m) { return m.name; }).join('\n'); };
    return f(a) === f(b);
  }
  /** 文の中の短い時間帯：'18:00〜5:00' や '18:00-29:00' → '18-5' */
  function shortRange(s) {
    var m = /^\s*(\S+?)\s*[-－〜~]\s*(\S+)\s*$/.exec(String(s == null ? '' : s));
    return m ? shortTime(m[1]) + '-' + shortTime(m[2]) : String(s || '');
  }

  /** 投稿する文。p: {shop, shopName, brand, area, date, slot, hours, members, hashtags, opener, closer}
   *  opener＝一番上に付ける書き出し（空なら付けない）、closer＝一番下の締めの一言（undefined なら既定・空なら付けない）
   *  文は最小限（日付と店名・名前と時刻（19-23・19.5-23 の形）と @。営業時間などは画像に書いてある）。p.sameAsOpen＝夜の人が開店前と同じ
   *  長すぎる時は ハッシュタグ → 書き出しと締め → 時間 の順に外す。名前と @ は残し、最後の手だけ後ろから「ほか◯人」（2026-12-03 オーナー「省略するのは名前ではなくハッシュタグ」） */
  function buildText(p) {
    var thanks = p.slot === 'thanks';
    var opener = String(p.opener || '').trim() || (thanks ? DEFAULT_THANKS : '');
    var closer = p.closer === undefined || p.closer === null ? DEFAULT_CLOSER : String(p.closer).trim();
    var md = p.date.split('-').map(Number);
    // 文は日付と店名だけを見出しに（営業時間・「22時以降」は画像に書く。2026-12-03 オーナー）。
    // 夜の人が開店前と全く同じ時だけ「（夜）」を付ける（同じ文だと X が2回目をはじく）
    // 見出しは店ごとに直せる（【日付】【店名】が毎日の値になる。空なら「日付 店名」。2026-12-03 オーナー）
    var dateStr = md[1] + '/' + md[2] + '(' + dowOf(p.date) + ')';
    var tpl = String(p.headline || '').trim() || DEFAULT_HEADLINE;
    var head = tpl.replace(/【日付】/g, dateStr).replace(/【店名】/g, p.shopName || '') + (p.slot === 'late' && p.sameAsOpen ? '（夜）' : '');
    var tags = buildTags(p.hashtags || defaultTags(p.brand), p);
    var daily = !thanks && String(p.daily || '').trim() ? DAILY_LEAD + String(p.daily).trim() : '';
    var make = function (lines, withTags, withWords, noDaily) {
      var top = (withWords || thanks) && opener ? opener + '\n' + head : head; // 閉店後のお礼は短くする時も残す
      if (thanks && lines) lines = THANKS_LEAD + '\n' + lines;
      return [top, noDaily ? '' : daily, lines, withTags ? tags : '', withWords ? closer : ''].filter(Boolean).join('\n\n');
    };
    var ms = p.members || [];
    if (!ms.length) return make(thanks ? '' : p.slot === 'open' ? '出勤メンバーは店頭でご確認ください' : 'このあとの出勤はありません', true, true);
    var full = function (x) { return (x.label || dispName(x.name)) + ' ' + (x.short || shortTime(x.start) + '-' + shortTime(x.end)) + (x.xId ? ' ' + x.xId : ''); };
    var bare = function (x) { return (x.label || dispName(x.name)) + (x.xId ? ' ' + x.xId : ''); };
    var withTime = ms.map(full).join('\n'), noTime = ms.map(bare).join('\n');
    var tries = [make(withTime, true, true), make(withTime, false, true), make(withTime, false, false), make(noTime, false, false), make(noTime, false, false, true)]; // 名前を省くより先に日替わりを外す
    for (var i = 0; i < tries.length; i++) if (xLength(tries[i]) <= X_LIMIT) return tries[i];
    for (var k = ms.length - 1; k >= 1; k--) {
      var t = make(ms.slice(0, k).map(bare).join('\n') + '\nほか' + (ms.length - k) + '人', false, false, true);
      if (xLength(t) <= X_LIMIT) return t;
    }
    return make('ほか' + ms.length + '人', false, false, true);
  }

  // ===== 画像（1080×1350） =====
  var IMG_W = 1080, IMG_H = 1350;
  // 色はブランドごとに1つ。グラデーション・光の飾りは使わない
  var PALETTES = {
    'ニコバー': { bg: '#FBEFF2', ink: '#3A2230', sub: '#7A5A6A', accent: '#C2386B', onAccent: '#FFFFFF', soft: '#F3D3DF' },
    'ギルド': { bg: '#1E2230', ink: '#F4F1E8', sub: '#B8BCC9', accent: '#E3B04B', onAccent: '#1E2230', soft: '#2D3346' },
    'もふる': { bg: '#F6F1E7', ink: '#3A2F22', sub: '#7A6A55', accent: '#B86A2C', onAccent: '#FFFFFF', soft: '#EADCC4' },
    '割れめ': { bg: '#EDF3F8', ink: '#1C2E42', sub: '#51657A', accent: '#2C67A3', onAccent: '#FFFFFF', soft: '#D2E1EE' },
    '濃いめ': { bg: '#F4EFE6', ink: '#2A2118', sub: '#6E6050', accent: '#A3271F', onAccent: '#FFFFFF', soft: '#E6D9C3' },
  };
  var FALLBACK = { bg: '#EEF4F1', ink: '#1F3A33', sub: '#4E6B63', accent: '#1C7F64', onAccent: '#FFFFFF', soft: '#CDE6DB' };
  function paletteFor(brand) { return PALETTES[brand] || FALLBACK; }

  /** 文字の幅の目安（全角＝1字、半角＝0.58字） */
  function textWidth(s, size) {
    var w = 0;
    for (var i = 0; i < s.length; i++) w += s.charCodeAt(i) <= 0xff ? 0.58 : 1;
    return w * size;
  }
  /** 枠（幅 maxW）に必ず収まる文字の大きさ（省略しない。2026-12-03 オーナー「名前は必ず省略しない・小さくして枠に収める」） */
  function fitSize(s, size, maxW) {
    var w = textWidth(String(s), size);
    return w <= maxW ? size : Math.max(1, Math.floor(size * maxW / w));
  }
  function clip(s, size, maxW) {
    if (textWidth(s, size) <= maxW) return s;
    var out = '';
    for (var i = 0; i < s.length; i++) { if (textWidth(out + s[i] + '…', size) > maxW) break; out += s[i]; }
    return out + '…';
  }

  /** 写真の並べ方：枠（幅 W・高さ H）に n 人を、写真（縦4:横3）がいちばん大きくなる列の数で並べる。
   *  24人より多い時は24人まで並べ、残りは「ほか◯人」 */
  function gridLayout(n, W, H, gap) {
    var best = null, shown = Math.min(n, 24);
    var labelH = function (w) { return Math.max(52, w * 0.32); }; // 写真の下の名前と時間の分
    for (var cols = 1; cols <= 6; cols++) {
      var rows = Math.ceil(shown / cols);
      var w = (W - gap * (cols - 1)) / cols;
      while (w > 60 && rows * (w * 4 / 3 + labelH(w)) + gap * (rows - 1) > H) w -= 2;
      if (!best || w > best.w + 0.5) best = { cols: cols, rows: rows, w: w, h: w * 4 / 3, label: labelH(w), shown: shown };
    }
    best.rest = n - best.shown;
    return best;
  }

  /** 図形の一覧。withBg=false の時は背景を塗らない（店の型画像の上に重ねる時）
   *  写真は { k:'photo', i:何人目 } で置く（画面が写真を描く。写真が無い人は頭文字の札） */
  function buildScene(p, withBg) {
    var pal = paletteFor(p.brand);
    var W = IMG_W, H = IMG_H, pad = 64, sh = [];
    if (withBg !== false) sh.push({ k: 'rect', x: 0, y: 0, w: W, h: H, fill: pal.bg });
    else sh.push({ k: 'rect', x: 28, y: 28, w: W - 56, h: H - 56, fill: pal.bg, r: 28, op: 0.8 }); // 背景の画像の上に、文字が読める薄い面
    sh.push({ k: 'rect', x: 28, y: 28, w: W - 56, h: H - 56, fill: 'none', r: 28, stroke: pal.accent, sw: 4 });
    // 上：店名 → 日付と曜日 → 見出しと営業時間
    var md = p.date.split('-').map(Number);
    sh.push({ k: 'text', x: pad, y: 112, text: p.shopName, size: fitSize(p.shopName, 36, W - pad * 2), fit: W - pad * 2, weight: 700, fill: pal.sub });
    var dateTxt = md[1] + '/' + md[2];
    sh.push({ k: 'text', x: pad, y: 232, text: dateTxt, size: 120, weight: 800, fill: pal.ink });
    var dx = W - pad - 56; // 曜日のはんこは右上（数字の幅は書体で変わるので、日付の横には置かない）
    sh.push({ k: 'circle', cx: dx, cy: 178, r: 56, fill: pal.accent });
    sh.push({ k: 'text', x: dx, y: 198, text: dowOf(p.date), size: 56, weight: 800, fill: pal.onAccent, anchor: 'middle' });
    var title = p.slot !== 'late' ? '本日の出勤' : publicTime(p.lateFrom || DEFAULT_LATE_FROM) + '以降の出勤';
    sh.push({ k: 'text', x: pad, y: 304, text: title, size: fitSize(title, 52, W - pad * 2), fit: W - pad * 2, weight: 800, fill: pal.accent });
    if (p.hours) sh.push({ k: 'text', x: W - pad, y: 300, text: '営業 ' + p.hours, size: 36, weight: 700, fill: pal.ink, anchor: 'end' });
    sh.push({ k: 'line', x1: pad, y1: 336, x2: W - pad, y2: 336, stroke: pal.ink, sw: 3 });
    // 中：写真 → 名前 → 時間
    var top = 368, bottom = p.event ? H - 156 : H - 72;
    var list = p.members || [];
    if (!list.length) {
      sh.push({ k: 'text', x: W / 2, y: (top + bottom) / 2, text: p.slot === 'open' ? '出勤は店頭でご確認ください' : p.slot === 'thanks' ? '出勤は店頭でご確認ください' : 'このあとの出勤はありません', size: 48, weight: 700, fill: pal.sub, anchor: 'middle' });
    } else {
      var gap = 20;
      var g = gridLayout(list.length, W - pad * 2, bottom - top - (list.length > 24 ? 50 : 0), gap);
      var gridW = g.cols * g.w + gap * (g.cols - 1);
      var gridH = g.rows * (g.h + g.label) + gap * (g.rows - 1);
      var x0 = (W - gridW) / 2, y0 = top + Math.max(0, (bottom - top - gridH) / 2);
      var nameSize = Math.round(Math.max(22, Math.min(46, g.w * 0.16)));
      var timeSize = Math.round(nameSize * 0.72);
      list.slice(0, g.shown).forEach(function (m, i) {
        var r = Math.floor(i / g.cols), c = i % g.cols;
        var inRow = r === g.rows - 1 ? g.shown - r * g.cols : g.cols; // 最後の行が欠ける時は真ん中に寄せる
        var rowX = x0 + (gridW - (inRow * g.w + gap * (inRow - 1))) / 2;
        var x = rowX + c * (g.w + gap), y = y0 + r * (g.h + g.label + gap);
        var nm = m.label || dispName(m.name), tm = m.start + '–' + m.end, maxW = g.w + gap - 4; // 隣の写真の下にかからない幅
        sh.push({ k: 'photo', i: i, x: x, y: y, w: g.w, h: g.h, r: 14, fill: pal.soft, ink: pal.accent, initial: Array.from(nm)[0] || '' });
        sh.push({ k: 'text', x: x + g.w / 2, y: y + g.h + nameSize * 1.15, text: nm, size: fitSize(nm, nameSize, maxW), fit: maxW, weight: 800, fill: pal.ink, anchor: 'middle' });
        sh.push({ k: 'text', x: x + g.w / 2, y: y + g.h + nameSize * 1.15 + timeSize * 1.3, text: tm, size: fitSize(tm, timeSize, maxW), fit: maxW, weight: 600, fill: pal.sub, anchor: 'middle' });
      });
      if (g.rest > 0) sh.push({ k: 'text', x: W - pad, y: bottom - 8, text: 'ほか' + g.rest + '人', size: 36, weight: 700, fill: pal.sub, anchor: 'end' });
    }
    // 下：その日のイベント
    if (p.event) {
      sh.push({ k: 'rect', x: pad, y: H - 140, w: W - pad * 2, h: 84, fill: pal.soft, r: 18 });
      sh.push({ k: 'text', x: pad + 28, y: H - 86, text: clip('イベント　' + p.event, 36, W - pad * 2 - 56), size: 36, weight: 700, fill: pal.ink });
    }
    return { w: W, h: H, shapes: sh };
  }

  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/[<]/g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  var FONT = "'Hiragino Sans','Hiragino Kaku Gothic ProN','Noto Sans JP','Yu Gothic','Meiryo',sans-serif";
  /** 見本・テスト用の SVG の文字列（写真は頭文字の札で描く。本番の画像は画面の canvas で描く＝drawScene） */
  function sceneToSvg(s) {
    var body = s.shapes.map(function (x) {
      if (x.k === 'rect') return '<rect x="' + x.x + '" y="' + x.y + '" width="' + x.w + '" height="' + x.h + '" rx="' + (x.r || 0) + '" fill="' + x.fill + '"' + (x.op != null ? ' fill-opacity="' + x.op + '"' : '') + (x.stroke ? ' stroke="' + x.stroke + '" stroke-width="' + (x.sw || 1) + '"' : '') + '/>';
      if (x.k === 'circle') return '<circle cx="' + x.cx + '" cy="' + x.cy + '" r="' + x.r + '" fill="' + x.fill + '"/>';
      if (x.k === 'line') return '<line x1="' + x.x1 + '" y1="' + x.y1 + '" x2="' + x.x2 + '" y2="' + x.y2 + '" stroke="' + x.stroke + '" stroke-width="' + x.sw + '" stroke-linecap="round"' + (x.dash ? ' stroke-dasharray="' + x.dash + '"' : '') + '/>';
      if (x.k === 'photo') return '<rect x="' + x.x + '" y="' + x.y + '" width="' + x.w + '" height="' + x.h + '" rx="' + x.r + '" fill="' + x.fill + '"/><text x="' + (x.x + x.w / 2) + '" y="' + (x.y + x.h / 2 + x.w * 0.14) + '" font-size="' + Math.round(x.w * 0.4) + '" font-weight="800" fill="' + x.ink + '" text-anchor="middle" font-family="' + esc(FONT) + '">' + esc(x.initial) + '</text>';
      return '<text x="' + x.x + '" y="' + x.y + '" font-size="' + x.size + '" font-weight="' + x.weight + '" fill="' + x.fill + '" text-anchor="' + (x.anchor || 'start') + '" font-family="' + esc(FONT) + '">' + esc(x.text) + '</text>';
    }).join('');
    return '<svg xmlns="http://www.w3.org/2000/svg" width="' + s.w + '" height="' + s.h + '" viewBox="0 0 ' + s.w + ' ' + s.h + '">' + body + '</svg>';
  }

  /** 画面の canvas に描く（ctx：2D の描き先、photos：何人目 → 読み込んだ写真の Image か null） */
  function drawScene(ctx, s, photos) {
    var rr = function (x, y, w, h, r) {
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x, y, w, h, r || 0); else ctx.rect(x, y, w, h);
    };
    s.shapes.forEach(function (x) {
      ctx.save();
      if (x.k === 'rect') {
        rr(x.x, x.y, x.w, x.h, x.r);
        if (x.fill && x.fill !== 'none') { ctx.globalAlpha = x.op != null ? x.op : 1; ctx.fillStyle = x.fill; ctx.fill(); ctx.globalAlpha = 1; }
        if (x.stroke) { ctx.lineWidth = x.sw || 1; ctx.strokeStyle = x.stroke; ctx.stroke(); }
      } else if (x.k === 'circle') {
        ctx.beginPath(); ctx.arc(x.cx, x.cy, x.r, 0, Math.PI * 2); ctx.fillStyle = x.fill; ctx.fill();
      } else if (x.k === 'line') {
        ctx.beginPath(); ctx.moveTo(x.x1, x.y1); ctx.lineTo(x.x2, x.y2); ctx.lineWidth = x.sw; ctx.lineCap = 'round'; ctx.strokeStyle = x.stroke;
        if (x.dash) ctx.setLineDash(x.dash.split(' ').map(Number));
        ctx.stroke();
      } else if (x.k === 'photo') {
        rr(x.x, x.y, x.w, x.h, x.r); ctx.clip();
        var img = photos && photos[x.i];
        if (img) {
          var sc = Math.max(x.w / img.width, x.h / img.height);
          var iw = img.width * sc, ih = img.height * sc;
          ctx.drawImage(img, x.x + (x.w - iw) / 2, x.y + (x.h - ih) / 2.5, iw, ih); // 顔は上寄りなので上を多めに残す
        } else {
          ctx.fillStyle = x.fill; ctx.fillRect(x.x, x.y, x.w, x.h);
          ctx.fillStyle = x.ink; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.font = '800 ' + Math.round(x.w * 0.4) + 'px ' + FONT;
          ctx.fillText(x.initial, x.x + x.w / 2, x.y + x.h / 2);
        }
      } else {
        ctx.fillStyle = x.fill; ctx.textAlign = x.anchor === 'middle' ? 'center' : (x.anchor === 'end' ? 'right' : 'left');
        ctx.textBaseline = 'alphabetic'; ctx.font = x.weight + ' ' + x.size + 'px ' + FONT;
        if (x.fit) { // 本物の書体で測って、はみ出す時だけ小さくする（省略はしない）
          var mw = ctx.measureText(x.text).width;
          if (mw > x.fit) ctx.font = x.weight + ' ' + Math.max(1, Math.floor(x.size * x.fit / mw)) + 'px ' + FONT;
        }
        ctx.fillText(x.text, x.x, x.y);
      }
      ctx.restore();
    });
  }

  return {
    SLOT_LABEL: SLOT_LABEL, DEFAULT_LATE_FROM: DEFAULT_LATE_FROM, DEFAULT_CLOSER: DEFAULT_CLOSER, DEFAULT_THANKS: DEFAULT_THANKS, DEFAULT_HEADLINE: DEFAULT_HEADLINE, X_LIMIT: X_LIMIT, IMG_W: IMG_W, IMG_H: IMG_H,
    dowOf: dowOf, dowIndex: dowIndex, toMin: toMin, publicTime: publicTime, publicHours: publicHours, splitHours: splitHours, clampToOpen: clampToOpen, shortTime: shortTime, shortRange: shortRange, sameNames: sameNames, dispName: dispName, fitSize: fitSize, xHandle: xHandle,
    pickMembers: pickMembers, seedOf: seedOf, xLength: xLength, buildTags: buildTags, defaultTags: defaultTags, buildText: buildText,
    paletteFor: paletteFor, textWidth: textWidth, clip: clip, gridLayout: gridLayout, buildScene: buildScene, sceneToSvg: sceneToSvg, drawScene: drawScene,
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = XPB;
