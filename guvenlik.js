'use strict';
// Kullanıcı girişi, roller ve şifreleme anahtarları (yalnızca ana süreçte çalışır; anahtarlar sayfaya hiç gitmez).
//
// Kullanıcı dosyası: <ortak klasör>/siparis_kullanicilar.json (ortak klasör yoksa bu bilgisayardaki veri klasörü)
//   - Veri, rastgele bir VERİ ANAHTARI (DEK, 256 bit) ile AES-256-GCM kullanılarak şifrelenir.
//   - Her kullanıcının X25519 anahtar çifti vardır. Gizli anahtar, kullanıcının şifresinden scrypt ile türetilen
//     anahtarla şifreli saklanır. DEK her kullanıcının açık anahtarına ayrı ayrı "sarılır" (ECIES: X25519 + HKDF + AES-GCM).
//     Böylece yönetici, başkalarının şifresini bilmeden kullanıcı ekleyebilir, şifre sıfırlayabilir, DEK'i yenileyebilir.
//   - Yönetici yetkisi bir Ed25519 imza anahtarıdır (her yöneticiye ve kurtarma anahtarına sarılı). Kullanıcı listesi,
//     roller ve sarılı anahtarlar bu anahtarla imzalanır; biri dosyayı elle değiştirip kendini yönetici yaparsa imza tutmaz.
//     Her bilgisayar ilk girişte yönetici açık anahtarını hatırlar (sabitleme); sonradan değişirse giriş reddedilir.
//   - Kullanıcı silinince DEK yenilenir; eski DEK'ler yeni DEK ile şifreli olarak saklanır (eski yedekler açılabilsin).
//   - Kurtarma anahtarı: kurulumda bir kez gösterilen kod; tüm yönetici şifreleri unutulursa yönetici olarak girer.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const KR_NAME = 'siparis_kullanicilar.json';
const ROLLER = { yonetici: 'Yönetici', kullanici: 'Kullanıcı', izleyici: 'İzleyici' };
const SCRYPT = { N: 1 << 15, r: 8, p: 1 };
const MAXMEM = 128 * 1024 * 1024;
const KILIT_DENEME = 5, KILIT_SURE = 5 * 60 * 1000;
const VARSAYILAN = { kilitDk: 15, minUzunluk: 8 };

const b64 = b => Buffer.from(b).toString('base64');
const unb = s => Buffer.from(s, 'base64');
const now = () => new Date().toISOString();
const normU = u => String(u || '').trim().toLocaleLowerCase('tr-TR');
class GirisHatasi extends Error { constructor(m, code) { super(m); this.code = code || 'giris'; } }

// ---------- kripto yardımcıları ----------
function aesEnc(key, data, aad) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv);
  if (aad) c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(data), c.final()]);
  return { iv: b64(iv), tag: b64(c.getAuthTag()), ct: b64(ct) };
}
function aesDec(key, o, aad) {
  const d = crypto.createDecipheriv('aes-256-gcm', key, unb(o.iv));
  if (aad) d.setAAD(Buffer.from(aad));
  d.setAuthTag(unb(o.tag));
  return Buffer.concat([d.update(unb(o.ct)), d.final()]);
}
const scryptKey = (secret, salt, p) => crypto.scryptSync(String(secret).normalize('NFC'), salt, 32, { N: p.N, r: p.r, p: p.p, maxmem: MAXMEM });
function lockPriv(privKey, secret) {
  const salt = crypto.randomBytes(16), k = scryptKey(secret, salt, SCRYPT);
  return { salt: b64(salt), ...SCRYPT, ...aesEnc(k, privKey.export({ type: 'pkcs8', format: 'der' }), 'ozel-anahtar') };
}
function unlockPriv(o, secret) {
  const k = scryptKey(secret, unb(o.salt), o);
  let der; try { der = aesDec(k, o, 'ozel-anahtar'); } catch (e) { return null; }
  return crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
}
const pubB64 = k => b64(k.export({ type: 'spki', format: 'der' }));
const pubKey = s => crypto.createPublicKey({ key: unb(s), format: 'der', type: 'spki' });
function wrap(recipientPubB64, secret, info) {
  const eph = crypto.generateKeyPairSync('x25519');
  const shared = crypto.diffieHellman({ privateKey: eph.privateKey, publicKey: pubKey(recipientPubB64) });
  const epk = pubB64(eph.publicKey);
  const k = Buffer.from(crypto.hkdfSync('sha256', shared, unb(epk), info, 32));
  return { epk, ...aesEnc(k, secret, info) };
}
function unwrap(priv, o, info) {
  const shared = crypto.diffieHellman({ privateKey: priv, publicKey: pubKey(o.epk) });
  const k = Buffer.from(crypto.hkdfSync('sha256', shared, unb(o.epk), info, 32));
  return aesDec(k, o, info);
}
function kurtarmaKodu() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', r = crypto.randomBytes(24);
  let s = ''; for (let i = 0; i < 24; i++) { s += A[r[i] % A.length]; if (i % 4 === 3 && i < 23) s += '-'; }
  return s;
}
const kodNorm = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/(.{4})(?=.)/g, '$1-');

// İmzalanan kısım: roller, açık anahtarlar, sarılı anahtarlar, ayarlar. (Kullanıcının kendi şifreli gizli anahtarı imzasızdır;
// böylece herkes kendi şifresini yöneticisiz değiştirebilir. Gizli anahtar açılınca imzalı açık anahtarla eşleşmesi kontrol edilir.)
function signedText(kr) {
  return JSON.stringify({
    format: kr.format, v: kr.v, adminPub: kr.adminPub, kid: kr.kid, ayarlar: kr.ayarlar, eskiAnahtarlar: kr.eskiAnahtarlar || [],
    kurtarma: { pub: kr.kurtarma.pub, dek: kr.kurtarma.dek, adm: kr.kurtarma.adm },
    kullanicilar: kr.kullanicilar.map(u => ({ u: u.u, ad: u.ad, rol: u.rol, pub: u.pub, dek: u.dek, adm: u.adm || null })),
    sirket: kr.sirket || undefined
  });
}
function verifyKr(kr) {
  try {
    if (!kr || kr.format !== 'ilac-siparis-kullanicilar' || !kr.sig) return false;
    return crypto.verify(null, Buffer.from(signedText(kr)), pubKey(kr.adminPub), unb(kr.sig));
  } catch (e) { return false; }
}
const signKr = (kr, adminPriv) => { kr.sig = b64(crypto.sign(null, Buffer.from(signedText(kr)), adminPriv)); return kr; };

// Atomik yazma (store.js ile aynı yöntem)
async function writeAtomic(file, data) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), '.' + path.basename(file) + '.' + process.pid + '.' + crypto.randomBytes(3).toString('hex') + '.tmp');
  const fh = await fsp.open(tmp, 'w');
  try { await fh.writeFile(data); await fh.sync(); } finally { await fh.close(); }
  for (let i = 0; ; i++) {
    try { await fsp.rename(tmp, file); return; }
    catch (e) { if (i < 8 && ['EPERM', 'EBUSY', 'EACCES', 'EEXIST'].includes(e.code)) { await new Promise(r => setTimeout(r, 150 + i * 100)); continue; } await fsp.unlink(tmp).catch(() => {}); throw e; }
  }
}
const stamp = (d = new Date()) => { const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };

// ---------- şifreli içerik biçimleri ----------
// Metin (JSON zarfı için): {kid, iv, tag, ct}   ·   İkili dosya (.sifreli): "ILACSIFRE1\n" + JSON başlık satırı + "\n" + şifreli bayt
const BIN_MAGIC = Buffer.from('ILACSIFRE1\n');

function createAuth({ userDir, identityHost } = {}) {
  const host = identityHost || os.hostname();
  const CFG = path.join(userDir, 'ayarlar.json');
  const dataDir = path.join(userDir, 'veri');
  const DENEME = path.join(userDir, 'giris_denemeleri.json');
  let ses = null;          // açık oturum: { u, ad, rol, kurtarma, priv, keys: Map(kid → DEK), kid, adminPriv, krStat, krRev }
  let kurulumKodu = null;  // kurulumdan hemen sonra bir kez gösterilecek kurtarma kodu

  const readJson = async f => { try { return JSON.parse(await fsp.readFile(f, 'utf8')); } catch (e) { return null; } };
  const cfgRead = async () => (await readJson(CFG)) || {};
  async function cfgPatch(p) { const c = await cfgRead(); Object.assign(c, p); await writeAtomic(CFG, JSON.stringify(c, null, 1)); return c; }
  const authDir = c => c.sharedDir || dataDir;
  const krFile = c => path.join(authDir(c), KR_NAME);
  const copyFile = c => path.join(userDir, 'kullanicilar_kopya_' + crypto.createHash('sha256').update(path.resolve(authDir(c)).toLowerCase()).digest('hex').slice(0, 12) + '.json');
  const pinKey = c => path.resolve(authDir(c)).toLowerCase();

  // Kullanıcı dosyasını oku: önce ortak/asıl yer, ulaşılamazsa bu bilgisayardaki imzalı kopya (çevrimdışı giriş)
  async function readKr(c) {
    let kr = null, yer = 'asil', erisim = true;
    if (!c.sharedDir) await fsp.mkdir(dataDir, { recursive: true }).catch(() => {}); // yeni kurulum: yerel veri klasörü henüz yok
    try { kr = JSON.parse(await fsp.readFile(krFile(c), 'utf8')); }
    catch (e) {
      if (e.code !== 'ENOENT') erisim = false;
      else { try { await fsp.stat(authDir(c)); } catch (x) { erisim = false; } }
    }
    if (!kr) { const k = await readJson(copyFile(c)); if (k) { kr = k; yer = 'kopya'; } }
    return { kr, yer, erisim };
  }
  async function writeKr(kr, c) {
    kr.rev = (kr.rev || 0) + 1; kr.guncelleme = now(); kr.guncelleyen = ses ? ses.u + '@' + host : '?';
    const t = JSON.stringify(kr, null, 1);
    await writeAtomic(krFile(c), t);
    await writeAtomic(copyFile(c), t).catch(() => {});
    const bd = path.join(authDir(c), 'yedekler');
    await fsp.mkdir(bd, { recursive: true }).catch(() => {});
    await writeAtomic(path.join(bd, 'kullanicilar_' + stamp() + '.json'), t).catch(() => {});
    try { // son 100 kullanıcı dosyası yedeği
      const n = (await fsp.readdir(bd)).filter(x => x.startsWith('kullanicilar_')).sort().reverse();
      for (const x of n.slice(100)) await fsp.unlink(path.join(bd, x)).catch(() => {});
    } catch (e) {}
    try { ses && (ses.krStat = (await fsp.stat(krFile(c))).mtimeMs + ':' + t.length); } catch (e) {}
  }

  // Şifreli veri var mı? (kullanıcı dosyası kaybolduysa yeni kurulum yapılmasın)
  async function sifreliVeriVar(c) {
    for (const f of [path.join(authDir(c), 'siparis_verileri_sifreli.json')]) { try { await fsp.stat(f); return true; } catch (e) {} }
    return false;
  }

  // ---------- giriş denemesi sınırı (bu bilgisayarda) ----------
  async function denemeDurum() { const d = (await readJson(DENEME)) || {}; return d; }
  async function denemeKontrol() {
    const d = await denemeDurum();
    if (d.kilitliBitis && Date.now() < d.kilitliBitis) throw new GirisHatasi('Çok fazla hatalı deneme. ' + Math.ceil((d.kilitliBitis - Date.now()) / 60000) + ' dakika sonra tekrar deneyin.', 'bekle');
  }
  async function denemeHata() {
    const d = await denemeDurum(); d.sayi = (d.sayi || 0) + 1;
    if (d.sayi >= KILIT_DENEME) { d.kilitliBitis = Date.now() + KILIT_SURE; d.sayi = 0; }
    await writeAtomic(DENEME, JSON.stringify(d)).catch(() => {});
  }
  const denemeSifirla = () => writeAtomic(DENEME, '{}').catch(() => {});

  // ---------- durum ----------
  async function durum() {
    const c = await cfgRead(), { kr, yer, erisim } = await readKr(c);
    const d = await denemeDurum();
    const base = { sharedDir: c.sharedDir || null, authDir: authDir(c), host, kilitliBitis: d.kilitliBitis && Date.now() < d.kilitliBitis ? d.kilitliBitis : null };
    if (ses) return { ...base, durum: 'acik', oturum: oturum() };
    if (kr) return { ...base, durum: 'giris', yer, erisim };
    if (!erisim) return { ...base, durum: 'erisim_yok' };
    if (await sifreliVeriVar(c)) return { ...base, durum: 'kullanici_dosyasi_yok' };
    // Kurulum: eski (şifresiz) veri varsa ilk yönetici oluşturulunca şifrelenecek
    let eski = false;
    for (const f of [c.sharedDir && path.join(c.sharedDir, 'siparis_verileri_ortak.json'), path.join(dataDir, 'siparis_verileri.json')].filter(Boolean)) { try { await fsp.stat(f); eski = true; } catch (e) {} }
    return { ...base, durum: 'kurulum', eskiVeri: eski };
  }
  const oturum = () => ses ? { u: ses.u, ad: ses.ad, rol: ses.rol, rolAd: ROLLER[ses.rol], kurtarma: !!ses.kurtarma, mustChange: !!ses.mustChange, ayarlar: ses.ayarlar, host } : null;

  async function klasorSec(dir) { await cfgPatch({ sharedDir: dir }); return durum(); }
  async function yerelKullan() { await cfgPatch({ sharedDir: null }); return durum(); }

  function sifreKurali(s, ay) {
    const min = (ay && ay.minUzunluk) || VARSAYILAN.minUzunluk;
    if (String(s || '').length < min) throw new GirisHatasi('Şifre en az ' + min + ' karakter olmalı.', 'kural');
  }
  function kullaniciAdiKurali(u) {
    if (!/^[a-z0-9çğıöşü._-]{2,32}$/.test(u)) throw new GirisHatasi('Kullanıcı adı 2–32 karakter olmalı; yalnızca harf, rakam, nokta, alt çizgi ve tire kullanılabilir.', 'kural');
  }

  // ---------- kurulum: ilk yönetici ----------
  async function kurulum({ ad, u, sifre }) {
    const c = await cfgRead(), st0 = await durum();
    if (st0.durum !== 'kurulum') throw new GirisHatasi('Bu klasörde zaten kullanıcı tanımı var.', 'durum');
    u = normU(u); kullaniciAdiKurali(u); sifreKurali(sifre);
    if (!String(ad || '').trim()) throw new GirisHatasi('Ad soyad girin.', 'kural');
    const dek = crypto.randomBytes(32), kid = 'k' + crypto.randomBytes(6).toString('hex');
    const adm = crypto.generateKeyPairSync('ed25519'), admDer = adm.privateKey.export({ type: 'pkcs8', format: 'der' });
    const kp = crypto.generateKeyPairSync('x25519'), rk = crypto.generateKeyPairSync('x25519'), kod = kurtarmaKodu();
    const kr = {
      format: 'ilac-siparis-kullanicilar', v: 1, adminPub: pubB64(adm.publicKey), kid, ayarlar: { ...VARSAYILAN }, eskiAnahtarlar: [],
      kurtarma: { pub: pubB64(rk.publicKey), dek: wrap(pubB64(rk.publicKey), dek, 'dek:' + kid), adm: wrap(pubB64(rk.publicKey), admDer, 'adm'), priv: lockPriv(rk.privateKey, kodNorm(kod)) },
      kullanicilar: [{ u, ad: String(ad).trim(), rol: 'yonetici', pub: pubB64(kp.publicKey), dek: wrap(pubB64(kp.publicKey), dek, 'dek:' + kid),
        adm: wrap(pubB64(kp.publicKey), admDer, 'adm'), priv: lockPriv(kp.privateKey, sifre), mustChange: false, olusturma: now(), sifreTarihi: now() }]
    };
    signKr(kr, adm.privateKey);
    ses = { u, ad: kr.kullanicilar[0].ad, rol: 'yonetici', kurtarma: false, priv: kp.privateKey, keys: new Map([[kid, dek]]), kid, adminPriv: adm.privateKey, ayarlar: kr.ayarlar };
    await writeKr(kr, c);
    await cfgPatch({ pins: { ...(c.pins || {}), [pinKey(c)]: kr.adminPub } });
    kurulumKodu = kod;
    return { kurtarmaKodu: kod, oturum: oturum() };
  }
  const kurulumKoduAl = () => { const k = kurulumKodu; kurulumKodu = null; return k; };

  // ---------- giriş ----------
  async function anahtarlariAc(kr, priv, kid) {
    const keys = new Map();
    const dek = unwrap(priv, kid, 'dek:' + kr.kid);
    keys.set(kr.kid, dek);
    for (const o of kr.eskiAnahtarlar || []) { try { keys.set(o.kid, aesDec(dek, o, 'eski:' + o.kid)); } catch (e) {} }
    return keys;
  }
  async function pinKontrol(c, kr, guven) {
    const pins = c.pins || {}, pk = pinKey(c);
    if (pins[pk] && pins[pk] !== kr.adminPub && !guven)
      throw new GirisHatasi('Kullanıcı dosyasının yönetici imzası bu bilgisayarın tanıdığından farklı. Dosya değiştirilmiş olabilir. Yöneticinizle görüşün.', 'pin');
    if (pins[pk] !== kr.adminPub) await cfgPatch({ pins: { ...pins, [pk]: kr.adminPub } });
  }
  async function giris(u, sifre, { guven } = {}) {
    await denemeKontrol();
    const c = await cfgRead(), { kr } = await readKr(c);
    if (!kr) throw new GirisHatasi('Kullanıcı dosyası bulunamadı.', 'yok');
    if (!verifyKr(kr)) throw new GirisHatasi('Kullanıcı dosyasının imzası geçersiz (dosya bozulmuş ya da elle değiştirilmiş). Yöneticinizle görüşün.', 'imza');
    await pinKontrol(c, kr, guven);
    u = normU(u);
    const k = kr.kullanicilar.find(x => x.u === u);
    const priv = k ? unlockPriv(k.priv, sifre) : null;
    if (!k || !priv || pubB64(crypto.createPublicKey(priv)) !== k.pub) { await denemeHata(); throw new GirisHatasi('Kullanıcı adı veya şifre hatalı.', 'sifre'); }
    await denemeSifirla();
    const keys = await anahtarlariAc(kr, priv, k.dek);
    let adminPriv = null;
    if (k.rol === 'yonetici' && k.adm) adminPriv = crypto.createPrivateKey({ key: unwrap(priv, k.adm, 'adm'), format: 'der', type: 'pkcs8' });
    ses = { u, ad: k.ad, rol: k.rol, kurtarma: false, priv, keys, kid: kr.kid, adminPriv, mustChange: !!k.mustChange, ayarlar: kr.ayarlar || VARSAYILAN, krRev: kr.rev, sirketJson: JSON.stringify(kr.sirket || null) };
    try { const s = await fsp.stat(krFile(c)); ses.krStat = s.mtimeMs + ':' + s.size; } catch (e) {}
    // İmzası doğru ama ortak dosya yoksa (kopyadan girildi) ve yöneticiyse: ortak dosyayı geri yaz
    if (adminPriv) { try { await fsp.stat(krFile(c)); } catch (e) { if (e.code === 'ENOENT') await writeAtomic(krFile(c), JSON.stringify(kr, null, 1)).catch(() => {}); } }
    await writeAtomic(copyFile(c), JSON.stringify(kr, null, 1)).catch(() => {});
    return oturum();
  }
  async function kurtarmaGiris(kod, { guven } = {}) {
    await denemeKontrol();
    const c = await cfgRead(), { kr } = await readKr(c);
    if (!kr || !verifyKr(kr)) throw new GirisHatasi('Kullanıcı dosyası bulunamadı ya da imzası geçersiz.', 'imza');
    await pinKontrol(c, kr, guven);
    const priv = unlockPriv(kr.kurtarma.priv, kodNorm(kod));
    if (!priv || pubB64(crypto.createPublicKey(priv)) !== kr.kurtarma.pub) { await denemeHata(); throw new GirisHatasi('Kurtarma anahtarı hatalı.', 'sifre'); }
    await denemeSifirla();
    ses = { u: 'kurtarma', ad: 'Kurtarma anahtarı', rol: 'yonetici', kurtarma: true, priv, keys: await anahtarlariAc(kr, priv, kr.kurtarma.dek), kid: kr.kid,
      adminPriv: crypto.createPrivateKey({ key: unwrap(priv, kr.kurtarma.adm, 'adm'), format: 'der', type: 'pkcs8' }), ayarlar: kr.ayarlar || VARSAYILAN, krRev: kr.rev };
    return oturum();
  }
  function cikis() { ses = null; }

  // Ekran kilidini açmak için şifre doğrula (oturum açıkken)
  async function dogrula(sifre) {
    if (!ses) return false;
    const c = await cfgRead(), { kr } = await readKr(c);
    if (!kr) return false;
    if (ses.kurtarma) return !!unlockPriv(kr.kurtarma.priv, kodNorm(sifre));
    const k = kr.kullanicilar.find(x => x.u === ses.u);
    const ok = !!(k && unlockPriv(k.priv, sifre));
    if (!ok) await denemeHata(); else await denemeSifirla();
    return ok;
  }

  // ---------- şifre değiştirme (her kullanıcı kendi şifresini) ----------
  async function sifreDegistir(eski, yeni) {
    if (!ses || ses.kurtarma) throw new GirisHatasi('Bu oturumda şifre değiştirilemez.', 'durum');
    const c = await cfgRead(), { kr, yer } = await readKr(c);
    if (yer !== 'asil') throw new GirisHatasi('Ortak klasöre ulaşılamıyor; şifre şu an değiştirilemez.', 'erisim');
    if (!verifyKr(kr)) throw new GirisHatasi('Kullanıcı dosyasının imzası geçersiz.', 'imza');
    const k = kr.kullanicilar.find(x => x.u === ses.u);
    const priv = k && unlockPriv(k.priv, eski);
    if (!priv) throw new GirisHatasi('Mevcut şifre hatalı.', 'sifre');
    sifreKurali(yeni, kr.ayarlar);
    if (eski === yeni) throw new GirisHatasi('Yeni şifre eskisinden farklı olmalı.', 'kural');
    k.priv = lockPriv(priv, yeni); k.mustChange = false; k.sifreTarihi = now();
    await writeKr(kr, c); ses.mustChange = false;
    return oturum();
  }

  // ---------- yönetici işlemleri ----------
  async function adminKr() {
    if (!ses || ses.rol !== 'yonetici' || !ses.adminPriv) throw new GirisHatasi('Bu işlem için yönetici yetkisi gerekir.', 'yetki');
    const c = await cfgRead(), { kr, yer } = await readKr(c);
    if (yer !== 'asil') throw new GirisHatasi('Ortak klasöre ulaşılamıyor; kullanıcı işlemleri şu an yapılamaz.', 'erisim');
    if (!verifyKr(kr)) throw new GirisHatasi('Kullanıcı dosyasının imzası geçersiz.', 'imza');
    if (kr.kid !== ses.kid) await yenile(); // anahtar başka yönetici tarafından yenilenmiş
    return { c, kr };
  }
  const admDer = () => ses.adminPriv.export({ type: 'pkcs8', format: 'der' });
  function liste0(kr) {
    return kr.kullanicilar.map(u => ({ u: u.u, ad: u.ad, rol: u.rol, rolAd: ROLLER[u.rol], mustChange: !!u.mustChange, olusturma: u.olusturma || null, sifreTarihi: u.sifreTarihi || null, ben: ses && u.u === ses.u }));
  }
  async function liste() { const { kr } = await adminKr(); return { kullanicilar: liste0(kr), ayarlar: kr.ayarlar, guncelleme: kr.guncelleme || null, guncelleyen: kr.guncelleyen || null }; }
  function yeniHesap(kr, rol, sifre) {
    const kp = crypto.generateKeyPairSync('x25519'), pub = pubB64(kp.publicKey);
    return { pub, dek: wrap(pub, ses.keys.get(kr.kid), 'dek:' + kr.kid), adm: rol === 'yonetici' ? wrap(pub, admDer(), 'adm') : null, priv: lockPriv(kp.privateKey, sifre) };
  }
  const yoneticiSayisi = kr => kr.kullanicilar.filter(x => x.rol === 'yonetici').length;
  async function ekle({ u, ad, rol, sifre }) {
    const { c, kr } = await adminKr();
    u = normU(u); kullaniciAdiKurali(u); sifreKurali(sifre, kr.ayarlar);
    if (!ROLLER[rol]) throw new GirisHatasi('Geçersiz rol.', 'kural');
    if (!String(ad || '').trim()) throw new GirisHatasi('Ad soyad girin.', 'kural');
    if (kr.kullanicilar.some(x => x.u === u) || u === 'kurtarma') throw new GirisHatasi('Bu kullanıcı adı zaten var.', 'kural');
    kr.kullanicilar.push({ u, ad: String(ad).trim(), rol, ...yeniHesap(kr, rol, sifre), mustChange: true, olusturma: now(), sifreTarihi: now() });
    signKr(kr, ses.adminPriv); await writeKr(kr, c);
    return liste0(kr);
  }
  async function sifreSifirla(u, sifre) {
    const { c, kr } = await adminKr();
    const k = kr.kullanicilar.find(x => x.u === normU(u)); if (!k) throw new GirisHatasi('Kullanıcı bulunamadı.', 'kural');
    sifreKurali(sifre, kr.ayarlar);
    Object.assign(k, yeniHesap(kr, k.rol, sifre), { mustChange: true, sifreTarihi: now() });
    signKr(kr, ses.adminPriv); await writeKr(kr, c);
    return liste0(kr);
  }
  async function rolDegistir(u, rol) {
    const { c, kr } = await adminKr();
    if (!ROLLER[rol]) throw new GirisHatasi('Geçersiz rol.', 'kural');
    const k = kr.kullanicilar.find(x => x.u === normU(u)); if (!k) throw new GirisHatasi('Kullanıcı bulunamadı.', 'kural');
    if (k.rol === 'yonetici' && rol !== 'yonetici' && yoneticiSayisi(kr) <= 1) throw new GirisHatasi('En az bir yönetici kalmalı.', 'kural');
    k.rol = rol; k.adm = rol === 'yonetici' ? wrap(k.pub, admDer(), 'adm') : null;
    signKr(kr, ses.adminPriv); await writeKr(kr, c);
    return liste0(kr);
  }
  // Kullanıcı silinir ve veri anahtarı yenilenir (silinen kişi daha önce kopya aldıysa bile yeni veriyi açamaz)
  async function sil(u) {
    const { c, kr } = await adminKr();
    u = normU(u);
    const k = kr.kullanicilar.find(x => x.u === u); if (!k) throw new GirisHatasi('Kullanıcı bulunamadı.', 'kural');
    if (ses.u === u) throw new GirisHatasi('Kendi hesabınızı silemezsiniz.', 'kural');
    if (k.rol === 'yonetici' && yoneticiSayisi(kr) <= 1) throw new GirisHatasi('En az bir yönetici kalmalı.', 'kural');
    kr.kullanicilar = kr.kullanicilar.filter(x => x.u !== u);
    anahtarYenile0(kr);
    signKr(kr, ses.adminPriv); await writeKr(kr, c);
    return liste0(kr);
  }
  function anahtarYenile0(kr) {
    const eskiKid = kr.kid, eskiDek = ses.keys.get(eskiKid), dek = crypto.randomBytes(32), kid = 'k' + crypto.randomBytes(6).toString('hex');
    const eski = [];
    for (const [k2, v] of ses.keys) eski.push({ kid: k2, ...aesEnc(dek, v, 'eski:' + k2) });
    if (!ses.keys.has(eskiKid) && eskiDek) eski.push({ kid: eskiKid, ...aesEnc(dek, eskiDek, 'eski:' + eskiKid) });
    kr.kid = kid; kr.eskiAnahtarlar = eski;
    kr.kullanicilar.forEach(x => { x.dek = wrap(x.pub, dek, 'dek:' + kid); });
    kr.kurtarma.dek = wrap(kr.kurtarma.pub, dek, 'dek:' + kid);
    ses.keys.set(kid, dek); ses.kid = kid;
  }
  async function kurtarmaYenile() {
    const { c, kr } = await adminKr();
    const rk = crypto.generateKeyPairSync('x25519'), pub = pubB64(rk.publicKey), kod = kurtarmaKodu();
    kr.kurtarma = { pub, dek: wrap(pub, ses.keys.get(kr.kid), 'dek:' + kr.kid), adm: wrap(pub, admDer(), 'adm'), priv: lockPriv(rk.privateKey, kodNorm(kod)) };
    signKr(kr, ses.adminPriv); await writeKr(kr, c);
    return kod;
  }

  // Yönetici ortak klasörü değiştirirken: hedefte kullanıcı dosyası yoksa mevcut olanı oraya kopyalar.
  // Dönüş: 'ayni' (aynı sistem) · 'kopyalandi' · 'farkli' (hedefin kendi kullanıcıları var → o klasörün hesabıyla giriş gerekir)
  async function klasorHazirla(dir) {
    if (!ses || ses.rol !== 'yonetici') throw new GirisHatasi('Bu işlem için yönetici yetkisi gerekir.', 'yetki');
    const c = await cfgRead(), { kr } = await readKr(c);
    if (!kr) throw new GirisHatasi('Mevcut kullanıcı dosyası okunamadı.', 'yok');
    let hedef = null; try { hedef = JSON.parse(await fsp.readFile(path.join(dir, KR_NAME), 'utf8')); } catch (e) {}
    const pk = path.resolve(dir).toLowerCase();
    if (hedef && hedef.adminPub !== kr.adminPub) return 'farkli';
    if (!hedef) await writeAtomic(path.join(dir, KR_NAME), JSON.stringify(kr, null, 1));
    await cfgPatch({ pins: { ...(c.pins || {}), [pk]: kr.adminPub } });
    return hedef ? 'ayni' : 'kopyalandi';
  }

  // ---------- şirket bilgileri (ad, logo, adres, telefon, e-posta, vergi dairesi / no) ----------
  // Kullanıcı dosyasında, yönetici imzasıyla saklanır: giriş ekranında da görünür ama yönetici dışında kimse değiştiremez.
  async function sirketAl() {
    const c = await cfgRead(), { kr } = await readKr(c);
    return kr && verifyKr(kr) && kr.sirket ? kr.sirket : null;
  }
  const LIM = { ad: 120, adres: 300, tel: 40, eposta: 120, vd: 80, vno: 11 };
  async function sirketKaydet(o) {
    const { c, kr } = await adminKr();
    const t = k => String((o && o[k]) || '').replace(/[\u0000-\u001f]+/g, k === 'adres' ? '\n' : ' ').trim().slice(0, LIM[k]);
    const sk = { ad: t('ad'), adres: t('adres'), tel: t('tel'), eposta: t('eposta'), vd: t('vd'), vno: t('vno'), logo: null, logoW: 0, logoH: 0, guncelleme: now() };
    if (!sk.ad) throw new GirisHatasi('Şirket adını girin.', 'kural');
    if (sk.eposta && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sk.eposta)) throw new GirisHatasi('E-posta adresi geçersiz.', 'kural');
    if (sk.vno && !/^\d{10,11}$/.test(sk.vno)) throw new GirisHatasi('Vergi no 10 haneli (şahıs şirketinde TC kimlik no ise 11 haneli) olmalı.', 'kural');
    if (o && o.logo) {
      const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(o.logo);
      if (!m) throw new GirisHatasi('Logo PNG ya da JPG olmalı.', 'kural');
      const b = Buffer.from(m[2], 'base64');
      if (b.length > 200 * 1024) throw new GirisHatasi('Logo en fazla 200 KB olabilir.', 'kural');
      const png = b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])), jpg = b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
      if (!(png && m[1] === 'png') && !(jpg && m[1] === 'jpeg')) throw new GirisHatasi('Logo dosyası bozuk ya da biçimi tanınmadı.', 'kural');
      sk.logo = o.logo; sk.logoW = Math.max(1, Math.min(5000, +o.logoW || 1)); sk.logoH = Math.max(1, Math.min(5000, +o.logoH || 1));
    }
    kr.sirket = sk; signKr(kr, ses.adminPriv); await writeKr(kr, c);
    ses.sirketJson = JSON.stringify(sk);
    return sk;
  }

  // ---------- oturum sırasında: kullanıcı dosyası değişti mi? (başka yönetici sildi / rol değiştirdi / anahtar yeniledi) ----------
  async function yenile() {
    if (!ses) return {};
    const c = await cfgRead();
    let s; try { s = await fsp.stat(krFile(c)); } catch (e) { return {}; }
    const sig = s.mtimeMs + ':' + s.size;
    if (sig === ses.krStat) return {};
    let kr; try { kr = JSON.parse(await fsp.readFile(krFile(c), 'utf8')); } catch (e) { return {}; }
    ses.krStat = sig;
    if (!verifyKr(kr)) return { uyari: 'Kullanıcı dosyasının imzası geçersiz; değişiklik yok sayıldı.' };
    const pins = c.pins || {}; if (pins[pinKey(c)] && pins[pinKey(c)] !== kr.adminPub) return { uyari: 'Kullanıcı dosyasının yönetici imzası değişmiş; değişiklik yok sayıldı.' };
    await writeAtomic(copyFile(c), JSON.stringify(kr, null, 1)).catch(() => {});
    if (ses.kurtarma) {
      if (kr.kurtarma.pub !== pubB64(crypto.createPublicKey(ses.priv))) return { iptal: 'Kurtarma anahtarı yenilendi; oturum kapatıldı.' };
      if (kr.kid !== ses.kid) { ses.keys = await anahtarlariAc(kr, ses.priv, kr.kurtarma.dek); ses.kid = kr.kid; return { anahtar: true }; }
      return {};
    }
    const k = kr.kullanicilar.find(x => x.u === ses.u);
    if (!k) return { iptal: 'Hesabınız bir yönetici tarafından silindi; oturum kapatıldı.' };
    if (k.pub !== pubB64(crypto.createPublicKey(ses.priv))) return { iptal: 'Şifreniz bir yönetici tarafından sıfırlandı; yeni şifrenizle tekrar giriş yapın.' };
    if (k.rol !== ses.rol) return { iptal: 'Rolünüz değiştirildi (' + ROLLER[k.rol] + '); lütfen tekrar giriş yapın.' };
    ses.ayarlar = kr.ayarlar || ses.ayarlar;
    const sj = JSON.stringify(kr.sirket || null), sirketDegisti = ses.sirketJson !== undefined && ses.sirketJson !== sj; ses.sirketJson = sj;
    if (kr.kid !== ses.kid) { const keys = await anahtarlariAc(kr, ses.priv, k.dek); for (const [a, b] of keys) ses.keys.set(a, b); ses.kid = kr.kid; return { anahtar: true, sirket: sirketDegisti }; }
    return sirketDegisti ? { sirket: true } : {};
  }

  // ---------- veri şifreleme (store.js kullanır) ----------
  const crypt = {
    acik: () => !!ses,
    kid: () => ses.kid,
    sifrele(text) { const kid = ses.kid; return { kid, ...aesEnc(ses.keys.get(kid), Buffer.from(text, 'utf8'), 'veri:' + kid) }; },
    coz(o) {
      const k = ses && ses.keys.get(o.kid);
      if (!k) { const e = new Error('Bu dosya başka bir anahtarla şifrelenmiş (açılamıyor)'); e.anahtarYok = true; throw e; }
      return aesDec(k, o, 'veri:' + o.kid).toString('utf8');
    },
    sifreleBin(buf) { const kid = ses.kid, o = aesEnc(ses.keys.get(kid), buf, 'dosya:' + kid); return Buffer.concat([BIN_MAGIC, Buffer.from(JSON.stringify({ kid, iv: o.iv, tag: o.tag }) + '\n'), unb(o.ct)]); },
    cozBin(buf) {
      if (!buf.subarray(0, BIN_MAGIC.length).equals(BIN_MAGIC)) throw new Error('Şifreli dosya biçimi tanınmadı');
      const nl = buf.indexOf(10, BIN_MAGIC.length), h = JSON.parse(buf.subarray(BIN_MAGIC.length, nl).toString('utf8'));
      const k = ses && ses.keys.get(h.kid);
      if (!k) { const e = new Error('Bu dosya başka bir anahtarla şifrelenmiş (açılamıyor)'); e.anahtarYok = true; throw e; }
      return aesDec(k, { iv: h.iv, tag: h.tag, ct: b64(buf.subarray(nl + 1)) }, 'dosya:' + h.kid);
    },
    isBin: buf => buf.length >= BIN_MAGIC.length && buf.subarray(0, BIN_MAGIC.length).equals(BIN_MAGIC)
  };

  return {
    durum, oturum, klasorSec, yerelKullan, kurulum, kurulumKoduAl, giris, kurtarmaGiris, cikis, dogrula, sifreDegistir,
    liste, ekle, sifreSifirla, rolDegistir, sil, kurtarmaYenile, yenile, klasorHazirla, sirketAl, sirketKaydet, crypt,
    yonetici: () => !!(ses && ses.rol === 'yonetici'), izleyici: () => !!(ses && ses.rol === 'izleyici'),
    kimlik: () => ses ? { user: ses.u, host, by: (ses.kurtarma ? 'kurtarma' : ses.u) + '@' + host, ad: ses.ad || ses.u } : null,
    // Program güncellemesi: yönetici, ortak klasöre koyduğu kurulum dosyasının bilgisini kendi imza anahtarıyla imzalar;
    // diğer bilgisayarlar bu imzayı sabitlenmiş yönetici anahtarıyla doğrulamadan güncellemeyi çalıştırmaz.
    guncellemeImzala: o => { if (!ses || ses.rol !== 'yonetici' || !ses.adminPriv) throw new GirisHatasi('Bu işlem için yönetici yetkisi gerekir.', 'yetki');
      return b64(crypto.sign(null, Buffer.from(guncellemeMetni(o)), ses.adminPriv)); },
    guncellemeDogrula: async o => { try { const c = await cfgRead(), pub = (c.pins || {})[pinKey(c)];
      if (!pub || !o || !o.sig) return false; return crypto.verify(null, Buffer.from(guncellemeMetni(o)), pubKey(pub), unb(o.sig)); } catch (e) { return false; } },
    paths: { CFG, dataDir }
  };
}

const guncellemeMetni = o => JSON.stringify(['ilac-siparis-guncelleme', o.surum, o.dosya, o.sha256, o.boyut, o.notlar || '', o.yukleyen || '', o.at || '']);
module.exports = { createAuth, GirisHatasi, ROLLER, KR_NAME, verifyKr, kodNorm };
