# 🚀 ShopeePay Gateway OSS (Unofficial)

[![Bun](https://img.shields.io/badge/Bun-%3E%3D%201.4-black.svg?style=for-the-badge&logo=bun&logoColor=white)](https://bun.sh)
[![ElysiaJS](https://img.shields.io/badge/ElysiaJS-1.4-orange.svg?style=for-the-badge)](https://elysiajs.com)
[![Stateless](https://img.shields.io/badge/Architecture-100%25%20Stateless-brightgreen.svg?style=for-the-badge)](https://en.wikipedia.org/wiki/Stateless_protocol)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=for-the-badge)](LICENSE)

API Gateway **open source**, ringan, dan **100% Stateless (tanpa database & tanpa background polling)** untuk verifikasi mutasi transaksi ShopeePay Partner, validasi token, penarikan riwayat bulanan, dan pembuatan **dynamic QRIS EMVCo** secara instan. Dibangun di atas **Bun + ElysiaJS** dengan TypeScript penuh.

---

> [!IMPORTANT]
> ### ⚠️ Disclaimer: Unofficial Gateway
>
> Proyek ini adalah **Unofficial API Gateway** yang **TIDAK berafiliasi, TIDAK didukung, dan TIDAK disetujui secara resmi oleh PT. Shopee International Indonesia atau Sea Group** dalam kapasitas apapun.
>
> Gateway ini bekerja dengan cara membaca data dari **ShopeePay Partner Portal** secara teknis menggunakan sesi akun merchant kamu sendiri (token internal), serupa dengan cara kerja extension browser atau skrip otomasi pihak ketiga.
>
> * ✅ **Tidak ada credential yang keluar** — token & API key disimpan di `.env` di server kamu sendiri dan tidak pernah dikirim ke pihak lain selain server resmi ShopeePay Partner.
> * ✅ **Read-Only & Non-Destruktif** — hanya membaca data mutasi; tidak mengubah saldo, menarik dana, atau memodifikasi akun.
> * ✅ **Zero Third-Party** — semua lalu lintas data berjalan langsung dari server kamu ke `shopeepay.shopee.co.id`.
>
> **Penggunaan sepenuhnya menjadi tanggung jawab pengguna.** Pastikan kamu memahami Syarat & Ketentuan ShopeePay Partner yang berlaku sebelum menggunakannya di lingkungan produksi komersial.

---

## 🎯 Fitur Utama

* **Zero-Database (100% Stateless)** — aman di-deploy di platform serverless gratis (Render, Railway, dll) tanpa takut kehilangan data saat restart.
* **Dynamic QRIS EMVCo Injector** — parsing TLV (*Tag-Length-Value*) pada QRIS statis, injeksi nominal (Tag `54`), dan hitung ulang **CRC16-CCITT** secara in-memory.
* **Smart API Polling (Anti-Block)** — gateway hanya memanggil API ShopeePay saat dipicu request dari toko kamu; saat sepi, request = 0.
* **Dynamic Multi-Token** — dukung multi-akun merchant via header `X-Shopee-Token` per request.
* **Automatic Issuer Resolution** — deteksi metode pembayaran asal pengirim (Seabank, OVO, DANA, BCA, dll).
* **Live Token Validator + Alert Telegram** — uji token tiap 5 menit; jika mati, notifikasi dikirim ke Bot Telegram.
* **In-Memory Deduplication (Anti Double-Claim)** — `transactionId` yang sukses diklaim dicatat di RAM selama 24 jam untuk mencegah klaim ganda pada nominal kembar.
* **In-Memory Circular Logs** — 100 log terakhir di RAM, dapat diakses via `/api/logs`.
* **Payment Link (Kartu Kredit / VA / ShopeePay)** — buat link pembayaran lewat API lalu cek statusnya via `link_sn`. Ini jalur yang andal untuk **kartu kredit** dan channel non-QRIS, yang tidak bisa diverifikasi lewat QRIS dinamis.

---

## 🛠️ Instalasi & Menjalankan

Prasyarat: [Bun](https://bun.sh) >= 1.4.

```bash
git clone https://github.com/jauhariel/shopeepay-gateway-oss.git
cd shopeepay-gateway-oss
bun install
cp .env.example .env   # lalu isi nilainya
bun run dev            # development (hot reload)
bun run start          # production
bun run typecheck      # cek tipe TypeScript
bun test               # jalankan test suite (96 test: unit + integrasi)
```

Test memakai runner bawaan Bun — tanpa dependency tambahan. Environment test di-set otomatis lewat `bunfig.toml` → `tests/preload.ts`, dan panggilan ke API ShopeePay di-mock sehingga test berjalan offline.

## ⚙️ Konfigurasi Environment (`.env`)

```env
SHOPEE_TOKEN="B:xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"        # token internal merchant (diawali 'B:')
API_KEY="secret-key-pilihanmu"                                  # proteksi gateway kamu sendiri
PORT=4000
TELEGRAM_BOT_TOKEN="1234567890:AAxxxxxxxxxxxxxxxxxxxxxxxxxxx"   # opsional
TELEGRAM_CHAT_ID="123456789"                                    # opsional
QRIS_STATIC="00020101021126610016ID.CO.SHOPEE.WWW0118..."       # QRIS statis merchant
SHOPEE_STORE_ID=""                                              # opsional, auto-deteksi bila kosong
```

### 📋 Cara Mengambil `SHOPEE_TOKEN`

1. Login ke [ShopeePay Partner Portal](https://partner.shopee.co.id/) di browser.
2. Buka **Developer Tools** (`F12`) → tab **Network** → filter **Fetch/XHR**.
3. Refresh halaman transaksi, cari request bernama `get-transaction-list`.
4. Lihat **Request Payload** → `data` → `metadata` → `token`.
5. Salin nilai token (biasanya diawali `B:`) sebagai `SHOPEE_TOKEN`.

---

## 📑 Referensi API

Endpoint terproteksi mewajibkan header `X-API-Key: <API_KEY>` atau query `?api_key=<API_KEY>`.

| Method | Endpoint | Auth | Deskripsi |
| :--- | :--- | :--- | :--- |
| `GET` | `/` | Tidak | Banner status (`Shoppe API Running`) |
| `GET` | `/api/health` | Tidak | Health check |
| `POST` | `/update-token` | ✅ | Perbarui Shopee token in-memory — body: `{ "token": "B:..." }` |
| `GET` | `/token-status` | ✅ | Status validitas token saat ini |
| `POST` | `/create-qris` | ✅ | Generate QRIS dinamis — body: `{ "amount": 15000 }` |
| `GET` | `/qr/:id` | Tidak | Gambar QR dalam format PNG, dirender langsung di server (untuk pelanggan) |
| `GET` | `/transactions` | ✅ | Mutasi terbaru — query: `startTime`, `endTime`, `pageSize`, `next_position` |
| `GET` | `/transactions/all` | ✅ | Semua mutasi bulan berjalan (auto-paginasi) |
| `GET` | `/notifications` | ✅ | Notifikasi partner portal (real-time) — query: `cursor`, `limit` |
| `POST` | `/check-payment` | ✅ | Verifikasi pembayaran stateless — body: `{ "amount": 1008, "startTime": 1784050000 }` |
| `POST` | `/create-payment-link` | ✅ | Buat Payment Link (kartu kredit/VA/ShopeePay) — body: `{ "amount": 15000, "link_name": "Order 123" }` |
| `POST` | `/payment-link/:linkSn/checkout-url` | ✅ | URL yang langsung membuka form kartu/VA, tanpa memilih metode |
| `GET` | `/pay/:linkSn` | Tidak | **Redirect stabil** ke form kartu — pakai ini di aplikasi toko |
| `GET` | `/payment-link/:linkSn` | ✅ | Detail link + status pembayaran |
| `POST` | `/check-payment-link` | ✅ | Cek lunas/tidak sebuah link — body: `{ "link_sn": "SP..." }` |
| `POST` | `/payment-link/:linkSn/deactivate` | ✅ | Nonaktifkan link |
| `GET` | `/api/logs` | ✅ | 100 log terakhir (in-memory) |

Header opsional `X-Shopee-Token: B:...` dapat dikirim pada endpoint pembacaan data untuk merutekan request ke akun merchant lain (multi-store). Endpoint Payment Link juga menerima `X-Store-Id` untuk memilih store tertentu.

### Contoh respon endpoint utama

**`GET /token-status`** — status token merchant saat ini:

```json
{
  "success": true,
  "data": {
    "token_status": "valid",
    "message": "Token is working"
  }
}
```

Saat token mati, `token_status` menjadi `"invalid"` dan `success: false` — perbarui lewat `POST /update-token`.

**`POST /create-qris`** — body `{ "amount": 15000 }`:

```json
{
  "success": true,
  "data": {
    "qris_url": "http://localhost:4000/qr/a1b2c3d4",
    "amount": 15000,
    "expires_at": "2026-11-04 14:35:00",
    "expires_in": "15 menit"
  }
}
```

`qris_url` adalah gambar PNG yang siap ditampilkan ke pelanggan (berlaku 15 menit). String QR mentah bisa diambil langsung dari `qris_url` bila dibutuhkan.

**`GET /transactions?pageSize=10`** — mutasi terbaru (default 3 hari terakhir):

```json
{
  "success": true,
  "total_amount": "450000",
  "data": {
    "transactions": [
      { "amount": 15000, "status": "success", "time": "2026-11-04 12:01:33", "issuer": "Seabank" },
      { "amount": 25000, "status": "success", "time": "2026-11-04 11:47:02" }
    ]
  }
}
```

`issuer` hanya muncul bila berhasil dideteksi (Seabank, OVO, DANA, BCA, dll). Untuk mutasi sebulan penuh tanpa paginasi manual, pakai `GET /transactions/all`.

**`GET /notifications?limit=20`** — notifikasi partner portal (real-time):

```json
{
  "success": true,
  "data": {
    "notifications": [
      {
        "id": 123456789,
        "title": "Pembayaran sebesar Rp15.000 diterima",
        "content": "...",
        "time": "2026-11-04 12:01:30",
        "unread": true,
        "payment": { "transactionId": "264693445089687719", "amount": 15000 }
      }
    ],
    "next_cursor": 123456780
  }
}
```

`payment` hanya terisi untuk notifikasi pembayaran (bukan payout/promo). Gunakan `next_cursor` untuk halaman berikutnya.

**`POST /check-payment-link`** saat belum dibayar — body `{ "link_sn": "SPxxxx" }`:

```json
{
  "success": true,
  "paid": false,
  "payment_state": "active",
  "link_sn": "SPxxxx",
  "expires_at": "2026-11-04 15:00:00"
}
```

Integrasi toko cukup mem-polling endpoint ini: `paid: true` berarti lunas (bentuknya seperti contoh di bawah), `paid: false` + `payment_state` menunjukkan statusnya (`active` / `pending` / `inactive`).

### Contoh respon `POST /check-payment` (terbayar)

```json
{
  "success": true,
  "paid": true,
  "source": "notification",
  "transaction": {
    "transactionId": "264693445089687719",
    "amount": 1008,
    "status": "success",
    "time": "2026-07-15 00:42:21",
    "issuer": "Seabank"
  }
}
```

### ⚡ Sumber Real-Time via Notifikasi Portal

`POST /check-payment` tidak hanya mengandalkan `get-transaction-list` (yang terkenal **delay** indexing beberapa menit). Gateway mengecek dulu **API notifikasi partner portal** (`partner.shopee.co.id/notifications`) yang masuk **real-time** begitu pembayaran diterima, lalu fallback ke transaction list bila notifikasi gagal/tidak ditemukan. Respon berhasilcek menandai sumber yang dipakai di field `source` (`"notification"` | `"transaction"`/absent untuk fallback).

Field `source` hanya disertakan saat terdeteksi dari notifikasi; hasil fallback transaction list mempertahankan format lama (dengan `issuer` via detail transaksi).

---

## 💳 Pembayaran Kartu Kredit (Payment Link)

QRIS dinamis hanya bisa dibayar lewat QRIS/ShopeePay. Untuk **kartu kredit**, VA, dan channel lain, ShopeePay menyediakan **Payment Link**: sebuah URL checkout (`https://shopeepay.co.id/checkout/<link_sn>`) yang bisa dibuka pelanggan dan memilih metodenya sendiri.

### Alur

```
POST /create-payment-link      → link_sn + link_url  (kirim URL ke pelanggan)
        ↓ pelanggan membuka link & membayar
POST /check-payment-link       → paid: true + detail transaksi
```

### 1. Buat link

```bash
curl -X POST http://localhost:4000/create-payment-link \
  -H "X-API-Key: $API_KEY" -H "Content-Type: application/json" \
  -d '{"amount": 15000, "link_name": "Order 123"}'
```

```json
{
  "success": true,
  "data": {
    "link_sn": "SPiz54j2X6Nvd",
    "link_url": "https://shopeepay.co.id/checkout/SPiz54j2X6Nvd",
    "link_name": "Order 123",
    "amount": 15000,
    "store_id": 22391245,
    "expires_at": "2026-11-03 20:52:30"
  }
}
```

Field opsional: `description` (3–250 karakter), `validity_period` (detik, 60–2592000, default 900), `link_type` (`1` sekali pakai — default, `2` berkali-kali), `max_payments` (2–200, hanya untuk `link_type: 2`).

> **Penting — pakai `link_type: 1` (default).** Link multi-use tetap berstatus aktif setelah dibayar selama kuotanya tersisa, sehingga halaman checkout tidak pernah menandainya "sudah dibayar". Gateway punya fallback yang mengorelasikan transaksi lewat `payment_link_sn`, tapi jalur itu butuh beberapa request tambahan dan lebih lambat. Untuk pembayaran sekali bayar, biarkan default.

> **Satuan nominal:** API Payment Link memakai satuan **1/100.000 rupiah**, jadi Rp1.001 dikirim sebagai `100100000`. Gateway mengonversi otomatis — kamu cukup mengirim rupiah.

Nama link hanya menerima `A-Z a-z 0-9 spasi _ # -`; karakter lain (titik, garis miring, dll) otomatis diganti spasi.

### 2. Cek status

```bash
curl -X POST http://localhost:4000/check-payment-link \
  -H "X-API-Key: $API_KEY" -H "Content-Type: application/json" \
  -d '{"link_sn": "SPISbwzYSQPDrp"}'
```

Saat lunas:

```json
{
  "success": true,
  "paid": true,
  "source": "payment-link",
  "link_sn": "SPISbwzYSQPDrp",
  "data": {
    "transaction_sn": "ATIMLYjhQPAS2M",
    "reference_id": "204920910002576045",
    "amount": 10000,
    "paid_amount": 10200,
    "status": "success",
    "payment_method": "Kartu Kredit/Debit",
    "issuer": "ShopeePay",
    "store_name": "Kamino Minoa",
    "time": "2026-10-28 13:47:42"
  }
}
```

Respons `paid: false` selalu menyertakan `payment_state`:

| `payment_state` | Arti |
| :--- | :--- |
| `active` | Link masih bisa dibayar (belum lunas) |
| `pending` | Pembayaran sudah masuk tapi belum final |
| `inactive` | Link kedaluwarsa / dinonaktifkan / sudah habis kuota |

### Deep-link: langsung ke form kartu kredit

Secara default pelanggan membuka `link_url`, lalu **memilih sendiri** metode pembayaran (ShopeePay, kartu, VA, dst). Kalau kamu ingin pelanggan langsung mendarat di form kartu, gunakan `direct_card`:

```bash
curl -X POST http://localhost:4000/create-payment-link \
  -H "X-API-Key: $API_KEY" -H "Content-Type: application/json" \
  -d '{"amount": 15000, "link_name": "Order 123", "direct_card": true, "customer_name": "Budi"}'
```

Respons menyertakan `card_checkout_url` — URL yang **langsung membuka form kartu** (`Rincian Kartu`), melewati halaman pemilihan metode. Field `link_url` tetap ada sebagai fallback.

Untuk link yang sudah dibuat, minta URL-nya lewat endpoint terpisah:

```bash
curl -X POST http://localhost:4000/payment-link/SPxxxx/checkout-url \
  -H "X-API-Key: $API_KEY" -H "Content-Type: application/json" \
  -d '{"customer_name": "Budi", "channel": "card"}'
```

Cara kerjanya: gateway mengambil `channel_data` channel tujuan dari `landing-page/get`, lalu menukarnya lewat `make-payment` menjadi `cws_url` — persis seperti yang dilakukan halaman checkout saat pelanggan menekan "Lanjutkan".

> **Hanya kartu yang didukung.** Channel VA butuh pemilihan bank (SeaBank/BNI/BRI/lainnya) sebelum halaman pembayaran bisa dibentuk, jadi `{"channel": "va"}` ditolak dengan pesan jelas. Untuk VA, kirim `link_url` biasa.

> **Pakai `card_checkout_stable_url`, bukan `card_checkout_url`.** `card_checkout_url` adalah `cws_url` mentah yang **hanya bisa dipakai sekali**: setelah dibuka, order-nya terkunci dan buka ulang menampilkan *"Pembayaranmu sedang diproses"*. URL stabil (`/pay/<link_sn>`) selalu bisa dibuka ulang karena gateway membuat/meng-cache order di belakangnya.

> **Setiap `cws_url` yang dibuat = satu order `pending` di ShopeePay.** Order ini tidak kedaluwarsa sendiri dan tidak ada API untuk membatalkannya. Kalau kamu membuat puluhan order dalam waktu singkat (mis. stress-test atau polling `checkout-url`), halaman kartu **berhenti bisa dibuka** — bahkan lewat alur normal — sampai order tersebut dibersihkan. Ini teramati langsung saat pengujian: 48 order pending membuat semua percobaan berakhir di *"Pembayaranmu sedang diproses"*. Karena itu `/pay/:linkSn` meng-cache `cws_url` selama 10 menit agar refresh tidak membuat order baru.

> **Catatan:** setiap pemanggilan `checkout-url` **membuat order baru** (belum dibayar) di sisi ShopeePay. Panggil sekali per transaksi, jangan di-loop saat polling.

> **Batasannya:** halaman form kartu tetap menampilkan ringkasan pesanan dan biaya, tapi tidak ada cara memaksa channel lain (ShopeePay/VA) hilang dari halaman pemilihan — pengaturan channel hanya tersedia di level merchant (portal → Payment Link → Pengaturan), dan hanya kartu yang punya toggle.

#### `channel_id` & `apm_client_id` — otomatis, sama untuk semua merchant

| Nilai | Asal | Perlu diisi? |
| :--- | :--- | :--- |
| `channel_id` (`8002050` kartu, `8003600` VA) | Konstanta **global** ShopeePay (`NICEPAY_CC`, `SIPP_VA`) di bundle frontend mereka | ❌ Tidak — sama untuk semua merchant |
| `apm_client_id` (`80058`) | Ditambahkan **otomatis** oleh halaman `pay_gateway` ShopeePay saat redirect | ❌ Tidak — tidak pernah lewat gateway |
| `mid` (`17024242`) | Merchant ID **kamu** | ❌ Tidak — sudah ada di `cws_url` |
| `order_sn`, `medium_index`, `order_key` | Dibuat per-transaksi oleh `make-payment` | ❌ Tidak — gateway yang mengurus |

Artinya: tidak ada nilai yang perlu kamu sesuaikan untuk merchant lain. Yang berbeda per merchant hanyalah **token** (header `X-Shopee-Token` / `SHOPEE_TOKEN`) dan **store** (`X-Store-Id` / `SHOPEE_STORE_ID`).

### Kenapa cek per-link, bukan per-nominal?

Status link saja **tidak cukup**: link yang sudah dibayar dan link kedaluwarsa sama-sama berstatus `2` (tidak aktif). Gateway memakai endpoint publik halaman checkout yang membedakan ketiganya dengan akurat:

| Kondisi | Respons API checkout |
| :--- | :--- |
| Sudah dibayar | `code: 0` + `result_page_info.should_redirect` + `transaction_sn` |
| Masih aktif | `code: 0` + `guest_checkout_channels` |
| Kedaluwarsa | `code: 300240` |

`transaction_sn` itulah yang lalu dipakai untuk mengambil detail transaksi (nominal, metode, waktu) sekaligus sebagai kunci **dedup anti double-claim** — jauh lebih aman daripada mencocokkan nominal, karena `paid_amount` bisa berbeda dari `amount` akibat biaya/installment.

### Link multi-use: fallback korelasi transaksi

Link `link_type: 2` dengan kuota tersisa **tidak pernah** berhenti aktif setelah dibayar, jadi endpoint checkout tetap melaporkan `active`. Untuk kasus itu gateway otomatis:

1. mengambil detail link (untuk tahu kapan dibuat + nominalnya),
2. membaca `get-transaction-list` sejak link dibuat,
3. menyaring kandidat `status: 3` (success) dan memeriksa `get-transaction-detail` masing-masing,
4. mencocokkan field **`payment_link_sn`** pada detail transaksi dengan `link_sn` yang dicari.

Field `payment_link_sn` inilah penanda yang andal — bukan nominal, karena beberapa link bisa bernominal sama.

### Hasil uji dengan kartu kredit sungguhan

Diuji langsung pada merchant sendiri (Rp1.001, kartu Visa):

* Pembayaran **langsung sukses tanpa OTP/3DS** dan halaman hasil menampilkan `Metode Pembayaran: Kartu Kredit/Debit`.
* Total yang ditagih **Rp1.021** (Rp1.001 + biaya admin Rp20) — `amount` dan `paid_amount` memang bisa berbeda.
* Transaksi masuk ke `get-transaction-list` dengan `payment_method: 8002050` dan `paymentMethodName: "Kartu Kredit/Debit"`.
* `GET /transactions` tetap bisa dipakai untuk melihatnya, tapi **cocokkan lewat `link_sn`**, bukan nominal.
* URL hasil (`/checkout/result?...&transaction_sn=ATbqb2UnJ4xTu`) bisa dibuka ulang dan menampilkan status "Berhasil" lengkap dengan metode pembayaran.

---

## 🛡️ Penanganan Kolisi Nominal Kembar

Karena gateway stateless, dua pelanggan dengan nominal sama persis berisiko *double claim*. Pengaman ganda yang disarankan:

1. **Deduplikasi di gateway** — `transactionId` yang sukses diklaim disimpan di RAM 24 jam; klaim ulang otomatis diabaikan (`paid: false`).
2. **Di aplikasi toko** — tambahkan kode unik (Rp 1–99) pada nominal, dan simpan `transactionId` yang pernah sukses di database toko sebagai pengaman kedua.

---

## 🚀 Deployment (24 Jam di VPS)

### Persiapan (semua opsi)

```bash
# Install Bun
curl -fsSL https://bun.sh/install | bash
source ~/.bashrc

# Upload project & isi env
cd /opt/shopeepay-gateway-oss
bun install
cp .env.example .env
nano .env   # isi SHOPEE_TOKEN, API_KEY, QRIS_STATIC asli
```

### Opsi A: systemd (paling ringan, tanpa Node sama sekali)

```bash
sudo nano /etc/systemd/system/shopeepay-gateway.service
```

```ini
[Unit]
Description=ShopeePay Gateway OSS
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/shopeepay-gateway-oss
ExecStart=/root/.bun/bin/bun run src/index.ts
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now shopeepay-gateway   # jalan sekarang + otomatis saat reboot
sudo systemctl status shopeepay-gateway
journalctl -u shopeepay-gateway -f              # pantau log live
```

### Opsi B: PM2 (perlu Node untuk menjalankan PM2-nya saja)

```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs
sudo npm install -g pm2

cd /opt/shopeepay-gateway-oss
pm2 start "bun run src/index.ts" --name shopeepay-gateway

# atau via single binary (PM2 tidak perlu tahu soal Bun):
bun build --compile src/index.ts --outfile server
pm2 start ./server --name shopeepay-gateway

pm2 startup   # jalankan perintah yang muncul agar auto-start saat reboot
pm2 save
```

Perintah operasional: `pm2 status`, `pm2 logs shopeepay-gateway`, `pm2 restart shopeepay-gateway`, `pm2 monit`.

### Opsi C: Platform PaaS (Railway / Render)

Set build command `bun install` dan start command `bun run start`, lalu isi semua environment variable sesuai `.env.example`.

### HTTPS (direkomendasikan untuk produksi)

Pasang Nginx reverse proxy + SSL gratis (Certbot), arahkan `proxy_pass` ke `http://localhost:4000`. HTTPS penting karena `X-API-Key` dan token ikut terkirim di setiap request.

> **Catatan stateless:** restart tidak menghilangkan data apa pun kecuali memori dedup 24 jam — selalu terapkan dedup kedua di database toko kamu (lihat bagian Penanganan Kolisi).

---

## 🗂️ Struktur Proyek

```
src/
├── index.ts            # Entry point: listen + token checker
├── app.ts              # Definisi app Elysia & seluruh route (dipakai juga oleh test)
├── config.ts           # Konfigurasi env & runtime state
└── lib/
    ├── shopee.ts       # HTTP client ShopeePay Partner API + API notifikasi (fetch native)
    ├── payment-link.ts # Client Payment Link (kartu/VA) + cek status + deep-link checkout
    ├── qris.ts         # Parser TLV EMVCo + CRC16-CCITT
    ├── telegram.ts     # Notifikasi Bot Telegram
    ├── token-checker.ts# Validator token berkala (5 menit)
    ├── dedup.ts        # Anti double-claim (TTL 24 jam)
    └── logger.ts       # Circular log in-memory
tests/
├── preload.ts          # Environment khusus test
├── qris.test.ts        # Unit test TLV, CRC16, QRIS dinamis
├── helpers.test.ts     # Unit test formatter, dedup, logger
├── payment-link.test.ts        # Unit test konversi nominal, parsing SN, sanitasi nama
├── payment-link.routes.test.ts # Test integrasi endpoint Payment Link (di-mock)
└── app.test.ts         # Test integrasi endpoint via app.handle() (ShopeePay di-mock)
```

## 🔒 Lisensi

[MIT](LICENSE) — bebas digunakan, dimodifikasi, dan didistribusikan.
