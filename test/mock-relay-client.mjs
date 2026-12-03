#!/usr/bin/env node
/**
 * mock-relay-client.mjs — mensimulasikan Twilio Conversation Relay.
 *
 * Menjalankan server (LLM_PROVIDER=stub) sebagai child process, lalu:
 *  1. connect ws://localhost:3000/ws/conversation-relay
 *  2. kirim setup (callSid CAxxxx, from +6282317439410, direction inbound)
 *  3. prompt "Halo, Paket Praktik AI Agent harganya berapa?"
 *  4. prompt "Saya mau pesan satu, nama saya Budi"
 *  5. prompt "Ya, betul"
 * Verifikasi:
 *  (a) balasan mengandung harga 99.000
 *  (b) data/orders.json berisi 1 order (Budi, Paket Praktik AI Agent, 1, total 99000)
 *  (c) server mengirim pesan end/handoff (order-confirmed)
 *
 * Jalankan:  npm test
 * Log lengkap juga ditulis ke test/evidence/mock-call-2026-12-03.log
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PORT = process.env.TEST_PORT || '3000';
const WS_URL = `ws://localhost:${PORT}/ws/conversation-relay`;
const ORDERS_PATH = path.join(ROOT, 'data', 'orders.json');
const LOG_PATH = path.join(ROOT, 'test', 'evidence', 'mock-call-2026-12-03.log');

const lines = [];
function log(...args) {
  const line = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
  lines.push(line);
  console.log(line);
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function waitHealth(timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const res = await fetch(`http://localhost:${PORT}/health`);
      if (res.ok) { log('[test] /health OK:', JSON.stringify(await res.json())); return; }
    } catch { /* belum nyala */ }
    await sleep(500);
  }
  throw new Error('server tidak menjawab /health dalam 15 detik');
}

async function main() {
  const t0 = new Date();
  log(`=== mock-relay-client ${t0.toISOString()} (LLM_PROVIDER=stub, port ${PORT}) ===`);

  // Backup + reset orders.json supaya hasil tes deterministik.
  const backup = fs.existsSync(ORDERS_PATH) ? fs.readFileSync(ORDERS_PATH, 'utf8') : null;
  fs.writeFileSync(ORDERS_PATH, '[]', 'utf8');

  const server = spawn('node', ['src/server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT, LLM_PROVIDER: 'stub' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => process.stdout.write('[server] ' + d));
  server.stderr.on('data', (d) => process.stderr.write('[server:err] ' + d));

  const results = { priceInReply: false, orderSaved: false, endReceived: false };
  const replies = [];
  let endHandoff = null;

  try {
    await waitHealth();

    const ws = new WebSocket(WS_URL);
    await new Promise((resolve, reject) => {
      ws.on('open', resolve);
      ws.on('error', reject);
      setTimeout(() => reject(new Error('WS connect timeout')), 10000);
    });
    log('[test] WS terhubung ke', WS_URL);

    let currentResolve = null;
    let currentText = '';
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      log('[test] <- server:', JSON.stringify(msg));
      if (msg.type === 'text') {
        currentText += msg.token || '';
        if (msg.last && currentResolve) {
          const done = currentResolve;
          currentResolve = null;
          done(currentText);
          currentText = '';
        }
      } else if (msg.type === 'end') {
        endHandoff = msg.handoffData;
        results.endReceived = true;
        log('[test] server mengirim end, handoffData=', JSON.stringify(endHandoff));
      }
    });

    function ask(text) {
      return new Promise((resolve, reject) => {
        currentText = '';
        currentResolve = resolve;
        ws.send(JSON.stringify({ type: 'prompt', voicePrompt: text, lang: 'id-ID', last: true }));
        log('[test] -> prompt:', text);
        setTimeout(() => reject(new Error('timeout menunggu balasan untuk: ' + text)), 15000);
      });
    }

    ws.send(JSON.stringify({
      type: 'setup',
      sessionId: 'VXmock00000000000000000000000000001',
      accountSid: 'ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
      callSid: 'CAxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
      from: '+6282317439410',
      to: '+1xxxxxxxxxx',
      direction: 'inbound',
      callType: 'PSTN',
      callStatus: 'RINGING',
    }));
    log('[test] -> setup terkirim');
    await sleep(300);

    const r1 = await ask('Halo, Paket Praktik AI Agent harganya berapa?');
    replies.push(r1);
    log('[test] balasan 1:', r1);
    if (r1.includes('99.000')) results.priceInReply = true;

    const r2 = await ask('Saya mau pesan satu, nama saya Budi');
    replies.push(r2);
    log('[test] balasan 2:', r2);

    const r3 = await ask('Ya, betul');
    replies.push(r3);
    log('[test] balasan 3:', r3);
    await sleep(500); // beri waktu server kirim end + tulis orders.json

    // (b) cek orders.json
    const orders = JSON.parse(fs.readFileSync(ORDERS_PATH, 'utf8'));
    log('[test] orders.json:', JSON.stringify(orders, null, 2));
    const ok = orders.find((o) =>
      o.name === 'Budi' && o.product === 'Paket Praktik AI Agent' &&
      o.quantity === 1 && o.total === 99000);
    results.orderSaved = Boolean(ok);

    ws.close();
  } finally {
    server.kill('SIGTERM');
    await sleep(500);
    // Kembalikan orders.json seperti sebelum tes (tes tidak meninggalkan state).
    if (backup === null) fs.rmSync(ORDERS_PATH, { force: true });
    else fs.writeFileSync(ORDERS_PATH, backup, 'utf8');
  }

  log('=== HASIL ===');
  log('(a) balasan mengandung harga 99.000:', results.priceInReply ? 'LOLOS' : 'GAGAL');
  log('(b) orders.json berisi order Budi x1 total 99000:', results.orderSaved ? 'LOLOS' : 'GAGAL');
  log('(c) server mengirim end/handoff:', results.endReceived ? `LOLOS (${endHandoff})` : 'GAGAL');
  const pass = results.priceInReply && results.orderSaved && results.endReceived;
  log(pass ? 'MOCK-CALL: LOLOS (3/3)' : 'MOCK-CALL: GAGAL');
  fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
  fs.writeFileSync(LOG_PATH, lines.join('\n') + '\n', 'utf8');
  log('Log lengkap tersimpan di test/evidence/mock-call-2026-12-03.log');
  process.exit(pass ? 0 : 1);
}

main().catch((e) => {
  console.error('[test] FATAL:', e);
  lines.push('[test] FATAL: ' + (e && e.stack ? e.stack : String(e)));
  fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
  fs.writeFileSync(LOG_PATH, lines.join('\n') + '\n', 'utf8');
  process.exit(1);
});
