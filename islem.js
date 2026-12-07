'use strict';
// İşlem kaydı: kim, ne zaman, hangi bilgisayardan, neyi değiştirdi.
//
// Yer: <ortak klasör>/islem_kaydi/YYYY-AA/<kullanıcı>@<bilgisayar>.log  (ortak klasör yoksa bu bilgisayardaki veri klasörü)
//   - Her kullanıcı/bilgisayar kendi dosyasına yazar (aynı anda yazan iki kişi birbirini bozmasın).
//   - Her satır şifrelidir (veri anahtarı; içerikte veri değerleri olabilir) ve bir önceki satırın özetini içerir (hash zinciri):
//     arada bir satır silinir ya da değiştirilirse zincir kopar ve "Bütünlük kontrolü" bunu gösterir.
//   - Her bilgisayar kendi satırlarının bir kopyasını da kendinde tutar. Ortak klasördeki dosya silinir ya da kısaltılırsa
//     bir sonraki yazmada kopyadan geri yazılır ve kayda "uyarı" düşülür.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const KLASOR = 'islem_kaydi';
const AY = ['Oca', 'Şub', 'Mar', 'Nis', 'May', 'Haz', 'Tem', 'Ağu', 'Eyl', 'Eki', 'Kas', 'Ara'];
const MAX_SATIR = 300;
const sha = s => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const safe = s => String(s).replace(/[^A-Za-z0-9çğıöşüÇĞİÖŞÜ._-]+/g, '_').slice(0, 60);
const satirOzet = (p, s, ts, e) => sha(p + '|' + s + '|' + ts + '|' + JSON.stringify(e));

// ---------- veri farkı → okunabilir satırlar ----------
const nc = x => String(x == null ? '' : x).trim().replace(/\.0+$/, '');
const mkAd = k => { const [y, m] = String(k).split('-').map(Number); return Number.isFinite(y) && Number.isFinite(m) && m >= 0 && m < 12 ? AY[m] + ' ' + y : String(k); };
const fv = v => v === undefined || v === null || v === '' ? '(boş)' : typeof v === 'number' ? v.toLocaleString('tr-TR', { maximumFractionDigits: 2 }) : String(v).length > 80 ? String(v).slice(0, 80) + '…' : String(v);
const esit = (a, b) => (a === undefined || a === null || a === '' ? '' : a) === (b === undefined || b === null || b === '' ? '' : b) || (typeof a === 'number' || typeof b === 'number') && +a === +b && a !== '' && b !== '';
const birlesim = (...os) => [...new Set(os.flatMap(o => Object.keys(o || {})))];

function farkBul(A, B) {
  A = A || {}; B = B || {};
  const out = [], add = s => out.push(s);
  const cust = id => { const c = (B.customers || []).find(x => x.id === id) || (A.customers || []).find(x => x.id === id); return c ? c.name : id; };
  const urun = (c, k) => {
    for (const S of [B, A]) {
      const p = ((S.products || {})[c] || []).find(x => nc(x.code) === k); if (p && p.name) return p.name;
      for (const t of ['orders', 'budget', 'revize']) { const it = ((S[t] || {})[c] || []).find(x => (nc(x.code) || x.name) === k); if (it && it.name) return it.name; }
    }
    return k;
  };
  const winKey = (S, i) => { const st = S.start; if (!st) return String(i); const d = st.m + i; return (st.y + Math.floor(d / 12)) + '-' + (d % 12); };

  // Müşteriler
  const ca = new Map((A.customers || []).map(c => [c.id, c])), cb = new Map((B.customers || []).map(c => [c.id, c]));
  for (const [id, c] of cb) { if (!ca.has(id)) add('Müşteri eklendi: ' + c.name); else if (ca.get(id).name !== c.name) add('Müşteri adı değişti: ' + ca.get(id).name + ' → ' + c.name); }
  for (const [id, c] of ca) if (!cb.has(id)) add('Müşteri silindi: ' + c.name);

  // Ürün tanımları
  for (const c of birlesim(A.products, B.products)) {
    const pa = new Map(((A.products || {})[c] || []).map(p => [nc(p.code), p])), pb = new Map(((B.products || {})[c] || []).map(p => [nc(p.code), p]));
    for (const [k, p] of pb) {
      const o = pa.get(k);
      if (!o) { add('Ürün tanımı eklendi · ' + cust(c) + ' · ' + (p.name || k) + ' (' + k + ')' + (p.batch ? ', parti ' + fv(p.batch) : '')); continue; }
      for (const f of birlesim(o, p)) if (f !== 'code' && JSON.stringify(o[f]) !== JSON.stringify(p[f]))
        add('Ürün tanımı · ' + cust(c) + ' · ' + (p.name || k) + ' · ' + ({ name: 'Ad', batch: 'Parti büyüklüğü' }[f] || f) + ': ' + fv(o[f]) + ' → ' + fv(p[f]));
    }
    for (const [k, p] of pa) if (!pb.has(k)) add('Ürün tanımı silindi · ' + cust(c) + ' · ' + (p.name || k));
  }

  // Sipariş / bütçe listeleri (ürün × ay)
  const agg = arr => { const m = {}; (arr || []).forEach(it => { const k = nc(it.code) || it.name; if (!k) return; if (!m[k]) m[k] = { ...it, v: {} }; const v = it.v || {};
    if (Array.isArray(v)) v.forEach((x, i) => { m[k].v[i] = (+m[k].v[i] || 0) + (+x || 0); }); else Object.keys(v).forEach(mk => { m[k].v[mk] = (+m[k].v[mk] || 0) + (+v[mk] || 0); }); }); return m; };
  for (const [key, ad] of [['orders', 'Sipariş'], ['budget', 'Bütçe'], ['revize', 'Revize bütçe'], ['ordB', 'Sipariş (12 ay)'], ['ord12', 'Sipariş (12 ay, eski)']]) {
    for (const c of birlesim(A[key], B[key])) {
      const ma = agg((A[key] || {})[c]), mb = agg((B[key] || {})[c]);
      for (const k of birlesim(ma, mb)) {
        const a = ma[k], b = mb[k], nm = (b || a).name || urun(c, k);
        if (!a) { add(ad + ' · ' + cust(c) + ' · ' + nm + ': ürün eklendi'); continue; }
        if (!b) { add(ad + ' · ' + cust(c) + ' · ' + nm + ': ürün çıkarıldı'); continue; }
        for (const mk of birlesim(a.v, b.v)) if ((+a.v[mk] || 0) !== (+b.v[mk] || 0))
          add(ad + ' · ' + cust(c) + ' · ' + nm + ' · ' + mkAd(/^\d+$/.test(mk) ? winKey(B, +mk) : mk) + ': ' + fv(+a.v[mk] || 0) + ' → ' + fv(+b.v[mk] || 0));
      }
    }
  }

  // Seri / parti / fatura girişleri
  const SF = { q: 'Fiili miktar', t: 'Tutar TL', p: 'Parti no', d: 'Fatura tarihi', n: 'Açıklama' };
  for (const c of birlesim(A.series, B.series)) for (const k of birlesim((A.series || {})[c], (B.series || {})[c])) {
    const sa = ((A.series || {})[c] || {})[k] || {}, sb = ((B.series || {})[c] || {})[k] || {};
    for (const mk of birlesim(sa, sb)) {
      const ra = sa[mk] || [], rb = sb[mk] || [], on = 'Seri · ' + cust(c) + ' · ' + urun(c, k) + ' · ' + mkAd(mk) + ' · ';
      for (let j = 0; j < Math.max(ra.length, rb.length); j++) {
        const x = ra[j], y = rb[j], sn = on + (j + 1) + '. seri';
        const bos = r => !r || (['q', 't', 'p', 'd', 'n'].every(f => r[f] === undefined || r[f] === '' || r[f] === null) && !(r.f || []).length);
        if (!x && y) { if (!bos(y)) add(sn + ' eklendi'); }
        else if (x && !y) { if (!bos(x)) add(sn + ' silindi'); }
        if (!x || !y) continue;
        for (const f of Object.keys(SF)) if (!esit(x[f], y[f])) add(sn + ' · ' + SF[f] + ': ' + fv(x[f]) + ' → ' + fv(y[f]));
        const fa = x.f || [], fb = y.f || [];
        for (let i = 0; i < Math.max(fa.length, fb.length); i++) {
          const u = fa[i], w = fb[i], fn = sn + ' · ' + (i + 1) + '. fatura';
          const fd = r => [r.q !== '' && r.q != null ? fv(r.q) + ' kutu' : null, r.t !== '' && r.t != null ? fv(r.t) + ' TL' : null, r.d || null].filter(Boolean).join(', ');
          if (!u) { add(fn + ' eklendi' + (fd(w) ? ': ' + fd(w) : '')); continue; } if (!w) { add(fn + ' silindi' + (fd(u) ? ' (' + fd(u) + ')' : '')); continue; }
          for (const f of ['q', 't', 'd']) if (!esit(u[f], w[f])) add(fn + ' · ' + SF[f] + ': ' + fv(u[f]) + ' → ' + fv(w[f]));
        }
      }
    }
  }

  // Fiili (elle giriş)
  for (const c of birlesim(A.actual, B.actual)) for (const k of birlesim((A.actual || {})[c], (B.actual || {})[c])) {
    const a = ((A.actual || {})[c] || {})[k] || [], b = ((B.actual || {})[c] || {})[k] || [];
    for (let i = 0; i < Math.max(a.length, b.length); i++) if ((+a[i] || 0) !== (+b[i] || 0))
      add('Fiili · ' + cust(c) + ' · ' + urun(c, k) + ' · ' + mkAd(winKey(B, i)) + ': ' + fv(+a[i] || 0) + ' → ' + fv(+b[i] || 0));
  }

  // Notlar
  for (const [key, ad] of [['pnotes', 'Ürün notu'], ['mnotes', 'Ay notu']]) for (const n of birlesim(A[key], B[key])) {
    const a = (A[key] || {})[n], b = (B[key] || {})[n]; if (esit(a, b)) continue;
    const [c, k, mk] = String(n).split('|');
    add(ad + ' · ' + cust(c) + ' · ' + urun(c, k) + (mk ? ' · ' + mkAd(mk) : '') + ': ' + fv(a) + ' → ' + fv(b));
  }

  // Forecast taslakları
  if (JSON.stringify(A.fc || null) !== JSON.stringify(B.fc || null)) {
    if (!A.fc && B.fc) add('Forecast dönemi açıldı: ' + mkAd(B.fc.start.y + '-' + B.fc.start.m));
    else if (A.fc && !B.fc) add('Forecast dönemi kapatıldı');
    if (A.fc && B.fc && (A.fc.start.y !== B.fc.start.y || A.fc.start.m !== B.fc.start.m)) add('Forecast dönemi başlangıcı: ' + mkAd(A.fc.start.y + '-' + A.fc.start.m) + ' → ' + mkAd(B.fc.start.y + '-' + B.fc.start.m));
    const DU = { bekliyor: 'Bekliyor', taslak: 'Taslak', onay: 'Onaylandı', degisimyok: 'Değişiklik yok' };
    const da = (A.fc && A.fc.drafts) || {}, db = (B.fc && B.fc.drafts) || {};
    if (A.fc && B.fc) for (const c of birlesim(da, db)) {
      const x = da[c] || {}, y = db[c] || {};
      if ((x.st || 'bekliyor') !== (y.st || 'bekliyor')) add('Forecast · ' + cust(c) + ': ' + (DU[x.st] || 'Bekliyor') + ' → ' + (DU[y.st] || 'Bekliyor'));
      const ma = agg(x.items), mb = agg(y.items); let n = 0;
      for (const k of birlesim(ma, mb)) for (const mk of birlesim((ma[k] || {}).v, (mb[k] || {}).v)) if ((+((ma[k] || {}).v || {})[mk] || 0) !== (+((mb[k] || {}).v || {})[mk] || 0)) n++;
      if (n) add('Forecast taslağı · ' + cust(c) + ': ' + n + ' hücre değişti' + (y.src && y.src !== x.src ? ' (' + y.src + ')' : ''));
    }
  }
  // Arşiv
  const aa = new Set((A.arsiv || []).map(x => x.id)), ab = new Set((B.arsiv || []).map(x => x.id));
  (B.arsiv || []).forEach(x => { if (!aa.has(x.id)) add('Siparişler arşivlendi (' + (x.file ? x.file + ', ' : '') + new Date(x.ts).toLocaleString('tr-TR') + ')'); });
  (A.arsiv || []).forEach(x => { if (!ab.has(x.id)) add('Arşiv kaydı silindi (' + new Date(x.ts).toLocaleString('tr-TR') + ')'); });
  // Diğer
  if (JSON.stringify(A.start || null) !== JSON.stringify(B.start || null)) add('Dönem başlangıcı: ' + (A.start ? mkAd(A.start.y + '-' + A.start.m) : '(yok)') + ' → ' + (B.start ? mkAd(B.start.y + '-' + B.start.m) : '(yok)'));
  if ((A.lastFile || '') !== (B.lastFile || '') && B.lastFile) add('Sipariş verisi güncellendi: ' + B.lastFile);
  const BILINEN = new Set(['customers', 'products', 'orders', 'budget', 'revize', 'ordB', 'ord12', 'series', 'actual', 'pnotes', 'mnotes', 'fc', 'arsiv', 'start', 'lastFile', 'lastLoaded', 'prev', 'manualMark', 'months', 'fcLast']);
  for (const k of birlesim(A, B)) if (!BILINEN.has(k) && JSON.stringify(A[k]) !== JSON.stringify(B[k])) add('Ayar değişti: ' + k + (typeof B[k] !== 'object' ? ' = ' + fv(B[k]) : ''));
  return out;
}
// Çok satırlı farkı özetle: ilk MAX_SATIR satır + başlık bazında sayılar
function ozetle(satirlar) {
  if (satirlar.length <= MAX_SATIR) return { satirlar, kirpildi: 0 };
  const say = {}; satirlar.forEach(s => { const b = s.split(' · ')[0].split(':')[0]; say[b] = (say[b] || 0) + 1; });
  return { satirlar: satirlar.slice(0, MAX_SATIR).concat(['… toplam ' + satirlar.length + ' değişiklik: ' + Object.entries(say).map(([k, v]) => k + ' ' + v).join(', ')]), kirpildi: satirlar.length - MAX_SATIR };
}

// ---------- kayıt dosyaları ----------
function createIslem({ kokDir, yerelDir, crypt, kimlik, oturum }) {
  // kokDir(): o anki asıl klasör (ortak klasör ya da bu bilgisayardaki veri klasörü)
  const zincir = new Map();  // göreli dosya yolu → { s, h }
  let q = Promise.resolve();
  const sira = fn => { const r = q.then(fn, fn); q = r.catch(() => {}); return r; };
  const goreli = d => path.join(d.toISOString().slice(0, 7), safe(kimlik().user) + '@' + safe(kimlik().host) + '.log');

  async function satirlar(file) { try { return (await fsp.readFile(file, 'utf8')).split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch (e) { return null; } }
  async function yaz(file, text) {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const tmp = file + '.' + process.pid + '.' + crypto.randomBytes(3).toString('hex') + '.tmp';
    await fsp.writeFile(tmp, text, 'utf8');
    for (let i = 0; ; i++) { try { await fsp.rename(tmp, file); return; } catch (e) { if (i < 6 && ['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) { await new Promise(r => setTimeout(r, 150)); continue; } await fsp.unlink(tmp).catch(() => {}); throw e; } }
  }

  // Ortak dosyayı yerel kopyayla karşılaştır; eksik/değişmişse kopyadan geri yaz ve uyarı satırı ekle
  async function esitle(rel, uyarilar) {
    const yerel = path.join(yerelDir, rel), ortak = path.join(kokDir(), KLASOR, rel);
    if (path.resolve(yerel) === path.resolve(ortak)) return;
    const ly = await satirlar(yerel) || [], lo = await satirlar(ortak);
    if (lo && lo.length >= ly.length && ly.every((x, i) => lo[i] && lo[i].h === x.h)) {
      if (lo.length > ly.length) await yaz(yerel, lo.map(x => JSON.stringify(x)).join('\n') + '\n'); // başka oturumdan aynı kullanıcı/bilgisayar
      return;
    }
    if (ly.length) {
      uyarilar.push(lo ? 'Ortak klasördeki işlem kaydı dosyası değiştirilmiş ya da kısaltılmış bulundu (' + rel + '); bu bilgisayardaki kopyadan geri yazıldı.'
        : 'Ortak klasördeki işlem kaydı dosyası silinmiş bulundu (' + rel + '); bu bilgisayardaki kopyadan geri yazıldı.');
      await yaz(ortak, ly.map(x => JSON.stringify(x)).join('\n') + '\n');
    }
  }

  async function ekle0(tur, ozet, ayrinti) {
    if (!crypt.acik()) return;
    const now = new Date(), rel = goreli(now), yerel = path.join(yerelDir, rel), ortak = path.join(kokDir(), KLASOR, rel);
    const uyarilar = [];
    try { await esitle(rel, uyarilar); } catch (e) { /* ortak alana ulaşılamıyor: yerelde biriktir */ }
    if (!zincir.has(rel)) { const l = await satirlar(yerel) || []; const son = l[l.length - 1]; zincir.set(rel, son ? { s: son.s, h: son.h } : { s: 0, h: '' }); }
    const o = oturum() || {}, kim = kimlik();
    const kayitlar = uyarilar.map(u => ({ tur: 'Uyarı', ozet: u, ayrinti: [] })).concat([{ tur, ozet, ayrinti: ayrinti || [] }]);
    let ek = '';
    for (const k of kayitlar) {
      const z = zincir.get(rel), s = z.s + 1, ts = new Date().toISOString();
      const e = crypt.sifrele(JSON.stringify({ u: kim.user, ad: o.ad || kim.user, rol: o.rolAd || '', host: kim.host, tur: k.tur, ozet: k.ozet, ayrinti: k.ayrinti }));
      const h = satirOzet(z.h, s, ts, e);
      ek += JSON.stringify({ s, ts, p: z.h, e, h }) + '\n'; zincir.set(rel, { s, h });
    }
    await fsp.mkdir(path.dirname(yerel), { recursive: true });
    await fsp.appendFile(yerel, ek, 'utf8');
    if (path.resolve(yerel) !== path.resolve(ortak)) {
      try { await fsp.mkdir(path.dirname(ortak), { recursive: true }); await fsp.appendFile(ortak, ek, 'utf8'); }
      catch (e) { /* çevrimdışı: bir sonraki yazmada esitle() eksikleri tamamlar */ }
    }
  }
  const ekle = (tur, ozet, ayrinti) => sira(() => ekle0(tur, ozet, ayrinti)).catch(() => {});

  // Veri kaydı: önceki ve yeni veri arasındaki farkı yaz
  let oncekiJson = null, oncekiObj = null;
  function veriKaydi(onceJson, yeniJson) {
    if (onceJson === yeniJson) { oncekiJson = yeniJson; oncekiObj = null; return; }
    let A; try { A = !onceJson ? {} : onceJson === oncekiJson && oncekiObj ? oncekiObj : JSON.parse(onceJson); } catch (e) { A = {}; }
    let B; try { B = JSON.parse(yeniJson); } catch (e) { return; }
    oncekiJson = yeniJson; oncekiObj = B;
    const f = farkBul(A, B); if (!f.length) return;
    const { satirlar: s } = ozetle(f);
    ekle('Veri değişikliği', f.length === 1 ? f[0] : f.length + ' değişiklik — ' + f[0], s);
  }

  // ---------- okuma (yönetici) ----------
  async function dosyalar() {
    const kok = path.join(kokDir(), KLASOR), out = [];
    let aylar = []; try { aylar = (await fsp.readdir(kok)).filter(x => /^\d{4}-\d{2}$/.test(x)); } catch (e) {}
    for (const a of aylar) { let n = []; try { n = (await fsp.readdir(path.join(kok, a))).filter(x => x.endsWith('.log')); } catch (e) {} n.forEach(x => out.push({ rel: path.join(a, x), ay: a, file: path.join(kok, a, x) })); }
    return out;
  }
  async function liste({ bas, bit, kullanici, tur, ara, limit } = {}) {
    await sira(async () => {}); // bekleyen yazmalar bitsin
    const fs0 = await dosyalar(), sonuc = [];
    const ba = bas ? bas.slice(0, 7) : null, bi = bit ? bit.slice(0, 7) : null;
    for (const f of fs0) {
      if ((ba && f.ay < ba) || (bi && f.ay > bi)) continue;
      const l = await satirlar(f.file) || [];
      for (const x of l) {
        if (bas && x.ts < bas) continue; if (bit && x.ts > bit + 'T23:59:59.999Z') continue;
        let d; try { d = JSON.parse(crypt.coz(x.e)); } catch (e) { d = { u: '?', ad: '?', host: '?', tur: 'Okunamadı', ozet: 'Bu satır çözülemedi (' + (e.anahtarYok ? 'anahtar yok' : 'bozuk') + ')', ayrinti: [] }; }
        if (kullanici && d.u !== kullanici) continue;
        if (tur && d.tur !== tur) continue;
        if (ara) { const t = (d.ozet + ' ' + (d.ayrinti || []).join(' ')).toLocaleLowerCase('tr-TR'); if (!t.includes(String(ara).toLocaleLowerCase('tr-TR'))) continue; }
        sonuc.push({ ts: x.ts, ...d, dosya: f.rel, s: x.s });
      }
    }
    sonuc.sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0));
    const n = sonuc.length, lim = limit || 2000;
    return { toplam: n, kayitlar: sonuc.slice(0, lim), kullanicilar: [...new Set(sonuc.map(x => x.u))].sort(), turler: [...new Set(sonuc.map(x => x.tur))].sort() };
  }
  // Zincir kontrolü: her dosyada satırlar sırayla birbirine bağlı mı, özetler tutuyor mu?
  async function kontrol() {
    const fs0 = await dosyalar(), sorunlar = []; let satir = 0;
    for (const f of fs0) {
      const l = await satirlar(f.file);
      if (!l) { sorunlar.push(f.rel + ': dosya okunamadı'); continue; }
      let p = '';
      l.forEach((x, i) => {
        satir++;
        if (x.s !== i + 1) sorunlar.push(f.rel + ': ' + (i + 1) + '. satırın sıra numarası ' + x.s + ' (arada satır silinmiş olabilir)');
        if (x.p !== p) sorunlar.push(f.rel + ': ' + (i + 1) + '. satır bir öncekine bağlı değil (silme ya da ekleme yapılmış)');
        if (satirOzet(x.p, x.s, x.ts, x.e) !== x.h) sorunlar.push(f.rel + ': ' + (i + 1) + '. satır değiştirilmiş (özet tutmuyor)');
        p = x.h;
      });
    }
    return { dosya: fs0.length, satir, sorunlar };
  }

  return { ekle, veriKaydi, liste, kontrol, bekle: () => sira(async () => {}) };
}

module.exports = { createIslem, farkBul, ozetle, KLASOR };
