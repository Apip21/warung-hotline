'use strict';

/**
 * twiml.js — membangun TwiML untuk /voice.
 *
 * Riset resmi (CONVERSATION-RELAY-RESEARCH.md, 3 Des 2026):
 * - id-ID didukung; STT default Deepgram nova-3-general, TTS default
 *   ElevenLabs (voice default id-ID 1k39YpzqXZn52BgyLyGO).
 * - NAMA VOICE SPESIFIK TIDAK DI-HARDCODE: nama voice id-ID (mis.
 *   id-ID-Standard-A) belum terverifikasi dari docs Twilio — biarkan
 *   provider memakai voice default-nya. Mengisi `voice` yang salah
 *   membuat sesi gagal dengan error 64101/64106.
 * - Provider ditulis eksplisit (nilai default yang terverifikasi):
 *   transcriptionProvider Deepgram + speechModel nova-3-general,
 *   ttsProvider ElevenLabs.
 *
 * PUBLIC_HOST diambil dari env PUBLIC_BASE_URL (nilai berupa host TANPA
 * skema, mis. "xxxx.ngrok-free.app"). Kalau kosong, fallback
 * "localhost:3000" — catatan: Twilio butuh wss:// publik saat live,
 * jadi localhost hanya untuk tes lokal (mock client).
 */
const { twiml: { VoiceResponse } } = require('twilio');

function publicHost() {
  const raw = (process.env.PUBLIC_BASE_URL || '').trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  return raw || 'localhost:3000';
}

function buildVoiceTwiml() {
  const host = publicHost();
  const response = new VoiceResponse();
  const connect = response.connect({ action: `https://${host}/connect-action` });
  connect.conversationRelay({
    url: `wss://${host}/ws/conversation-relay`,
    language: 'id-ID',
    transcriptionLanguage: 'id-ID',
    ttsLanguage: 'id-ID',
    transcriptionProvider: 'Deepgram',
    speechModel: 'nova-3-general',
    ttsProvider: 'ElevenLabs',
    // voice TIDAK diisi — pakai voice default id-ID dari provider (lihat atas).
    welcomeGreeting: 'Halo, selamat datang di Warung Hotline. Ada yang bisa saya bantu?',
    interruptible: 'speech',
    dtmfDetection: true,
    hints: 'Paket Praktik AI Agent, harga, pesan, order',
  });
  return response.toString();
}

function buildHangupTwiml() {
  const response = new VoiceResponse();
  response.hangup();
  return response.toString();
}

module.exports = { buildVoiceTwiml, buildHangupTwiml, publicHost };
