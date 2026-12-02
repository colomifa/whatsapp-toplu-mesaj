# WhatsApp İletişim Paneli

CSV listesini içe aktarır, Türkiye telefon numaralarını normalize eder, tekrarları ayıklar ve yalnızca iletişim izni işaretli kişiler için WhatsApp sohbet bağlantısı oluşturur. Mesaj gönderimi otomatik değildir; son gönderim kullanıcı tarafından WhatsApp içinde yapılır.

## CSV biçimi
`Ad,Telefon,İzin` başlıkları. Telefon sütunu zorunludur. İzin sütununda `evet` veya `1` olmalıdır.

## Çalıştırma
`npm install && npm start`

Not: Bu ilk sürümde kayıtlar tarayıcı belleğinde tutulur; sayfa yenilendiğinde içe aktarma ve gönderim işaretleri sıfırlanır. Otomatik veya izinsiz mesaj gönderimi içermez.
