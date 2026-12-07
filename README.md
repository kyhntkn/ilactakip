# Sipariş Takip Sistemi – Masaüstü Uygulaması

Sipariş / bütçe / fiili takip masaüstü programı (Electron). Yalnızca masaüstü uygulaması olarak çalışır (tarayıcı sürümü kapatıldı).
Sipariş / bütçe / fiili takibi, raporlar ve Excel çıktıları aynen çalışır.

## Giriş, roller ve şifreleme
- **Kullanıcı adı + şifre ile giriş.** Program açılınca giriş ekranı gelir. İlk açılışta (kullanıcı tanımı yoksa) **ilk yönetici** oluşturulur ve bir **kurtarma anahtarı** bir kez gösterilir — yazdırıp kasada saklayın; tüm yönetici şifreleri unutulursa verilere ulaşmanın tek yolu budur.
- **Roller:** **Yönetici** her şeyi yapar (kullanıcı ekleme/silme, şifre sıfırlama, rol değiştirme, yedek alma/geri yükleme, Excel / forecast / bütçe yükleme, veri silme, ortak klasör ayarı). **Kullanıcı** veri girişi ve raporlar (Excel / PDF çıktısı dahil). **İzleyici** yalnızca görüntüler. Birden fazla yönetici olabilir; en az bir yönetici kalmak zorundadır.
- **Kullanıcılar** ekranı (yalnızca yönetici): yeni kullanıcı (geçici şifre ile; kişi ilk girişte kendi şifresini belirler), şifre sıfırlama, rol değiştirme, silme, kurtarma anahtarını yenileme. Rolü değişen, şifresi sıfırlanan ya da silinen kişinin açık oturumu birkaç saniye içinde kapanır.
- Şifre en az **8** karakter. **5 hatalı denemede** o bilgisayarda 5 dakika bekleme. **15 dakika** işlem yapılmazsa ekran kilitlenir (şifreyle açılır). Üst çubukta: 🔑 Şifre · 🔒 Kilitle · ⏏ Çıkış.
- **Tüm veri şifreli:** ortak veri dosyası, bilgisayardaki önbellek ve **otomatik yedeklerin hepsi** (JSON ve `sql_gunluk_….db.sifreli`) AES-256-GCM ile şifrelenir. Klasöre erişen ama hesabı olmayan biri dosyaları açamaz. Yöneticinin *Yedek / Rapor* ekranından elle aldığı JSON / SQL (.db) yedekleri ise **şifresizdir** (DB Browser ile açılabilsin diye).
- **Anahtar yapısı:** Veri, rastgele bir veri anahtarıyla şifrelenir; bu anahtar her kullanıcının kendi şifresiyle korunan anahtarına ayrı ayrı sarılır (X25519 + scrypt). Kullanıcı listesi ve roller yönetici imzasıyla (Ed25519) korunur; dosyayı elle değiştirip kendini yönetici yapma ya da kullanıcı dosyasını başka biriyle değiştirme girişimi fark edilir ve giriş reddedilir. **Kullanıcı silinince veri anahtarı yenilenir** ve veri yeni anahtarla yeniden şifrelenir.
- **Geçiş (1.1.x → bu sürüm):** İlk yönetici oluşturulunca mevcut şifresiz veri ve yedekler şifrelenir, şifresiz kopyalar silinir. Diğer bilgisayarlarda ilk girişte o bilgisayardaki şifresiz kopyalar da şifrelenir. ⚠ **Tüm bilgisayarlar aynı anda güncellenmeli**; eski sürüm şifreli dosyayı göremez.
- **İşlem kaydı** (menü → *İşlem Kaydı*, yalnızca yönetici görür): kim, ne zaman, hangi bilgisayardan, neyi değiştirdi. Veri değişiklikleri hücre düzeyinde ("Sipariş · Müşteri · Ürün · Ay: eski → yeni", seri / fatura / parti no, ürün tanımı, notlar, forecast durumları), oturum açma/kapama, düzenleme hakkı, kullanıcı yönetimi, yedek indirme / geri yükleme, Excel / PDF çıktısı, Excel yükleme, forecast canlıya aktarma, veri silme. Tarih / kullanıcı / işlem türü / metin ile süzülür, Excel'e aktarılır.
  - Yer: ortak klasörde `islem_kaydi/YYYY-AA/<kullanıcı>@<bilgisayar>.log`. Satırlar **şifreli** ve **zincirlidir** (her satır bir öncekinin özetini taşır): satır silme / değiştirme **Bütünlük kontrolü** ile görülür. Her bilgisayar kendi satırlarının kopyasını da tutar; ortak dosya silinir ya da kısaltılırsa bir sonraki yazmada kopyadan geri yazılır ve kayda **Uyarı** düşülür.
- **Şirket bilgileri** (menü → *Şirket Bilgileri*, yalnızca yönetici): şirket adı / unvanı, logo (PNG/JPG, en fazla 200 KB), adres, telefon, e-posta, vergi dairesi ve vergi no. Giriş ekranında, üst çubukta, pencere başlığında, PDF / yazdırma ve Excel çıktılarının başında görünür. Kullanıcı dosyasında yönetici imzasıyla saklanır: herkes görür, yalnızca yönetici değiştirebilir; elle değiştirilirse imza bozulur.
- **Tarayıcı sürümü kapatıldı:** Veriler şifreli olduğu için program yalnızca masaüstü uygulamasıyla çalışır.
- **Sınırlar:** Sunucu olmadığından denetimler kullanıcının bilgisayarında yapılır; hem klasöre yazma izni hem geçerli bir hesabı olan teknik bilgili biri veriyi bozabilir (ama hesabı olmayan biri okuyamaz). Klasör iznini BT'nin yalnızca bu programı kullanan kişilere vermesi yine gereklidir. Tüm yönetici şifreleri **ve** kurtarma anahtarı aynı anda kaybolursa veri kurtarılamaz.

## Özellikler
- **Otomatik kayıt:** Her değişiklik ~0,4 sn içinde diske yazılır. Program kapanırken bekleyen değişiklik de kaydedilir.
- **Son kayıt zamanı:** Ekranın üst çubuğunda `💾 Son kayıt: gg.aa.yyyy ss:dd:ss` olarak görünür (ortak alan durumu da yanında).
- **Kayıtlar program içinde tutulur:** Veri, bilgisayardaki uygulama klasöründe saklanır (tarayıcı belleğine bağlı değildir, tarayıcı temizlenince silinmez).
  - Dosya: `siparis_verileri_sifreli.json` (şifreli) — program içinde **Dosya → Veri klasörünü aç** ile açılır (yönetici).
  - Windows'ta genelde: `%APPDATA%\İlaç Sipariş Takip\veri\` (eski adıyla kalır; mevcut kurulumların ayarları korunur)
- **Otomatik yedek:** En sık 10 dakikada bir önceki sürüm `yedekler` klasörüne alınır (son 40 adet) + her güne ait bir günlük yedek (son 90 gün). **Dosya → Yedekler klasörünü aç.**
- **SQL (SQLite) yedek:** Her gün bir `sql_gunluk_YYYYAAGG.db.sifreli` (şifreli) veritabanı yedeği de yazılır (yerelde son 60, ortak klasörde son 180 gün; en sık saatte bir yenilenir). Şifresiz `.db` *Yedek / Rapor → SQL yedek al (.db)* ile elle alınır (yönetici); *Yedekten geri yükle* şifreli ve şifresiz `.json` / `.db` dosyalarını kabul eder. Dosya standart SQLite'tır: "DB Browser for SQLite" ile açılıp SQL sorgusu yazılabilir, Excel / Power BI ile bağlanılabilir. Tablolar: `musteriler`, `urunler`, `siparisler`, `siparis_12ay`, `butce`, `revize_butce`, `fiili`, `seriler`, `faturalar`, `siparis_arsivi`, `bilgi`; tam veri `ham_veri` tablosundadır (geri yükleme buradan yapılır).
- **Çevrimdışı çalışır:** Excel kütüphaneleri programın içindedir; internet gerekmez.
- **Ortak alanda çok kullanıcılı çalışma (şirket ağı):** *Yedek / Rapor* sekmesi → **Ortak klasör seç…** ile ağdaki paylaşım klasörünü seçin (ör. `\\sunucu\paylasim\IlacSiparis`). Her kullanıcı kendi bilgisayarında aynı klasörü seçer.
  - **Asıl kayıt ortak klasördedir.** Bilgisayardaki dosya yalnızca son görülen verinin önbelleğidir.
  - **Aynı anda tek kişi düzenler.** Programı ilk açan düzenleme hakkını alır; diğerleri **salt okunur** açılır. Üstteki sarı şerit kimin düzenlediğini gösterir; yapılan değişiklikler birkaç saniye içinde ekranlarına kendiliğinden gelir.
  - Salt okunur modda veri değiştirilemez; Excel / PDF çıktısı, yazdırma, yedek indirme ve kopyalama da kapalıdır (yalnızca ekranda görüntüleme).
  - **Düzenleme hakkını iste:** Düzenleyen kişiye soru çıkar. Kabul ederse ya da 2 dakika cevap vermezse düzenleme kaydedilip bırakılır ve isteyene geçer. Reddederse isteyene bildirilir.
  - **Düzenlemeyi bırak** düğmesi ya da programı kapatmak hakkı serbest bırakır. Serbest kalınca şeritte **Düzenlemeye başla** görünür.
  - Düzenleyenin bilgisayarı kapanır / ağdan koparsa kilit ~1,5 dakika sonra "bağlantı yok" görünür ve **Düzenlemeyi devral** ile alınabilir. Aynı kişi aynı bilgisayarda programı yeniden açarsa kendi eski kilidini hemen geri alır.
  - **Veri kaybı olmaz:** Bağlantı koparsa düzenleyenin değişiklikleri bilgisayarında saklanır, bağlantı gelince gönderilir. Bu arada hak başkasına geçtiyse hiçbir veri ezilmez; gönderilemeyen değişiklikler ortak `yedekler` klasörüne `cakisma_<kullanıcı>_<tarih>.json` olarak alınır ve kullanıcıya bildirilir.
  - **Sağlıklı kayıt:** Her kayıt geçici dosyaya yazılıp diske zorlanır, tek adımda yerine konur, sonra geri okunup SHA-256 sağlamasıyla doğrulanır. Her kayıtta sürüm numarası artar. Yarım/bozuk dosya algılanır; görüntüleyenler son sağlam veriyi görmeye devam eder, düzenleyen kaydedince bozuk dosya `bozuk_…` olarak yedeklenip düzeltilir.
  - **Ortak yedekler:** ortak klasörde `yedekler/` altında en sık 10 dakikada bir sürüm yedeği (son 200) ve günlük yedek (son 180 gün).
  - **Kayıt defteri:** `kayit_defteri.txt` — kim, ne zaman kaydetti, düzenlemeyi aldı/bıraktı/devraldı.
  - Bilgisayar saatleri farklı olsa da kilit süresi sunucunun saatine göre hesaplanır.
  - ⚠ OneDrive / Google Drive / Dropbox klasörü **kullanmayın**: eşitleme gecikmesi yüzünden kilit güvenilir çalışmaz. Gerçek bir ağ paylaşımı (SMB) kullanın. Kullanıcıların klasöre **okuma + yazma** izni olmalıdır (salt okunur kullanıcılar da kilit ve istek dosyası yazar).

  Ortak klasör içeriği:
  | Dosya | Görevi |
  |---|---|
  | `siparis_verileri_sifreli.json` | Asıl veri (şifreli; sürüm + sağlama) |
  | `siparis_kullanicilar.json` | Kullanıcılar, roller, sarılı anahtarlar (yönetici imzalı) — elle değiştirmeyin |
  | `siparis_kilit.json` | Düzenleme kilidi (kim düzenliyor) — elle silmeyin |
  | `siparis_istek.json` | Bekleyen düzenleme isteği |
  | `kayit_defteri.txt` | Kayıt geçmişi |
  | `yedekler/` | `surum_`, `gunluk_`, `cakisma_`, `ortak_onceki_`, `bozuk_` yedekleri (şifreli JSON), `sql_gunluk_` SQL yedekleri (`.db.sifreli`) ve `kullanicilar_` (kullanıcı dosyası yedekleri; kullanıcı dosyası silinirse en yenisi `siparis_kullanicilar.json` adıyla geri kopyalanır) |

  **1.0.x'ten geçiş:** Ortak klasör zaten seçiliyse ayar korunur, eski ortak dosya okunur ve ilk kayıtta yeni biçime geçer. Tüm kullanıcıların **aynı anda 1.1.0'a geçmesi** gerekir; eski sürüm kilide uymaz.
- **Taşınabilir sürüm:** `SiparisTakipSistemi-Tasinabilir-*.exe` kurulum gerektirmez; ortak bir klasöre/USB'ye konup oradan çalıştırılabilir.

## GitHub'da derleme (kurulum dosyalarını üretme)
1. GitHub'da yeni bir **özel (private)** depo oluşturun.
2. Bu klasörün **tüm içeriğini** (gizli `.github` klasörü dahil) depoya yükleyin.
   - Web arayüzünden: *Add file → Upload files* ile klasörleri sürükleyin; `.github` görünmüyorsa gizli dosyaları göstermeyi açın.
   - Ya da komut satırı: `git init && git add . && git commit -m "ilk" && git branch -M main && git remote add origin <depo-adresi> && git push -u origin main`
3. Depoda **Actions → "Uygulamayı derle" → Run workflow** deyin. (Yaklaşık 5–10 dk.)
4. İş bitince çalıştırma sayfasının altındaki **Artifacts** bölümünden indirin:
   - `uygulama-windows-latest` → `SiparisTakipSistemi-Kurulum-1.1.0.exe` (kurulum) ve `SiparisTakipSistemi-Tasinabilir-1.1.0.exe`
   - `uygulama-macos-latest` → `.dmg`, `uygulama-ubuntu-latest` → `.AppImage`  (yalnızca Windows lazımsa diğerlerini yok sayın)
5. Alternatif: `git tag v1.1.0 && git push --tags` → derleme bitince dosyalar **Releases** sayfasına da eklenir.

> Windows'ta ilk çalıştırmada "SmartScreen" uyarısı çıkabilir (program imzasız): *Ek bilgi → Yine de çalıştır*.
> `GITHUB_TOKEN` ayrıca tanımlamanız gerekmez, otomatik gelir.

## Kendi bilgisayarında denemek (isteğe bağlı)
```
npm install      # Electron'u indirir ve Excel kütüphanelerini app/vendor içine kopyalar
npm start        # programı açar
npm test         # çok kullanıcılı kayıt/kilit senaryolarını dener (Electron gerekmez)
npm run dist:win # Windows kurulum dosyasını dist/ klasörüne üretir
```

## Microsoft Store sürümü
- Derleme, kurulum dosyası ve taşınabilir exe'nin yanında Store paketini de üretir: `SiparisTakipSistemi-Store-<sürüm>.appx` (Store'daki adı **Sipariş Takip Sistemi**). Bu dosya Partner Center'a yüklenir; imzalama Microsoft tarafından yapılır.
- Paket kimliği (`package.json` → `build.appx`): `KayhanTEKN.SipariTakipSistemi`, yayıncı `CN=A94C9337-5C18-44C3-9DCE-433C130AD6A2` (Kayhan TEKİN). Simgeler `build/appx/` altındadır (mevcut logodan üretildi).
- Store sürümü ilk açılışta, bilgisayarda kurulum dosyasıyla yüklenmiş eski sürümün **ortak klasör ayarını** ve yönetici imza bilgisini otomatik alır; doğrudan giriş ekranı açılır. Bulamazsa giriş ekranında **Ortak klasörü seç…** ile aynı klasör seçilir — yeni yönetici oluşturulmaz, mevcut hesaplarla girilir.
- Store paketi güncellemelerini Store yapar; kurulum dosyasıyla yüklenmiş eski sürüm, Store sürümü kurulduktan sonra kaldırılabilir.

## Eski verileri taşımak
Eski tarayıcı sürümünden alınmış bir **JSON yedeğini**, masaüstü programında yönetici olarak **Yedek / Rapor → Yedekten geri yükle** ile seçin. Bundan sonrası otomatik ve şifreli kaydedilir.

## İkonu değiştirmek
`python scripts/make-icon.py` (Pillow gerekir: `pip install pillow`) `build/` içindeki `icon.png`, `icon.ico`, `icon.icns` dosyalarını yeniden üretir.
Kendi ikonunuzu kullanacaksanız bu üç dosyayı aynı adlarla değiştirin (PNG en az 512×512).

## Dosya yapısı
| Dosya | Görevi |
|---|---|
| `app/giris.html` | Giriş, ilk kurulum, kurtarma anahtarı, ilk girişte şifre belirleme |
| `app/index.html` | Arayüz (son kayıt göstergesi, düzenleme/salt okunur şeridi, kayıt/ortak alan paneli, Kullanıcılar ekranı, ekran kilidi) |
| `app/sqlite-yedek.js` | Bağımlılıksız SQLite (.db) yedek yazıcı/okuyucu |
| `main.js`, `preload.js` | Pencere, menü, giriş akışı, rol denetimi, kapanışta kaydetme, güvenli köprü |
| `guvenlik.js` | Kullanıcılar, roller, şifreler, anahtar sarma/yenileme, imza (anahtarlar yalnızca ana süreçte) |
| `islem.js` | İşlem kaydı: değişiklikleri okunur satırlara çevirme, şifreli zincirli kayıt, bütünlük kontrolü |
| `store.js` | Şifreli kayıt, yedek, ortak klasör, düzenleme kilidi ve devir mantığı; eski şifresiz dosyaların şifrelenmesi |
| `scripts/copy-vendor.js` | Excel kütüphanelerini uygulamaya gömer (çevrimdışı için) |
| `build/` | Uygulama ikonları |
| `.github/workflows/build.yml` | GitHub'da otomatik derleme |
