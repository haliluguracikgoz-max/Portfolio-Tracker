# Portfolio Tracker

Amerikan borsalarındaki hisse ve fonlar için kişisel portföy takip uygulaması.

## Özellikler

- **İşlemler:** hisse alış/satış, nakit giriş/çıkış. Eski kayıtlardaki temettü, faiz ve ücret işlemleri düzenlenebilir. Düzenleme, silme (geri alınabilir), CSV içe/dışa aktarma.
- **Geçmiş:** ilk işlem gününden bugüne her işlem günü için portföy değeri, gerçek kapanış fiyatlarıyla yeniden hesaplanır. Uygulamanın açık olması gerekmez.
- **Grafikler:** günün ısı haritası, hisse/sektör dağılımı, kazancın kaynağı, aylık getiriler, hisse fiyatı üzerinde alış/satış noktaları. Her grafiğin tablo görünümü vardır.
- **Nakit düzenle:** girilen tutar o günden itibaren nakit bakiyesi olur. Fark yatırılan ya da çekilen para sayılır, kazanç gibi görünmez. İşlem listesinde görünmez, CSV yedeğinde `ADJUST` satırı olarak yer alır.
- **Otomatik:** canlı fiyat, hisse bölünmesi düzeltmesi, kaydedilmemiş temettü önerileri.
- **Canlı:** veriler sayfa açıkken 60 saniyede bir yenilenir.
- **23/5 borsa:** ABD borsaları hafta içi 23 saat açık (New York saatiyle gündüz 04:00-20:00, gece 21:00-04:00; pazar 21:00'den cuma 20:00'ye). Bu saatlerde fiyatlar ve günlük değişimler normal seans gibi son işlemden gösterilir. Kapanış sonrası değişim bir önceki kapanışa göredir; gece seansı ve açılış öncesi ertesi işlem gününe aittir, değişim o günün kapanışına göredir. Endeksler kendi başına işlem görmediği için izleyen fonun (SPY, QQQ) hareketine göre yaklaşıktır. Saat seans gösterse de SPY'de 15 dakikadır işlem yoksa (tatil, servis kesintisi) borsa kapalı sayılır.
- **Seans dışı fiyat:** borsa kapalıyken (20:00-21:00 arası, hafta sonu ve tatiller) son açılış öncesi, kapanış sonrası ya da gece seansı fiyatı asıl fiyatın altında parantez içinde. Açılış öncesi ve kapanış sonrası CNBC'den, gece seansı Yahoo'nun kotasyon servisinden gelir; biri erişilemezse diğeriyle devam edilir.
- **Piyasa panelleri:** Takip Edilen Hisseler, Diğer Takip Edilenler, Makro Göstergeler, ETFs ve Diğer Sektör ETF’leri. Hepsine arayıp ekleme ve çıkarma yapılabilir; listeler sunucuda saklanır. Kaynak Yahoo Finance ve CNBC'nin resmî olmayan servisleri; vadeli kontratlar yaklaşık 10 dakika gecikmeli.
- **Mobil:** iPhone ve Android'e uygun düzen; ana ekrana eklenip uygulama gibi açılabilir.
- Koyu (varsayılan) ve açık tema, Türkçe arayüz.

## Çalıştırma

Node.js 22.13 veya üstü yeterlidir; kurulacak paket ve derleme adımı yoktur.

```
npm start
```

Ardından http://localhost:4517 adresini açın. Testler: `npm test`.

Veri `%LOCALAPPDATA%\PortfolioTracker\portfolio.db` dosyasında tutulur (macOS/Linux: `~/.local/share/PortfolioTracker`). Yerelde sunucu yalnızca bu bilgisayardan erişilebilir.

## Railway

`main` dalına gönderilen her değişiklik otomatik deploy edilir. Veritabanının korunması için servise bir Volume (ör. `/data`) bağlı olmalıdır.

Parola ilk açılışta uygulamanın içinde belirlenir. Bunun için sunucu loglarına yazılan tek kullanımlık kurulum kodu istenir; parola belirlenene kadar hiçbir veri gösterilmez.

| Değişken | Açıklama |
| --- | --- |
| `APP_PASSWORD` | İsteğe bağlı. Uygulamada belirlenen parolanın yerine geçer (unutulursa sıfırlamak için). |
| `PORT` | Varsayılan 4517 |
| `PORTFOLIO_DB` | Veritabanı yolunu değiştirir |

## Hesaplama yöntemi

- **Maliyet:** satışlarda FIFO; alış komisyonu maliyete eklenir, satış komisyonu gelirden düşülür.
- **Getiri (TWR):** para giriş çıkışından arındırılmış, zaman ağırlıklı. Girişler gün başında, çıkışlar gün sonunda sayılır.
- **S&P 500:** fiyat endeksi (temettüsüz).
- **Adet ve fiyat:** işlem günündeki gerçek değerler girilir; sonraki bölünmeler otomatik uygulanır.

Fiyatlar Yahoo Finance'in resmî olmayan servisinden gelir; gecikebilir veya kesilebilir. O durumda son bilinen fiyatlar gösterilir. Yatırım tavsiyesi değildir.
