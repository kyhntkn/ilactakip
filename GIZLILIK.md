# Sipariş Takip Sistemi — Gizlilik Politikası

**Son güncelleme:** 7 Aralık 2026
**Yayıncı:** Kayhan TEKİN

Sipariş Takip Sistemi, şirketlerin ilaç sipariş, bütçe, parti ve fatura bilgilerini takip etmesi için geliştirilmiş bir Windows masaüstü uygulamasıdır. Bu politika, uygulamanın hangi bilgileri işlediğini ve nerede sakladığını açıklar.

## 1. Toplanan ve işlenen bilgiler
Uygulama yalnızca kullanıcıların kendilerinin girdiği bilgileri işler:
- **İş verileri:** müşteri adları, ürünler, sipariş / forecast miktarları, bütçe, parti numaraları, fatura tutarları ve tarihleri, notlar.
- **Kullanıcı hesapları:** kullanıcı adı, ad soyad ve rol (Yönetici / Kullanıcı / İzleyici). Şifreler hiçbir yerde saklanmaz; yalnızca şifreden türetilen ve şifrenin geri elde edilemediği şifreleme bilgileri tutulur.
- **İşlem kaydı:** hangi kullanıcının, hangi bilgisayardan (bilgisayar adı), ne zaman, hangi değişikliği yaptığı.
- **Şirket bilgileri:** yöneticinin girdiği şirket adı, logo, adres, telefon, e-posta, vergi dairesi ve vergi numarası.

## 2. Bilgilerin saklandığı yer
- Tüm bilgiler **yalnızca kullanıcının kendi bilgisayarında** ve şirketin kendi belirlediği **ortak ağ klasöründe** saklanır.
- Veriler, yedekler ve işlem kaydı **AES-256 ile şifrelenir**; yalnızca şirketin tanımladığı kullanıcılar, kendi şifreleriyle açabilir.
- Uygulama **internete veri göndermez**. Yayıncıya, Microsoft'a ya da herhangi bir üçüncü tarafa veri aktarılmaz; reklam, analiz (telemetri) veya izleme bileşeni içermez.

## 3. Bilgilerin kullanımı
Bilgiler yalnızca uygulamanın işlevleri için kullanılır: kayıt, raporlama, Excel / PDF çıktısı, yedekleme, kullanıcı girişi ve işlem kaydı. Yayıncının bu bilgilere erişimi yoktur.

## 4. Saklama süresi ve silme
Bilgiler, şirket tarafından silinene kadar şirketin kendi bilgisayarlarında ve ortak klasöründe kalır. Uygulamayı kaldırmak, ortak klasördeki verileri silmez; bu verilerin silinmesi ve saklama süreleri şirketin kendi sorumluluğundadır. Yöneticiler uygulama içinden kullanıcı hesaplarını silebilir.

## 5. Veri sorumlusu
Uygulamaya girilen kişisel veriler bakımından **veri sorumlusu, uygulamayı kullanan şirkettir** (6698 sayılı Kişisel Verilerin Korunması Kanunu kapsamında). Yayıncı bu verileri işlemez ve bu verilere erişmez.

## 6. Çocukların gizliliği
Uygulama iş kullanımı içindir; çocuklara yönelik değildir ve çocuklardan bilerek bilgi toplamaz.

## 7. Değişiklikler
Bu politika güncellenirse yeni sürüm bu sayfada yayımlanır ve "Son güncelleme" tarihi değiştirilir.

## 8. İletişim
Sorularınız için: https://github.com/kyhntkn/ilactakip/issues

---

# Sipariş Takip Sistemi — Privacy Policy (English summary)

Sipariş Takip Sistemi is a Windows desktop application for tracking pharmaceutical orders, budgets, batches and invoices. All data entered by users (business data, user accounts, audit log, company details) is stored **only on the user's computer and in the company's own shared network folder**, encrypted with AES-256. Passwords are never stored. The app **does not send any data over the internet**, contains no advertising, analytics or tracking, and shares nothing with the publisher, Microsoft or any third party. The company using the app is the data controller for any personal data entered. Contact: https://github.com/kyhntkn/ilactakip/issues
