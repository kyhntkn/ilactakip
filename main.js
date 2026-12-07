'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const path = require('path');
const { createStore, migrateLegacy, hasLegacy, SHARED_NAME_PLAIN, SHARED_NAME_ENC, LOCAL_NAME_PLAIN, LOCAL_NAME_ENC } = require('./store');
const { createAuth } = require('./guvenlik');

app.setAppUserModelId('tr.ilac.siparistakip');
if (!app.requestSingleInstanceLock()) { app.quit(); return; }

// Akış: pencere önce giriş ekranını (app/giris.html) açar. Giriş başarılı olunca kayıt katmanı (store) şifre anahtarıyla
// başlatılır ve ana sayfa (app/index.html) yüklenir. Anahtarlar yalnızca bu süreçte, bellekte tutulur.
let win = null, store = null, auth = null, closing = false, authTimer = null, girisMesaji = null;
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
    title: 'İlaç Sipariş Takip', icon: path.join(__dirname, 'build', 'icon.png'),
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
    } catch (x) { /* yine de kapat */ }
    auth && auth.cikis();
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
  if (d.sharedDir) { try { if (await hasLegacy(d.sharedDir)) await migrateLegacy(d.sharedDir, auth.crypt, { plainName: SHARED_NAME_PLAIN, encName: SHARED_NAME_ENC, idn }); } catch (e) { console.error('ortak geçiş', e); } }
  store = createStore({
    userDir: userDir(), msgBox, flushRenderer, identity: idn, crypt: auth.crypt, canEdit: !auth.izleyici(),
    notify: s => { if (alive()) win.webContents.send('status', s); },
    pushData: (json, epoch) => { if (alive()) win.webContents.send('data', { json, epoch }); }
  });
  await store.start();
  clearInterval(authTimer);
  authTimer = setInterval(oturumKontrol, 5000);
  buildMenu();
  if (alive()) win.loadFile(page('index.html'));
}
async function oturumKapat(mesaj) {
  clearInterval(authTimer); authTimer = null;
  try { await flushRenderer(); } catch (e) {}
  if (store) { try { await Promise.race([store.shutdown(), new Promise(res => setTimeout(res, 10000))]); } catch (e) {} store = null; }
  auth.cikis(); girisMesaji = mesaj || null;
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
    if (r.anahtar && store) await store.reencrypt();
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
        dialog.showMessageBox(win, { type: 'info', title: 'Hakkında', message: 'İlaç Sipariş Takip',
          detail: 'Sürüm ' + app.getVersion() + (o ? '\nKullanıcı: ' + o.ad + ' (' + o.u + ') — ' + o.rolAd : '') + (adm ? '\nVeri klasörü: ' + store.paths.dataDir + (i.sharedDir ? '\nOrtak klasör: ' + i.sharedDir : '') : ''), buttons: ['Tamam'] }); } } ] }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(t));
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());

// Hata, sayfaya {hata} olarak döner (IPC hata metinlerinin başına teknik ek gelmesin)
const h = fn => async (_e, ...a) => { try { return await fn(...a); } catch (e) { return { hata: e.message || String(e), kod: e.code || null }; } };
const yetki = (cond, msg) => { if (!cond) { const e = new Error(msg || 'Bu işlem için yönetici yetkisi gerekir.'); e.code = 'yetki'; throw e; } };
const yonetici = () => yetki(store && auth.yonetici());

app.whenReady().then(async () => {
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
  ipcMain.handle('auth:sifreDegistir', h((eski, yeni) => auth.sifreDegistir(eski, yeni)));
  ipcMain.handle('auth:basla', h(async () => { await oturumBaslat(); return true; }));
  ipcMain.handle('auth:dogrula', h(p => auth.dogrula(p)));
  ipcMain.handle('auth:cikis', h(() => oturumKapat()));
  // ---------- kullanıcı yönetimi (yönetici) ----------
  ipcMain.handle('kul:liste', h(() => { yonetici(); return auth.liste(); }));
  ipcMain.handle('kul:ekle', h(o => { yonetici(); return auth.ekle(o); }));
  ipcMain.handle('kul:sifirla', h((u, p) => { yonetici(); return auth.sifreSifirla(u, p); }));
  ipcMain.handle('kul:rol', h((u, r) => { yonetici(); return auth.rolDegistir(u, r); }));
  ipcMain.handle('kul:sil', h(async u => { yonetici(); const l = await auth.sil(u); await store.reencrypt(); return l; }));
  ipcMain.handle('kul:kurtarmaYenile', h(() => { yonetici(); return auth.kurtarmaYenile(); }));
  // Yedek dosyasını aç (şifreli / şifresiz JSON veya .db) → ham veri metni (yalnızca yönetici)
  ipcMain.handle('yedek:ac', h((name, bytes) => { yonetici(); return { json: store.openBackup(name, bytes) }; }));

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
    return store.setSharedDir(dir);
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
    return store.clearShared();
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
