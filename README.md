# AGV Forklift Sim

Simulasi 3D **AGV forklift di gudang** dalam satu halaman. Isi parameter gudang, AGV, dan palet, lalu layout rak dan jalan dibuat otomatis. Setelah itu AGV bisa dikemudikan untuk mengambil, memindahkan, dan menumpuk palet dengan fisika yang konsisten.

*3D warehouse AGV forklift simulation in a single page. Enter warehouse, AGV and pallet parameters; the rack and aisle layout is generated automatically, then drive the AGV to pick, move and stack pallets with consistent kinematics and collision. Static HTML/CSS/JS (ES modules, Three.js), no build step, no backend.*

![Tampilan AGV Forklift Sim](docs/screenshot.png)

## Fitur

- **Layout gudang dari parameter.** Ukuran area, lebar jalan, jarak antar box, tumpukan maksimum, dan persentase isi awal menentukan susunan slot palet, jalan (aisle), dan jalan silang di kedua ujung gudang.
- **Validasi parameter.** Error untuk nilai yang tidak mungkin (misalnya jalan lebih sempit dari AGV), dan peringatan untuk nilai yang menyulitkan (misalnya jalan terlalu sempit untuk belok 90° ke slot).
- **Kemudi seperti forklift sungguhan:** roda belakang yang membelok, poros depan sebagai penggerak, dengan akselerasi, rem, dan gesekan.
- **Deteksi tabrakan** antara bodi, garpu, dan muatan terhadap palet dan dinding gudang.
- **Ambil palet secara fisik.** Garpu harus sejajar dengan palet (toleransi ±10°), setinggi celah palet (pocket), dan masuk minimal 60%. Mengangkat palet bawah ikut membawa tumpukan di atasnya.
- **Letakkan palet secara fisik.** Muatan turun sampai menyentuh lantai atau tumpukan lalu terlepas. Posisi yang tidak stabil (titik berat di luar tumpukan) ditolak.
- **Massa & kapasitas angkat.** Setiap box punya berat acak dalam rentang yang diatur, ditambah 25 kg palet. Kapasitas efektif turun bila titik berat muatan lebih jauh dari load center rated (kapasitas × LC rated / LC aktual) dan sebesar 5% per meter di atas tinggi angkat 3 m. Muatan yang melebihi kapasitas ditolak saat diangkat. Mengangkat palet bawah berarti mengangkat seluruh tumpukan di atasnya.
- **Dinamika bergantung massa:** akselerasi dan pengereman turun sebanding massa total (AGV + muatan), kecepatan angkat turun hingga 35% pada beban penuh, dan titik berat untuk perhitungan stabilitas memakai massa sebenarnya.
- **Fitur keselamatan AGV:** kecepatan otomatis dibatasi saat garpu tinggi atau membawa muatan, dan rem otomatis saat ada risiko terguling ketika belok.
- **Alamat Baris-Bay-Level** (misalnya `B-07-2`): baris berhuruf, bay bernomor, level dihitung dari lantai. Kode slot dicat di lantai depan tiap slot, huruf baris di kedua ujung baris.
- **Peta gudang (minimap)** dengan slot berwarna sesuai tinggi tumpukan dan posisi AGV. Klik slot di peta atau di scene 3D untuk melihat alamat, isi dan berat tiap level, total berat tumpukan, serta jarak dari AGV.
- **Notifikasi beralamat** saat palet diambil atau diletakkan, misalnya "Palet diambil dari A-05-1".
- **Mode otomatis (antrian tugas).** Masukkan tugas "dari alamat X ke slot Y" (misalnya `A-05-2 → C-10`), atau klik slot lalu *Jadikan asal/tujuan*. AGV merencanakan rute sendiri, mengambil palet, membawanya, dan meletakkannya di level berikutnya pada slot tujuan, lalu lanjut ke tugas berikutnya.
  - Perencana rute **Hybrid A*** yang mematuhi kinematika kemudi belakang (maju/mundur, manuver beberapa titik di jalan sempit), dengan cek tabrakan footprint AGV + garpu/muatan.
  - Pengikut rute **pure pursuit**, docking dua tahap (dekati, cek kelurusan, mundur dan ulangi bila belum lurus, lalu masuk), serta pemulihan otomatis bila tersenggol (mundur sedikit lalu rencanakan ulang).
  - Validasi saat tugas mulai: palet ada, tidak melebihi kapasitas, tumpukan tujuan tidak melebihi level maksimum dan tinggi angkat.
  - Rute tampil di lantai 3D dan di peta, dengan slot asal (hijau) dan tujuan (ungu). Menekan tombol kemudi menjeda mode otomatis.
- **Panel bantuan** yang menampilkan alamat palet di depan, perkiraan berat yang akan terangkat dibanding kapasitas, sudut, posisi samping, tinggi garpu, dan seberapa dalam garpu sudah masuk ke palet.
- **Kamera ikuti / bebas** dengan kontrol mouse (putar, geser, zoom).
- **Tampilan bergaya aplikasi industri:** tema gelap dengan aksen kuning safety, panel telemetri, lantai beton dengan marka jalan, dan dinding bergaris hazard.

## Cara pakai

Buka folder ini di VS Code lalu jalankan **Live Server** (port sudah diatur ke 5503 di `.vscode/settings.json`), lalu akses `http://127.0.0.1:5503/index.html` dengan browser modern (Chrome, Edge, Firefox). Server statis lain juga bisa. JavaScript-nya berupa ES modules, jadi `index.html` **tidak bisa** dibuka langsung dengan klik dua kali (`file://`), karena browser memblokir modul dari `file://`.

Tidak ada build step dan tidak perlu install dependensi. Butuh koneksi internet untuk memuat Three.js dari CDN.

1. Isi form **Konfigurasi Simulasi** (ukuran dalam meter, berat dalam kg). Nilai bawaan sudah siap pakai.
2. Klik **Mulai Simulasi**.
3. Untuk mode otomatis, isi **Dari** dan **Ke** di panel *Tugas otomatis*, klik **Tambah**, lalu **Mulai otomatis**. Tugas bisa diantrikan sebanyak apa pun.
4. Atau kemudikan AGV dengan keyboard (lihat tabel di bawah). Tombol **⚙ Parameter** membuka form lagi untuk mengubah konfigurasi.

### Kontrol

| Tombol | Fungsi |
|---|---|
| `W` / `S` atau `↑` / `↓` | Maju / mundur |
| `A` / `D` atau `←` / `→` | Belok |
| `Spasi` | Rem |
| `Shift` (tahan) | Mode presisi (pelan) |
| `R` / `F` | Naik / turun garpu |
| `1`–`9` | Garpu otomatis ke level n |
| `C` | Kamera ikuti / bebas |
| Mouse | Putar (kiri), geser (kanan), zoom (scroll); klik slot untuk melihat isinya |

**Ambil palet:** tekan angka level (misalnya `1` untuk lantai), luruskan AGV dengan palet sampai indikator ✓, maju sampai garpu masuk penuh, lalu tekan `R`.
**Letakkan palet:** posisikan muatan di atas lantai kosong atau tumpukan, tekan `F` sampai muatan terlepas, lalu mundur.

## Parameter

| Parameter | Bawaan | Keterangan |
|---|---|---|
| Ukuran storage area (P x L) | 30 x 20 m | Batas gudang, sekaligus batas tabrakan |
| Lebar jalan | 4 m | Minimal lebar AGV + 0.2 m. Mode otomatis butuh ruang untuk memutar AGV yang membawa palet (bawaan: sekitar 3.6 m); di bawah itu muncul peringatan |
| Jarak antar box | 0.3 m | Celah antar slot palet |
| Tumpukan maksimum | 3 | 1–9 level; menentukan tinggi angkat maksimum |
| Isi awal gudang | 55 % | Persentase slot yang terisi saat mulai |
| Dimensi AGV (P x L x T) | 1.8 x 1.0 x 1.4 m | |
| Kecepatan maksimum | 1.5 m/s | Mundur maksimal setengahnya |
| Berat AGV (tanpa beban) | 2800 kg | Menentukan seberapa besar muatan memperlambat akselerasi & rem |
| Kapasitas angkat (rated) | 1500 kg | Berlaku pada load center rated |
| Load center (rated) | 0.6 m | Jarak titik berat muatan dari muka garpu saat kapasitas rated berlaku |
| Dimensi palet (P x L) | 1.2 x 0.8 m | Garpu masuk searah sisi panjang |
| Tinggi palet | 0.15 m | Minimal 0.10 m agar ada ruang untuk garpu |
| Tinggi box | 0.9 m | |
| Berat box (min – maks) | 150 – 500 kg | Berat tiap box diacak dalam rentang ini; palet kosong +25 kg |

## Batasan

- Fisika berupa model kinematik dengan langkah tetap (120 Hz), bukan physics engine penuh. Palet tidak bisa jatuh atau terguling, dan posisi yang tidak stabil ditolak.
- Mode otomatis untuk satu AGV, tugas dijalankan berurutan. Rute direncanakan terhadap palet yang diam (tidak ada rintangan bergerak), dan palet yang diletakkan miring (> 4°) harus diambil manual.
- Perencanaan rute butuh sekitar 0.2–0.5 detik per rute; AGV berhenti sejenak saat merencanakan.
- Layout hanya berupa tumpukan palet di lantai (block stacking), belum ada rak bertingkat.

## Struktur repo

```
index.html               Markup halaman: form parameter, bar atas, panel telemetri, panel kontrol
css/style.css            Semua gaya (tema gelap industrial)
js/main.js               Entry point: form, tombol, loop utama (fisika langkah tetap + render)
js/config.js             Membaca & memvalidasi parameter, dimensi turunan AGV/palet
js/layout.js             Layout gudang: jalan, baris, dan slot palet beserta kodenya (fungsi murni)
js/address.js            Alamat Baris-Bay-Level: cari slot dari posisi, isi tumpukan per slot
js/constants.js          Konstanta fisika dan geometri
js/geometry.js           Geometri 2D: OBB, tes tabrakan SAT, transformasi pose (fungsi murni)
js/physics.js            Kinematika AGV, tabrakan, ambil/letakkan palet (tanpa Three.js)
js/world.js              Membangun scene: lantai, dinding, marka, palet awal, AGV
js/agv-model.js          Model 3D AGV forklift
js/view.js               Sinkronisasi state fisika ke mesh tiap frame
js/hud.js                Panel telemetri, asisten docking, notifikasi
js/planner.js            Perencana rute Hybrid A* + occupancy grid & distance field (tanpa Three.js)
js/autopilot.js          Antrian tugas, validasi, state machine docking, pengikut rute (tanpa Three.js)
js/tasks-ui.js           Panel Tugas otomatis
js/path-view.js          Garis rute di lantai 3D
js/minimap.js            Peta gudang 2D
js/selection.js          Klik/pilih slot di scene 3D, penanda, panel info slot
js/camera.js             Kamera ikuti / bebas
js/input.js              Input keyboard
js/graphics.js           Renderer, scene, kamera, kontrol orbit, pencahayaan
js/scene-utils.js        Helper Three.js dan tekstur prosedural (beton, hazard)
js/utils.js              Helper umum
docs/screenshot.png      Screenshot untuk README
.vscode/settings.json    Port Live Server (5503)
LICENSE                  Lisensi MIT
```

## Atribusi

- Rendering 3D: [Three.js](https://threejs.org) r128 dan OrbitControls, lisensi MIT

## Lisensi

Kode aplikasi berlisensi [MIT](LICENSE).
