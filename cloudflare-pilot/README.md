# Pilot CBT di Cloudflare Free

Pilot menjalankan halaman siswa yang sama dengan CBT di aplikasi utama. Direktori dan halaman sekolah disajikan sebagai aset statis. Workers dan D1 menangani login, sesi, jawaban sementara, serta konfirmasi pengiriman. Aplikasi menggunakan satu basis data dengan identitas sekolah dan ujian pada setiap rekaman, sehingga direktori bisa memuat 60 sekolah tanpa membuat 60 basis data.

Pilot ini memakai akun dan soal sintetis. Jadwal dan data siswa aktif tetap berada di aplikasi yang sekarang. Data uji hanya dibuat oleh skrip seed di lingkungan yang dipilih. Skrip menghasilkan password acak dan menyimpan daftar akun di `generated/test-students.json`, yang diabaikan oleh Git. Akses admin, gambar privat, dan pemindahan data ujian produksi belum termasuk dalam pilot.

## Verifikasi dengan Node.js 22.16+

```sh
node cloudflare-pilot/build.mjs
node cloudflare-pilot/seed-test-data.mjs --students-per-school 30
node --test cloudflare-pilot/local-qa.test.mjs
```

Tes menjalankan SQL yang sama dengan Worker di SQLite lokal. Dengan 30 akun per sekolah, empat tahap menghasilkan 7.200 permintaan dan 1.800 kiriman ujian. Angka ini mencakup satu autosave per peserta. Beban harian perlu dihitung lagi dari jumlah siswa, jumlah sesi, dan perubahan jawaban per siswa. SQLite lokal tidak mengukur antrean, latensi jaringan, atau batas CPU Cloudflare.

## Menjalankan lewat Wrangler

Dari `cloudflare-pilot`, jalankan `wrangler d1 migrations apply DB --local`, `wrangler d1 execute DB --local --file generated/seed-test-data.sql`, lalu `wrangler dev`. `wrangler.jsonc` menyertakan ID dummy untuk binding lokal. Untuk penerbitan, buat database D1 di akun Free dan pakai ID aktual dalam salinan konfigurasi `.deploy.wrangler.json`. Gunakan secret `PASSWORD_PEPPER` yang sama dengan seed. Jangan menyimpan secret di konfigurasi Wrangler atau Git.

Hanya rute API yang memanggil Worker. Siswa menyimpan jawaban langsung di browser. Sinkronisasi server berjalan tiap 11–13 menit pada pilot dan melewati jawaban yang sama. Dalam satu sesi 65 menit, lima autosave normal ditambah login, buka soal, dan submit menghasilkan delapan permintaan per peserta. Enam sesi masing-masing 1.800 peserta menghasilkan sampai 86.400 permintaan normal, sebelum retry. Sebelum migrasi produksi, ukur beban per hari dengan margin terhadap batas Workers Free dan baris yang ditulis D1, termasuk percobaan ulang dan indeks.
