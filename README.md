# WhatsApp BOT

Starter Project untuk membuat project WhatsApp BOT dengan menggunakan library

Dengan menggunakan library Pepesan, pembuatan BOT WhatsApp jauh lebih mudah dan ringkas. Kesulitan utama dalam pembuatan BOT WhatsApp adalah meminta BOT untuk mengingat dia sedang dalam menu apa (pengaturan state), nah dengan menggunakan library Pepesan ini, kesulitan itu sudah bisa teratasi. 

Teman-teman tinggal ikuti saja syntax dari library pepesan untuk membuat BOT WhatsApp, proses pembuatan BOT WhatsApp akan lebih mudah.

## Cara Install

1. Buat file `.env` dari contoh:
```
cp .env.example .env
```
2. Install dependency:
```
npm install
```
3. Jalankan bot untuk pengembangan lokal:
```
npm run dev
```

## Menjalankan Bot 24/7 di VPS Linux

Bot dapat dijalankan di VPS Ubuntu/Debian dengan PM2. Pepesan menangani reconnect WhatsApp, sedangkan PM2 menjaga proses Node.js tetap berjalan dan dapat menjalankannya kembali setelah VPS reboot.

### 1. Siapkan VPS

Hubungkan ke VPS melalui SSH, lalu pasang Node.js 22 atau lebih baru dan npm
dari sumber instalasi tepercaya. Pastikan keduanya tersedia:

```bash
node --version
npm --version
```

### 2. Unduh project dan pasang dependency

Clone repository ke VPS, lalu masuk ke folder project:

```bash
git clone https://github.com/merahputih1234/Dyna_Whatsaap_Bot.git
cd Dyna_Whatsaap_Bot
npm ci
```

### 3. Atur konfigurasi

Buat `.env` dari `.env.example`, lalu isi nilai yang diperlukan. Simpan API key dan konfigurasi privat hanya di `.env` pada VPS; jangan commit atau membagikan file ini.

```bash
cp .env.example .env
nano .env
```

Biarkan proses membuat folder sesi WhatsApp (`session/`) dan folder state (`state/`) di penyimpanan VPS yang persisten. File database `data.sqlite` juga berada di folder project. Jangan hapus atau mengganti sesi saat bot sedang berjalan. Folder sesi berisi kredensial akun dan harus dijaga privat.

### 4. Jalankan dengan PM2

Pasang PM2 secara global, kemudian mulai bot:

```bash
sudo npm install --global pm2
pm2 start index.js --name dyna-whatsapp-bot
pm2 status
pm2 logs dyna-whatsapp-bot
```

Saat QR tersedia, bot menyajikannya melalui halaman privat di
`http://127.0.0.1:3102`. Dari komputer yang memiliki akses SSH ke VPS, buat
tunnel berikut dan biarkan terminal tetap terbuka:

```bash
ssh -N -L 3102:127.0.0.1:3102 USER@ALAMAT_VPS
```

Buka `http://127.0.0.1:3102` di browser komputer tersebut. Halaman memperbarui
QR secara otomatis; pada ponsel buka **WhatsApp > Perangkat tertaut > Tautkan
perangkat** dan scan QR. Jangan unggah atau bagikan QR. Jangan membuka port
`3102` di firewall atau reverse proxy; akses hanya melalui tunnel SSH. QR
berlaku sementara. Setelah terhubung, kredensial tersimpan di `session/` dan
halaman tidak lagi menampilkan QR.

Port preview default `3102` dapat diganti melalui `QR_PREVIEW_PORT`. Jika
diubah, gunakan nomor port yang sama pada perintah SSH tunnel dan URL browser.

### 5. Aktifkan kembali setelah reboot

Jalankan perintah berikut:

```bash
pm2 startup
```

PM2 akan menampilkan perintah lanjutan untuk mengaktifkan startup service. Jalankan perintah yang ditampilkan tersebut, kemudian simpan daftar proses:

```bash
pm2 save
```

Pastikan folder project, `.env`, `session/`, `state/`, dan `data.sqlite` berada di penyimpanan persisten yang tersedia setelah reboot. Cadangkan sesi dan database dengan aman. Untuk memastikan konfigurasi berjalan, reboot VPS pada waktu yang aman lalu periksa:

```bash
pm2 status
pm2 logs dyna-whatsapp-bot
```

### Perintah PM2 yang berguna

```bash
pm2 status
pm2 logs dyna-whatsapp-bot
pm2 restart dyna-whatsapp-bot
pm2 stop dyna-whatsapp-bot
pm2 save
```

Jangan menjalankan dua proses bot menggunakan sesi WhatsApp yang sama secara bersamaan. Jika WhatsApp logout atau sesi tidak lagi valid, hubungkan ulang dengan memindai QR baru. PM2 menjaga proses tetap berjalan, tetapi tidak dapat menjamin ketersediaan VPS, koneksi internet, atau akun WhatsApp.

## Pembaruan bot di VPS

Simpan `.env`, `session/`, `state/`, dan `data.sqlite` di penyimpanan privat
yang persisten. Jangan commit atau menimpa file dan folder tersebut saat
memperbarui source. Setelah mengunggah source, jalankan `npm ci`, periksa
dependency produksi dengan `npm audit --omit=dev`, lalu restart bot melalui
process manager yang digunakan server. Pastikan servicenya aktif dan periksa
log sebelum menghubungkan WhatsApp.

Preview QR hanya untuk pairing privat. Akses melalui SSH tunnel:

```bash
ssh -N -L 3102:127.0.0.1:3102 USER@VPS_HOST
```

Jika `QR_PREVIEW_PORT` diubah, sesuaikan kedua port `3102` pada perintah di atas.

Buka `http://127.0.0.1:3102`, lalu scan menggunakan
**WhatsApp > Perangkat tertaut > Tautkan perangkat**. Jangan bagikan QR atau
membuka port `3102` di firewall maupun reverse proxy. Untuk systemd, periksa
log dengan `sudo journalctl -u SERVICE_NAME -f`.

### Integrasi fitur rekening dan struk TaQue

Nomor WhatsApp harus ditautkan pada Profil TaQue. `cek saldo rekening` atau
`!taque aset` menampilkan ringkasan rekening bank dan e-wallet. Kirim foto struk
untuk membaca transaksi; bot menampilkan draf dan tidak menyimpan apa pun sampai
`!taque simpan` dikirim. Gunakan `!taque batal` untuk membuang draf, atau
`!taque akun Nama Aset` jika rekening yang terbaca belum cocok secara unik.
Transfer antar aset meminta sumber dan tujuan memakai format
`!taque akun Nama Sumber ke Nama Tujuan`.

## Integrasi TaQue lokal

Jalankan TaQue dan bot pada komputer yang sama. Salin `.env.example` ke `.env` di folder bot, lalu isi:

- `TAQUE_API_URL=http://127.0.0.1:3000`
- `TAQUE_WEBHOOK_SECRET` dengan nilai yang sama seperti `WA_WEBHOOK_SECRET` di `.env.local` TaQue
- `BOT_SERVER_PORT=3101` (server API bot; port `3000` dipakai TaQue)
- `BOT_WEBHOOK_PORT=3100`

Di `.env.local` TaQue, gunakan `WA_BOT_WEBHOOK_URL=http://127.0.0.1:3100/webhook` dan isi `WA_WEBHOOK_SECRET` dengan secret yang sama. Simpan nomor pemilik yang sama pada halaman **Profil TaQue**. Secret hanya disimpan di file env lokal, jangan dikirim di chat atau dimasukkan ke repo.

Nomor pemilik untuk perintah `!taque` cukup diatur dari bagian **WhatsApp Dyna** di halaman Profil TaQue; API TaQue memvalidasi pengirim terhadap nomor tersebut. `ALLOWED_NUMBERS` hanya untuk hak admin umum pada bot dan tidak perlu diubah untuk integrasi TaQue.

Mulai ulang TaQue dan jalankan bot hanya satu kali agar webhook aktif. Setelah bot terhubung, gunakan:

- Pencatatan transaksi yang jelas diproses dengan parser lokal, sehingga tidak memakai kuota Gemini. Bentuk seperti `pendapatan gaji 200k`, `tambah 200rb dari gajian`, `buat beli bakso 25000`, dan `tgl 8 beli baso 15k` juga dikirim langsung ke TaQue. `tgl 8` memakai tanggal 8 yang paling baru di WIB.
- `catat pengeluaran hari ini makan bakso 24 ribu` — simpan langsung ke TaQue setelah API berhasil.
- `catat pemasukan gaji 5 juta` — simpan pemasukan langsung ke TaQue setelah API berhasil.
- Chat biasa tidak menyimpan transaksi; anggap transaksi tercatat hanya setelah bot mengonfirmasi penyimpanan TaQue.
- `!taque rekap`
- `!taque tabungan`
- `!taque tagihan`
- `!taque catat makan siang 25 ribu`, lalu periksa ringkasannya dan kirim `!taque simpan`
- `!taque batal` untuk membuang transaksi yang belum disimpan
- Shortcut langsung: `kirim rekap`, `cek saldo`, `cek tabungan`, `cek tagihan`, dan `menu taque`.

Pengguna menerima satu salam sambutan otomatis saat nomor WhatsApp pertama kali
ditautkan, baik saat onboarding maupun saat nomor ditambahkan dari Profil.
Salam memakai nama profil dan alamat dashboard dari `NEXTAUTH_URL`. Semua
shortcut dan transaksi TaQue tetap memeriksa bahwa nomor pengirim tertaut pada
akun web yang aktif.

Pengingat jatuh tempo dan rekap harian dari TaQue dikirim melalui webhook lokal tersebut. Pastikan nomor WhatsApp pada transaksi piutang sudah diisi sebelum pengingat jatuh tempo dijalankan.
Webhook juga mendukung rekap keuangan mingguan pada Senin pagi dan pengingat tagihan rutin pada tanggal yang dipilih di halaman **Anggaran** TaQue. Pengingat rutin hanya mengingatkan pemilik; bot tidak membuat atau membayar transaksi secara otomatis.

Pengingat target yang terlambat dan evaluasi target harian berjalan dari scheduler
bot setelah WhatsApp tersambung. Keduanya aktif secara default; atur
`ENABLE_TARGET_REMINDER=true` dan `ENABLE_DAILY_REKAP=true` di `.env` untuk
mengaktifkannya secara eksplisit. Evaluasi harian dikirim sekali sehari pada
`DAILY_EVALUATION_TIME` (default `21:00` WIB), berdasarkan target yang dibuat,
jatuh tempo, atau diselesaikan hari itu. Proses bot harus tetap berjalan dan
`data/targets.json` harus berada di penyimpanan persisten agar target dan
penanda pengiriman tidak hilang saat bot dimulai ulang.

## Promosi harian WhatsApp Channel

Isi `WHATSAPP_CHANNEL_URL` dengan tautan channel dan aktifkan
`ENABLE_CHANNEL_PROMOTIONS=true`. Bot harus menjadi admin atau pemilik channel.
Pesan promosi berbahasa santai dipilih bergiliran dari 30 konteks dan dikirim
sekali sehari pada `CHANNEL_PROMOTION_TIME` (default `09:00` WIB). Jika pengiriman
gagal karena gangguan sementara, bot mencoba ulang maksimal tiga kali dalam
jendela 15 menit. Catatan pengiriman disimpan di
`state/channel-promotion.json` agar restart bot tidak mengirim pesan duplikat.
Bot tidak akan otomatis mengikuti channel atau menghapus sesi WhatsApp.