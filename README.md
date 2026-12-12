# Titik Tengah

Live: https://agusdwijayanto.github.io/titik-tengah/

Pencari titik ketemu paling adil di Jabodetabek. Tambah 2 sampai 8 titik lewat klik peta atau ketik nama tempat, lalu Titik Tengah memeriksa kandidat di graf jalan OpenStreetMap dan memilih titik yang membuat perjalanan terjauh paling pendek.

Data jalan Jabodetabek dibundel di repo, jadi perhitungan jalan di browser tanpa layanan rute luar. Snapshot OpenStreetMap 12 Desember 2026.

Batasan: macet, larangan belok, penutupan sementara, gang kecil, dan jalan privat belum dihitung.

## Struktur

- `index.html` — struktur halaman
- `css/style.css` — tampilan
- `js/app.js` — logika aplikasi: panel, pencarian, perhitungan titik ketemu
- `js/map-helpers.js` — pembantu peta
- `js/hatch-maps.js` — library peta
- `data/jabodetabek.bin` — graf jalan dan indeks tempat OpenStreetMap
- `data/jabodetabek.bin.gz` — versi terkompresi buat HP
- `assets/peta-*.webp` — gambar peta cadangan per daerah

## Jalankan

Sajikan folder ini dengan server statis apa pun, contoh:

```sh
python3 -m http.server 8000
```

Lalu buka http://localhost:8000
