'use strict';

/**
 * Warung Hotline — server Conversation Relay (Twilio Voice AI Hackathon, Track 1).
 *
 * Alur: Penelepon -> nomor Twilio -> POST /voice (TwiML ConversationRelay)
 *   -> Twilio buka WebSocket wss://<host>/ws/conversation-relay
 *   -> Twilio kirim setup/prompt/interrupt/dtmf/error/info (JSON teks)
 *   -> server panggil LLM, kirim balasan sebagai pesan {"type":"text",...}
 *   -> order selesai: server kirim {"type":"end","handoffData":"order-confirmed"}
 *   -> Twilio POST /connect-action -> server balas <Hangup/>
 *
 * Sapaan awal: diandalkan dari welcomeGreeting di TwiML (bukan dari server),
 * supaya penelepon tidak mendengar sapaan ganda.
 *
 * Penanda order internal: LLM diminta (lihat prompts/system-id.txt) mengakhiri
 * jawaban konfirmasi dengan baris "[ORDER] nama | produk | jumlah | total".
 * Baris itu TIDAK diucapkan — server memotongnya sebelum mengirim text ke
 * Twilio, lalu menyimpan order ke data/orders.json dan mengirim pesan "end".
 *
 * Interupsi: saat pesan "interrupt" masuk, riwayat asisten terakhir dipotong
 * pada `utteranceUntilInterrupt` (teks yang sempat terucap sebelum dipotong),
 * supaya riwayat LLM sama dengan yang benar-benar didengar penelepon.
 * Implementasi sederhana: isi pesan asisten terakhir diganti dengan teks
 * yang terpotong itu; prompt berikutnya yang masuk memicu jawaban baru.
 */
require('dotenv').config();
const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const twilio = require('twilio');

const { chat, FALLBACK_REPLY } = require('./llm');
const { loadCatalog, catalogSummary } = require('./catalog');
const { saveOrder } = require('./orders');
const { buildVoiceTwiml, buildHangupTwiml, publicHost } = require('./twiml');

const PORT = parseInt(process.env.PORT || '3000', 10);
const SYSTEM_PROMPT_PATH = path.join(__dirname, '..', 'prompts', 'system-id.txt');

// Prompt sistem dibaca dari file saat start (bukan hardcode di JS) supaya
// tes LLM memakai prompt yang sama persis dengan server produksi.
const SYSTEM_PROMPT = fs.readFileSync(SYSTEM_PROMPT_PATH, 'utf8').trim();
const CATALOG = loadCatalog();

const app = express();
app.use(express.urlencoded({ extended: false }));
app.use(express.json());

// --- Sesi percakapan per sessionId -----------------------------------------
const sessions = new Map(); // sessionId -> { callSid, from, to, history: [] }

function getSession(sessionId) {
  if (!sessions.has(sessionId)) {
    sessions.set(sessionId, { sessionId, history: [] });
  }
  return sessions.get(sessionId);
}

// --- HTTP endpoints ---------------------------------------------------------
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'warung-hotline',
    llmProvider: process.env.LLM_PROVIDER || 'gemini',
    products: (Array.isArray(CATALOG) ? CATALOG : (CATALOG.products || [])).filter((p) => p.id).length,
    time: new Date().toISOString(),
  });
});

app.post('/voice', (req, res) => {
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  if (authToken) {
    // Validasi X-Twilio-Signature (webhook Twilio biasa).
    const signature = req.headers['x-twilio-signature'] || '';
    const url = `https://${publicHost()}/voice`;
    const valid = twilio.validateRequest(authToken, signature, url, req.body || {});
    if (!valid) {
      console.warn('[voice] X-Twilio-Signature tidak valid — tolak.');
      return res.status(403).send('Forbidden');
    }
  } else {
    console.warn('[voice] TWILIO_AUTH_TOKEN tidak diisi — lewati validasi signature (mode dev).');
  }
  res.type('text/xml').send(buildVoiceTwiml());
});

app.post('/connect-action', (req, res) => {
  // Twilio memanggil ini setelah sesi Conversation Relay berakhir.
  // SessionStatus=ended (server kirim "end") -> tutup telepon.
  // Status lain (completed/failed) -> tutup juga (v1 sederhana, tidak ada
  // transfer ke manusia). Didokumentasikan; Dial bisa ditambahkan nanti.
  const status = req.body && req.body.SessionStatus;
  console.log(`[connect-action] SessionStatus=${status} CallSid=${req.body && req.body.CallSid}`);
  res.type('text/xml').send(buildHangupTwiml());
});

// --- WebSocket: Conversation Relay ------------------------------------------
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws/conversation-relay' });

wss.on('connection', (ws, req) => {
  // Validasi handshake WebSocket bila Auth Token tersedia (sesuai docs
  // onboarding Conversation Relay). Mode dev tanpa token: lanjut + warning.
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  if (authToken) {
    const signature = req.headers['x-twilio-signature'] || '';
    const url = `wss://${publicHost()}/ws/conversation-relay`;
    if (!twilio.validateRequest(authToken, signature, url, {})) {
      console.warn('[ws] X-Twilio-Signature handshake tidak valid — tutup koneksi.');
      ws.close(1008, 'Invalid signature');
      return;
    }
  } else {
    console.warn('[ws] TWILIO_AUTH_TOKEN tidak diisi — lewati validasi signature handshake (mode dev).');
  }

  let sessionId = null;

  ws.on('message', async (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch (e) {
      console.error('[ws] pesan bukan JSON, abaikan:', raw.toString().slice(0, 200));
      return;
    }

    try {
      switch (msg.type) {
        case 'setup': {
          sessionId = msg.sessionId;
          const s = getSession(sessionId);
          Object.assign(s, {
            callSid: msg.callSid,
            from: msg.from,
            to: msg.to,
            direction: msg.direction,
          });
          console.log(`[ws] setup session=${sessionId} call=${msg.callSid} from=${msg.from} to=${msg.to}`);
          // Sapaan awal diandalkan dari welcomeGreeting TwiML — jangan double-sapa.
          break;
        }

        case 'prompt': {
          if (!msg.last) break; // abaikan prompt parsial (partialPrompts=false)
          if (!sessionId) sessionId = `local-${Date.now()}`;
          const s = getSession(sessionId);
          const userText = (msg.voicePrompt || '').trim();
          if (!userText) break;
          console.log(`[ws] prompt (${sessionId}): ${userText}`);
          s.history.push({ role: 'user', content: userText });

          let reply;
          try {
            reply = await chat({
              systemPrompt: SYSTEM_PROMPT + '\n\nKatalog toko:\n' + catalogSummary(),
              history: s.history.slice(0, -1),
              userText,
            });
          } catch (e) {
            // Tahan 429 / error provider: balas sopan, jangan crash.
            console.error(`[ws] LLM error (status ${e.status || '?'}): ${e.message}`);
            reply = FALLBACK_REPLY;
          }

          // Deteksi + strip penanda order internal "[ORDER] nama | produk | jumlah | total".
          const order = parseOrderMarker(reply);
          const spoken = stripOrderMarker(reply).trim();
          s.history.push({ role: 'assistant', content: spoken });

          ws.send(JSON.stringify({ type: 'text', token: spoken, last: true, lang: 'id-ID' }));

          if (order) {
            const record = saveOrder({
              ...order,
              callSid: s.callSid || null,
              sessionId,
              from: s.from || null,
            });
            console.log(`[ws] order tersimpan: ${record.id} — ${order.name} x${order.quantity} ${order.product} = ${order.total}`);
            ws.send(JSON.stringify({ type: 'end', handoffData: 'order-confirmed' }));
          }
          break;
        }

        case 'interrupt': {
          // Potong riwayat asisten pada teks yang sempat terucap.
          if (sessionId) {
            const s = getSession(sessionId);
            const spoken = (msg.utteranceUntilInterrupt || '').trim();
            for (let i = s.history.length - 1; i >= 0; i--) {
              if (s.history[i].role === 'assistant') {
                s.history[i].content = spoken || '(terpotong sebelum selesai)';
                break;
              }
            }
            console.log(`[ws] interrupt (${sessionId}): dipotong pada "${spoken.slice(0, 80)}"`);
          }
          break;
        }

        case 'dtmf': {
          console.log(`[ws] dtmf (${sessionId || '?'}): digit=${msg.digit}`);
          break;
        }

        case 'info': {
          console.log(`[ws] info (${sessionId || '?'}): ${JSON.stringify(msg).slice(0, 300)}`);
          break;
        }

        case 'error': {
          console.error(`[ws] relay error (${sessionId || '?'}): ${msg.description || JSON.stringify(msg)}`);
          break;
        }

        default: {
          console.log(`[ws] pesan tidak dikenal (${sessionId || '?'}): type=${msg.type}`);
          break;
        }
      }
    } catch (e) {
      console.error('[ws] handler error:', e);
      try {
        ws.send(JSON.stringify({ type: 'text', token: FALLBACK_REPLY, last: true, lang: 'id-ID' }));
      } catch { /* koneksi sudah tutup */ }
    }
  });

  ws.on('close', () => {
    console.log(`[ws] koneksi tutup (session=${sessionId || '?'})`);
  });
  ws.on('error', (e) => console.error('[ws] socket error:', e.message));
});

// --- Penanda order internal --------------------------------------------------
function parseOrderMarker(reply) {
  const m = reply.match(/^\[ORDER\]\s*(.+)$/m);
  if (!m) return null;
  const parts = m[1].split('|').map((p) => p.trim());
  if (parts.length < 4) return null;
  const [name, product, qtyRaw, totalRaw] = parts;
  const quantity = parseInt(qtyRaw, 10);
  const total = parseInt(String(totalRaw).replace(/[^0-9]/g, ''), 10);
  if (!name || !product || !Number.isFinite(quantity) || !Number.isFinite(total)) return null;
  const productEntry = (Array.isArray(CATALOG) ? CATALOG : (CATALOG.products || [])).find(
    (p) => p.name && p.name.toLowerCase() === product.toLowerCase()
  );
  return {
    name,
    product,
    productId: productEntry ? productEntry.id : null,
    quantity,
    total,
    currency: 'IDR',
  };
}

function stripOrderMarker(reply) {
  return reply.replace(/^\[ORDER\].*$/m, '').trim();
}

server.listen(PORT, () => {
  console.log(`Warung Hotline jalan di port ${PORT} (LLM_PROVIDER=${process.env.LLM_PROVIDER || 'gemini'})`);
  console.log(`  GET  http://localhost:${PORT}/health`);
  console.log(`  POST http://localhost:${PORT}/voice`);
  console.log(`  WS   ws://localhost:${PORT}/ws/conversation-relay`);
});

module.exports = { app, server, parseOrderMarker, stripOrderMarker };
