'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// Açılışta kayıtlı veriyi ana süreçten eşzamanlı al (sayfa, veriyi ilk satırlarda okur).
// Giriş ekranında oturum yoktur: json null döner.
const boot = ipcRenderer.sendSync('boot');
let epoch = boot.epoch;
let statusCb = null, flushCb = null, saveNowCb = null, dataCb = null, lastData = null;

// Sayfa hazır olmadan gelen son durum saklanır (ortak alana bağlanma arka planda sürerken gelebilir)
let lastStatus = null;
ipcRenderer.on('status', (_e, s) => { if (statusCb) statusCb(s); else lastStatus = s; });
// Ortak alandan yeni veri geldi (salt okunur ekranın canlı güncellenmesi, düzenleme hakkı alınınca güncel veri)
ipcRenderer.on('data', (_e, d) => { epoch = d.epoch; if (dataCb) dataCb(d.json); else lastData = d.json; });
ipcRenderer.on('app:flush', async () => {
  try { if (flushCb) await flushCb(); } catch (e) { /* kapanışı engelleme */ }
  ipcRenderer.send('app:flushed');
});
ipcRenderer.on('app:saveNow', () => { if (saveNowCb) saveNowCb(); });
let sirketCb = null;
let bolumCb = null, bolumBuf = [];
ipcRenderer.on('bolum', (_e, p) => { if (bolumCb) bolumCb(p); else bolumBuf.push(p); });
let gunCb = null, gunSon = null;
ipcRenderer.on('guncelleme', (_e, g) => { gunSon = g; if (gunCb) gunCb(g); });
ipcRenderer.on('sirket', () => { if (sirketCb) sirketCb(); });

const inv = (ch, ...a) => ipcRenderer.invoke(ch, ...a);
contextBridge.exposeInMainWorld('desktop', {
  initial: boot.json,
  status0: boot.status,
  oturum: boot.oturum,
  save: json => inv('data:save', json, epoch),
  info: () => inv('info'),
  chooseShared: () => inv('shared:choose'),
  clearShared: () => inv('shared:clear'),
  refreshShared: () => inv('shared:refresh'),
  requestEdit: () => inv('edit:request'),
  cancelRequest: () => inv('edit:cancel'),
  takeover: () => inv('edit:takeover'),
  releaseEdit: () => inv('edit:release'),
  dismissNotice: () => inv('notice:dismiss'),
  refocus: () => ipcRenderer.send('refocus'),
  openDataDir: () => inv('open:data'),
  openBackups: () => inv('open:backups'),
  openSharedBackups: () => inv('open:sharedBackups'),
  openLog: () => inv('open:log'),
  onStatus: cb => { statusCb = cb; if (lastStatus !== null) { const s = lastStatus; lastStatus = null; cb(s); } },
  onData: cb => { dataCb = cb; if (lastData !== null) { const j = lastData; lastData = null; cb(j); } },
  onFlush: cb => { flushCb = cb; },
  onSaveNow: cb => { saveNowCb = cb; },
  // giriş / oturum
  girisDurum: () => inv('auth:durum'),
  mesajOkundu: () => inv('auth:mesajOkundu'),
  klasorSec: () => inv('auth:klasorSec'),
  yerelKullan: () => inv('auth:yerel'),
  kurulum: o => inv('auth:kurulum', o),
  giris: (u, p, guven) => inv('auth:giris', u, p, !!guven),
  kurtarmaGiris: (kod, guven) => inv('auth:kurtarma', kod, !!guven),
  sifreDegistir: (eski, yeni) => inv('auth:sifreDegistir', eski, yeni),
  basla: () => inv('auth:basla'),
  dogrula: p => inv('auth:dogrula', p),
  cikis: () => inv('auth:cikis'),
  // kullanıcı yönetimi (yönetici)
  kulListe: () => inv('kul:liste'),
  kulEkle: o => inv('kul:ekle', o),
  kulSifirla: (u, p) => inv('kul:sifirla', u, p),
  kulRol: (u, r) => inv('kul:rol', u, r),
  kulSil: u => inv('kul:sil', u),
  kurtarmaYenile: () => inv('kul:kurtarmaYenile'),
  yedekAc: (name, bytes) => inv('yedek:ac', name, bytes),
  // işlem kaydı
  islemEkle: (tur, ozet) => inv('islem:ekle', tur, ozet),
  islemListe: f => inv('islem:liste', f),
  islemKontrol: () => inv('islem:kontrol'),
  // şirket bilgileri
  sirketAl: () => inv('sirket:al'),
  sirketKaydet: o => inv('sirket:kaydet', o),
  onSirket: cb => { sirketCb = cb; },
  // bölüm düzenleme ve kim çevrimiçi
  bolumAl: b => inv('bolum:al', b),
  bolumBirak: b => inv('bolum:birak', b),
  bolumIste: b => inv('bolum:iste', b),
  sayfa: s => ipcRenderer.send('oturum:sayfa', s),
  onBolum: cb => { bolumCb = cb; const l = bolumBuf; bolumBuf = []; l.forEach(cb); },
  // program güncellemesi
  onGuncelleme: cb => { gunCb = cb; if (gunSon) cb(gunSon); },
  guncelle: zaman => inv('gun:uygula', zaman),
  guncellemeYayinla: notlar => inv('gun:yayinla', notlar),
  guncellemeDurum: () => inv('gun:durum')
});
