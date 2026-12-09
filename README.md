# CBT 60 Sekolah

Konfigurasi sekolah mengikuti spreadsheet monitoring. Pembagian saat ini adalah **5 sekolah per akun** untuk 12 akun operasional, dengan satu peran admin pusat terpisah.

SCH-059 (SD GANDHI MEMORIAL INTERCONTINENTAL SCHOOL) dan SCH-060 (SD MUHAMMADIYAH 49) memakai `cbt-grup-12` dengan namespace Firebase masing-masing. Kedua Web App bisa dibuka tanpa login Google. Login admin, tiket superadmin, login siswa, autosave, submit, dan koreksi lulus. Nilai 100 cocok di Sheets dan Firebase, dan data aktif QA sudah dibersihkan. Setiap sekolah memiliki 20 soal contoh. Folder Drive dan spreadsheet data dapat diedit melalui tautan untuk seluruh 60 sekolah. Rute baru portal Sites menunggu publikasi. Status terbaru tercatat di [spreadsheet monitoring](https://docs.google.com/spreadsheets/d/1ctiUbPqLGSxsRsM79SPRIrwucJ9aTeR0wM9UrjR92Ns/edit) dan [laporan QA per sekolah](reports/per-school-functional-qa.json).

## Sumber dan konfigurasi

Panel super admin publik: https://cbt58-admin-pusat-publik.closedmyna32.chatgpt.site . Tombol Kelola memakai tiket bertanda tangan yang berlaku singkat dan hanya sekali pakai untuk sekolah tujuan; login super admin tetap diperlukan. Akun pemilik pusat adalah dimazunj14@gmail.com.

Soal contoh berada pada mapel **Contoh Latihan SD** dan paket **Contoh 20 Soal SD â€” Latihan** (20 PG campuran Matematika, Bahasa Indonesia, dan IPA). Pilih paket tersebut di Pengaturan Ujian bila ingin memakainya. Penambahan contoh tidak mengaktifkan ujian dan tidak menimpa bank soal sekolah. Laporan aktual penambahan dan QA per sekolah ada di `reports/sample-question-seeding.json` dan `reports/per-school-functional-qa.json`.

- `config/spreadsheet-source.json`: snapshot nama sekolah, palet, tautan yang sudah ada, dan email dari LIST AKUN. Tidak menyimpan password akun Google.
- `config/schools.json` dan `schools.csv`: konfigurasi 60 sekolah beserta ID dan URL aktual.
- `config/accounts.json` dan `accounts.csv`: 12 akun operasional dengan email sesuai LIST AKUN. Pemilik admin pusat adalah **dimazunj14@gmail.com**.
- Kode pada spreadsheet berbentuk `SCH-001`; ID internal dan namespace Firebase tetap `SCH001` agar resource lama tidak berpindah.
- `backend/` dan `frontend/`: sumber bersama. `scripts/build.mjs` menghasilkan paket datar `dist/SCH001` sampai `dist/SCH060` dan memperbarui seed inventaris admin pusat.

## Pilot AKUN-01

Akun pemilik: **dimazunj2@gmail.com**. Lima sekolah pertama:

1. SDN KEMAYORAN 01
2. SDN KEMAYORAN 07 PG
3. SDN KEMAYORAN 09 PG
4. SDN KEMAYORAN 13 PG
5. SDN KEMAYORAN 15

Kelima sekolah memiliki spreadsheet, folder media, Apps Script, serta deployment Web App berbeda. Resource SCH001 yang sudah ada dipakai kembali. Semua memakai Firebase project `cbt-grup-01` dan RTDB `asia-southeast1` yang sama, dengan path server `schools/SCHxxx`.

URL aktual ada di `config/schools.json`, tab MASTER SEKOLAH dan DEPLOY & URL. `reports/pilot-verification.json` merekam pemeriksaan identitas, palet, kepemilikan resource, dan deployment dari API Google.

## Membuka aplikasi

Siswa dapat memilih sekolah di portal ujian bersama Google Apps Script. Halaman tersebut membuka tautan web app sekolah secara langsung. URL portal tercatat sebagai `student_portal_url` di `config/central-admin.json`.

[Portal cadangan siswa](https://cbt-student-backup.cbt58-kemayoran-7e1b3e.workers.dev/) menyediakan direktori statis 60 sekolah jika halaman direktori Apps Script sulit dibuka. Login, soal, dan jawaban tetap diproses melalui web app resmi tiap sekolah. Untuk menyediakan direktori yang sama di hosting web lain, jalankan `node scripts/build-student-backup.mjs` lalu unggah `dist/student-backup/index.html` ke folder publik hosting. Pada InfinityFree foldernya `htdocs`. Gunakan URL HTTPS.

[Portal CBT InfinityFree](https://cbt60sekolahkemayoran.wuaze.com/) membuka halaman siswa PHP masing-masing sekolah. Tautan langsung memakai nama sekolah, misalnya `/cbt-php/portal.php?s=sdn-kemayoran-01`. Tautan dengan kode `SCH001` dan alamat lama `/sekolah/sch-001.html` menuju halaman sekolah yang sama. Lihat [panduan InfinityFree](infinityfree/README.md) untuk menyiapkan aplikasi PHP dan database MySQL.

Tautan di tab **LINK SEKOLAH** pada [spreadsheet monitoring](https://docs.google.com/spreadsheets/d/1ctiUbPqLGSxsRsM79SPRIrwucJ9aTeR0wM9UrjR92Ns/edit#gid=100008) dan [daftar 60 sekolah](docs/LINK-58-SEKOLAH.html) memakai jalur Apps Script `/a/~/macros/` untuk browser dengan beberapa akun Google. Hasil pemeriksaan HTTP ada di [laporan Web App](reports/public-webapps.json).

### Reset password

- Superadmin membuka [panel pusat Apps Script](https://script.google.com/a/~/macros/s/AKfycbwZ6vDz9Czb1Pyo0Z63NuOJAbGg3oqRb4BZrDIZ9DFI9ngBC36GehCaUY3_iHDqtDlL6A/exec), memilih sekolah, lalu menekan **Reset password admin** dan mengonfirmasi.
- Tombol **Reset password admin** di halaman login sekolah dapat dijalankan pemilik Google yang terverifikasi. Pengguna lain mendapat petunjuk untuk menghubungi superadmin.
- Di **Data Siswa**, admin memilih siswa dan menekan **Reset Password**. Password bawaan memakai nama lengkap siswa dalam huruf kecil tanpa spasi atau tanda baca, diikuti `123`. Reset admin memakai pola yang sama berdasarkan nama sekolah.

1. Buka URL Web App sekolah. Halaman siswa tersedia tanpa login Google.
2. Pemilik menyelesaikan otorisasi Google aplikasi, termasuk izin Firebase dan email, sebelum operasional. Siswa tidak memberi izin Google.
3. Halaman siswa menampilkan nama dan palet sekolah. Ujian masih tidak aktif sampai admin menyiapkannya.
4. Pilih **Login Admin**, lalu **Masuk sebagai pemilik Google**. Server memeriksa email Google pemilik dan membuat sesi sementara; tidak menggunakan password Google sebagai password CBT.
5. Login admin dengan password tersedia jika sudah dikonfigurasi. Pemilik Google dapat membuat password admin pertama melalui Ganti Password, dengan password lama kosong jika belum pernah dikonfigurasi.

Lima belas deployment pertama menggunakan `webapp.access=ANYONE_ANONYMOUS` dan `executeAs=USER_DEPLOYING`. Siswa masuk dengan NISN dan password atau token. Server menerbitkan sesi acak yang terikat NISN serta sekolah untuk mulai, menyimpan, dan mengirim ujian. Data sekolah dan kunci jawaban tetap dilindungi di backend.

## Firebase

RTDB menolak baca/tulis publik. Apps Script memakai OAuth pemilik dengan scope `firebase.database` dan izin IAM akun tersebut. Konfigurasi service account lama tetap didukung jika email dan private key sudah disetel di Script Properties, tetapi pilot tidak membuat atau menyimpan private key baru.

URL database, spreadsheet, serta folder diambil dari konfigurasi deployment. Script Properties diisi saat aplikasi dibuka pertama kali; spreadsheet dan folder yang sudah ada digunakan kembali. Palet mencakup primary, accent, background, dan warna teks tombol dengan kontras AA.

## Perintah

```powershell
node scripts/sync-school-config.mjs
node scripts/build.mjs
node scripts/validate.mjs
node scripts/provision-firebase-group.mjs AKUN-01 --email dimazunj2@gmail.com --execute --yes
node scripts/provision-school-pilot.mjs AKUN-01 --execute --parallel
node scripts/verify-school-pilot.mjs AKUN-01
node --test scripts/admin-data.test.mjs scripts/public-session.test.mjs scripts/school-runtime.test.mjs scripts/firebase-group-resources.test.mjs scripts/google-owner-api.test.mjs scripts/webapp-authorization.test.mjs
```

Jalankan provisioning akun berikutnya setelah Firebase dan `clasp` login sesuai email pemilik. Simpan login clasp per email agar akun sebelumnya tetap tersedia:

```powershell
firebase login:add
clasp login --user dimazunj1@gmail.com
node scripts/provision-next-account.mjs AKUN-02 --execute --parallel
```

Pilih `dimazunj1@gmail.com` pada kedua login untuk contoh AKUN-02. Gunakan email masing-masing untuk akun berikutnya. Login biasa clasp sudah cukup untuk provisioning; tidak perlu meminta scope tambahan yang diblokir pada percobaan sebelumnya.

`provision-next-account.mjs` memeriksa kedua login sebelum membuat resource, melanjutkan Firebase/RTDB, mengaktifkan Sheets API, menyinkronkan konfigurasi, membuat deployment dan memverifikasinya. Checkpoint disimpan per akun di `reports/AKUN-XX-provisioning.json`; hasil verifikasi di `reports/AKUN-XX-verification.json`. `google-owner-api.mjs` memilih profil email yang sesuai atau default dengan identitas yang cocok. Opsi tanpa `--execute` hanya menampilkan rencana. Perintah lama `provision-account.mjs` meneruskan ke workflow pembuatan Apps Script setelah Firebase tersedia.

`sync-school-config.mjs` membaca snapshot lokal, bukan mengambil perubahan live secara otomatis. Perbarui snapshot dari spreadsheet sebelum menyinkronkan perubahan nama/email/palet berikutnya. Jangan mengganti email kosong dengan email rekaan.

## Rilis perbaikan sesi siswa

Halaman otorisasi lokal memakai akun pemilik Google yang tercantum untuk tiap sekolah. Sambungkan satu akun, tunggu status **Login sesuai**, lalu lanjutkan ke akun berikutnya. SCH-019 berada di AKUN-04 bersama SCH-016 sampai SCH-020.

```powershell
node scripts/owner-login-portal.mjs
node scripts/deploy-student-resilience.mjs --from b41652e --to 0ec4b9a AKUN-04
node scripts/deploy-student-resilience.mjs --from b41652e --to 0ec4b9a --apply --watch --commit-report reports/rollout-ketahanan-sesi-2026-12-08.csv all
```

Buka halaman otorisasi di `http://127.0.0.1:8768/`. Perintah kedua memeriksa target yang dipilih. Perintah ketiga merilis revisi Git yang dipilih ke akun yang terotorisasi, menunggu akun lainnya, dan membuat commit lokal khusus laporan per kelompok akun yang terverifikasi. Alur ini mempertahankan URL deployment sekolah dan memeriksa draft Apps Script sebelum mengunggah source. SCH-059 dan SCH-060 tercatat pada `config/direct-school-deployments.json` sebagai deployment langsung.

Pembaruan antarmuka portal bersama diterbitkan terpisah melalui akses editor Sites.

## Verifikasi dan batas saat ini

- 58 sekolah dan pembagian 5 sekolah/akun telah divalidasi.
- Seluruh 58 deployment publik, versi sumber, nama, palet, URL dan pemilik resource telah diverifikasi lewat API. Rincian ada dalam laporan per akun dan spreadsheet monitoring.
- Halaman publik SCH-001â€“058 berhasil dibuka tanpa akun Google dan Firebase masing-masing sekolah lulus WRITE/READ. Semua 12 RTDB menolak akses publik langsung (HTTP 401).
- Di SCH001, uji nyata meliputi CRUD kelas/mapel/siswa/soal, impor/ekspor Excel, gambar privat, paket, ujian HP enam tipe soal, autosave, submit, koreksi nilai 100, ekspor/cetak, serta arsip/restore.
- 86 tes otomatis backend, sesi, routing, gateway, antarmuka dan pemeliharaan kunci privat lulus setelah penggabungan branch. QA API login admin/superadmin/siswa, ujian dan nilai lulus pada 58 sekolah; rincian ada di `reports/per-school-functional-qa.json` dan tab QA FUNGSIONAL.
- Data aktif QA dibersihkan dan pengaturan sekolah dipulihkan. SCH-056 mempertahankan ujian TKA Matematika 1 serta data asli; contoh 20 soal/paket per sekolah tersedia. Kredensial admin mengikuti lampiran pengguna dan logo aktif dipertahankan.
- UAT memakai data peserta asli dan pengujian kapasitas banyak siswa serentak belum dilakukan. UI rinci diuji di SCH001; login/keluar admin browser juga diuji di SCH029/058. QA API login, ujian dan nilai telah dilakukan untuk seluruh 58 sekolah.

Jangan simpan `.clasprc.json`, private key, token, atau password di repository maupun kolom progress spreadsheet.

## Akses sekolah dan superadmin (24 November 2026)

Panel pusat publik: **https://cbt58-admin-pusat-publik.closedmyna32.chatgpt.site**. Masuk sebagai `superadmin`, lalu pilih **Kelola**. Akses pusat telah dipasang dan diuji pada **58/58 sekolah**, dengan akun pemilik pusat **dimazunj14@gmail.com**. Halaman aplikasi tersedia tanpa login Google/ChatGPT; data admin tetap memerlukan sesi CBT yang sah.

Admin sekolah masuk dengan username **admin** dan password persis sesuai lampiran pengguna. Seluruh **58 akun aktif dan teruji**. Tautan login serta hasil QA ada pada MASTER SEKOLAH dan AKUN ADMIN SEKOLAH; kolom password mengarah ke daftar privat. Password/token tidak disimpan di repository.

58 spreadsheet dan 58 folder Drive memakai nama sekolah masing-masing. Spreadsheet serta folder sekolah dibuka sebagai **editor melalui tautan** sesuai permintaan pengguna; RTDB tetap menolak akses publik langsung. Bukti pembacaan ulang izin folder ada di `reports/public-drive-folder-editing.json`.

Shortcut, ID resource dan tautan tersimpan di `config/public-school-links.json`, `docs/LINK-58-SEKOLAH.html`, serta spreadsheet monitoring. QA teknis lulus; UAT peserta asli dan uji kapasitas belum dilakukan. Lihat [panduan superadmin](docs/SUPER-ADMIN.md) dan [contoh soal/import](docs/contoh-soal/README.md).
