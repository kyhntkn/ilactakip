'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const path = require('path');
const { createStore, migrateLegacy, hasLegacy, SHARED_NAME_PLAIN, SHARED_NAME_ENC, LOCAL_NAME_PLAIN, LOCAL_NAME_ENC } = require('./store');
const { createAuth } = require('./guvenlik');
const { createIslem } = require('./islem');

// Program adı "Sipariş Takip Sistemi" oldu; ayarlar, önbellek ve yedekler eski klasöründe kalır (mevcut kurulumlar etkilenmez)
app.setPath('userData', require('path').join(app.getPath('appData'), 'İlaç Sipariş Takip'));
app.setAppUserModelId('tr.ilac.siparistakip');
if (!app.requestSingleInstanceLock()) { app.quit(); return; }

// Akış: pencere önce giriş ekranını (app/giris.html) açar. Giriş başarılı olunca kayıt katmanı (store) şifre anahtarıyla
// başlatılır ve ana sayfa (app/index.html) yüklenir. Anahtarlar yalnızca bu süreçte, bellekte tutulur.
let gunTimer = null, gunBekleyen = null, gunKapanista = null;
let win = null, store = null, auth = null, islem = null, islemKok = null, closing = false, authTimer = null, girisMesaji = null;
const not = (tur, ozet, ayr) => { if (islem) islem.ekle(tur, ozet, ayr); };
const alive = () => win && !win.isDestroyed();
const msgBox = o => (alive() ? dialog.showMessageBox(win, o) : dialog.showMessageBox(o)).then(r => r.response);
const userDir = () => app.getPath('userData');

// Sayfadaki bekleyen (henüz kaydedilmemiş) değişikliği kaydettir
function flushRenderer(ms = 3000) {
  if (!alive() || !store) return Promise.resolve();
  return Promise.race([
    new Promise(res => { ipcMain.once('app:flushed', res); win.webContents.send('app:flush'); }),
    new Promise(res => setTimeout(res, ms))
  ]);
}
const page = name => path.join(__dirname, 'app', name);

function createWindow() {
  win = new BrowserWindow({
    width: 1400, height: 900, minWidth: 900, minHeight: 600, show: false,
    title: 'Sipariş Takip Sistemi', icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  win.setMenuBarVisibility(true);
  win.loadFile(page('giris.html'));
  win.once('ready-to-show', () => { win.maximize(); win.show(); });
  // Dış adreslere gitmeyi / yeni pencere açmayı engelle
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file://')) e.preventDefault(); });

  // Kapanırken: bekleyen değişikliği kaydet, ortak alana gönder, düzenleme kilidini bırak, sonra kapat
  win.on('close', async e => {
    if (closing) return;
    e.preventDefault(); closing = true;
    try {
      await flushRenderer();
      if (store) await Promise.race([store.shutdown(), new Promise(res => setTimeout(res, 10000))]);
      if (islem) { not('Oturum', 'Program kapatıldı'); await Promise.race([islem.bekle(), new Promise(res => setTimeout(res, 3000))]); }
    } catch (x) { /* yine de kapat */ }
    auth && auth.cikis();
    if (gunKapanista) kurulumuBaslat(gunKapanista.exe, gunKapanista.ac);
    win.destroy();
  });
  win.on('closed', () => { win = null; });
}

// ---------- oturum ----------
async function oturumBaslat() {
  const d = await auth.durum();
  if (d.durum !== 'acik' || store) return;
  const idn = auth.kimlik();
  // Bu sürümden önce şifresiz kaydedilmiş dosyalar varsa şifrele (bu bilgisayar + ortak klasör)
  try { await migrateLegacy(path.join(userDir(), 'veri'), auth.crypt, { plainName: LOCAL_NAME_PLAIN, encName: LOCAL_NAME_ENC, idn }); } catch (e) { console.error('yerel geçiş', e); }
  const veriDir = path.join(userDir(), 'veri');
  islemKok = d.sharedDir || veriDir;   // işlem kaydının asıl yeri (ortak klasör değişince güncellenir)
  islem = createIslem({ kokDir: () => islemKok, yerelDir: path.join(userDir(), 'islem_kaydi_kopya'),
    crypt: auth.crypt, kimlik: auth.kimlik, oturum: auth.oturum });
  store = createStore({
    userDir: userDir(), msgBox, flushRenderer, identity: idn, crypt: auth.crypt, canEdit: !auth.izleyici(),
    // Ortak klasördeki eski şifresiz dosyaları şifrele — her klasör için bir kez, arka planda (klasöre ulaşılamazsa hata verir, sonra tekrar denenir)
    hazirlik: async dir => { await require('fs').promises.stat(dir); if (await hasLegacy(dir)) await migrateLegacy(dir, auth.crypt, { plainName: SHARED_NAME_PLAIN, encName: SHARED_NAME_ENC, idn }); },
    islem: { veriKaydi: islem.veriKaydi, olay: w => { if (!/^kaydetti/.test(w)) not('Ortak alan', w.charAt(0).toUpperCase() + w.slice(1)); } },
    notify: s => { if (alive()) win.webContents.send('status', s); },
    pushData: (json, epoch) => { if (alive()) win.webContents.send('data', { json, epoch }); },
    pushBolum: p => { if (alive()) win.webContents.send('bolum', p); }
  });
  const o = auth.oturum();
  not('Oturum', 'Oturum açıldı' + (o && o.kurtarma ? ' (kurtarma anahtarıyla)' : '') + ' — ' + (o ? o.rolAd : ''));
  await store.start();
  clearInterval(authTimer);
  authTimer = setInterval(oturumKontrol, 5000);
  buildMenu();
  if (alive()) win.loadFile(page('index.html'));
  clearInterval(gunTimer); gunTimer = setInterval(() => guncellemeKontrol().catch(() => {}), 10 * 60000);
  setTimeout(() => guncellemeKontrol().catch(() => {}), 20000);
}
async function oturumKapat(mesaj) {
  clearInterval(authTimer); authTimer = null;
  try { await flushRenderer(); } catch (e) {}
  if (store) { try { await Promise.race([store.shutdown(), new Promise(res => setTimeout(res, 10000))]); } catch (e) {} store = null; }
  if (islem) { not('Oturum', mesaj ? 'Oturum kapatıldı: ' + mesaj : 'Oturum kapatıldı'); try { await Promise.race([islem.bekle(), new Promise(res => setTimeout(res, 3000))]); } catch (e) {} }
  islem = null; auth.cikis(); girisMesaji = mesaj || null;
  buildMenu();
  if (alive()) win.loadFile(page('giris.html'));
}
// Başka bir yönetici bu kullanıcıyı silmiş / şifresini sıfırlamış / rolünü değiştirmiş ya da anahtarı yenilemiş olabilir
let kontrolde = false;
async function oturumKontrol() {
  if (kontrolde || !store) return; kontrolde = true;
  try {
    const r = await auth.yenile();
    if (r.iptal) { await oturumKapat(r.iptal); return; }
    if (r.anahtar && store) { await store.reencrypt(); not('Güvenlik', 'Veri anahtarı yenilendi; veri yeni anahtarla yeniden şifrelendi'); }
    if (r.uyari) not('Uyarı', r.uyari);
    if (r.sirket && alive()) win.webContents.send('sirket');
  } catch (e) { /* bir sonraki turda tekrar */ } finally { kontrolde = false; }
}

function buildMenu() {
  const adm = !!(auth && auth.yonetici() && store), acik = !!store;
  const t = [
    { label: 'Dosya', submenu: [
      ...(acik ? [{ label: 'Şimdi kaydet', accelerator: 'CmdOrCtrl+S', click: () => alive() && win.webContents.send('app:saveNow') }] : []),
      ...(adm ? [
        { label: 'Veri klasörünü aç (bu bilgisayar)', click: () => shell.openPath(store.paths.dataDir) },
        { label: 'Yedekler klasörünü aç (bu bilgisayar)', click: () => shell.openPath(store.paths.bakDir) },
        { label: 'Ortak yedekler klasörünü aç', click: () => { const i = store.info(); if (i.sharedBackupDir) shell.openPath(i.sharedBackupDir); } },
        { label: 'Kayıt defterini aç', click: () => { const i = store.info(); if (i.logFile) shell.openPath(i.logFile); } }] : []),
      ...(acik ? [{ type: 'separator' }, { label: 'Oturumu kapat', click: () => oturumKapat() }] : []),
      { type: 'separator' }, { role: 'quit', label: 'Çıkış' } ] },
    { label: 'Düzen', submenu: [
      { role: 'undo', label: 'Geri al' }, { role: 'redo', label: 'Yinele' }, { type: 'separator' },
      { role: 'cut', label: 'Kes' }, { role: 'copy', label: 'Kopyala' }, { role: 'paste', label: 'Yapıştır' }, { role: 'selectAll', label: 'Tümünü seç' } ] },
    { label: 'Görünüm', submenu: [
      { role: 'zoomIn', label: 'Yakınlaştır' }, { role: 'zoomOut', label: 'Uzaklaştır' }, { role: 'resetZoom', label: 'Yakınlaştırmayı sıfırla' },
      { type: 'separator' }, { role: 'togglefullscreen', label: 'Tam ekran' },
      ...(app.isPackaged ? [] : [{ role: 'toggleDevTools', label: 'Geliştirici araçları' }]) ] },
    { label: 'Yardım', submenu: [
      { label: 'Hakkında', click: async () => { const o = auth && auth.oturum(), i = store ? store.info() : {};
        dialog.showMessageBox(win, { type: 'info', title: 'Hakkında', message: 'Sipariş Takip Sistemi',
          detail: 'Sürüm ' + app.getVersion() + (o ? '\nKullanıcı: ' + o.ad + ' (' + o.u + ') — ' + o.rolAd : '') + (adm ? '\nVeri klasörü: ' + store.paths.dataDir + (i.sharedDir ? '\nOrtak klasör: ' + i.sharedDir : '') : ''), buttons: ['Tamam'] }); } } ] }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(t));
}


// ---------- program güncellemesi (ortak klasör) ----------
// Yönetici yeni kurulum dosyasını "Yedek / Rapor → Program güncellemesi" ile ortak klasörün "guncelleme" alt klasörüne koyar;
// bilgisi (sürüm, dosya, SHA-256) yöneticinin imza anahtarıyla imzalanır. Diğer bilgisayarlar 10 dakikada bir bakar; imza ve
// SHA-256 tutarsa kullanıcıya "Yeni sürüm hazır" der. Kurulum, sessiz modda (/S) aynı yere yapılır ve program yeniden açılır.
const GUN_DIR = 'guncelleme', GUN_FILE = 'surum.json';
const surumNo = v => String(v || '0').split('.').map(x => parseInt(x, 10) || 0);
const surumBuyuk = (a, b) => { const x = surumNo(a), y = surumNo(b); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };
const gunDir = () => { const i = store && store.info(); return i && i.sharedDir ? path.join(i.sharedDir, GUN_DIR) : null; };
async function guncellemeOku() {
  const d = gunDir(); if (!d) return null;
  let o; try { o = JSON.parse(await require('fs').promises.readFile(path.join(d, GUN_FILE), 'utf8')); } catch (e) { return null; }
  if (!o || typeof o.surum !== 'string' || typeof o.dosya !== 'string' || path.basename(o.dosya) !== o.dosya || !/\.exe$/i.test(o.dosya)) return null;
  o.gecerli = await auth.guncellemeDogrula(o);
  return o;
}
async function guncellemeKontrol() {
  if (!store || !auth) return;
  const o = await guncellemeOku();
  if (!o || !o.gecerli || !surumBuyuk(o.surum, app.getVersion())) { gunBekleyen = null; return; }
  gunBekleyen = o;
  if (alive()) win.webContents.send('guncelleme', { surum: o.surum, notlar: o.notlar || '', yukleyen: o.yukleyen || '', at: o.at || null, mevcut: app.getVersion() });
}
const sha256Dosya = f => new Promise((res, rej) => { const hs = require('crypto').createHash('sha256'); require('fs').createReadStream(f).on('data', d => hs.update(d)).on('end', () => res(hs.digest('hex'))).on('error', rej); });
// Kurulum dosyasını önce bu bilgisayara kopyala, SHA-256'yı kopyada doğrula (ağdan okunurken değişmiş olamaz)
async function kurulumuHazirla(o) {
  const fsp = require('fs').promises, os = require('os');
  const kaynak = path.join(gunDir(), o.dosya), hedef = path.join(os.tmpdir(), 'SiparisTakip-guncelleme-' + o.surum + '.exe');
  await fsp.copyFile(kaynak, hedef);
  if ((await sha256Dosya(hedef)) !== o.sha256) { await fsp.unlink(hedef).catch(() => {}); throw new Error('Kurulum dosyası doğrulanamadı (SHA-256 tutmuyor). Yöneticinize haber verin.'); }
  return hedef;
}
function kurulumuBaslat(exe, yenidenAc) {
  try { require('child_process').spawn(exe, ['/S', ...(yenidenAc ? ['--force-run'] : [])], { detached: true, stdio: 'ignore' }).unref(); } catch (e) {}
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());

// Hata, sayfaya {hata} olarak döner (IPC hata metinlerinin başına teknik ek gelmesin)
const h = fn => async (_e, ...a) => { try { return await fn(...a); } catch (e) { return { hata: e.message || String(e), kod: e.code || null }; } };
const yetki = (cond, msg) => { if (!cond) { const e = new Error(msg || 'Bu işlem için yönetici yetkisi gerekir.'); e.code = 'yetki'; throw e; } };
const yonetici = () => yetki(store && auth.yonetici());

// Eski Microsoft Store (MSIX) sürümünden geçiş: bu bilgisayarda Store sürümü kullanıldıysa ve kurulum dosyasıyla
// yüklenen bu sürüm ilk kez açılıyorsa, Store sürümünün ayarlarını al (ortak klasör yolu, sabitlenen yönetici imza anahtarı,
// çevrimdışı giriş için kullanıcı dosyası kopyası). Şifre ya da veri anahtarı yoktur. Bulunamazsa giriş ekranı ortak klasörü sorar.
function storeGecis() {
  try {
    if (process.platform !== 'win32' || process.windowsStore) return;
    const fs0 = require('fs'), ud = userDir(), hedef = path.join(ud, 'ayarlar.json');
    if (fs0.existsSync(hedef)) return;
    const pk = path.join(process.env.LOCALAPPDATA || '', 'Packages');
    let paketler = []; try { paketler = fs0.readdirSync(pk).filter(n => /^KayhanTEKN\.SipariTakipSistemi_/i.test(n)); } catch (e) { return; }
    for (const n of paketler) {
      const eski = path.join(pk, n, 'LocalCache', 'Roaming', path.basename(ud));
      let o; try { o = JSON.parse(fs0.readFileSync(path.join(eski, 'ayarlar.json'), 'utf8')); } catch (e) { continue; }
      const yeni = {}; if (o.sharedDir) yeni.sharedDir = o.sharedDir; if (o.pins) yeni.pins = o.pins;
      fs0.mkdirSync(ud, { recursive: true });
      fs0.writeFileSync(hedef, JSON.stringify(yeni, null, 1));
      for (const f of fs0.readdirSync(eski)) if (/^kullanicilar_kopya_.*\.json$/.test(f)) { try { fs0.copyFileSync(path.join(eski, f), path.join(ud, f)); } catch (e) {} }
      return;
    }
  } catch (e) { /* geçiş yapılamadı: kullanıcı ortak klasörü kendisi seçer */ }
}

app.whenReady().then(async () => {
  storeGecis();
  auth = createAuth({ userDir: userDir() });

  // ---------- giriş ekranı ----------
  ipcMain.handle('auth:durum', h(async () => ({ ...(await auth.durum()), mesaj: girisMesaji, surum: app.getVersion() })));
  ipcMain.handle('auth:mesajOkundu', () => { girisMesaji = null; });
  ipcMain.handle('auth:klasorSec', h(async () => {
    yetki(!store, 'Oturum açıkken klasör buradan değiştirilemez.');
    const r = await dialog.showOpenDialog(win, { title: 'Ortak klasörü seçin (şirket ağındaki paylaşım klasörü)', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return auth.durum();
    return auth.klasorSec(r.filePaths[0]);
  }));
  ipcMain.handle('auth:yerel', h(() => { yetki(!store); return auth.yerelKullan(); }));
  ipcMain.handle('auth:kurulum', h(o => { yetki(!store); return auth.kurulum(o); }));
  ipcMain.handle('auth:giris', h((u, p, guven) => { yetki(!store); return auth.giris(u, p, { guven }); }));
  ipcMain.handle('auth:kurtarma', h((kod, guven) => { yetki(!store); return auth.kurtarmaGiris(kod, { guven }); }));
  ipcMain.handle('auth:sifreDegistir', h(async (eski, yeni) => { const r = await auth.sifreDegistir(eski, yeni); not('Kullanıcı yönetimi', 'Kendi şifresini değiştirdi'); return r; }));
  ipcMain.handle('auth:basla', h(async () => { await oturumBaslat(); return true; }));
  ipcMain.handle('auth:dogrula', h(p => auth.dogrula(p)));
  ipcMain.handle('auth:cikis', h(() => oturumKapat()));
  // ---------- kullanıcı yönetimi (yönetici) ----------
  ipcMain.handle('kul:liste', h(() => { yonetici(); return auth.liste(); }));
  const ROL = ({ yonetici: 'Yönetici', kullanici: 'Kullanıcı', izleyici: 'İzleyici' });
  ipcMain.handle('kul:ekle', h(async o => { yonetici(); const l = await auth.ekle(o); not('Kullanıcı yönetimi', 'Kullanıcı eklendi: ' + o.ad + ' (' + String(o.u).toLocaleLowerCase('tr-TR') + ') — ' + ROL[o.rol]); return l; }));
  ipcMain.handle('kul:sifirla', h(async (u, p) => { yonetici(); const l = await auth.sifreSifirla(u, p); not('Kullanıcı yönetimi', 'Şifre sıfırlandı: ' + u); return l; }));
  ipcMain.handle('kul:rol', h(async (u, r) => { yonetici(); const l = await auth.rolDegistir(u, r); not('Kullanıcı yönetimi', 'Rol değiştirildi: ' + u + ' → ' + ROL[r]); return l; }));
  ipcMain.handle('kul:sil', h(async u => { yonetici(); const l = await auth.sil(u); await store.reencrypt(); not('Kullanıcı yönetimi', 'Kullanıcı silindi: ' + u + ' (veri anahtarı yenilendi)'); return l; }));
  ipcMain.handle('kul:kurtarmaYenile', h(async () => { yonetici(); const k = await auth.kurtarmaYenile(); not('Kullanıcı yönetimi', 'Kurtarma anahtarı yenilendi'); return k; }));
  // Yedek dosyasını aç (şifreli / şifresiz JSON veya .db) → ham veri metni (yalnızca yönetici)
  ipcMain.handle('yedek:ac', h((name, bytes) => { yonetici(); const json = store.openBackup(name, bytes); not('Yedek', 'Yedek dosyası açıldı: ' + name); return { json }; }));
  // ---------- şirket bilgileri ----------
  ipcMain.handle('sirket:al', h(() => auth.sirketAl()));
  ipcMain.handle('sirket:kaydet', h(async o => { yonetici(); const r = await auth.sirketKaydet(o); not('Ayarlar', 'Şirket bilgileri güncellendi: ' + r.ad + (r.logo ? ' (logolu)' : '')); return r; }));
  // ---------- işlem kaydı ----------
  // Sayfanın bildirdiği olaylar (çıktı, yedek indirme, geri yükleme, yükleme …); veri değişiklikleri zaten ana süreçte kaydedilir
  const SAYFA_TUR = ['Çıktı', 'Yedek', 'Geri yükleme', 'Yükleme', 'Forecast', 'Veri silme'];
  ipcMain.handle('islem:ekle', h((tur, ozet) => { if (!store || !SAYFA_TUR.includes(tur)) return false; not(tur, String(ozet || '').slice(0, 500)); return true; }));
  ipcMain.handle('islem:liste', h(f => { yonetici(); return islem.liste(f || {}); }));
  ipcMain.handle('islem:kontrol', h(() => { yonetici(); return islem.kontrol(); }));

  // ---------- veri ve ortak alan ----------
  ipcMain.on('boot', e => { e.returnValue = store ? { ...store.boot(), oturum: auth.oturum() } : { json: null, epoch: 0, status: null, oturum: null }; });
  ipcMain.handle('data:save', (_e, json, epoch) => store ? store.save(json, epoch) : null);
  ipcMain.handle('info', () => (store ? { ...(auth.yonetici() ? store.info() : { sharedDir: store.info().sharedDir }), version: app.getVersion() } : { version: app.getVersion() }));
  ipcMain.handle('shared:choose', async () => {
    if (!store || !auth.yonetici()) return store ? store.status() : null;
    const r = await dialog.showOpenDialog(win, { title: 'Ortak klasörü seçin (şirket ağındaki paylaşım klasörü)', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return store.status();
    const dir = r.filePaths[0];
    let k; try { k = await auth.klasorHazirla(dir); } catch (e) { await msgBox({ type: 'error', message: 'Ortak klasör hazırlanamadı.', detail: e.message, buttons: ['Tamam'] }); return store.status(); }
    if (k === 'farkli') {
      const a = await msgBox({ type: 'question', buttons: ['Oturumu kapat ve o klasöre geç', 'Vazgeç'], defaultId: 1, cancelId: 1, noLink: true,
        message: 'Bu klasörün kendi kullanıcı tanımları var.', detail: 'O klasördeki verilere, o klasörde tanımlı hesabınızla giriş yaparak ulaşabilirsiniz. Oturum kapatılacak.' });
      if (a !== 0) return store.status();
      await oturumKapat(); await auth.klasorSec(dir); return null;
    }
    try { if (await hasLegacy(dir)) await migrateLegacy(dir, auth.crypt, { plainName: SHARED_NAME_PLAIN, encName: SHARED_NAME_ENC, idn: auth.kimlik() }); } catch (e) {}
    const st = await store.setSharedDir(dir);
    if (store.info().sharedDir === dir) { islemKok = dir; not('Ortak alan', 'Ortak klasör değiştirildi: ' + dir); }
    return st;
  });
  ipcMain.handle('shared:clear', async () => {
    if (!store || !auth.yonetici()) return store ? store.status() : null;
    const r = await msgBox({ type: 'question', buttons: ['Bağlantıyı kaldır', 'Vazgeç'], defaultId: 1, cancelId: 1,
      message: 'Ortak klasör bağlantısı kaldırılsın mı?',
      detail: 'Bu bilgisayar bundan sonra ortak alanı görmez; son alınan veriyle tek başına çalışır. Ortak klasördeki veri silinmez.' });
    if (r !== 0) return store.status();
    try { if ((await auth.klasorHazirla(path.join(userDir(), 'veri'))) === 'farkli') {
      await msgBox({ type: 'error', message: 'Bu bilgisayarda başka bir kullanıcı tanımı var; bağlantı kaldırılamadı.', buttons: ['Tamam'] }); return store.status(); } }
    catch (e) { await msgBox({ type: 'error', message: e.message, buttons: ['Tamam'] }); return store.status(); }
    not('Ortak alan', 'Ortak klasör bağlantısı kaldırıldı');
    const st = await store.clearShared();
    islemKok = path.join(userDir(), 'veri');
    return st;
  });
  ipcMain.handle('shared:refresh', () => store && store.refresh());
  ipcMain.handle('edit:request', () => store && store.requestEdit());
  ipcMain.handle('edit:cancel', () => store && store.cancelRequest());
  ipcMain.handle('edit:release', () => store && store.release('kendisi bıraktı'));
  ipcMain.handle('notice:dismiss', () => store && store.dismissNotice());
  ipcMain.handle('edit:takeover', async () => {
    if (!store) return null;
    const l = store.status().lock || {};
    const dk = Math.max(1, Math.round((l.ageMs || 0) / 60000));
    const r = await msgBox({ type: 'warning', buttons: ['Düzenlemeyi devral', 'Vazgeç'], defaultId: 1, cancelId: 1, noLink: true,
      message: (l.by || 'Önceki kullanıcı') + ' düzenleme hakkını bırakmadan bağlantısı kesilmiş görünüyor.',
      detail: 'Son sinyal yaklaşık ' + dk + ' dakika önce geldi (bilgisayarı kapanmış, uykuya geçmiş ya da ağdan kopmuş olabilir).\n\n' +
        'Devralırsanız, o kişinin ortak alana gönderemediği değişiklikler bağlandığında ayrı bir "çakışma" kopyasına alınır; kaybolmaz.' });
    return r === 0 ? store.takeover() : store.status();
  });

  // ---------- bölümler ve kim çevrimiçi ----------
  ipcMain.handle('bolum:al', (_e, b) => store && store.bolumAl(String(b)));
  ipcMain.handle('bolum:birak', (_e, b) => store && store.bolumBirak(String(b)));
  ipcMain.handle('bolum:iste', (_e, b) => store && store.bolumIste(String(b)));
  ipcMain.on('oturum:sayfa', (_e, s) => { if (store) store.setSayfa(String(s || '')); });
  // ---------- program güncellemesi ----------
  ipcMain.handle('gun:durum', h(async () => { const o = store ? await guncellemeOku() : null;
    return { mevcut: app.getVersion(), yayinda: o ? { surum: o.surum, dosya: o.dosya, yukleyen: o.yukleyen, at: o.at, notlar: o.notlar || '', gecerli: o.gecerli } : null, ortak: !!gunDir(), paketli: app.isPackaged && process.platform === 'win32' }; }));
  ipcMain.handle('gun:yayinla', h(async notlar => {
    yonetici(); const d = gunDir(); yetki(d, 'Güncelleme yayınlamak için ortak klasör seçili olmalı.');
    const r = await dialog.showOpenDialog(win, { title: 'Yeni sürümün kurulum dosyasını seçin (SiparisTakipSistemi-Kurulum-X.Y.Z.exe)', filters: [{ name: 'Kurulum dosyası', extensions: ['exe'] }], properties: ['openFile'] });
    if (r.canceled || !r.filePaths[0]) return { iptal: true };
    const f = r.filePaths[0], ad = path.basename(f), m = ad.match(/(\d+)\.(\d+)\.(\d+)/);
    yetki(m && /kurulum/i.test(ad), 'Dosya adı "SiparisTakipSistemi-Kurulum-1.4.22.exe" biçiminde olmalı (taşınabilir exe değil, kurulum dosyası).');
    const surum = m[1] + '.' + m[2] + '.' + m[3], fsp = require('fs').promises;
    await fsp.mkdir(d, { recursive: true });
    const tmp = path.join(d, '.' + ad + '.' + process.pid + '.tmp'); await fsp.copyFile(f, tmp); await fsp.rename(tmp, path.join(d, ad));
    const st = await fsp.stat(path.join(d, ad)), o = { format: 'ilac-siparis-guncelleme', surum, dosya: ad, sha256: await sha256Dosya(path.join(d, ad)), boyut: st.size,
      notlar: String(notlar || '').slice(0, 2000), yukleyen: (auth.oturum() || {}).ad || '', at: new Date().toISOString() };
    o.sig = auth.guncellemeImzala(o);
    const t2 = path.join(d, '.' + GUN_FILE + '.tmp'); await fsp.writeFile(t2, JSON.stringify(o, null, 1)); await fsp.rename(t2, path.join(d, GUN_FILE));
    // eski kurulum dosyalarını temizle (son 3 kalsın)
    try { const eski = (await fsp.readdir(d)).filter(n => /\.exe$/i.test(n) && n !== ad).sort(); for (const n of eski.slice(0, Math.max(0, eski.length - 2))) await fsp.unlink(path.join(d, n)).catch(() => {}); } catch (e) {}
    not('Güncelleme', 'Yeni sürüm ortak klasöre konuldu: ' + surum);
    guncellemeKontrol().catch(() => {});
    return { surum };
  }));
  ipcMain.handle('gun:uygula', h(async zaman => {
    yetki(app.isPackaged && process.platform === 'win32', 'Güncelleme yalnızca kurulu Windows sürümünde yapılabilir.');
    const o = await guncellemeOku(); yetki(o && o.gecerli && surumBuyuk(o.surum, app.getVersion()), 'Geçerli bir güncelleme bulunamadı.');
    const exe = await kurulumuHazirla(o);
    not('Güncelleme', 'Sürüm ' + app.getVersion() + ' → ' + o.surum + (zaman === 'kapanis' ? ' (kapanışta)' : ''));
    if (zaman === 'kapanis') { gunKapanista = { exe, ac: false }; return { bekliyor: true }; }
    gunKapanista = { exe, ac: true };   // kapanırken: kaydet, kilitleri bırak, kurulumu başlat (kurulum bitince program yeniden açılır)
    setTimeout(() => { if (alive()) win.close(); else { kurulumuBaslat(exe, true); app.quit(); } }, 200);
    return { basladi: true };
  }));
  // Windows'ta alert/confirm sonrası giriş alanlarının donmasını önler
  ipcMain.on('refocus', () => { if (alive()) { win.blur(); win.focus(); win.webContents.focus(); } });
  const ac = p => (store && auth.yonetici() && p ? shell.openPath(p) : '');
  ipcMain.handle('open:data', () => ac(store && store.paths.dataDir));
  ipcMain.handle('open:backups', () => ac(store && store.paths.bakDir));
  ipcMain.handle('open:sharedBackups', () => ac(store && store.info().sharedBackupDir));
  ipcMain.handle('open:log', () => ac(store && store.info().logFile));

  buildMenu();
  createWindow();
});
