// e-Fatura PDF'inden fatura satırlarını okur. Dosya bu bilgisayardan çıkmaz; okuma pdf.js ile program içinde yapılır.
// PDF'teki yazılar konumlarıyla alınır, satır tablosu başlıklara (Mal Hizmet, Mktr, Birim Fiyat …) göre çözülür.
(function (kok) {
  'use strict';
  const sayi = s => { const n = parseFloat(String(s).replace(/\./g, '').replace(',', '.')); return isFinite(n) ? n : null; };
  const norm = s => String(s || '').toLocaleUpperCase('tr').replace(/İ/g, 'I').replace(/Ş/g, 'S').replace(/Ğ/g, 'G').replace(/Ü/g, 'U').replace(/Ö/g, 'O').replace(/Ç/g, 'C')
    .replace(/[^A-Z0-9]+/g, ' ').trim();

  // Yazıları sözcüklere ayır (PDF bitişik hücreleri tek parça verebilir), sonra bölünmüş sözcükleri birleştir. Sütun ayrımı başlık konumuyla yapılır.
  function parcala(items) {
    const it = [];
    items.forEach(i => { const L = i.s.length; if (!L) return; const re = /\S+/g; let m; while ((m = re.exec(i.s))) it.push({ s: m[0], x: i.x + i.w * m.index / L, w: i.w * m[0].length / L, y: i.y, h: i.h }); });
    it.sort((a, b) => b.y - a.y || a.x - b.x); const sat = [];
    it.forEach(i => { const l = sat.find(l => Math.abs(l.y - i.y) < Math.max(1.5, Math.min(l.h, i.h) * 0.3)); if (l) l.i.push(i); else sat.push({ y: i.y, h: i.h, i: [i] }); });
    const out = [];
    sat.forEach(l => { let s = null; l.i.sort((a, b) => a.x - b.x).forEach(i => { const h = Math.max(i.h, 1);
      if (s && i.x - s.x2 < h * 0.1) { s.s += i.s; s.x2 = Math.max(s.x2, i.x + i.w); } else out.push(s = { s: i.s, x: i.x, x2: i.x + i.w, y: l.y, h }); }); });
    return out;
  }
  const satirlar = seg => { const m = []; seg.forEach(s => { const l = m.find(l => l.y === s.y); if (l) l.l.push(s); else m.push({ y: s.y, l: [s] }); });
    m.sort((a, b) => b.y - a.y).forEach(l => { l.l.sort((a, b) => a.x - b.x); l.s = l.l.map(x => x.s).join(' '); }); return m; };

  function cozAciklama(t) {
    const o = {}, p = t.match(/Parti\s*no\s*:\s*([^|\s]+)/i), i = t.match(/[İIiı]rsaliye\s*no\s*:\s*([^|\s]+)/i), s = t.match(/Sevk\s*Tarihi\s*:\s*(\d{4})(\d{2})(\d{2})/i);
    o.ad = t.split(/\s*\|?\s*(?:Sevk\s*Tarihi|[İIiı]rsaliye\s*no|Parti\s*no)\s*:/i)[0].replace(/\s+/g, ' ').trim();
    o.parti = p ? p[1] : ''; o.irsaliye = i ? i[1] : ''; o.sevk = s ? s[1] + '-' + s[2] + '-' + s[3] : '';
    return o;
  }

  const BASLIK = /^(S\.?|No|[ÜU]r[üu]n|Kodu|Mal|Hizmet|Parti|Mktr|Miktar|Birim|Fiyat|Kurum|[ÖO]zel|Ticari|[İI]sk\.?|KDV|%|Tutar[ıi])$/i;
  // sayfalar: [[{s,x,y,w,h}]] (y yukarı doğru artar)
  function coz(sayfalar) {
    const f = { no: '', tarih: '', tip: '', toplam: null, metin: '', satirlar: [], uyari: [] };
    let kol = null, beklenen = 0;
    sayfalar.forEach(items => {
      const seg = parcala(items), sat = satirlar(seg), hepsi = sat.map(l => l.s).join('\n');
      f.metin += hepsi + '\n';
      let m;
      if (!f.no && (m = hepsi.match(/Fatura\s*No\s*:?\s*([A-Z0-9]{3}20\d{11})\b/i))) f.no = m[1].toUpperCase();
      if (!f.tarih && (m = hepsi.match(/Fatura\s*Tarihi\s*:?\s*(\d{2})[.\-\/](\d{2})[.\-\/](\d{4})/i))) f.tarih = m[3] + '-' + m[2] + '-' + m[1];
      if (!f.tip && (m = hepsi.match(/Fatura\s*Tipi\s*:?\s*([A-ZİI]+)/))) f.tip = m[1];
      if (f.toplam === null && (m = hepsi.match(/(?:^|\s)TOPLAM\s*:?\s*([\d.]+,\d{2})\s*TL/m))) f.toplam = sayi(m[1]);
      // Tablo başlığı
      const mk = seg.find(s => /^(Mktr|Miktar)$/i.test(s.s) && seg.some(b => /^Mal$/i.test(b.s) && b.x < s.x && Math.abs(b.y - s.y) < s.h * 2.2));
      let ust = Infinity;
      if (mk) {
        const bas = seg.filter(s => Math.abs(s.y - mk.y) < mk.h * 2.2 && s.x < mk.x), mh = bas.filter(s => /^Mal$/i.test(s.s)).pop();
        const uk = bas.filter(s => s.x < mh.x && /^([ÜU]r[üu]n|Kodu)$/i.test(s.s)), pn = bas.filter(s => s.x > mh.x && /^Parti$/i.test(s.s)).pop();
        kol = { sol: uk.length ? Math.max(...uk.map(s => s.x2)) - 1 : mh.x - (mk.x - mh.x), sag: (pn || mk).x - 1, kodSol: uk.length ? Math.min(...uk.map(s => s.x)) - mk.h : null, mk: mk.x - 1 };
        // Başlığın son satırı: yalnızca başlık sözcüklerinden oluşan satırlar (hücrelerde başlık 1–3 satıra bölünebilir)
        ust = mk.y - 0.5; for (const l of sat.filter(l => l.y < mk.y)) { if (l.s.split(' ').every(w => BASLIK.test(w))) ust = l.y - 0.5; else break; }
      }
      if (!kol) return;
      const altS = sat.find(l => l.y < ust && /^(TOPLAM|FATURA TUTARI|K\.?D\.?V\.?\s*%)/.test(l.l.filter(s => s.x > kol.sag).map(s => s.s).join(' '))), alt = altS ? altS.y + 0.5 : -Infinity;
      const g = seg.filter(s => s.y < ust && s.y > alt);
      // Her ürün satırı: "miktar birim fiyat TL … tutar TL"
      const cap = satirlar(g.filter(s => s.x >= kol.sag)).map(l => {
        const r = l.s.match(/(?:^|\s)([\d.]+(?:,\d+)?)\s+([A-Za-zÇĞİÖŞÜçğıöşü.]+)\s+([\d.]+(?:,\d+)?)\s*(TL|TRY|USD|EUR|GBP)\b.*?([\d.]+,\d{2})\s*(TL|TRY|USD|EUR|GBP)\s*$/);
        return r && { y: l.y, q: sayi(r[1]), birim: r[2], fiyat: sayi(r[3]), tutar: sayi(r[5]), para: r[6] === 'TRY' ? 'TL' : r[6], pk: l.l.filter(s => s.x < kol.mk && s.x2 < kol.mk + 1).map(s => s.s).join('') };
      }).filter(Boolean);
      beklenen += seg.filter(s => s.y < ust && s.y > alt && s.x2 <= kol.sol && /^\d{3}$/.test(s.s)).length;
      const ac = satirlar(g.filter(s => s.x >= kol.sol && s.x < kol.sag));
      // Açıklama hücresi, miktar satırına dikey ortalı: her ürün için ortası o satıra en yakın düşen satır grubunu al
      let bl = [], b = 0;
      cap.forEach((c, n) => { let en = Infinity, e = b; const son = ac.length - (cap.length - 1 - n);
        for (let k = b; k < son; k++) { const u = Math.abs((ac[b].y + ac[k].y) / 2 - c.y); if (u < en - 0.01) { en = u; e = k; } }
        bl.push(ac.slice(b, e + 1).map(l => l.s).join(' ')); b = e + 1; });
      // Ortalama tutmadıysa "Parti no" yazısına göre böl (her hücre onunla bitiyor)
      if (b < ac.length || bl.some(t => !/Parti\s*no\s*:/i.test(t))) { const b2 = []; let t = ''; ac.forEach(l => { t += (t ? ' ' : '') + l.s; if (/Parti\s*no\s*:\s*\S+/i.test(t)) { b2.push(t); t = ''; } });
        if (b2.length === cap.length && !t) bl = b2; }
      cap.forEach((c, n) => { const o = cozAciklama(bl[n] || '');
        const kod = kol.kodSol === null ? '' : g.filter(s => s.x >= kol.kodSol && s.x < kol.sol && Math.abs(s.y - c.y) < s.h).map(s => s.s).join('');
        f.satirlar.push({ ...o, parti: o.parti || c.pk, kod, q: c.q, birim: c.birim, fiyat: c.fiyat, tutar: c.tutar, para: c.para }); });
    });
    if (beklenen > f.satirlar.length) f.uyari.push('Faturada ' + beklenen + ' satır var, ' + f.satirlar.length + ' tanesi okunabildi.');
    if (f.toplam !== null && f.satirlar.length) { const t = f.satirlar.reduce((a, x) => a + (x.tutar || 0), 0); if (Math.abs(t - f.toplam) > 0.05) f.uyari.push('Okunan satırların toplamı faturadaki TOPLAM ile tutmuyor.'); }
    return f;
  }

  let kitap = null;
  async function pdfjs() {
    if (!kitap) { globalThis.pdfjsWorker = await import(new URL('vendor/pdf.worker.js', document.baseURI).href); kitap = await import(new URL('vendor/pdf.js', document.baseURI).href); }
    return kitap;
  }
  async function oku(buf) {
    const p = await pdfjs(), is = p.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 }), d = await is.promise, say = [];
    try { for (let n = 1; n <= Math.min(d.numPages, 30); n++) { const pg = await d.getPage(n), vp = pg.getViewport({ scale: 1 }), t = await pg.getTextContent();
      say.push(t.items.filter(i => i.str).map(i => { const a = p.Util.transform(vp.transform, i.transform); return { s: i.str, x: a[4], y: -a[5], w: i.width, h: Math.hypot(a[2], a[3]) || i.height || 8 }; })); } }
    finally { is.destroy(); }
    if (!say.some(s => s.length)) throw new Error('Bu PDF\'te okunabilir yazı yok (taranmış resim olabilir).');
    return coz(say);
  }
  kok.FaturaOku = { oku, coz, norm };
})(typeof window !== 'undefined' ? window : module.exports);
