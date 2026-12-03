/**
 * llm.js — klien LLM untuk Warung Hotline.
 *
 * Provider (env LLM_PROVIDER, default "gemini"):
 *  - "gemini" (DEFAULT, TERUJI): Google Gemini, model gemini-3-flash-preview,
 *    via REST POST https://generativelanguage.googleapis.com/v1beta/models/
 *    gemini-3-flash-preview:generateContent, header X-Goog-Api-Key dari
 *    env GEMINI_API_KEY. Terbukti menjawab Bahasa Indonesia fasih dan harga
 *    katalog benar (diuji nyata 3 Des 2026).
 *  - "dahl" (UNTESTED): Dahl Inference, OpenAI-compatible chat completions
 *    POST {DAHL_BASE_URL}/chat/completions, header Authorization: Bearer
 *    {DAHL_API_KEY}. Model dari env DAHL_MODEL (wajib diisi user dari
 *    dashboard Dahl — JANGAN tebak nama model). Belum pernah diuji di sini
 *    karena tidak ada key untuk dites; uji nanti saat deploy dengan key user.
 *  - "stub" (TEST-ONLY): jawaban deterministik Bahasa Indonesia dari pola
 *    sederhana, tanpa network dan tanpa key. Hanya untuk tes lokal.
 *
 * AgentRouter TIDAK dipakai: test call nyata 3 Des 2026 mengembalikan
 * HTTP 401 "unauthorized client detected" — client generik ditolak.
 * Jangan pakai AgentRouter, jangan spoof identitas client apa pun.
 *
 * API key TIDAK PERNAH di-log. Error 429 / 5xx dari provider dilempar
 * sebagai Error dengan `status` — pemanggil (server.js) wajib menangkapnya
 * dan membalas sopan ke penelepon, bukan crash.
 */
'use strict';

const GEMINI_MODEL = 'gemini-3-flash-preview';
const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;
const FALLBACK_REPLY =
  'Maaf, sistem sedang sibuk, coba lagi sebentar lagi.';

/**
 * chat({ systemPrompt, history, userText }) -> Promise<string>
 * history: [{ role: 'user' | 'assistant', content: string }, ...]
 */
async function chat({ systemPrompt, history = [], userText }) {
  const provider = (process.env.LLM_PROVIDER || 'gemini').trim().toLowerCase();
  if (provider === 'stub') return stubChat({ history, userText });
  if (provider === 'dahl') return dahlChat({ systemPrompt, history, userText });
  if (provider === 'gemini') return geminiChat({ systemPrompt, history, userText });
  throw new Error(`LLM_PROVIDER tidak dikenal: ${provider} (pakai gemini, dahl, atau stub)`);
}

// ---------------------------------------------------------------- Gemini ---
async function geminiChat({ systemPrompt, history, userText }) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    const err = new Error('GEMINI_API_KEY belum diisi (env).');
    err.status = 500;
    throw err;
  }
  // Gemini REST generateContent: system instruction + contents bergiliran.
  const contents = [];
  for (const turn of history) {
    contents.push({
      role: turn.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: turn.content }],
    });
  }
  contents.push({ role: 'user', parts: [{ text: userText }] });

  const body = {
    system_instruction: { parts: [{ text: systemPrompt }] },
    contents,
    generationConfig: { temperature: 0.7, maxOutputTokens: 512 },
  };

  let res;
  try {
    res = await fetch(GEMINI_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey, // TIDAK PERNAH di-log
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (e) {
    const err = new Error(`Gemini tidak terjangkau: ${e.message}`);
    err.status = 503;
    throw err;
  }

  if (!res.ok) {
    const detail = await safeBodyText(res);
    const err = new Error(`Gemini HTTP ${res.status}: ${detail.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  const text = (data.candidates || [])
    .flatMap((c) => (c.content && c.content.parts) || [])
    .map((p) => p.text || '')
    .join('')
    .trim();
  if (!text) {
    const err = new Error('Gemini mengembalikan jawaban kosong.');
    err.status = 502;
    throw err;
  }
  return text;
}

// ------------------------------------------------------------------ Dahl ---
// UNTESTED — lihat catatan di header file & README. OpenAI-compatible.
async function dahlChat({ systemPrompt, history, userText }) {
  const apiKey = process.env.DAHL_API_KEY;
  const baseUrl = (process.env.DAHL_BASE_URL || 'https://inference.dahl.global/v1').replace(/\/+$/, '');
  const model = (process.env.DAHL_MODEL || '').trim();
  if (!apiKey) {
    const err = new Error('DAHL_API_KEY belum diisi (env).');
    err.status = 500;
    throw err;
  }
  if (!model) {
    const err = new Error(
      'DAHL_MODEL belum diisi — isi dari dashboard Dahl (jangan tebak nama model).'
    );
    err.status = 500;
    throw err;
  }
  const messages = [{ role: 'system', content: systemPrompt }];
  for (const turn of history) {
    messages.push({ role: turn.role === 'assistant' ? 'assistant' : 'user', content: turn.content });
  }
  messages.push({ role: 'user', content: userText });

  let res;
  try {
    res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`, // TIDAK PERNAH di-log
      },
      body: JSON.stringify({ model, messages, temperature: 0.7, max_tokens: 512 }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (e) {
    const err = new Error(`Dahl tidak terjangkau: ${e.message}`);
    err.status = 503;
    throw err;
  }
  if (!res.ok) {
    const detail = await safeBodyText(res);
    const err = new Error(`Dahl HTTP ${res.status}: ${detail.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  const text = (data.choices && data.choices[0] && data.choices[0].message &&
    data.choices[0].message.content || '').trim();
  if (!text) {
    const err = new Error('Dahl mengembalikan jawaban kosong.');
    err.status = 502;
    throw err;
  }
  return text;
}

// ------------------------------------------------------------------ Stub ---
// Jawaban deterministik untuk tes lokal (mock-relay-client). Meniru alur
// pemesanan: tanya harga -> ringkasan + minta konfirmasi -> [ORDER] saat
// pelanggan mengonfirmasi ("ya"/"betul").
const CATALOG_PRICE = 99000;
const PRODUCT_NAME = 'Paket Praktik AI Agent';

function stubChat({ history, userText }) {
  const text = (userText || '').toLowerCase();
  const prior = history.map((t) => t.content).join('\n').toLowerCase();
  const all = `${prior}\n${text}`;
  // Nama diambil dari teks ASLI (bukan lowercase) supaya kapitalisasi terjaga.
  const allOriginal = `${history.map((t) => t.content).join('\n')}\n${userText || ''}`;
  const nameMatch = allOriginal.match(/nama saya ([a-zA-ZÀ-ÿ' ]+)/i);
  const name = nameMatch ? nameMatch[1].trim().replace(/[.,!]+$/, '') : null;
  const qty = /\b(dua|2)\b/.test(text) ? 2 : 1;
  const wantsOrder = /pesan|mau|beli|order/.test(text) || /pesan|mau|beli|order/.test(prior);
  const confirmed = /\b(ya|betul|benar|iya|setuju|oke|ok)\b/.test(text);

  if (confirmed && wantsOrder && name) {
    const total = CATALOG_PRICE * qty;
    return (
      `Terima kasih ${name}, pesanan Anda sudah kami catat. ` +
      `Sampai jumpa lagi.\n[ORDER] ${name} | ${PRODUCT_NAME} | ${qty} | ${total}`
    );
  }
  if (wantsOrder) {
    const who = name ? ` ${name}` : '';
    const total = CATALOG_PRICE * qty;
    return (
      `Baik${who}, pesanan Anda: ${qty} ${PRODUCT_NAME}, total Rp${total.toLocaleString('id-ID')}. ` +
      `Apakah sudah betul?`
    );
  }
  if (/harga|berapa|price|rp/.test(text)) {
    return (
      `Harga ${PRODUCT_NAME} saat ini Rp99.000 untuk harga launching, ` +
      `harga normalnya Rp199.000. Ada yang bisa saya bantu lagi?`
    );
  }
  if (/halo|hai|selamat|pagi|siang|sore|malam/.test(text)) {
    return 'Halo, selamat datang di Warung Hotline. Ada yang bisa saya bantu?';
  }
  return 'Baik, ada lagi yang bisa saya bantu?';
}

async function safeBodyText(res) {
  try {
    return await res.text();
  } catch {
    return '';
  }
}

module.exports = { chat, FALLBACK_REPLY };
