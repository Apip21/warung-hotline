# Warung Hotline

Agen suara Bahasa Indonesia untuk toko kecil — penelepon bertanya harga, memesan barang, dan agen mencatat order — lewat telepon biasa.

**Entri Track 1 (The Voice AI Agent), Twilio Voice AI Hackathon.**
Deadline submit: **26 Jan 2027 08:00 WIB** (25 Jan 2027 17:00 PT).
Repo publik + lisensi MIT. Video demo <3 menit (YouTube publik) dan nomor telepon yang bisa dihubungi juri masih harus dibuat sebelum submit (lihat [Yang belum terverifikasi](#yang-belum-terverifikasi--tertunda)).

## Cara kerja (demo 1 panggilan)

1. Pelanggan menelepon nomor Twilio toko.
2. Twilio menjawab dengan TwiML `POST /voice` → `<Connect><ConversationRelay url="wss://…/ws/conversation-relay" language="id-ID" …/></Connect>`.
3. Twilio yang mengurus STT + TTS Bahasa Indonesia; server ini hanya bertukar **teks JSON** dengan Twilio lewat WebSocket dan memanggil LLM.
4. Pelanggan: *"Paket Praktik AI Agent harganya berapa?"* → agen menjawab harga launching **Rp99.000** (normal Rp199.000).
5. Pelanggan memesan → agen menanyakan nama, produk, jumlah → membacakan ringkasan untuk konfirmasi.
6. Pelanggan mengonfirmasi (*"Ya, betul"*) → agen mengucap terima kasih, order tersimpan di `data/orders.json`, server mengirim `{"type":"end","handoffData":"order-confirmed"}` dan Twilio menutup panggilan lewat `POST /connect-action` (`<Hangup/>`).

## Arsitektur

```
Penelepon --PSTN--> Nomor Twilio --POST /voice--> TwiML ConversationRelay
  Twilio --wss--> /ws/conversation-relay (server ini, Express + ws)
  Server --REST--> LLM (Gemini default; Dahl opsional, UNTESTED)
  Server --tulis--> data/orders.json
```

| File | Peran |
|---|---|
| `src/server.js` | Entrypoint: Express + HTTP + WebSocketServer di `/ws/conversation-relay`; endpoint `/health`, `/voice`, `/connect-action`; handler pesan `setup`/`prompt`/`interrupt`/`dtmf`/`error`/`info`; deteksi + strip penanda `[ORDER]`; tahan 429 (balas sopan, jangan crash). |
| `src/llm.js` | Klien LLM: `chat({systemPrompt, history, userText})`. Provider `gemini` / `dahl` / `stub`. |
| `src/twiml.js` | Membangun TwiML `/voice` (ConversationRelay `id-ID`) dan `<Hangup/>`. |
| `src/catalog.js` | Muat `data/catalog.json`. |
| `src/orders.js` | Simpan order ke `data/orders.json` (append JSON array). |
| `prompts/system-id.txt` | Instruksi sistem LLM Bahasa Indonesia. Dibaca server saat start (bukan hardcode di JS) supaya tes LLM memakai prompt yang sama persis. |
| `data/catalog.json` | Katalog produk (1 produk; harga **BELUM terverifikasi live** — lihat bawah). |
| `test/mock-relay-client.mjs` | Client WebSocket yang mensimulasikan Twilio (tes `npm test`). |
| `test/llm-live-proof.mjs` | Bukti model Gemini asli menjawab dengan prompt produksi (`npm run test:live-llm`). |

## LLM — tiga provider

| Provider | Status | Keterangan |
|---|---|---|
| `gemini` (default) | **TERUJI** | Google Gemini, model `gemini-3-flash-preview`, via REST `POST https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:generateContent`, header `X-Goog-Api-Key` dari env `GEMINI_API_KEY`. Diuji nyata 3 Des 2026: menjawab Bahasa Indonesia fasih, harga katalog benar (bukti: `test/evidence/llm-live-2026-12-03.log`). |
| `dahl` | **UNTESTED** | Dahl Inference (akun dibuat user dari HP 3 Des 2026, 100M token gratis), OpenAI-compatible `POST {DAHL_BASE_URL}/chat/completions` dengan header `Authorization: Bearer {DAHL_API_KEY}`. Model dari env `DAHL_MODEL` — **wajib diisi dari dashboard Dahl, jangan tebak nama model**. Belum pernah diuji di environment ini karena tidak ada key untuk dites; diuji nanti saat deploy dengan key user. |
| `stub` | Test-only | Jawaban deterministik Bahasa Indonesia dari pola sederhana, tanpa network dan tanpa key. Hanya untuk tes lokal (`npm test`). |

**Default tetap Gemini** karena itu satu-satunya provider yang teruji di environment ini.

**AgentRouter TIDAK dipakai**: test call nyata 3 Des 2026 mengembalikan HTTP 401 *"unauthorized client detected"* — client generik ditolak. Jangan pakai AgentRouter, jangan spoof identitas client apa pun.

**Beralih ke Dahl saat deploy:** set di environment deployment (bukan di file yang di-commit):
```
LLM_PROVIDER=dahl
DAHL_API_KEY=<key dari file .txt di HP user — jangan pernah ditulis di repo/chat>
DAHL_BASE_URL=https://inference.dahl.global/v1
DAHL_MODEL=<isi dari dashboard Dahl>
```
Lalu uji satu panggilan: tanya harga, pesan, konfirmasi, dan cek `data/orders.json`. Bila Dahl error/429, server membalas sopan *"Maaf, sistem sedang sibuk, coba lagi sebentar lagi"* dan tidak crash — tapi order tidak akan tercatat sampai LLM menjawab normal.

**Tahan 429 (kuota free-tier):** kalau Gemini/Dahl mengembalikan 429 atau error lain, server menangkapnya dan membalas sopan Bahasa Indonesia, lalu sesi lanjut. Tidak ada retry otomatis yang membakar kuota.

## Setup

```bash
git clone https://github.com/Apip21/warung-hotline.git
cd warung-hotline
npm install
cp .env.example .env   # lalu isi GEMINI_API_KEY (dan TWILIO_AUTH_TOKEN bila ada)
```

### `.env`

| Variabel | Wajib? | Keterangan |
|---|---|---|
| `PORT` | Tidak (default 3000) | Port server lokal. |
| `PUBLIC_BASE_URL` | Saat live | Host publik **tanpa skema**, mis. `xxxx.ngrok-free.app`. Dipakai membangun `wss://…/ws/conversation-relay` dan `https://…/connect-action`. Kosong = `localhost:3000` (tes lokal saja). |
| `TWILIO_ACCOUNT_SID` | Tidak untuk lokal | Isi dari Twilio Console (Account Info) — nilai asli tidak ditulis di repo karena GitHub Push Protection menolak pola `AC...`. |
| `TWILIO_AUTH_TOKEN` | Saat live | Ambil dari Twilio Console. **Jangan pernah ditulis di file yang di-commit, jangan dibagikan di chat.** Kosong = mode dev: validasi `X-Twilio-Signature` dilewati + warning di log. |
| `LLM_PROVIDER` | Tidak (default `gemini`) | `gemini` / `dahl` / `stub`. |
| `GEMINI_API_KEY` | Bila `LLM_PROVIDER=gemini` | Google AI Studio key (free tier). |
| `DAHL_API_KEY` | Bila `LLM_PROVIDER=dahl` | Key Dahl user (file .txt di HP). Hanya di environment deployment. |
| `DAHL_BASE_URL` | Tidak (default `https://inference.dahl.global/v1`) | Base URL OpenAI-compatible Dahl. |
| `DAHL_MODEL` | Bila `LLM_PROVIDER=dahl` | Isi dari dashboard Dahl. Jangan tebak. |

Semua secret hanya via environment variable, tidak pernah di file yang di-commit (`.env`, `data/orders.json`, `*.log` ada di `.gitignore`).

## Menjalankan lokal

```bash
npm start
# GET http://localhost:3000/health  -> {"status":"ok", ...}
```

## Tes lokal

```bash
npm test              # mock-call dengan LLM stub (wajib lolos sebelum klaim apa pun)
npm run test:live-llm # bukti Gemini asli dengan prompt produksi (butuh akses provider Gemini environment ini)
```

**Mock-call** (`test/mock-relay-client.mjs`): mensimulasikan Twilio — `setup` (from `+6282317439410`), lalu 3 prompt: tanya harga → pesan satu atas nama Budi → konfirmasi "Ya, betul". Verifikasi: (a) balasan mengandung `99.000`, (b) `data/orders.json` berisi 1 order (Budi, Paket Praktik AI Agent, 1, total 99000), (c) server mengirim `end`/`order-confirmed`. Log: `test/evidence/mock-call-2026-12-03.log`.

**LLM-live** (`test/llm-live-proof.mjs`): membaca `prompts/system-id.txt` + `data/catalog.json` lalu menguji model Gemini asli lewat `python3 ~/workspace/dialectica/gemini_provider.py` sebagai child process (prompt via stdin, jawaban via stdout). Skrip ini **tidak membaca/menulis API key apa pun** — provider script yang mengurus kredensial. Kalau provider gagal, errornya dicatat apa adanya di log. Log: `test/evidence/llm-live-2026-12-03.log`.

## Deploy (contoh generik — belum dites)

Server butuh URL publik `https://` + `wss://` agar Twilio bisa menjangkaunya.

**Opsi A — ngrok (dev/tes panggilan):**
```bash
npm start
ngrok http 3000   # salin host, mis. xxxx.ngrok-free.app
# .env: PUBLIC_BASE_URL=xxxx.ngrok-free.app, lalu restart server
```

**Opsi B — Render / Railway (generik, belum dites untuk repo ini):** deploy dari repo GitHub ini, set environment variables di dashboard layanan (termasuk `GEMINI_API_KEY` atau `DAHL_API_KEY` + `DAHL_MODEL`, `TWILIO_AUTH_TOKEN`, `PUBLIC_BASE_URL=<host layanan>`), lalu jalankan `npm start`. Pastikan layanan mengekspos WebSocket (`/ws/conversation-relay`) — bila platform mematikan koneksi idle, panggilan bisa putus.

Setelah deploy, verifikasi dari luar: `curl https://<host>/health` harus mengembalikan `{"status":"ok", ...}`.

## Alur demo panggilan (setelah deploy + nomor aktif)

1. **Terima AI/ML Addendum** di Twilio Console: Voice → Settings → Privacy & Security (wajib — tanpa ini Conversation Relay tidak jalan).
2. **Buat TwiML App** dengan Voice URL `https://<host>/voice`.
3. **Klaim nomor telepon trial** di Console dan arahkan ke TwiML App. Nomor trial hanya bisa menerima/menelepon nomor terverifikasi (maks. 5) dan hanya domestik — juri hackathon tidak bisa menelepon nomor trial bila nomornya belum diverifikasi. Untuk demo juri kemungkinan perlu upgrade akun + nomor sendiri, atau demo via rekaman. **Ini risiko terbesar jalur demo.**
4. Telepon nomor itu dari nomor terverifikasi → sapa agen, tanya harga, pesan, konfirmasi → cek `data/orders.json` di server.
5. Hemat menit trial: total hanya **75 menit Voice** untuk seluruh trial 30 hari (akun dibuat 3 Des 2026, kedaluwarsa ~2 Jan 2027 — sebelum deadline hackathon 26 Jan 2027 bila tidak di-upgrade).

### Kode promo $25

Sudah **diminta user 3 Des 2026 ~16:41 WIB** via form (jawaban terekam). Balasan dikirim via email dari `credits@devpost.com` (cek spam), proses s.d. 3 hari kerja, kemungkinan ada verifikasi identitas via Didit. Kode kedaluwarsa **25 Jan 2027 17:00 PT**. Setelah kode diterima, tukarkan di akun Twilio sesuai instruksi email tersebut sebelum kedaluwarsa.

## Mekanisme order (penanda internal)

LLM diminta mengakhiri jawaban konfirmasi dengan baris:
```
[ORDER] nama | produk | jumlah | total
```
Baris itu **tidak diucapkan**: server memotongnya dari teks yang dikirim ke Twilio (`stripOrderMarker`), mem-parse-nya (`parseOrderMarker`), menyimpan order ke `data/orders.json`, lalu mengirim `{"type":"end","handoffData":"order-confirmed"}`. Twilio lalu memanggil `POST /connect-action` (dengan `SessionStatus=ended`) dan server membalas `<Hangup/>`.

## Detail protokol yang dipakai

- Sapaan awal diandalkan dari `welcomeGreeting` di TwiML — server tidak mengirim sapaan sendiri, supaya tidak double-sapa.
- Hanya prompt dengan `last=true` yang diproses (prompt parsial diabaikan).
- `interrupt`: riwayat asisten terakhir dipotong pada `utteranceUntilInterrupt` (teks yang sempat terucap sebelum dipotong), supaya riwayat LLM sama dengan yang didengar penelepon. Prompt berikutnya yang masuk memicu jawaban baru.
- `dtmf`: digit di-log saja (v1 tidak ada menu telepon).
- `/connect-action`: semua status (`ended`/`completed`/`failed`) dibalas `<Hangup/>` — v1 sederhana, tidak ada transfer ke manusia (`<Dial>` bisa ditambahkan nanti).
- **Voice tidak di-hardcode**: nama voice `id-ID` spesifik (mis. `id-ID-Standard-A`) belum terverifikasi dari docs Twilio — `voice` dibiarkan kosong supaya provider memakai voice default `id-ID`-nya (ElevenLabs default `1k39YpzqXZn52BgyLyGO` menurut tabel default voice Twilio). Mengisi `voice` yang salah membuat sesi gagal (error 64101/64106). Provider ditulis eksplisit sesuai riset: STT Deepgram `nova-3-general`, TTS ElevenLabs.

## Katalog — BELUM terverifikasi live

`data/catalog.json` berisi 1 produk, **Paket Praktik AI Agent — Rp99.000 launching / Rp199.000 normal** (https://lynk.id/apip21021980/p9rlqzwkz0yw), dari catatan toko 24 Nov 2026. **Harga ini BELUM terverifikasi live pada 3 Des 2026**: halaman Lynk.id me-render JS sehingga fetch teks hanya mendapat boilerplate (tanpa nama produk/harga). Verifikasi ulang di `lynk.id/apip21021980` (live browser atau konfirmasi pemilik toko) sebelum demo/submit. Field `_note` di `data/catalog.json` mencatat hal ini.

## Yang belum terverifikasi / tertunda

- [ ] Nomor telepon trial Twilio belum diklaim.
- [ ] Kode promo $25: diminta 3 Des 2026, menunggu email balasan dari `credits@devpost.com` (s.d. 3 hari kerja).
- [ ] Provider Dahl: **UNTESTED** — belum ada key untuk dites di sini; uji saat deploy dengan key user.
- [ ] Deploy `wss://` publik (ngrok/Render/Railway): belum dilakukan, langkah di atas generik dan belum dites untuk repo ini.
- [ ] Tes panggilan nyata (Twilio → server → LLM → TTS): belum dilakukan. Termasuk bukti apakah Conversation Relay jalan di akun trial (docs resmi tidak menyatakan larangan maupun izin eksplisit).
- [ ] Katalog Lynk.id: harga belum terverifikasi live (lihat atas).
- [ ] Video demo <3 menit + submit Devpost: belum dibuat (butuh rekaman panggilan nyata + upload YouTube dari HP user).

Riset lengkap: `../CONVERSATION-RELAY-RESEARCH.md`, `../CATALOG-VERIFICATION.md`, `../RESEARCH.md` (di folder `twilio-hackathon`, bukan bagian repo ini).

## Lisensi

MIT — Copyright 2026 Apip Kusmawan. Lihat `LICENSE`.
