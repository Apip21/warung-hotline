#!/usr/bin/env node
/**
 * llm-live-proof.mjs — bukti model Gemini ASLI menjawab dengan prompt
 * produksi (prompts/system-id.txt + data/catalog.json).
 *
 * Cara kerja: membangun prompt teks dari file prompt + katalog yang sama
 * persis dengan yang dipakai server, lalu menjalankannya lewat
 * `python3 ~/workspace/dialectica/gemini_provider.py` sebagai child process
 * (prompt lewat stdin, jawaban lewat stdout).
 *
 * Skrip ini TIDAK membaca/menulis API key apa pun — provider script yang
 * mengurus kredensial (connector custom.gemini). Kalau provider script
 * gagal, errornya dicatat apa adanya di log dan skrip exit non-zero —
 * jangan klaim sukses tanpa bukti.
 *
 * Jalankan:  npm run test:live-llm
 * Log: test/evidence/llm-live-2026-12-03.log
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PROVIDER = '/home/hatch/workspace/dialectica/gemini_provider.py';
const LOG_PATH = path.join(ROOT, 'test', 'evidence', 'llm-live-2026-12-03.log');

const lines = [];
function log(...args) {
  const line = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
  lines.push(line);
  console.log(line);
}

function runProvider(prompt, label) {
  log(`\n--- ${label} ---`);
  log('[prompt yang dikirim ke provider]');
  log(prompt);
  const res = spawnSync('python3', [PROVIDER], {
    input: prompt,
    encoding: 'utf8',
    timeout: 120_000,
    maxBuffer: 10 * 1024 * 1024,
  });
  log('[provider exit code]', String(res.status));
  if (res.error) log('[provider spawn error]', String(res.error));
  if (res.stderr) log('[provider stderr]', res.stderr.trim().slice(0, 2000));
  const out = (res.stdout || '').trim();
  log('[jawaban model]');
  log(out || '(KOSONG)');
  return { ok: res.status === 0 && out.length > 0, out, status: res.status };
}

function main() {
  const t0 = new Date();
  log(`=== llm-live-proof ${t0.toISOString()} ===`);
  log('Model: gemini-3-flash-preview (via dialectica/gemini_provider.py, connector custom.gemini)');
  log('Prompt sistem: prompts/system-id.txt (file yang sama dengan server)');
  log('Katalog: data/catalog.json');

  const systemPrompt = fs.readFileSync(path.join(ROOT, 'prompts', 'system-id.txt'), 'utf8').trim();
  const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'catalog.json'), 'utf8'));
  const products = catalog.products || catalog;
  const catalogText = products
    .map((p) => `- ${p.name}: Rp${Number(p.price_launching).toLocaleString('id-ID')} (launching, normal Rp${Number(p.price_normal).toLocaleString('id-ID')}) — ${p.url}`)
    .join('\n');

  const base = `${systemPrompt}\n\nKatalog toko:\n${catalogText}`;

  // Giliran 1: tanya harga.
  const r1 = runProvider(
    `${base}\n\nPercakapan:\nPelanggan: Paket Praktik AI Agent harganya berapa?\nPegawai:`,
    'GILIRAN 1 — tanya harga'
  );

  // Giliran 2: pemesanan (dengan konteks giliran 1).
  const r2 = runProvider(
    `${base}\n\nPercakapan:\nPelanggan: Paket Praktik AI Agent harganya berapa?\nPegawai: ${r1.out || '(tidak ada jawaban)'}\nPelanggan: Saya mau pesan satu, nama saya Budi.\nPegawai:`,
    'GILIRAN 2 — pesan satu, nama Budi'
  );

  log('\n=== HASIL ===');
  const priceOk = r1.ok && r1.out.includes('99.000');
  log('Giliran 1 — jawaban model mengandung Rp99.000:', priceOk ? 'YA' : 'TIDAK');
  log('Giliran 2 — model menjawab (bukan error):', r2.ok ? 'YA' : 'TIDAK');
  const pass = priceOk && r2.ok;
  log(pass ? 'LLM-LIVE: LOLOS' : 'LLM-LIVE: GAGAL / TIDAK TERBUKTI — lihat log di atas apa adanya');
  fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
  fs.writeFileSync(LOG_PATH, lines.join('\n') + '\n', 'utf8');
  log('Log lengkap tersimpan di test/evidence/llm-live-2026-12-03.log');
  process.exit(pass ? 0 : 1);
}

main();
