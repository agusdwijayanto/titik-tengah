"use strict";

      var WARNA = ["#ffd23f", "#2dd4ff", "#ff5c8a", "#52e08a", "#b388ff", "#ff8a3d", "#5c8cff", "#2de1c2"];
      // Kotak luar Jabodetabek menurut batas administrasi OpenStreetMap:
      // Kabupaten Tangerang di barat, Kabupaten Bekasi di timur dan utara,
      // Kabupaten Bogor di selatan. Data jalannya sendiri dipotong mengikuti
      // batas kota dan kabupatennya, bukan kotak ini.
      var BATAS = { latMin: -6.80, latMax: -5.91, lngMin: 106.33, lngMax: 107.31 };
      var MAKS_TITIK = 8;
      // Koordinat contoh dari OpenStreetMap, diambil saat halaman dibuat.
      var CONTOH = [
        { nama: "Grogol", detail: "Grogol Petamburan, Jakarta Barat", lat: -6.1621169, lng: 106.7891124 },
        { nama: "Cawang", detail: "Kramat Jati, Jakarta Timur", lat: -6.2459070, lng: 106.8712296 },
        { nama: "Gandaria City", detail: "Kebayoran Lama, Jakarta Selatan", lat: -6.2439607, lng: 106.7836570 },
        { nama: "Cempaka Putih Barat", detail: "Cempaka Putih, Jakarta Pusat", lat: -6.1797434, lng: 106.8630960 }
      ];
      // Tiga penanda acuan tak terlihat di peta: posisinya di layar dipakai
      // menghitung proyeksi, supaya pin dan rute di kanvas selalu menempel
      // ke peta walau digeser atau diperbesar.
      var ACUAN = [
        { label: "acuan-a", lat: -5.85, lng: 106.25 },
        { label: "acuan-b", lat: -5.85, lng: 107.38 },
        { label: "acuan-c", lat: -6.88, lng: 106.25 }
      ];

      var titik = CONTOH.slice();
      var hasil = null;          // {lat,lng,nama,wilayah,rute[],kandidat}
      var dataJalan = null;      // snapshot OSM lokal yang sudah didekode
      var janjiData = null;
      var dataGagal = false;
      var sedangCari = false;
      var cariMulai = 0;
      var ruteMulai = 0;
      var generasi = 0;          // membatalkan pencarian lama kalau titik berubah
      var petaJalan = false;
      var modeCadangan = false;  // peta vektor tidak bisa jalan, pakai peta gambar
      var pandang = null;        // {skala, x, y} posisi gambar cadangan di bungkus
      var kurangGerak = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

      var elDaftar = document.getElementById("daftar");
      var elKosong = document.getElementById("daftar-kosong");
      var elStatus = document.getElementById("status");
      var elHasil = document.getElementById("hasil");
      var elHitung = document.getElementById("tombol-hitung");
      var bungkus = document.getElementById("peta-bungkus");
      var kanvas = document.getElementById("lapisan");
      var ctx = kanvas.getContext("2d");

      function lolos(s) {
        return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
          return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
        });
      }
      function km(m) { return (m / 1000).toFixed(1).replace(".", ",") + " km"; }
      function status(teks, gagal) {
        elStatus.innerHTML = teks || "";
        elStatus.className = "status" + (gagal ? " gagal" : "");
      }
      function tidur(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
      function angka(n) { return Math.round(n).toLocaleString("id-ID"); }

      /* ---------------- Daftar titik ---------------- */

      function gambarDaftar() {
        elDaftar.innerHTML = titik.map(function (p, i) {
          return '<li><span class="pin-nomor" style="background:' + WARNA[i] + '">' + (i + 1) + "</span>" +
            '<span class="isi"><div class="nama">' + lolos(p.nama) + '</div>' +
            '<div class="detail">' + lolos(p.detail || "") + "</div></span>" +
            '<button class="hapus" type="button" data-hapus="' + i + '" aria-label="Hapus titik ' + lolos(p.nama) + '">&times;</button></li>';
        }).join("");
        elKosong.hidden = titik.length > 0;
        elHitung.disabled = sedangCari || titik.length < 2 || (!dataJalan && !dataGagal);
        elHitung.textContent = sedangCari ? "Sedang memeriksa jalan..." :
          titik.length < 2 ? "Butuh minimal 2 titik" :
          !dataJalan && !dataGagal ? "Memuat jaringan jalan..." :
          dataGagal ? "Coba muat lagi" : "Cari titik ketemu";
      }

      function titikBerubah() {
        generasi++;
        hasil = null;
        sedangCari = false;
        elHasil.innerHTML = "";
        status("");
        gambarDaftar();
      }

      function tambahTitik(p) {
        if (titik.length >= MAKS_TITIK) {
          status("Sudah " + MAKS_TITIK + " titik, itu batasnya. Hapus satu dulu kalau mau ganti.", true);
          return false;
        }
        titik.push(p);
        titikBerubah();
        return true;
      }

      elDaftar.addEventListener("click", function (e) {
        var b = e.target.closest("[data-hapus]");
        if (!b) return;
        titik.splice(Number(b.getAttribute("data-hapus")), 1);
        titikBerubah();
      });

      document.getElementById("tombol-bersih").addEventListener("click", function () {
        titik = [];
        titikBerubah();
      });
      document.getElementById("tombol-contoh").addEventListener("click", function () {
        titik = CONTOH.slice();
        titikBerubah();
        hitung();
      });

      /* ---------------- Snapshot jalan dan tempat lokal ----------------
         Graf jalan kendaraan dan indeks tempat OpenStreetMap Jabodetabek
         disimpan di data/jabodetabek.bin, terkompresi untuk HP.
         Halaman tidak memanggil layanan rute atau pencarian saat dibuka;
         Dijkstra jalan di browser dari data itu. Jalan yang dibawa dari
         tol sampai jalan penghubung di dalam batas kota dan kabupaten
         Jabodetabek. Geometri rantai jalan disederhanakan untuk digambar,
         tetapi tiap segmen membawa panjang jalan aslinya dalam meter,
         jadi jaraknya bukan jarak garis lurus gambarnya. */

      var JENIS_TEMPAT = [
        "Kecamatan", "Kelurahan / desa", "Kawasan", "Stasiun", "Halte atau terminal",
        "Mal", "Pasar", "Tempat wisata", "Taman", "Olahraga dan rekreasi",
        "Kampus", "Rumah sakit", "Hotel", "Fasilitas umum", "Bandara",
        "Situs bersejarah", "Sekolah", "Kantor pemerintah", "Tempat ibadah",
        "Supermarket", "Jalan"
      ];
      // Kelas di berkas: tol, ramp tol, arteri, ramp arteri, primer, ramp
      // primer, sekunder, ramp sekunder, tersier, ramp tersier, dan jalan
      // penghubung tak terklasifikasi. Pin hanya ditempel ke jalan
      // permukaan, dan titik ketemu juga hanya di sana: arteri seperti
      // Jalan Raya Bogor ikut, tol dan ramp tidak.
      var KELAS_TEMPEL = { 2: true, 4: true, 6: true, 8: true, 10: true };
      var RANK_KANDIDAT = [99, 99, 0, 99, 1, 99, 2, 99, 3, 99, 4, 99];
      // Koordinat berkas: langkah 1/60000 derajat dari sudut ini, cukup
      // untuk seluruh Jabodetabek dalam 16 bit.
      var LAT0 = -6.83, LNG0 = 106.30, SKALA_Q = 60000;
      var M_PER_Q_LAT = 111320 / SKALA_Q, M_PER_Q_LNG = 110540 / SKALA_Q;
      var SINGKATAN = {
        jl: "jalan", jln: "jalan", prof: "profesor", dr: "dokter",
        ir: "insinyur", h: "haji", kh: "kyai haji", st: "stasiun",
        rs: "rumah sakit"
      };

      function normalisasi(teks) {
        var bersih = String(teks || "").normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "").toLowerCase()
          .replace(/[^a-z0-9]+/g, " ").trim();
        if (!bersih) return "";
        return bersih.split(/\s+/).map(function (kata) {
          return SINGKATAN[kata] || kata;
        }).join(" ");
      }

      function buatEntriTempat(nama, alias, lat, lng, jenis, prioritas, area) {
        return {
          nama: nama, lat: lat, lng: lng, jenis: jenis,
          prioritas: prioritas, area: area,
          cariNama: normalisasi(nama),
          cariAlias: alias ? alias.split(";").map(normalisasi).filter(Boolean) : []
        };
      }

      function dekodeData(buffer) {
        var bytes = new Uint8Array(buffer);
        var view = new DataView(buffer);
        var decoder = new TextDecoder("utf-8");
        var pos = 0;
        if (decoder.decode(bytes.subarray(0, 7)) !== "JABOSM2") {
          throw new Error("Format data jalan tidak dikenal");
        }
        pos = 8;
        function u32() { var v = view.getUint32(pos, true); pos += 4; return v; }
        function u16() { var v = view.getUint16(pos, true); pos += 2; return v; }
        function varint() {
          var nilai = 0, geser = 0, byte;
          do {
            if (pos >= bytes.length) throw new Error("Data jalan terpotong");
            byte = bytes[pos++];
            nilai += (byte & 127) * Math.pow(2, geser);
            geser += 7;
          } while (byte & 128);
          return nilai;
        }
        function teks() {
          var n = varint();
          var s = decoder.decode(bytes.subarray(pos, pos + n));
          pos += n;
          return s;
        }
        function latDariQ(q) { return LAT0 + q / SKALA_Q; }
        function lngDariQ(q) { return LNG0 + q / SKALA_Q; }

        var jumlahSimpul = u32(), jumlahSegmen = u32(), jumlahNama = u32();
        var jumlahWilayah = u32(), jumlahTempat = u32(), jumlahJalanCari = u32();
        var qlat = new Uint16Array(jumlahSimpul);
        var qlon = new Uint16Array(jumlahSimpul);
        for (var i = 0; i < jumlahSimpul; i++) { qlat[i] = u16(); qlon[i] = u16(); }

        var namaJalan = [];
        for (i = 0; i < jumlahNama; i++) namaJalan.push(teks());

        var segA = new Uint32Array(jumlahSegmen);
        var segB = new Uint32Array(jumlahSegmen);
        var segKelas = new Uint8Array(jumlahSegmen);
        var segArah = new Uint8Array(jumlahSegmen);
        var segNama = new Uint32Array(jumlahSegmen);
        var segPanjang = new Float32Array(jumlahSegmen);
        var sebelumnya = 0;
        for (i = 0; i < jumlahSegmen; i++) {
          sebelumnya += varint();
          segA[i] = sebelumnya;
          segB[i] = sebelumnya + varint();
          var bendera = bytes[pos++];
          segKelas[i] = bendera & 15;
          segArah[i] = bendera >> 4;
          segNama[i] = varint();
          segPanjang[i] = Math.max(1, varint());   // panjang jalan asli, meter
        }

        var wilayah = [];
        for (i = 0; i < jumlahWilayah; i++) {
          wilayah.push({ nama: teks(), lat: latDariQ(u16()), lng: lngDariQ(u16()) });
        }

        var tempat = [];
        for (i = 0; i < jumlahTempat; i++) {
          var nama = teks(), alias = teks();
          var lat = latDariQ(u16()), lng = lngDariQ(u16());
          var jenis = JENIS_TEMPAT[bytes[pos++]] || "Kawasan";
          var prioritas = bytes[pos++];
          var areaKe = varint();
          tempat.push(buatEntriTempat(
            nama, alias, lat, lng, jenis, prioritas,
            areaKe ? wilayah[areaKe - 1].nama : ""
          ));
        }
        for (i = 0; i < jumlahJalanCari; i++) {
          var namaKe = varint();
          var latJalan = latDariQ(u16()), lngJalan = lngDariQ(u16());
          var prioritasJalan = bytes[pos++];
          var areaJalanKe = varint();
          tempat.push(buatEntriTempat(
            namaJalan[namaKe], "", latJalan, lngJalan, "Jalan", prioritasJalan,
            areaJalanKe ? wilayah[areaJalanKe - 1].nama : ""
          ));
        }
        if (pos !== bytes.length) throw new Error("Data jalan tidak utuh");

        // Daftar tetangga berarah dalam bentuk CSR, supaya Dijkstra cepat
        // walau simpulnya puluhan ribu.
        var offsets = new Uint32Array(jumlahSimpul + 1);
        var berarah = 0;
        for (i = 0; i < jumlahSegmen; i++) {
          if (segArah[i] & 1) { offsets[segA[i] + 1]++; berarah++; }
          if (segArah[i] & 2) { offsets[segB[i] + 1]++; berarah++; }
        }
        for (i = 0; i < jumlahSimpul; i++) offsets[i + 1] += offsets[i];
        var tujuan = new Uint32Array(berarah);
        var segmenSisi = new Uint32Array(berarah);
        var kursor = offsets.slice(0, jumlahSimpul);
        for (i = 0; i < jumlahSegmen; i++) {
          if (segArah[i] & 1) {
            var p = kursor[segA[i]]++;
            tujuan[p] = segB[i]; segmenSisi[p] = i;
          }
          if (segArah[i] & 2) {
            p = kursor[segB[i]]++;
            tujuan[p] = segA[i]; segmenSisi[p] = i;
          }
        }

        // Kandidat ketemu hanya simpul jalan permukaan, bukan tol atau ramp.
        var kandidat = new Uint8Array(jumlahSimpul);
        var namaKandidat = new Int32Array(jumlahSimpul).fill(-1);
        var rankKandidat = new Uint8Array(jumlahSimpul).fill(99);
        var jumlahKandidat = 0;
        function tandaiKandidat(simpul, segmen, rank) {
          if (!kandidat[simpul]) { kandidat[simpul] = 1; jumlahKandidat++; }
          var namaBaru = namaJalan[segNama[segmen]];
          var namaLama = namaKandidat[simpul] >= 0 ? namaJalan[namaKandidat[simpul]] : "";
          if (rank < rankKandidat[simpul] ||
              (rank === rankKandidat[simpul] && !namaLama && namaBaru)) {
            rankKandidat[simpul] = rank;
            namaKandidat[simpul] = segNama[segmen];
          }
        }
        for (i = 0; i < jumlahSegmen; i++) {
          var rank = RANK_KANDIDAT[segKelas[i]];
          if (rank < 99) {
            tandaiKandidat(segA[i], i, rank);
            tandaiKandidat(segB[i], i, rank);
          }
        }

        // Grid kasar sekitar 550 meter untuk menempelkan pin ke segmen
        // jalan terdekat tanpa memindai seluruh Jabodetabek setiap kali.
        var gridTempel = new Map();
        for (i = 0; i < jumlahSegmen; i++) {
          if (!KELAS_TEMPEL[segKelas[i]]) continue;
          var x0 = Math.floor(Math.min(qlon[segA[i]], qlon[segB[i]]) / 300);
          var x1 = Math.floor(Math.max(qlon[segA[i]], qlon[segB[i]]) / 300);
          var y0 = Math.floor(Math.min(qlat[segA[i]], qlat[segB[i]]) / 300);
          var y1 = Math.floor(Math.max(qlat[segA[i]], qlat[segB[i]]) / 300);
          for (var x = x0; x <= x1; x++) for (var y = y0; y <= y1; y++) {
            var kunci = x * 256 + y;
            if (!gridTempel.has(kunci)) gridTempel.set(kunci, []);
            gridTempel.get(kunci).push(i);
          }
        }

        return {
          jumlahSimpul: jumlahSimpul, jumlahSegmen: jumlahSegmen,
          jumlahKandidat: jumlahKandidat, qlat: qlat, qlon: qlon,
          namaJalan: namaJalan, segA: segA, segB: segB, segKelas: segKelas,
          segArah: segArah, segNama: segNama, segPanjang: segPanjang,
          offsets: offsets, tujuan: tujuan, segmenSisi: segmenSisi,
          kandidat: kandidat, namaKandidat: namaKandidat,
          gridTempel: gridTempel, wilayah: wilayah, tempat: tempat
        };
      }

      // Berkas terkompresi sekitar 1,3 MB, mentahnya 2,2 MB. Browser yang
      // bisa membuka gzip sendiri mengambil yang kecil; yang tidak, atau
      // kalau yang kecil gagal, mengambil mentahnya.
      async function unduhData() {
        if (window.DecompressionStream) {
          try {
            var kecil = await fetch("data/jabodetabek.bin.gz");
            if (!kecil.ok || !kecil.body) throw new Error("Data jalan menjawab " + kecil.status);
            var terbuka = kecil.body.pipeThrough(new DecompressionStream("gzip"));
            return await new Response(terbuka).arrayBuffer();
          } catch (e) { /* lanjut ke berkas mentah */ }
        }
        var respon = await fetch("data/jabodetabek.bin");
        if (!respon.ok) throw new Error("Data jalan menjawab " + respon.status);
        return respon.arrayBuffer();
      }

      function pastikanData() {
        if (dataJalan) return Promise.resolve(dataJalan);
        if (janjiData) return janjiData;
        janjiData = (async function () {
          var jeda = [0, 450, 1200];
          var terakhir = null;
          for (var i = 0; i < jeda.length; i++) {
            if (jeda[i]) await tidur(jeda[i]);
            try {
              dataJalan = dekodeData(await unduhData());
              dataGagal = false;
              gambarDaftar();
              return dataJalan;
            } catch (e) { terakhir = e; }
          }
          dataGagal = true;
          janjiData = null;
          gambarDaftar();
          throw terakhir || new Error("Data jalan tidak bisa dimuat");
        })();
        return janjiData;
      }

      function latSimpul(i) { return Math.round((LAT0 + dataJalan.qlat[i] / SKALA_Q) * 1000000) / 1000000; }
      function lngSimpul(i) { return Math.round((LNG0 + dataJalan.qlon[i] / SKALA_Q) * 1000000) / 1000000; }

      function kelurahanTerdekat(lat, lng) {
        var terbaik = "", jarakTerbaik = Infinity;
        dataJalan.wilayah.forEach(function (w) {
          var jarak = Math.hypot((lat - w.lat) * 111320, (lng - w.lng) * 110540);
          if (jarak < jarakTerbaik) { jarakTerbaik = jarak; terbaik = w.nama; }
        });
        return jarakTerbaik <= 4000 ? terbaik : "";
      }

      function tempelKeJalan(lat, lng) {
        var d = dataJalan;
        var qx = (lng - LNG0) * SKALA_Q, qy = (lat - LAT0) * SKALA_Q;
        var px = qx * M_PER_Q_LNG, py = qy * M_PER_Q_LAT;
        var cx = Math.floor(qx / 300), cy = Math.floor(qy / 300);
        var terbaik = null;
        var dilihat = new Set();
        function periksa(cincin) {
          for (var x = cx - cincin; x <= cx + cincin; x++) {
            for (var y = cy - cincin; y <= cy + cincin; y++) {
              var daftar = d.gridTempel.get(x * 256 + y);
              if (!daftar) continue;
              for (var k = 0; k < daftar.length; k++) {
                var i = daftar[k];
                if (dilihat.has(i)) continue;
                dilihat.add(i);
                var a = d.segA[i], b = d.segB[i];
                var ax = d.qlon[a] * M_PER_Q_LNG, ay = d.qlat[a] * M_PER_Q_LAT;
                var bx = d.qlon[b] * M_PER_Q_LNG, by = d.qlat[b] * M_PER_Q_LAT;
                var dx = bx - ax, dy = by - ay;
                var panjang2 = dx * dx + dy * dy;
                var t = panjang2 ? ((px - ax) * dx + (py - ay) * dy) / panjang2 : 0;
                t = Math.max(0, Math.min(1, t));
                var jarak = Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
                if (!terbaik || jarak < terbaik.jarak) {
                  terbaik = {
                    segmen: i, t: t, jarak: jarak,
                    lat: latSimpul(a) + (latSimpul(b) - latSimpul(a)) * t,
                    lng: lngSimpul(a) + (lngSimpul(b) - lngSimpul(a)) * t
                  };
                }
              }
            }
          }
        }
        periksa(2);
        if (!terbaik || terbaik.jarak > 1000) periksa(7);
        return terbaik;
      }

      /* ---------------- Cari nama tempat lokal ---------------- */

      var elHasilCari = document.getElementById("hasil-cari");
      var pilihanCari = [];

      function detailTempat(p) {
        return p.jenis + (p.area && p.area !== p.nama ? " · dekat " + p.area : "");
      }

      function cariDiIndeks(q) {
        var query = normalisasi(q);
        if (!query) return [];
        var kata = query.split(" ");
        var hasilCari = [];
        dataJalan.tempat.forEach(function (p) {
          var skor = null;
          if (p.cariNama === query) skor = 0;
          else if (p.cariAlias.indexOf(query) >= 0) skor = 1;
          else if (p.cariNama.indexOf(query + " ") === 0) skor = 2;
          else if (p.cariAlias.some(function (a) { return a.indexOf(query + " ") === 0; })) skor = 3;
          else if (p.cariNama.indexOf(" " + query + " ") >= 0 ||
                   p.cariNama.slice(-query.length - 1) === " " + query) skor = 4;
          else if (p.cariNama.indexOf(query) === 0) skor = 5;
          else if (p.cariNama.indexOf(query) >= 0) skor = 6;
          else {
            var gabung = p.cariNama + " " + p.cariAlias.join(" ");
            if (kata.every(function (k) { return gabung.indexOf(k) >= 0; })) skor = 7;
          }
          if (skor !== null) hasilCari.push({ tempat: p, skor: skor });
        });
        hasilCari.sort(function (a, b) {
          return a.skor - b.skor ||
            a.tempat.prioritas - b.tempat.prioritas ||
            a.tempat.nama.length - b.tempat.nama.length ||
            a.tempat.nama.localeCompare(b.tempat.nama, "id");
        });
        return hasilCari.slice(0, 7).map(function (x) { return x.tempat; });
      }

      document.getElementById("form-cari").addEventListener("submit", async function (e) {
        e.preventDefault();
        var q = document.getElementById("input-tempat").value.trim();
        if (!q) return;
        elHasilCari.innerHTML = '<div class="kosong">Mencari di indeks Jabodetabek...</div>';
        try {
          await pastikanData();
          pilihanCari = cariDiIndeks(q);
          if (!pilihanCari.length) {
            elHasilCari.innerHTML = '<div class="kosong">Tidak ketemu di indeks Jabodetabek. Coba nama kawasan, stasiun, atau jalan lain, atau klik langsung di peta.</div>';
            return;
          }
          elHasilCari.innerHTML = pilihanCari.map(function (p, i) {
            return '<button type="button" data-pilih="' + i + '"><div class="nama">' + lolos(p.nama) +
              '</div><div class="detail">' + lolos(detailTempat(p)) + "</div></button>";
          }).join("");
        } catch (err) {
          elHasilCari.innerHTML = '<div class="kosong">Indeks Jabodetabek belum berhasil dimuat. Periksa koneksi, lalu coba lagi.</div>';
        }
      });

      elHasilCari.addEventListener("click", function (e) {
        var b = e.target.closest("[data-pilih]");
        if (!b) return;
        var p = pilihanCari[Number(b.getAttribute("data-pilih"))];
        if (!p) return;
        var ok = tambahTitik({
          nama: p.nama, detail: detailTempat(p), lat: p.lat, lng: p.lng
        });
        if (ok) {
          elHasilCari.innerHTML = "";
          document.getElementById("input-tempat").value = "";
        }
      });

      /* ---------------- Algoritma titik paling adil lokal ----------------
         Dijkstra berarah dari tiap pin, tetapi hanya sampai batas jarak
         yang masuk akal untuk bentang titiknya. Itu tetap eksak: kalau ada
         simpul yang bisa dicapai semua pin di dalam batas, simpul di luar
         batas pasti membuat perjalanan terjauh lebih panjang. Kalau belum
         ada, batasnya diperluas dan dihitung lagi. Jadi dua titik di Depok
         tidak perlu memindai jalan sampai Cikarang. Semua simpul jalan
         permukaan lalu dibandingkan; yang menang adalah simpul dengan
         perjalanan terjauh paling pendek, seri dipecah total jarak. */

      async function dijkstra(awal, gen, batasJarak) {
        var d = dataJalan;
        var jarak = new Float32Array(d.jumlahSimpul).fill(Infinity);
        var sebelum = new Int32Array(d.jumlahSimpul).fill(-1);
        var heapSimpul = new Int32Array(1024);
        var heapJarak = new Float64Array(1024);
        var ukuran = 0;
        function tukar(a, b) {
          var s = heapSimpul[a]; heapSimpul[a] = heapSimpul[b]; heapSimpul[b] = s;
          var n = heapJarak[a]; heapJarak[a] = heapJarak[b]; heapJarak[b] = n;
        }
        function dorong(simpul, nilai) {
          if (ukuran === heapSimpul.length) {
            var simpulBaru = new Int32Array(ukuran * 2);
            var jarakBaru = new Float64Array(ukuran * 2);
            simpulBaru.set(heapSimpul); jarakBaru.set(heapJarak);
            heapSimpul = simpulBaru; heapJarak = jarakBaru;
          }
          var i = ukuran++;
          heapSimpul[i] = simpul; heapJarak[i] = nilai;
          while (i > 0) {
            var induk = (i - 1) >> 1;
            if (heapJarak[induk] <= heapJarak[i]) break;
            tukar(induk, i); i = induk;
          }
        }
        function ambil() {
          var simpul = heapSimpul[0], nilai = heapJarak[0];
          ukuran--;
          if (ukuran) {
            heapSimpul[0] = heapSimpul[ukuran];
            heapJarak[0] = heapJarak[ukuran];
            var i = 0;
            for (;;) {
              var kiri = i * 2 + 1, kanan = kiri + 1, terkecil = i;
              if (kiri < ukuran && heapJarak[kiri] < heapJarak[terkecil]) terkecil = kiri;
              if (kanan < ukuran && heapJarak[kanan] < heapJarak[terkecil]) terkecil = kanan;
              if (terkecil === i) break;
              tukar(i, terkecil); i = terkecil;
            }
          }
          return [simpul, nilai];
        }

        awal.forEach(function (pasangan) {
          if (pasangan[1] < jarak[pasangan[0]]) {
            jarak[pasangan[0]] = pasangan[1];
            sebelum[pasangan[0]] = -2;
            dorong(pasangan[0], jarak[pasangan[0]]);
          }
        });

        var diproses = 0;
        while (ukuran) {
          var keluar = ambil();
          var simpul = keluar[0], nilai = keluar[1];
          if (nilai !== jarak[simpul] || nilai > batasJarak) continue;
          diproses++;
          if (diproses % 40000 === 0) {
            if (gen !== generasi) throw { batal: true };
            await tidur(0);
          }
          for (var p = d.offsets[simpul]; p < d.offsets[simpul + 1]; p++) {
            var ke = d.tujuan[p];
            var baru = nilai + d.segPanjang[d.segmenSisi[p]];
            if (baru < jarak[ke] && baru <= batasJarak) {
              jarak[ke] = baru;
              sebelum[ke] = simpul;
              dorong(ke, jarak[ke]);
            }
          }
        }
        return { jarak: jarak, sebelum: sebelum };
      }

      function awalDariTempelan(tempel) {
        var d = dataJalan, i = tempel.segmen, awal = [];
        if (d.segArah[i] & 1) awal.push([d.segB[i], tempel.jarak + d.segPanjang[i] * (1 - tempel.t)]);
        if (d.segArah[i] & 2) awal.push([d.segA[i], tempel.jarak + d.segPanjang[i] * tempel.t]);
        if (tempel.t < 0.001) awal.push([d.segA[i], tempel.jarak]);
        if (tempel.t > 0.999) awal.push([d.segB[i], tempel.jarak]);
        return awal;
      }

      function buatRute(asal, tempel, hasilDijkstra, tujuan) {
        var simpul = [], kini = tujuan;
        while (kini >= 0) {
          simpul.push(kini);
          if (hasilDijkstra.sebelum[kini] === -2) break;
          kini = hasilDijkstra.sebelum[kini];
        }
        if (!simpul.length || hasilDijkstra.sebelum[simpul[simpul.length - 1]] !== -2) {
          throw new Error("Rute tidak bisa disusun");
        }
        simpul.reverse();
        var koor = [[asal.lng, asal.lat], [tempel.lng, tempel.lat]];
        simpul.forEach(function (n) { koor.push([lngSimpul(n), latSimpul(n)]); });
        koor = koor.filter(function (p, i) {
          return i === 0 || p[0] !== koor[i - 1][0] || p[1] !== koor[i - 1][1];
        });
        var kum = [0];
        for (var i = 1; i < koor.length; i++) {
          kum.push(kum[i - 1] + Math.hypot(
            (koor[i][1] - koor[i - 1][1]) * 111320,
            (koor[i][0] - koor[i - 1][0]) * 110540
          ));
        }
        return {
          jarak: hasilDijkstra.jarak[tujuan], koor: koor, kum: kum,
          akses: tempel.jarak
        };
      }

      async function hitung() {
        if (titik.length < 2 || sedangCari) return;
        var gen = ++generasi;
        var sumber = titik.slice();
        sedangCari = true;
        cariMulai = performance.now();
        hasil = null;
        elHasil.innerHTML = "";
        gambarDaftar();

        try {
          status("Memuat jaringan jalan Jabodetabek...");
          await pastikanData();
          if (gen !== generasi) return;

          var tempelan = sumber.map(function (p) { return tempelKeJalan(p.lat, p.lng); });
          for (var i = 0; i < sumber.length; i++) {
            if (!tempelan[i] || tempelan[i].jarak > 3000) {
              throw {
                pesan: lolos(sumber[i].nama) + " terlalu jauh dari jaringan jalan utama Jabodetabek yang tersimpan. Geser titiknya lebih dekat ke jalan besar."
              };
            }
          }

          // Batas awal dari bentang titiknya: titik ketemu yang adil tidak
          // mungkin jauh melebihi ini, dan kalau ternyata belum ketemu,
          // batasnya diperluas di bawah.
          var bentang = 0;
          sumber.forEach(function (a) {
            sumber.forEach(function (b) {
              bentang = Math.max(bentang, Math.hypot(
                (a.lat - b.lat) * 111320, (a.lng - b.lng) * 110540));
            });
          });
          var batasJarak = Math.max(4000, bentang * 0.75 + 2500);
          var semua = [], terbaik = null, putaran = 0;

          while (!terbaik) {
            putaran++;
            if (putaran > 1) {
              status("Titiknya berjauhan, memperluas pemeriksaan jalan...");
              await tidur(kurangGerak ? 0 : 30);
            }
            semua = [];
            for (i = 0; i < sumber.length; i++) {
              status('Menghitung jarak jalan dari <span class="angka">' + (i + 1) + "/" +
                sumber.length + "</span> · " + lolos(sumber[i].nama) + "...");
              await tidur(kurangGerak ? 0 : 30);
              semua.push(await dijkstra(awalDariTempelan(tempelan[i]), gen, batasJarak));
              if (gen !== generasi) return;
            }

            status('Membandingkan <span class="angka">' + angka(dataJalan.jumlahKandidat) +
              "</span> simpul jalan...");
            await tidur(kurangGerak ? 0 : 30);

            for (var n = 0; n < dataJalan.jumlahSimpul; n++) {
              if (!dataJalan.kandidat[n]) continue;
              var terjauh = 0, total = 0, ok = true;
              for (i = 0; i < semua.length; i++) {
                var nilai = semua[i].jarak[n];
                if (!isFinite(nilai)) { ok = false; break; }
                terjauh = Math.max(terjauh, nilai);
                total += nilai;
              }
              if (!ok) continue;
              if (!terbaik || terjauh < terbaik.terjauh ||
                  (terjauh === terbaik.terjauh && total < terbaik.total)) {
                terbaik = { simpul: n, terjauh: terjauh, total: total };
              }
            }
            if (!terbaik) {
              if (batasJarak > 400000) break;
              batasJarak = batasJarak * 1.8 + 5000;
            }
          }
          if (!terbaik) {
            throw { pesan: "Tidak ada simpul jalan yang bisa dicapai dari semua titik." };
          }

          var lat = latSimpul(terbaik.simpul), lng = lngSimpul(terbaik.simpul);
          var area = kelurahanTerdekat(lat, lng);
          hasil = {
            lat: lat, lng: lng,
            nama: dataJalan.namaJalan[dataJalan.namaKandidat[terbaik.simpul]] ||
              "Titik ketemu di Jabodetabek",
            wilayah: area ? "Dekat " + area : "Jabodetabek",
            rute: sumber.map(function (p, k) {
              return buatRute(p, tempelan[k], semua[k], terbaik.simpul);
            }),
            kandidat: dataJalan.jumlahKandidat,
            sumber: sumber
          };
          sedangCari = false;
          ruteMulai = performance.now();
          status('<span class="angka">' + angka(dataJalan.jumlahKandidat) +
            "</span> simpul jalan utama diperiksa dari " + sumber.length + " titik sekaligus.");
          gambarDaftar();
          gambarHasil();
          sesuaikanPandangKeHasil();
        } catch (e) {
          if ((e && e.batal) || gen !== generasi) return;
          sedangCari = false;
          gambarDaftar();
          status(
            e && e.pesan ? e.pesan :
            !dataJalan ? "Jaringan jalan Jabodetabek belum berhasil dimuat. Periksa koneksi, lalu coba lagi." :
            "Perhitungan belum bisa jalan. Coba lagi sebentar lagi.",
            true
          );
        }
      }

      elHitung.addEventListener("click", hitung);

      function gambarHasil() {
        var jarak = hasil.rute.map(function (r) { return r.jarak; });
        var terjauh = Math.max.apply(null, jarak);
        var terdekat = Math.min.apply(null, jarak);
        var tautan = window.MapHelpers
          ? MapHelpers.mapsDirectionsUrl({ label: hasil.nama, lat: hasil.lat, lng: hasil.lng }, { travelmode: "driving" })
          : null;
        elHasil.innerHTML =
          '<div class="hasil">' +
          '<p class="label">Titik ketemu paling adil</p>' +
          "<h2>" + lolos(hasil.nama) + "</h2>" +
          '<p class="wilayah">' + lolos(hasil.wilayah) + "</p>" +
          '<div class="ringkas">' +
            '<div class="kotak"><div class="nilai">' + km(terjauh) + '</div><div class="keterangan">Perjalanan terjauh, ini yang dibuat paling pendek</div></div>' +
            '<div class="kotak"><div class="nilai">' + km(terjauh - terdekat) + '</div><div class="keterangan">Selisih yang terjauh dan terdekat</div></div>' +
          "</div>" +
          '<div class="jarak-daftar">' +
          hasil.sumber.map(function (p, i) {
            var r = hasil.rute[i];
            return '<div class="jarak"><div class="baris">' +
              '<span class="titik-warna" style="background:' + WARNA[i] + '"></span>' +
              '<span class="nama">' + lolos(p.nama) + "</span>" +
              '<span class="km">' + km(r.jarak) + "</span></div>" +
              '<div class="rel"><div class="isi-rel" style="width:' + (r.jarak / terjauh * 100).toFixed(1) +
              "%;background:" + WARNA[i] + '"></div></div></div>';
          }).join("") +
          "</div>" +
          '<p class="catatan">Jarak dari jaringan jalan utama OpenStreetMap, termasuk jarak lurus dari pin ke jalan utama terdekat dan jalan tol bila itu rute terpendek. Jalan di dalam permukiman tidak ikut, jadi jarak dari rumah di dalam perumahan bisa sedikit lebih pendek dari aslinya. Arah jalan diperhitungkan; macet, larangan belok, dan penutupan sementara belum. Cari tempat nongkrong di sekitar pin, bukan di tengah jalannya.</p>' +
          (tautan ? '<a class="buka-maps" href="' + lolos(tautan) + '" target="_blank" rel="noopener">Buka rute ke titik ini di Maps</a>' : "") +
          "</div>";
      }

      /* ---------------- Peta dan proyeksi ---------------- */

      function merc(lat, lng) {
        var s = Math.sin(lat * Math.PI / 180);
        return { x: (lng + 180) / 360, y: 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI) };
      }

      /* Gambar cadangan diambil dari layanan peta statis yang sama dengan
         pusat, zoom, dan ukuran ini, jadi tiap pikselnya punya koordinat
         yang pasti: 256 * 2^zoom piksel untuk satu dunia Mercator. Posisi
         penanda uji di zoom 11, 12, dan 13 sudah dicocokkan dengan rumus
         ini. Satu gambar selebar Jabodetabek kehilangan jalan kecilnya,
         jadi ada tampilan seluruh Jabodetabek plus detail tiap kota;
         gambar kota lain baru diunduh kalau tombolnya dipilih. */
      var DAERAH = {
        jabodetabek: { label: "Jabodetabek", berkas: "assets/peta-jabodetabek.webp",
          lat: -6.36, lng: 106.82, dunia: 256 * 2048, fokus: [-6.36, 106.82], bentang: 1.02 },
        jakarta: { label: "Jakarta", berkas: "assets/peta-jakarta.webp",
          lat: -6.225, lng: 106.835, dunia: 256 * 8192, fokus: [-6.204, 106.827], bentang: 0.20 },
        tangerang: { label: "Tangerang", berkas: "assets/peta-tangerang.webp",
          lat: -6.20, lng: 106.60, dunia: 256 * 4096, fokus: [-6.22, 106.67], bentang: 0.40 },
        bogorDepok: { label: "Bogor dan Depok", berkas: "assets/peta-bogor-depok.webp",
          lat: -6.50, lng: 106.82, dunia: 256 * 4096, fokus: [-6.465, 106.83], bentang: 0.40 },
        bekasi: { label: "Bekasi", berkas: "assets/peta-bekasi.webp",
          lat: -6.24, lng: 107.02, dunia: 256 * 4096, fokus: [-6.26, 107.01], bentang: 0.40 }
      };
      Object.keys(DAERAH).forEach(function (k) { DAERAH[k].lebar = 2048; DAERAH[k].tinggi = 2048; });
      var namaDaerah = "jakarta";
      var GAMBAR = DAERAH.jakarta;

      function pilihDaerah(nama, aturAwal) {
        if (!DAERAH[nama]) return;
        namaDaerah = nama;
        GAMBAR = DAERAH[nama];
        var gambar = document.getElementById("gambar-cadangan");
        if (gambar.getAttribute("src") !== GAMBAR.berkas) gambar.src = GAMBAR.berkas;
        gambar.alt = "Peta " + GAMBAR.label + ". Klik atau ketuk satu titik di peta untuk menambahkannya, seret untuk menggeser peta.";
        document.querySelectorAll("#daerah-peta button").forEach(function (b) {
          b.classList.toggle("aktif", b.getAttribute("data-daerah") === nama);
        });
        if (aturAwal !== false) pandangAwal();
      }

      // Posisi satu koordinat di piksel gambar daerah yang sedang tampil.
      function titikDiGambar(lat, lng) {
        var c = merc(GAMBAR.lat, GAMBAR.lng), m = merc(lat, lng);
        return {
          x: GAMBAR.lebar / 2 + (m.x - c.x) * GAMBAR.dunia,
          y: GAMBAR.tinggi / 2 + (m.y - c.y) * GAMBAR.dunia
        };
      }

      /* Selesai menghitung di peta gambar, tampilannya disesuaikan ke
         titik dan rutenya. Kalau ada yang di luar gambar kota yang sedang
         tampil, pindah dulu ke tampilan Jabodetabek supaya hasil lintas
         kota tidak sembunyi di luar layar. */
      function sesuaikanPandangKeHasil() {
        if (!modeCadangan || !hasil) return;
        var koor = [{ lat: hasil.lat, lng: hasil.lng }];
        hasil.sumber.forEach(function (q) { koor.push(q); });
        hasil.rute.forEach(function (r) {
          r.koor.forEach(function (q) { koor.push({ lat: q[1], lng: q[0] }); });
        });
        // Dekat tepi gambar juga dihitung di luar: pin di Summarecon Bekasi
        // masih masuk gambar Jakarta, tetapi mepet tepi dan labelnya kepotong.
        var diLuar = koor.some(function (q) {
          var t = titikDiGambar(q.lat, q.lng);
          return t.x < 170 || t.y < 170 || t.x > GAMBAR.lebar - 170 || t.y > GAMBAR.tinggi - 170;
        });
        if (diLuar && namaDaerah !== "jabodetabek") pilihDaerah("jabodetabek", false);
        var x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
        koor.forEach(function (q) {
          var t = titikDiGambar(q.lat, q.lng);
          x0 = Math.min(x0, t.x); x1 = Math.max(x1, t.x);
          y0 = Math.min(y0, t.y); y1 = Math.max(y1, t.y);
        });
        var lebar = bungkus.clientWidth, tinggi = bungkus.clientHeight;
        if (!lebar || !tinggi) return;
        var skala = Math.min(
          Math.max(180, lebar - (lebar < 500 ? 84 : 170)) / Math.max(1, x1 - x0),
          Math.max(180, tinggi - (lebar < 500 ? 215 : 190)) / Math.max(1, y1 - y0)
        );
        pandang = {
          skala: Math.max(skalaTerkecil(), Math.min(1.8, skala)),
          x: 0, y: 0
        };
        pandang.x = lebar / 2 - (x0 + x1) / 2 * pandang.skala;
        // Sedikit ke bawah, tombol daerah makan bagian atas peta.
        pandang.y = tinggi / 2 + (lebar < 500 ? 30 : 10) - (y0 + y1) / 2 * pandang.skala;
        jepitPandang();
      }

      function proyeksiCadangan() {
        if (!pandang) return null;
        var c = merc(GAMBAR.lat, GAMBAR.lng);
        return {
          ke: function (lat, lng) {
            var m = merc(lat, lng);
            return {
              x: pandang.x + (GAMBAR.lebar / 2 + (m.x - c.x) * GAMBAR.dunia) * pandang.skala,
              y: pandang.y + (GAMBAR.tinggi / 2 + (m.y - c.y) * GAMBAR.dunia) * pandang.skala
            };
          },
          dari: function (x, y) {
            var mx = c.x + ((x - pandang.x) / pandang.skala - GAMBAR.lebar / 2) / GAMBAR.dunia;
            var my = c.y + ((y - pandang.y) / pandang.skala - GAMBAR.tinggi / 2) / GAMBAR.dunia;
            return {
              lng: mx * 360 - 180,
              lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * my))) * 180 / Math.PI
            };
          }
        };
      }

      function skalaTerkecil() {
        return Math.min(bungkus.clientWidth / GAMBAR.lebar, bungkus.clientHeight / GAMBAR.tinggi);
      }

      // Gambar tidak boleh lepas dari bungkusnya: sisi yang lebih kecil
      // dari bungkus ditengahkan, sisi yang lebih besar dijepit di tepi.
      function jepitPandang() {
        var lebar = bungkus.clientWidth, tinggi = bungkus.clientHeight;
        if (!lebar || !tinggi || !pandang) return;
        pandang.skala = Math.max(skalaTerkecil(), Math.min(2.5, pandang.skala));
        var w = GAMBAR.lebar * pandang.skala, h = GAMBAR.tinggi * pandang.skala;
        pandang.x = w <= lebar ? (lebar - w) / 2 : Math.min(0, Math.max(lebar - w, pandang.x));
        pandang.y = h <= tinggi ? (tinggi - h) / 2 : Math.min(0, Math.max(tinggi - h, pandang.y));
        document.getElementById("gambar-cadangan").style.transform =
          "translate(" + pandang.x + "px," + pandang.y + "px) scale(" + pandang.skala + ")";
      }

      function pandangAwal() {
        var lebar = bungkus.clientWidth || 800, tinggi = bungkus.clientHeight || 600;
        // Tampilan awal tiap daerah: bentang derajat bujur yang terlihat
        // selebar bungkusnya, sedikit lebih rapat di layar sempit supaya
        // label jalannya tetap terbaca.
        var bentang = GAMBAR.bentang * (lebar < 500 ? 0.8 : 1);
        var skala = lebar / (bentang * GAMBAR.dunia / 360);
        var c = merc(GAMBAR.lat, GAMBAR.lng), m = merc(GAMBAR.fokus[0], GAMBAR.fokus[1]);
        pandang = {
          skala: skala,
          x: lebar / 2 - (GAMBAR.lebar / 2 + (m.x - c.x) * GAMBAR.dunia) * skala,
          y: tinggi / 2 - (GAMBAR.tinggi / 2 + (m.y - c.y) * GAMBAR.dunia) * skala
        };
        jepitPandang();
      }

      // Perbesar atau perkecil sambil menahan satu titik layar tetap di
      // tempatnya, jadi peta membesar ke arah yang sedang dilihat.
      function ubahSkala(skalaBaru, px, py) {
        if (!pandang) return;
        skalaBaru = Math.max(skalaTerkecil(), Math.min(2.5, skalaBaru));
        var rasio = skalaBaru / pandang.skala;
        pandang.x = px - (px - pandang.x) * rasio;
        pandang.y = py - (py - pandang.y) * rasio;
        pandang.skala = skalaBaru;
        jepitPandang();
      }

      // Transformasi afin Mercator ke layar dari tiga penanda acuan.
      function proyeksiKini() {
        if (modeCadangan) return proyeksiCadangan();
        var tanda = bungkus.querySelectorAll(".maplibregl-marker");
        if (tanda.length < 3) return null;
        var kotak = bungkus.getBoundingClientRect();
        var layar = ACUAN.map(function (_, i) {
          var r = tanda[i].getBoundingClientRect();
          return { x: r.left + r.width / 2 - kotak.left, y: r.bottom - kotak.top };
        });
        var m = ACUAN.map(function (p) { return merc(p.lat, p.lng); });
        var det = (m[1].x - m[0].x) * (m[2].y - m[0].y) - (m[2].x - m[0].x) * (m[1].y - m[0].y);
        if (!det) return null;
        function koef(v) {
          return {
            a: ((v[1] - v[0]) * (m[2].y - m[0].y) - (v[2] - v[0]) * (m[1].y - m[0].y)) / det,
            b: ((m[1].x - m[0].x) * (v[2] - v[0]) - (m[2].x - m[0].x) * (v[1] - v[0])) / det
          };
        }
        var kx = koef(layar.map(function (p) { return p.x; }));
        var ky = koef(layar.map(function (p) { return p.y; }));
        return {
          ke: function (lat, lng) {
            var p = merc(lat, lng);
            return {
              x: layar[0].x + kx.a * (p.x - m[0].x) + kx.b * (p.y - m[0].y),
              y: layar[0].y + ky.a * (p.x - m[0].x) + ky.b * (p.y - m[0].y)
            };
          },
          dari: function (x, y) {
            var d = kx.a * ky.b - kx.b * ky.a;
            if (!d) return null;
            var dx = x - layar[0].x, dy = y - layar[0].y;
            var mx = m[0].x + (dx * ky.b - kx.b * dy) / d;
            var my = m[0].y + (kx.a * dy - dx * ky.a) / d;
            return {
              lng: mx * 360 - 180,
              lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * my))) * 180 / Math.PI
            };
          }
        };
      }

      /* ---------------- Gambar kanvas ---------------- */

      function pilLabel(x, y, teks, warnaTeks) {
        ctx.font = "600 12px Archivo, sans-serif";
        var w = ctx.measureText(teks).width + 16;
        var h = 22, px = x - w / 2, py = y - h;
        // Pin lintas kota sering mepet tepi di HP; labelnya dijepit masuk.
        if (x >= 0 && x <= bungkus.clientWidth) {
          px = Math.max(4, Math.min(bungkus.clientWidth - w - 4, px));
        }
        ctx.beginPath();
        ctx.roundRect(px, py, w, h, 11);
        ctx.fillStyle = "rgba(10,13,18,0.88)";
        ctx.fill();
        ctx.strokeStyle = "rgba(255,255,255,0.16)";
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = warnaTeks || "#eef2f8";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(teks, px + w / 2, py + h / 2 + 0.5);
      }

      function gambarKanvas(skrg) {
        requestAnimationFrame(gambarKanvas);
        var lebar = bungkus.clientWidth, tinggi = bungkus.clientHeight;
        if (!lebar || !tinggi) return;
        var dpr = Math.min(window.devicePixelRatio || 1, 2);
        if (kanvas.width !== Math.round(lebar * dpr) || kanvas.height !== Math.round(tinggi * dpr)) {
          kanvas.width = Math.round(lebar * dpr);
          kanvas.height = Math.round(tinggi * dpr);
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, lebar, tinggi);
        if (!petaJalan && !modeCadangan) return;
        var pr = proyeksiKini();
        if (!pr) return;

        // Gelombang dari semua titik sekaligus selama pencarian
        if (sedangCari && !kurangGerak) {
          var t = (skrg - cariMulai) / 1000;
          titik.forEach(function (p0, i) {
            var p = pr.ke(p0.lat, p0.lng);
            var q = pr.ke(p0.lat, p0.lng + 0.01);
            var pxPerKm = Math.abs(q.x - p.x) / 1.105;
            for (var k = 0; k < 4; k++) {
              var jarakKm = (t * 3.2 + k * 1.6) % 6.4;
              var alpha = Math.max(0, 0.55 * (1 - jarakKm / 6.4));
              ctx.beginPath();
              ctx.arc(p.x, p.y, Math.max(1, jarakKm * pxPerKm), 0, Math.PI * 2);
              ctx.strokeStyle = WARNA[i];
              ctx.globalAlpha = alpha;
              ctx.lineWidth = 1.6;
              ctx.stroke();
              ctx.globalAlpha = 1;
            }
          });
        }

        // Rute jalan tiap orang, digambar maju dengan kecepatan jarak yang sama
        if (hasil) {
          var maju = kurangGerak ? 1 : Math.min(1, (skrg - ruteMulai) / 1500);
          var terjauh = Math.max.apply(null, hasil.rute.map(function (r) { return r.kum[r.kum.length - 1]; }));
          hasil.rute.forEach(function (r, i) {
            var batas = terjauh * maju;
            [[7, 0.22], [3.2, 0.95]].forEach(function (gaya) {
              ctx.beginPath();
              var mulai = false;
              for (var j = 0; j < r.koor.length; j++) {
                if (r.kum[j] > batas && j > 0) break;
                var p = pr.ke(r.koor[j][1], r.koor[j][0]);
                if (!mulai) { ctx.moveTo(p.x, p.y); mulai = true; } else ctx.lineTo(p.x, p.y);
              }
              ctx.strokeStyle = WARNA[i];
              ctx.globalAlpha = gaya[1];
              ctx.lineWidth = gaya[0];
              ctx.lineJoin = "round";
              ctx.lineCap = "round";
              ctx.stroke();
              ctx.globalAlpha = 1;
            });
          });

          // Pin titik ketemu
          if (maju >= 1 || kurangGerak) {
            var c = pr.ke(hasil.lat, hasil.lng);
            if (!kurangGerak) {
              var denyut = (skrg % 1800) / 1800;
              ctx.beginPath();
              ctx.arc(c.x, c.y, 12 + denyut * 20, 0, Math.PI * 2);
              ctx.strokeStyle = "#ffffff";
              ctx.globalAlpha = 0.65 * (1 - denyut);
              ctx.lineWidth = 2;
              ctx.stroke();
              ctx.globalAlpha = 1;
            }
            ctx.beginPath();
            ctx.arc(c.x, c.y, 11, 0, Math.PI * 2);
            ctx.fillStyle = "#ffffff";
            ctx.fill();
            ctx.beginPath();
            ctx.arc(c.x, c.y, 5, 0, Math.PI * 2);
            ctx.fillStyle = "#0a0d12";
            ctx.fill();
            pilLabel(c.x, c.y - 18, "Titik ketemu", "#ffd23f");
          }
        }

        // Pin tiap orang
        titik.forEach(function (p0, i) {
          var p = pr.ke(p0.lat, p0.lng);
          ctx.beginPath();
          ctx.arc(p.x, p.y, 10, 0, Math.PI * 2);
          ctx.fillStyle = WARNA[i];
          ctx.fill();
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = 2.5;
          ctx.stroke();
          ctx.fillStyle = "#0c0f14";
          ctx.font = "600 11px 'IBM Plex Mono', monospace";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(String(i + 1), p.x, p.y + 0.5);
          pilLabel(p.x, p.y - 16, p0.nama.length > 22 ? p0.nama.slice(0, 21) + "…" : p0.nama);
        });
      }

      /* ---------------- Klik, geser, dan cubit peta ----------------
         Satu penangan untuk dua petanya. Didengar di fase capture, jadi
         klik tetap sampai walau kontrol peta vektor menelan event-nya.
         Di peta vektor geser dan cubit diurus kontrolnya sendiri; di
         peta gambar halaman ini yang menggeser gambarnya. Ketukan yang
         hampir tidak bergerak berarti tambah titik, di keduanya. */

      var penunjuk = new Map();   // pointerId -> {x, y} posisi terakhir
      var tekan = null;           // awal ketukan yang mungkin jadi klik
      var cubit = null;           // {jarak, x, y} cubit dua jari terakhir

      function diKontrol(e) {
        return e.target.closest &&
          e.target.closest(".maplibregl-ctrl, .kontrol-peta, .atribusi-cadangan, .daerah-peta");
      }
      function relatif(e) {
        var kotak = bungkus.getBoundingClientRect();
        return { x: e.clientX - kotak.left, y: e.clientY - kotak.top };
      }
      function keadaanCubit() {
        var p = Array.from(penunjuk.values());
        var kotak = bungkus.getBoundingClientRect();
        return {
          jarak: Math.max(1, Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y)),
          x: (p[0].x + p[1].x) / 2 - kotak.left,
          y: (p[0].y + p[1].y) / 2 - kotak.top
        };
      }

      bungkus.addEventListener("pointerdown", function (e) {
        if (diKontrol(e)) return;
        penunjuk.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (penunjuk.size === 1) {
          tekan = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), sendiri: true };
        } else if (tekan) {
          tekan.sendiri = false;               // jari kedua turun, ini cubit
        }
        if (modeCadangan) {
          try { bungkus.setPointerCapture(e.pointerId); } catch (err) {}
          if (penunjuk.size === 2) cubit = keadaanCubit();
        }
      }, true);

      bungkus.addEventListener("pointermove", function (e) {
        var sebelum = penunjuk.get(e.pointerId);
        if (!sebelum) return;
        penunjuk.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (!modeCadangan || !pandang) return;
        if (penunjuk.size === 1) {
          pandang.x += e.clientX - sebelum.x;
          pandang.y += e.clientY - sebelum.y;
          jepitPandang();
        } else if (penunjuk.size === 2 && cubit) {
          var kini = keadaanCubit();
          pandang.x += kini.x - cubit.x;
          pandang.y += kini.y - cubit.y;
          ubahSkala(pandang.skala * kini.jarak / cubit.jarak, kini.x, kini.y);
          cubit = kini;
        }
      }, true);

      function penunjukLepas(e, batal) {
        penunjuk.delete(e.pointerId);
        if (penunjuk.size < 2) cubit = null;
        if (!tekan || e.pointerId !== tekan.id) return;
        var geser = Math.hypot(e.clientX - tekan.x, e.clientY - tekan.y);
        var lama = performance.now() - tekan.t;
        var sendiri = tekan.sendiri;
        tekan = null;
        if (batal || !sendiri) return;
        if (geser > 10 || lama > 900) return;  // itu geser peta, bukan klik
        var p = relatif(e);
        tambahDariLayar(p.x, p.y);
      }
      bungkus.addEventListener("pointerup", function (e) { penunjukLepas(e, false); }, true);
      bungkus.addEventListener("pointercancel", function (e) { penunjukLepas(e, true); }, true);

      bungkus.addEventListener("wheel", function (e) {
        if (!modeCadangan || !pandang) return;
        e.preventDefault();
        var p = relatif(e);
        ubahSkala(pandang.skala * Math.exp(-e.deltaY * 0.0015), p.x, p.y);
      }, { passive: false });

      document.getElementById("peta-besar").addEventListener("click", function () {
        if (pandang) ubahSkala(pandang.skala * 1.5, bungkus.clientWidth / 2, bungkus.clientHeight / 2);
      });
      document.getElementById("peta-kecil").addEventListener("click", function () {
        if (pandang) ubahSkala(pandang.skala / 1.5, bungkus.clientWidth / 2, bungkus.clientHeight / 2);
      });
      document.getElementById("peta-awal").addEventListener("click", pandangAwal);
      document.getElementById("daerah-peta").addEventListener("click", function (e) {
        var b = e.target.closest("[data-daerah]");
        if (b) pilihDaerah(b.getAttribute("data-daerah"));
      });

      var ukuranTerakhir = null;
      window.addEventListener("resize", function () {
        var w = bungkus.clientWidth, h = bungkus.clientHeight;
        if (modeCadangan && pandang && ukuranTerakhir && w && h) {
          pandang.x += (w - ukuranTerakhir.w) / 2;   // tengah peta tetap di tengah
          pandang.y += (h - ukuranTerakhir.h) / 2;
          jepitPandang();
        }
        if (w && h) ukuranTerakhir = { w: w, h: h };
      });

      async function tambahDariLayar(x, y) {
        var pr = proyeksiKini();
        if (!pr) {
          status("Petanya masih dimuat. Tunggu sebentar, lalu klik lagi.", true);
          return;
        }
        var koor = pr.dari(x, y);
        if (!koor) return;
        if (koor.lat < BATAS.latMin || koor.lat > BATAS.latMax || koor.lng < BATAS.lngMin || koor.lng > BATAS.lngMax) {
          status("Titik itu di luar Jabodetabek. Halaman ini melayani Jakarta, Bogor, Depok, Tangerang, dan Bekasi.", true);
          return;
        }
        try {
          await pastikanData();
        } catch (err) {
          status("Jaringan jalan Jabodetabek belum berhasil dimuat. Periksa koneksi, lalu coba lagi.", true);
          return;
        }
        var tempel = tempelKeJalan(koor.lat, koor.lng);
        if (!tempel || tempel.jarak > 3000) {
          status("Titik itu terlalu jauh dari jaringan jalan utama Jabodetabek yang tersimpan. Klik lebih dekat ke jalan besar.", true);
          return;
        }
        var area = kelurahanTerdekat(koor.lat, koor.lng);
        tambahTitik({
          nama: dataJalan.namaJalan[dataJalan.segNama[tempel.segmen]] || "Titik di peta",
          detail: area ? "Dekat " + area : "Jabodetabek",
          lat: koor.lat, lng: koor.lng
        });
      }

      /* ---------------- Mulai ---------------- */

      // Peta vektor butuh WebGL, worker, dan tile dari jaringan; tampilan
      // yang menolak salah satunya mendarat di sini. Peta gambarnya bukan
      // pajangan: klik, geser, cubit, pin, dan rute jalan sama persis.
      function petaTidakJalan() {
        if (modeCadangan) return;
        modeCadangan = true;
        petaJalan = false;
        document.getElementById("peta").style.display = "none";
        document.getElementById("cadangan").style.display = "block";
        document.getElementById("kontrol-peta").style.display = "flex";
        document.getElementById("daerah-peta").style.display = "flex";
        document.getElementById("chip").style.display = "none";
        document.getElementById("atribusi-cadangan").style.display = "block";
        ukuranTerakhir = { w: bungkus.clientWidth, h: bungkus.clientHeight };
        pandangAwal();
        sesuaikanPandangKeHasil();   // hasil mungkin sudah ada sebelum peta ini tampil
      }

      gambarDaftar();
      status("Memuat jaringan jalan Jabodetabek...");
      var lebarAwal = bungkus.clientWidth || 800;
      var peta = null;
      try {
        peta = MapHelpers.mountMap(document.getElementById("peta"), {
          places: ACUAN,
          baseStyle: "dark",
          center: { lat: -6.24, lng: 106.83 },
          zoom: lebarAwal >= 700 ? 11.3 : lebarAwal >= 450 ? 10.8 : 10.3,
          marker: function () { return '<div class="ref-titik"></div>'; }
        }, petaTidakJalan);
      } catch (e) { petaTidakJalan(); }
      petaJalan = !!peta && !modeCadangan;
      if (!peta) petaTidakJalan();
      // Kalau tile atau workernya menggantung tanpa kabar, penanda acuannya
      // tidak pernah muncul dan peta kosong tidak bisa diklik. Pindah ke
      // peta gambar daripada membiarkan kotak kosong.
      if (petaJalan) {
        setTimeout(function () {
          if (!modeCadangan && bungkus.querySelectorAll(".maplibregl-marker").length < 3) {
            petaTidakJalan();
          }
        }, 12000);
      }
      requestAnimationFrame(gambarKanvas);

      // Contoh 4 titik langsung dihitung begitu snapshot lokal siap,
      // kecuali titiknya sudah diubah selama data dimuat.
      var generasiAwal = generasi;
      pastikanData().then(function () {
        if (generasi === generasiAwal) hitung();
      }).catch(function () {
        status("Jaringan jalan Jabodetabek belum berhasil dimuat. Periksa koneksi, lalu coba lagi.", true);
      });
