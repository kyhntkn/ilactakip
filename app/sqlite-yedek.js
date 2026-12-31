'use strict';
// SQLite (.db) yedek — ek kütüphane gerektirmeyen küçük bir SQLite 3 dosya yazıcısı ve okuyucusu.
// Hem masaüstü uygulamasının ana sürecinde (store.js, Node) hem sayfada (tarayıcı) çalışır.
//
// Üretilen dosya standart bir SQLite veritabanıdır: "DB Browser for SQLite", sqlite3 komutu, Excel / Power BI
// (ODBC) ile açılıp SQL sorgusu yazılabilir. Tablolar okunabilir (müşteri, ürün, sipariş, seri, fatura …);
// "ham_veri" tablosu ise uygulamanın tüm verisini birebir içerir — geri yükleme bu tablodan yapılır.
(function (root, factory) {
  const m = factory();
  if (typeof module === 'object' && module.exports) module.exports = m; else root.SqliteYedek = m;
})(typeof self !== 'undefined' ? self : this, function () {
  const PS = 4096;                 // sayfa boyutu
  const enc = new TextEncoder(), dec = new TextDecoder();

  // ---------- düşük seviye: kodlama ----------
  function varint(v) {              // 0 ≤ v < 2^53 (rowid ve uzunluklar için yeterli)
    if (v < 0x80) return [v];
    const g = []; while (v > 0) { g.unshift(v % 128); v = Math.floor(v / 128); }
    return g.map((x, i) => (i < g.length - 1 ? x | 0x80 : x));
  }
  function record(vals) {
    const types = [], bodies = [];
    for (const v of vals) {
      if (v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v))) types.push(0);
      else if (typeof v === 'number') {
        if (Number.isInteger(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER) {
          if (v === 0) types.push(8); else if (v === 1) types.push(9);
          else { const b = new Uint8Array(8); new DataView(b.buffer).setBigInt64(0, BigInt(v)); types.push(6); bodies.push(b); }
        } else { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, v); types.push(7); bodies.push(b); }
      } else { const b = enc.encode(String(v)); types.push(b.length * 2 + 13); bodies.push(b); }
    }
    const tv = types.flatMap(varint);
    let hs = tv.length + 1; while (varint(hs).length + tv.length !== hs) hs = varint(hs).length + tv.length;
    const head = [...varint(hs), ...tv];
    const len = head.length + bodies.reduce((s, b) => s + b.length, 0), out = new Uint8Array(len);
    out.set(head, 0); let o = head.length; for (const b of bodies) { out.set(b, o); o += b.length; }
    return out;
  }
  const u16 = (b, o, v) => { b[o] = v >> 8 & 255; b[o + 1] = v & 255; };
  const u32 = (b, o, v) => { b[o] = v >>> 24 & 255; b[o + 1] = v >>> 16 & 255; b[o + 2] = v >>> 8 & 255; b[o + 3] = v & 255; };
  const r16 = (b, o) => b[o] << 8 | b[o + 1];
  const r32 = (b, o) => (b[o] << 24 >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
  // Tablo yaprağında sayfaya sığan yük uzunluğu (SQLite dosya biçimi belgesindeki formül)
  function localSize(P, U) {
    const X = U - 35; if (P <= X) return P;
    const M = Math.floor((U - 12) * 32 / 255) - 23, K = M + ((P - M) % (U - 4));
    return K <= X ? K : M;
  }

  // ---------- yazıcı ----------
  function buildFile(tables) {
    const pages = [null];                      // pages[n] = n. sayfa (1'den başlar); 1. sayfa sona bırakılır
    const alloc = () => { pages.push(new Uint8Array(PS)); return pages.length - 1; };
    pages.push(new Uint8Array(PS));            // 1. sayfa: dosya başlığı + şema tablosu

    function leafPage(pno, cells, hdrOff) {
      const b = pages[pno]; b[hdrOff] = 0x0D; u16(b, hdrOff + 3, cells.length);
      let end = PS;
      cells.forEach((c, i) => { end -= c.length; b.set(c, end); u16(b, hdrOff + 8 + i * 2, end); });
      u16(b, hdrOff + 5, cells.length ? end : PS === 65536 ? 0 : PS);
    }
    function makeCell(rowid, rec) {
      const P = rec.length, L = localSize(P, PS), head = [...varint(P), ...varint(rowid)];
      const cell = new Uint8Array(head.length + L + (L < P ? 4 : 0));
      cell.set(head, 0); cell.set(rec.subarray(0, L), head.length);
      if (L < P) {                              // taşma sayfaları zinciri
        let off = L, prev = null, first = 0;
        while (off < P) {
          const pno = alloc(), n = Math.min(PS - 4, P - off);
          pages[pno].set(rec.subarray(off, off + n), 4); off += n;
          if (prev) u32(pages[prev], 0, pno); else first = pno;
          prev = pno;
        }
        u32(cell, head.length + L, first);
      }
      return cell;
    }
    function writeTable(rows) {
      const leaves = []; let cur = null, cells = [], used = 0, maxId = 0;
      const flush = () => { leafPage(cur, cells, 0); leaves.push({ page: cur, key: maxId }); cur = null; cells = []; used = 0; };
      rows.forEach((row, i) => {
        const id = i + 1, cell = makeCell(id, record(row));
        if (cur && 8 + 2 * (cells.length + 1) + used + cell.length > PS) flush();
        if (!cur) cur = alloc();
        cells.push(cell); used += cell.length; maxId = id;
      });
      if (!cur && !leaves.length) cur = alloc();
      if (cur) flush();
      let level = leaves;
      while (level.length > 1) {                // iç sayfalar (çocuk sayfa + anahtar)
        const chunks = []; for (let i = 0; i < level.length; i += 250) chunks.push(level.slice(i, i + 250));
        if (chunks.length > 1 && chunks[chunks.length - 1].length === 1) chunks[chunks.length - 1].unshift(chunks[chunks.length - 2].pop());
        level = chunks.map(ch => {
          const pno = alloc(), b = pages[pno]; b[0] = 0x05; u16(b, 3, ch.length - 1);
          let end = PS;
          ch.slice(0, -1).forEach((c, i) => {
            const k = varint(c.key), cell = new Uint8Array(4 + k.length); u32(cell, 0, c.page); cell.set(k, 4);
            end -= cell.length; b.set(cell, end); u16(b, 12 + i * 2, end);
          });
          u16(b, 5, end); u32(b, 8, ch[ch.length - 1].page);
          return { page: pno, key: ch[ch.length - 1].key };
        });
      }
      return level[0].page;
    }

    const schema = [];
    for (const t of tables) {
      const root = writeTable(t.rows);
      const sql = 'CREATE TABLE "' + t.name + '"(' + t.cols.map(c => '"' + c[0] + '" ' + c[1]).join(', ') + ')';
      schema.push(['table', t.name, t.name, root, sql]);
    }
    const sc = schema.map((r, i) => makeCell(i + 1, record(r)));
    if (100 + 8 + sc.length * 2 + sc.reduce((s, c) => s + c.length, 0) > PS) throw new Error('Şema ilk sayfaya sığmadı');
    leafPage(1, sc, 100);

    const n = pages.length - 1, h = pages[1];
    h.set(enc.encode('SQLite format 3\0'), 0);
    u16(h, 16, PS === 65536 ? 1 : PS); h[18] = 1; h[19] = 1; h[20] = 0; h[21] = 64; h[22] = 32; h[23] = 32;
    u32(h, 24, 1); u32(h, 28, n); u32(h, 40, 1); u32(h, 44, 4); u32(h, 56, 1); u32(h, 92, 1); u32(h, 96, 3045000);
    const out = new Uint8Array(n * PS); for (let i = 1; i <= n; i++) out.set(pages[i], (i - 1) * PS);
    return out;
  }

  // ---------- okuyucu (geri yükleme için; DB Browser vb. ile kaydedilmiş dosyaları da okur) ----------
  function openFile(bytes) {
    if (dec.decode(bytes.subarray(0, 15)) !== 'SQLite format 3') throw new Error('Bu dosya bir SQLite veritabanı değil');
    let ps = r16(bytes, 16); if (ps === 1) ps = 65536;
    const U = ps - bytes[20];
    const rv = o => { let v = 0; for (let i = 0; i < 9; i++) { const c = bytes[o + i]; if (i === 8) return [v * 256 + c, 9]; v = v * 128 + (c & 127); if (!(c & 128)) return [v, i + 1]; } };
    function decodeRec(b) {
      const at = o => { let v = 0; for (let i = 0; i < 9; i++) { const c = b[o + i]; if (i === 8) return [v * 256 + c, 9]; v = v * 128 + (c & 127); if (!(c & 128)) return [v, i + 1]; } };
      const [hs, n0] = at(0); let p = n0; const types = []; while (p < hs) { const [t, n] = at(p); types.push(t); p += n; }
      const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), out = [];
      const sz = [0, 1, 2, 3, 4, 6, 8, 8, 0, 0];
      for (const t of types) {
        if (t === 0) out.push(null);
        else if (t <= 6) { const s = sz[t]; let v = 0; for (let i = 0; i < s; i++) v = v * 256 + b[p + i]; if (b[p] & 128) v -= Math.pow(2, 8 * s); out.push(v); p += s; }
        else if (t === 7) { out.push(dv.getFloat64(p)); p += 8; }
        else if (t === 8 || t === 9) out.push(t - 8);
        else { const l = (t - (t % 2 ? 13 : 12)) / 2, s = b.subarray(p, p + l); out.push(t % 2 ? dec.decode(s) : s.slice()); p += l; }
      }
      return out;
    }
    function walk(pno, out) {
      const off = (pno - 1) * ps, h = off + (pno === 1 ? 100 : 0), type = bytes[h], n = r16(bytes, h + 3);
      if (type === 0x05) {
        for (let i = 0; i < n; i++) walk(r32(bytes, off + r16(bytes, h + 12 + i * 2)), out);
        walk(r32(bytes, h + 8), out); return;
      }
      if (type !== 0x0D) throw new Error('Desteklenmeyen sayfa türü: ' + type);
      for (let i = 0; i < n; i++) {
        let c = off + r16(bytes, h + 8 + i * 2);
        const [P, a] = rv(c); c += a; const [, b2] = rv(c); c += b2;
        const L = localSize(P, U), rec = new Uint8Array(P); rec.set(bytes.subarray(c, c + L), 0);
        let got = L, nx = L < P ? r32(bytes, c + L) : 0;
        while (got < P && nx) { const po = (nx - 1) * ps, k = Math.min(U - 4, P - got); rec.set(bytes.subarray(po + 4, po + 4 + k), got); got += k; nx = r32(bytes, po); }
        out.push(decodeRec(rec));
      }
    }
    const schema = []; walk(1, schema);
    return {
      tables: () => schema.filter(r => r[0] === 'table').map(r => r[1]),
      rows: name => { const s = schema.find(r => r[0] === 'table' && r[1] === name); if (!s) return null; const o = []; walk(s[3], o); return o; }
    };
  }

  // ---------- uygulama verisi → tablolar ----------
  function tablolar(S, meta) {
    meta = meta || {};
    const st = S.start, keyOf = i => { const d = st.m + i; return (st.y + Math.floor(d / 12)) + '-' + (d % 12); };
    const ay = k => { const [y, m] = String(k).split('-').map(Number); return Number.isFinite(y) && Number.isFinite(m) ? y + '-' + String(m + 1).padStart(2, '0') : String(k); };
    const num = v => { if (v === '' || v === null || v === undefined) return null; const n = +v; return Number.isFinite(n) ? n : null; };
    const s = v => (v === null || v === undefined ? null : String(v));
    const cn = {}; (S.customers || []).forEach(c => { cn[c.id] = c.name; });
    const T = (name, cols, rows) => ({ name, cols, rows });
    const urunCols = [['musteri_id', 'TEXT'], ['musteri', 'TEXT'], ['malzeme_kodu', 'TEXT'], ['urun_adi', 'TEXT'], ['ay', 'TEXT'], ['miktar', 'REAL']];
    const items = src => {
      const rows = [];
      Object.keys(src || {}).forEach(c => (src[c] || []).forEach(it => {
        const v = (it && it.v) || {};
        if (Array.isArray(v)) { if (st) v.forEach((x, i) => { if (num(x) !== null) rows.push([c, s(cn[c]), s(it.code), s(it.name), ay(keyOf(i)), num(x)]); }); }
        else Object.keys(v).forEach(k => rows.push([c, s(cn[c]), s(it.code), s(it.name), ay(k), num(v[k])]));
      }));
      return rows;
    };
    const bilgi = [['format', 'ilac-siparis-takip-sqlite'], ['surum', '1'], ['olusturma', new Date().toISOString()],
      ['kaynak_kayit_tarihi', s(meta.savedAt)], ['kaydeden', s(meta.savedBy)], ['kayit_no', s(meta.rev)],
      ['donem_baslangic', st ? ay(keyOf(0)) : null], ['son_siparis_dosyasi', s(S.lastFile)],
      ['not', 'Aylar YYYY-AA biçimindedir. Geri yükleme "ham_veri" tablosundan yapılır; diğer tablolar okuma/raporlama içindir.']];
    const urunler = [], fiili = [], seriler = [], faturalar = [], arsiv = [];
    Object.keys(S.products || {}).forEach(c => (S.products[c] || []).forEach(p => urunler.push([c, s(cn[c]), s(p.code), s(p.name), num(p.batch), s(p.form)])));
    Object.keys(S.actual || {}).forEach(c => Object.keys(S.actual[c] || {}).forEach(k => {
      const a = S.actual[c][k]; if (st && Array.isArray(a)) a.forEach((x, i) => { if (num(x)) fiili.push([c, s(cn[c]), s(k), ay(keyOf(i)), num(x)]); });
    }));
    Object.keys(S.series || {}).forEach(c => Object.keys(S.series[c] || {}).forEach(k => Object.keys(S.series[c][k] || {}).forEach(mk => {
      (S.series[c][k][mk] || []).forEach((x, j) => {
        if (!x) return; const f = Array.isArray(x.f) ? x.f : [];
        if (num(x.q) === null && num(x.t) === null && !x.p && !x.d && !x.n && !f.length) return;
        seriler.push([c, s(cn[c]), s(k), ay(mk), j + 1, num(x.q), num(x.t), s(x.p || null), s(x.d || null), s(x.n || null), f.length]);
        f.forEach((y, i) => faturalar.push([c, s(cn[c]), s(k), ay(mk), j + 1, s(x.p || null), i + 1, num(y.q), num(y.t), s(y.d || null)]));
      });
    })));
    (S.arsiv || []).forEach(a => Object.keys(a.data || {}).forEach(c => (a.data[c] || []).forEach(it =>
      Object.keys((it && it.v) || {}).forEach(k => arsiv.push([s(a.id), s(a.ts), s(a.file), c, s(cn[c]), s(it.code), s(it.name), ay(k), num(it.v[k])])))));
    return [
      T('bilgi', [['anahtar', 'TEXT'], ['deger', 'TEXT']], bilgi),
      T('musteriler', [['musteri_id', 'TEXT'], ['musteri', 'TEXT']], (S.customers || []).map(c => [s(c.id), s(c.name)])),
      T('urunler', [['musteri_id', 'TEXT'], ['musteri', 'TEXT'], ['malzeme_kodu', 'TEXT'], ['urun_adi', 'TEXT'], ['parti_buyuklugu', 'REAL'], ['form', 'TEXT']], urunler),
      T('siparisler', urunCols, items(S.orders)),
      T('siparis_12ay', urunCols, items(S.ordB)),
      T('butce', urunCols, items(S.budget)),
      T('revize_butce', urunCols, items(S.revize)),
      T('fiili', [['musteri_id', 'TEXT'], ['musteri', 'TEXT'], ['urun_anahtari', 'TEXT'], ['ay', 'TEXT'], ['miktar', 'REAL']], fiili),
      T('seriler', [['musteri_id', 'TEXT'], ['musteri', 'TEXT'], ['malzeme_kodu', 'TEXT'], ['ay', 'TEXT'], ['seri_no', 'INTEGER'], ['fiili_miktar', 'REAL'],
        ['tutar_tl', 'REAL'], ['parti_no', 'TEXT'], ['fatura_tarihi', 'TEXT'], ['aciklama', 'TEXT'], ['fatura_sayisi', 'INTEGER']], seriler),
      T('faturalar', [['musteri_id', 'TEXT'], ['musteri', 'TEXT'], ['malzeme_kodu', 'TEXT'], ['ay', 'TEXT'], ['seri_no', 'INTEGER'], ['parti_no', 'TEXT'],
        ['fatura_no', 'INTEGER'], ['miktar', 'REAL'], ['tutar_tl', 'REAL'], ['fatura_tarihi', 'TEXT']], faturalar),
      T('siparis_arsivi', [['arsiv_id', 'TEXT'], ['arsiv_tarihi', 'TEXT'], ['dosya', 'TEXT'], ['musteri_id', 'TEXT'], ['musteri', 'TEXT'],
        ['malzeme_kodu', 'TEXT'], ['urun_adi', 'TEXT'], ['ay', 'TEXT'], ['miktar', 'REAL']], arsiv),
      T('ham_veri', [['json', 'TEXT']], [[JSON.stringify(S)]])
    ];
  }

  // Uygulama verisinden .db dosyası (Uint8Array) üretir
  function olustur(S, meta) { return buildFile(tablolar(S, meta)); }
  // .db dosyasından uygulama verisini geri okur (ham_veri tablosu)
  function oku(bytes) {
    const db = openFile(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
    const r = db.rows('ham_veri');
    if (!r || !r.length || typeof r[0][0] !== 'string') throw new Error('Bu veritabanında uygulama verisi (ham_veri tablosu) yok');
    const S = JSON.parse(r[0][0]);
    if (!S || !Array.isArray(S.customers)) throw new Error('ham_veri tablosundaki veri tanınmadı');
    return S;
  }
  return { olustur, oku, tablolar, buildFile, openFile };
});
