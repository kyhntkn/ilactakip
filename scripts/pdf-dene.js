// Derleme denemesi: paketlenmiş programın içindeki PDF okuyucu Electron'da gerçekten çalışıyor mu?
// Kullanım: electron scripts/pdf-dene.js <paketteki giris.html>
const { app, BrowserWindow } = require('electron'), fs = require('fs'), path = require('path');
const bitir = (kod, m) => { fs.writeFileSync('pdf-dene.txt', String(m)); app.exit(kod); };
setTimeout(() => bitir(1, 'zaman aşımı'), 90000);
const H = `<meta charset=utf-8><style>td,th{border:1px solid #aaa;padding:4px}</style><p>TEST - GECERSIZ</p><p>Fatura No:TST2026000000001</p><p>Fatura Tarihi : 30.12.2026</p>
<table><tr><th>S. No<th>Ürün Kodu<th>Mal Hizmet<th>Parti No<th>Mktr<th>Birim<th>Birim Fiyat<th>KDV %<th>Mal Hizmet Tutarı</tr>
<tr><td>001<td><td>DENEME 10 MG İLAÇ<br>Sevk Tarihi :20261230|İrsaliye no :1|Parti no :S1<td><td>1500<td>Kutu<td>2,50 TL<td>20,00<td>3.750,00 TL</tr></table>`;
app.whenReady().then(async () => {
  const a = new BrowserWindow({ show: false }); await a.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(H));
  const pdf = await a.webContents.printToPDF({ landscape: true });
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
  await w.loadFile(path.resolve(process.argv[process.argv.length - 1]));
  await w.webContents.executeJavaScript(fs.readFileSync(path.join(__dirname, '..', 'app', 'fatura-oku.js'), 'utf8') + ';0');
  const f = await w.webContents.executeJavaScript(`FaturaOku.oku(Uint8Array.from(atob('${pdf.toString('base64')}'),c=>c.charCodeAt(0)).buffer).then(f=>({no:f.no,tarih:f.tarih,s:f.satirlar,u:f.uyari}))`);
  const x = f.s[0] || {}, ok = f.no === 'TST2026000000001' && f.tarih === '2026-12-30' && f.s.length === 1 && x.q === 1500 && x.tutar === 3750 && x.parti === 'S1' && x.ad === 'DENEME 10 MG İLAÇ';
  bitir(ok ? 0 : 1, (ok ? 'TAMAM ' : 'HATALI ') + JSON.stringify(f));
}).catch(e => bitir(1, e && e.stack || e));
