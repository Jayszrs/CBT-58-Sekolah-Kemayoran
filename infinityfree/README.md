# Migrasi CBT ke InfinityFree

`schema.sql` membuat tabel penampung migrasi MySQL. Setiap sekolah punya snapshot tersendiri berdasarkan workbook resmi. `cbt_import_records` menyimpan baris per tab, termasuk header, dalam urutan aslinya. Kolom password siswa dan token ujian dipisahkan dari data tab. Kredensial tersimpan sebagai bcrypt dari SHA-384 berformat Base64 sehingga password lama yang panjang tetap bisa diverifikasi tanpa kena batas panjang bcrypt.

`scripts/import-infinityfree-data.mjs` membaca workbook resmi dari 60 deployment, mencocokkan sekolah dengan hasil login Super Admin pusat, dan menguji password admin dari workbook privat satu kali per sekolah. Hanya admin yang diverifikasi pada web app lama yang masuk sebagai kredensial aktif di tabel migrasi. Akun siswa tanpa password tersendiri tetap terdaftar dan bisa memakai token ujian jika diizinkan setelan ujian. Simpan workbook admin dan laporan operator di lokasi privat.

Endpoint `import.php` untuk sekali pakai. Versi di repo tanpa konfigurasi. Saat impor, operator memasang salinan sementara melalui FTPS, mengisi konfigurasi DB dan hash token acak, memanggilnya melalui HTTPS, kemudian menghapus salinannya. Impor menulis satu transaksi per sekolah. Pengulangan mengganti snapshot satu sekolah di tabel `cbt_import_*`, sehingga aman dipakai untuk sinkronisasi terakhir sebelum pemindahan. Jangan gunakan skema ini sebagai tabel jawaban ujian aktif.

Workbook memuat siswa, bank soal termasuk referensi gambar, kelas, daftar mapel, paket, setelan, hasil aktif, dan arsip. File gambar dari Drive dan keadaan sesi, autosave, serta hasil yang hanya ada di Firebase perlu diverifikasi dan disalin melalui jalur terpisah. Setelah backend PHP mendukung ujian lengkap, lakukan sinkronisasi terakhir dan verifikasi akses antar sekolah sebelum mengganti tautan resmi di spreadsheet monitoring.

`node scripts/build-infinityfree-ui.mjs` menyiapkan ulang template antarmuka sekolah dan Super Admin dengan transport JSON ke PHP. Template tersebut membutuhkan pengendali halaman untuk menyuntikkan konfigurasi dan endpoint RPC sesuai kontrak antarmuka. Direktori hasil build belum merupakan aplikasi ujian mandiri.
