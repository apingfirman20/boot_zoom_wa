import 'dotenv/config';
import http from 'http';
import crypto from 'crypto';
import makeWASocket, {
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  Browsers,
  downloadMediaMessage
} from '@whiskeysockets/baileys';
import qrcode from 'qrcode-terminal';
import pino from 'pino';
import {
  parseMeetingCommand,
  parseCancelCommand,
  parseListCommand,
  parseLiveRecordCommand,
  parseEditCommand,
  parseHelpCommand,
  parseSummaryCommand,
  parseEndMeetingCommand,
  parseEmptySlotsCommand,
  parseFreeZoomCommand,
  parseMeetingQaCommand,
  parseUpdateActionItemCommand,
  parseLiveStatusCommand,
  parseFlexibleMeetingQuery
} from './src/utils/parser.js';
import {
  createZoomMeeting,
  deleteZoomMeeting,
  updateZoomMeeting,
  startLiveMeetingRecording,
  getMeetingRecordings,
  getPastMeetingDetails,
  getPastMeetingParticipants,
  getZoomMeetingSummary,
  getRecentEndedMeetings,
  endZoomMeeting,
  getLiveZoomMeetings
} from './src/services/zoom.js';
import {
  createGoogleMeeting,
  isGoogleConfigured,
  getGooglePastMeetingDetails,
  getGoogleMeetingParticipants,
  getGoogleMeetingRecordings,
  getGoogleMeetingSummary,
  getRecentEndedGoogleMeetings,
  uploadB15MExcelToGoogleDrive,
  syncB15MToGoogleSheetsMaster
} from './src/services/gmeet.js';
import { isSupabaseConfigured } from './src/services/supabase.js';
import {
  extractMeetingDetails,
  extractMeetingFromAudio,
  transcribeAudio,
  isGeminiEnabled,
  answerMeetingQuestion
} from './src/services/gemini.js';
import {
  formatMeetingTime,
  formatMeetingRange,
  formatDurationHuman,
  parseToDate,
  getDatePartsInTimezone
} from './src/utils/datetime.js';
import {
  checkScheduleConflict,
  saveScheduledMeeting,
  updateScheduledMeeting,
  getNearbyUpcomingMeeting,
  getActiveMeetings,
  removeScheduledMeeting,
  syncMeetingsWithZoom,
  getCurrentLiveMeeting,
  updateMeetingRecording,
  getMeetingsPendingRecording,
  getMeetingsPendingSummary,
  getMeetingsPendingAiSummary,
  getScheduledMeetingById,
  getMeetingsPendingReminder,
  markMeetingReminderSent,
  getAvailableTimeSlots,
  saveMeetingArchive,
  getMeetingArchives,
  updateB15MActionItemStatus,
  getPendingUrgentB15MItems,
  hydrateStorageFromSupabase,
  getB15MConfig,
  saveB15MConfig
} from './src/services/schedule.js';
import {
  isB15MMeeting,
  extractB15MActionItems,
  generateB15MExcelBuffer,
  generateB15MCSV,
  formatB15MWhatsAppMessage,
  getDefaultB15MActionItems,
  formatB15MFileDate,
  formatB15MDate,
  formatB15MSheetName,
  formatZoomParticipantList,
  mergeCarryOverActionItems
} from './src/services/b15m.js';

import fs from 'fs';
import path from 'path';
import util from 'util';

const STORAGE_DIR = process.env.STORAGE_DIR || '.';
const AUTH_FOLDER = process.env.AUTH_DIR || path.join(STORAGE_DIR, 'auth_info_baileys');
let globalSock = null;
let latestQr = null;
let botStatus = 'connecting'; // 'connecting', 'waiting_qr', 'connected', 'disconnected'
let connectedUser = null;

// Setup file logger (Hanya aktif di lokal Windows, dinonaktifkan di Railway/Cloud agar disk tidak penuh)
const isCloud = Boolean(process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_STATIC_URL || process.env.DISABLE_FILE_LOG);
let logStream = null;

if (!isCloud) {
  try {
    const logPath = './bot.log';
    // Batasi ukuran log lokal maksimal 5MB agar tidak membengkak puluhan MB
    if (fs.existsSync(logPath) && fs.statSync(logPath).size > 5 * 1024 * 1024) {
      fs.truncateSync(logPath, 0);
    }
    logStream = fs.createWriteStream(logPath, { flags: 'a' });
    logStream.on('error', (err) => {
      origError.apply(console, ['⚠️ Gagal menulis ke bot.log:', err.message]);
    });
  } catch (e) {
    origError.apply(console, ['⚠️ Gagal menginisialisasi bot.log:', e.message]);
  }
}

const origLog = console.log;
const origError = console.error;

if (!isCloud && logStream) {
  console.log = function (...args) {
    const line = util.format(...args) + '\n';
    try { if (logStream) logStream.write(line); } catch (e) {}
    origLog.apply(console, args);
  };

  console.error = function (...args) {
    const line = util.format(...args) + '\n';
    try { if (logStream) logStream.write(line); } catch (e) {}
    origError.apply(console, args);
  };
}

/**
 * Format pesan instruksi / panduan bot yang lengkap, rapi, dan informatif.
 */
function formatHelpMessage(senderName = 'Bapak/Ibu') {
  return [
    `Yth. *${senderName}*,`,
    `Saya adalah *Asisten Virtual Penjadwalan Rapat (Zoom & Google Meet)*.`,
    `Berikut adalah panduan format instruksi yang dapat Anda pergunakan:`,
    ``,
    `📅 *1. PEMBUATAN JADWAL RAPAT*`,
    `Anda dapat menyampaikan permohonan jadwal via teks atau *Pesan Suara (Voice Note)*:`,
    `• _"buatkan zoom jam 14.00 untuk koordinasi tim finance"_`,
    `• _"buat zoom besok jam 10 pagi topik review bulanan rekam"_ *(Perekaman Cloud)*`,
    `• _"buatkan google meet jam 10 untuk TIM SOTS"_`,
    `• _"minta link meet sekarang untuk rapat direksi"_`,
    `• 🎙️ _Cukup kirimkan Voice Note, bot akan mendengarkan & menjadwalkan otomatis!_`,
    ``,
    `🔍 *2. PENGECEKAN SLOT KOSONG & STATUS ZOOM LIVE*`,
    `Untuk mengetahui ketersediaan ruang Zoom:`,
    `• _"kapan zoom kosong hari ini?"_ atau _"jadwal kosong besok"_`,
    `• _"cek zoom live"_ atau _"siapa yang lagi pakai zoom?"_ *(Status Real-Time)*`,
    ``,
    `📋 *3. PEMERIKSAAN JADWAL TERDAFTAR*`,
    `Untuk meninjau seluruh agenda rapat yang aktif:`,
    `• _"cek jadwal zoom"_ atau _"cek jadwal meeting"_`,
    `• _"!jadwal"_ atau _"!list"_`,
    ``,
    `✏️ *4. PERUBAHAN JADWAL (RESCHEDULE)*`,
    `Untuk memperbarui waktu atau topik agenda:`,
    `• _"ubah zoom jam 14.00 jadi jam 16.00"_`,
    `• _"ganti jadwal zoom tim finance ke besok jam 10 pagi"_`,
    `• _"reschedule zoom [Meeting ID] ke jam 15.00"_`,
    ``,
    `🗑️ *5. PEMBATALAN RAPAT*`,
    `Untuk membatalkan agenda rapat tertentu (khusus pembuat rapat / Admin):`,
    `• _"batalkan zoom jam 14.00"_`,
    `• _"hapus zoom tim finance"_ atau _"hapus zoom [Meeting ID]"_`,
    ``,
    `📹 *6. PEREKAMAN LIVE & MENGAKHIRI RAPAT*`,
    `• _"rekam"_ atau _"rekam zoom sekarang"_ *(Rekam Cloud saat rapat berlangsung)*`,
    `• _"akhiri meeting"_, _"stop zoom"_, atau _"end boy"_`,
    ``,
    `📊 *7. NOTULA EXCEL B15M & REKAP TANGGAL SPESIFIK*`,
    `• _"notula excel"_ atau _"rekap b15m"_ *(Excel Multi-Tab + Carry-Over B15M hari ini)*`,
    `• _"rekap b15m kemarin"_ atau _"notula excel tanggal 10 des"_ *(Arsip tanggal tertentu)*`,
    `• _"rekap meeting"_ atau _"!rekap [Meeting ID]"_`,
    ``,
    `💬 *8. TANYA-JAWAB ISI RAPAT & UPDATE PROGRES B15M*`,
    `• _"meeting tadi bahas apa saja dan yang di follow up sekarang apa?"_`,
    `• _"tindak lanjut hari ini apa aja"_ atau _"tadi yang ikut meeting siapa saja?"_`,
    `• _"update RPK & SPP done"_ atau _"progres Kasumi 75%"_ *(Update status di Excel & arsip)*`,
    ``,
    `🆓 *9. ZOOM CADANGAN / GRATISAN*`,
    `Jika akun Zoom utama sedang penuh/terpakai:`,
    `• _"zoom gratisan"_ atau _"zoom cadangan"_ (Tautan Zoom cadangan 40 menit)`,
    `• _"buatkan gmeet sekarang"_ (Alternatif Google Meet resmi tanpa batasan waktu)`,
    ``,
    `⏰ *OTOMATISASI HARIAN:*`,
    `• Pengingat otomatis H-15 menit sebelum rapat dimulai.`,
    `• Auto-Jadwal B15M pagi (07:45 WIB hari kerja) & Pengingat Sore item Urgent (16:00 WIB).`,
    ``,
    `💡 _Catatan: Di dalam grup WhatsApp, Anda bisa langsung mengetik perintah rapat atau tag/reply pesan bot untuk tanya-jawab AI._`
  ].join('\n');
}

/**
 * Mengambil detail tautan dan kredensial Zoom Cadangan / Versi Gratis.
 */
function getFreeZoomDetails() {
  return {
    joinUrl: process.env.ZOOM_FREE_JOIN_URL || 'https://us05web.zoom.us/j/81401797640?pwd=4RP5ECbwktJZrYkWJ5ERMhsR6ZR5Bw.1',
    meetingId: process.env.ZOOM_FREE_MEETING_ID || '814 0179 7640',
    passcode: process.env.ZOOM_FREE_PASSCODE || 'T7RsZm'
  };
}

/**
 * Menyusun pesan solusi cerdas ketika akun Zoom utama sedang dipakai (bentrok).
 * Memberikan 2 alternatif: 1) Google Meet (bebas durasi), 2) Zoom Cadangan / Gratisan (40 menit).
 */
function formatConflictSuggestionMessage(conflictingMeeting) {
  const confTime = formatMeetingTime(conflictingMeeting.startTime);
  const freeZoom = getFreeZoomDetails();

  return [
    `Mohon maaf Bapak/Ibu, pada waktu tersebut (${confTime}) akun Zoom utama sedang dipergunakan untuk agenda *${conflictingMeeting.topic}*.`,
    ``,
    `💡 *Disarankan 2 Alternatif Solusi Rapat:*`,
    ``,
    `1️⃣ *Google Meet (Rekomendasi Tanpa Batas Waktu & Otomatis)*`,
    `   • Resmi dibuatkan langsung oleh bot`,
    `   • Durasi bebas tanpa batas 40 menit, kapasitas hingga 100 orang`,
    `   👉 *Balas pesan ini:* _"buatkan gmeet sekarang"_`,
    ``,
    `2️⃣ *Zoom Cadangan / Gratisan (Maks. 40 Menit)*`,
    `   Jika Anda tetap ingin menggunakan aplikasi Zoom, silakan gunakan ruang rapat Zoom cadangan berikut:`,
    `   🔗 *Tautan:* ${freeZoom.joinUrl}`,
    `   🆔 *Meeting ID:* ${freeZoom.meetingId}`,
    `   🔑 *Passcode:* ${freeZoom.passcode}`,
    `   ⏳ _Catatan: Durasi maksimal 40 menit per sesi (versi gratis)._`,
    ``,
    `3️⃣ *Jadwalkan di Jam Kosong:*`,
    `   Ketik _"kapan zoom kosong hari ini?"_ untuk mengecek slot akun Zoom utama yang masih bebas.`
  ].join('\n');
}

/**
 * Memeriksa apakah pengirim memiliki hak akses untuk perintah sensitif (batal/hapus meeting atau end boy).
 * Diperbolehkan jika:
 * 1. Nomor pengirim terdaftar di variabel ADMIN_PHONES (atau ADMIN_NUMBERS).
 * 2. ATAU nomor pengirim adalah orang yang memesan meeting tersebut.
 * 3. ATAU variabel ADMIN_PHONES belum diatur (default terbuka untuk kemudahan).
 */
function isAuthorizedSender(senderJid, targetMeeting = null) {
  if (!senderJid) return false;
  const senderNumber = String(senderJid).split('@')[0].replace(/\D/g, '');

  const adminEnv = process.env.ADMIN_PHONES || process.env.ADMIN_PHONE || process.env.ADMIN_NUMBERS || '';
  const adminList = adminEnv.split(',').map(n => n.trim().replace(/\D/g, '')).filter(Boolean);

  // Jika pengirim ada di daftar admin, selalu diizinkan
  if (adminList.length > 0 && adminList.some(a => senderNumber.endsWith(a) || a.endsWith(senderNumber))) {
    return true;
  }

  // Jika pengirim adalah pemesan meeting tersebut
  if (targetMeeting) {
    const requesterNumber = String(targetMeeting.requesterPhone || '').split('@')[0].replace(/\D/g, '');
    const recordRequester = String(targetMeeting.recordRequesterPhone || '').split('@')[0].replace(/\D/g, '');
    if (requesterNumber && (senderNumber.endsWith(requesterNumber) || requesterNumber.endsWith(senderNumber))) {
      return true;
    }
    if (recordRequester && (senderNumber.endsWith(recordRequester) || recordRequester.endsWith(senderNumber))) {
      return true;
    }
  }

  // Jika daftar admin tidak diset di .env, izinkan (default fleksibel)
  if (adminList.length === 0) {
    return true;
  }

  return false;
}

/**
 * Mengirim pesan notifikasi video rekaman dan password ke nomor pemesan / yang meminta rekam.
 */
async function sendRecordingNotification(meeting, recordings) {
  if (!globalSock) return;
  const targetPhone = meeting.recordRequesterPhone || meeting.requesterPhone;
  if (!targetPhone) {
    console.warn(`⚠️ Tidak ada nomor tujuan untuk mengirim rekaman meeting ${meeting.id}`);
    return;
  }

  const isGMeet = meeting.platform === 'GMEET';
  const platformName = isGMeet ? 'Google Meet' : 'Zoom Meeting';
  const formattedTime = formatMeetingTime(meeting.startTime);

  const textMsg = [
    `📹 *NOTIFIKASI REKAMAN RAPAT ${platformName.toUpperCase()}*`,
    ``,
    `Yth. Bapak/Ibu,`,
    `Rekaman video untuk agenda pertemuan berikut telah selesai diproses dan siap diakses:`,
    ``,
    `📌 *Topik Agenda:* ${meeting.topic}`,
    `🗓️ *Waktu Pertemuan:* ${formattedTime}`,
    `🔗 *Tautan Video Rekaman ${isGMeet ? '(Google Drive)' : ''}:*`,
    `${recordings.shareUrl}`
  ];

  if (!isGMeet) {
    textMsg.push(``);
    textMsg.push(`🔑 *Passcode Rekaman:* ${recordings.password || '(Tanpa Passcode)'}`);
  }

  textMsg.push(``);
  textMsg.push(`Rekaman dapat disaksikan atau diunduh langsung melalui tautan di atas.`);

  try {
    await globalSock.sendMessage(targetPhone, { text: textMsg.join('\n') });
    console.log(`✅ Link rekaman meeting ID ${meeting.id} (${platformName}) berhasil dikirim ke ${targetPhone}!`);
    updateMeetingRecording(meeting.id, { recordingSent: true });
  } catch (sendErr) {
    console.error(`Gagal mengirim pesan rekaman ke ${targetPhone}:`, sendErr.message);
  }
}

/**
 * Pengecekan berkala (polling) untuk meeting yang meminta rekaman dan belum dikirimkan videonya.
 */
async function pollPendingRecordings() {
  if (!globalSock) return;
  const pending = getMeetingsPendingRecording();
  if (pending.length === 0) return;

  for (const m of pending) {
    try {
      if (m.platform === 'GMEET') {
        const rec = await getGoogleMeetingRecordings(m.spaceName || m.id);
        if (rec && rec.shareUrl && rec.state === 'FILE_GENERATED') {
          console.log(`🎬 Mendeteksi rekaman selesai di Google Drive untuk meeting ${m.id} (${m.topic})`);
          await sendRecordingNotification(m, rec);
        }
      } else {
        const rec = await getMeetingRecordings(m.id);
        if (rec && rec.shareUrl) {
          console.log(`🎬 Mendeteksi rekaman selesai di Zoom untuk meeting ${m.id} (${m.topic})`);
          await sendRecordingNotification(m, rec);
        }
      }
    } catch (err) {
      // Ignored
    }
  }
}

// Cek status rekaman yang pending setiap 2 menit
setInterval(() => {
  pollPendingRecordings().catch(() => {});
}, 2 * 60 * 1000);

/**
 * Pengecekan berkala dan pengiriman pengingat H-15 menit sebelum rapat dimulai.
 */
async function pollPendingReminders() {
  if (!globalSock) return;
  const pending = getMeetingsPendingReminder(15);
  if (pending.length === 0) return;

  for (const m of pending) {
    const targetPhone = m.requesterPhone;
    if (!targetPhone) continue;

    const isGMeet = m.platform === 'GMEET';
    const platformName = isGMeet ? 'Google Meet' : 'Zoom';
    const formattedTime = formatMeetingTime(m.startTime);

    const reminderMsg = [
      `⏰ *PENGINGAT: 15 MENIT MENUJU RAPAT*`,
      ``,
      `Yth. Bapak/Ibu,`,
      `Agenda pertemuan berikut akan segera dimulai dalam waktu 15 menit:`,
      ``,
      `📌 *Topik Agenda:* ${m.topic}`,
      `🗓️ *Waktu Pelaksanaan:* ${formattedTime}`,
      `🔗 *Tautan ${platformName}:*`,
      `${m.joinUrl}`,
      (!isGMeet && m.id) ? `🆔 *Meeting ID:* ${m.id}` : null,
      (!isGMeet && m.passcode) ? `🔑 *Passcode:* ${m.passcode}` : null,
      ``,
      `Mohon seluruh peserta dapat bersiap-siap memasuki ruang rapat. Terima kasih.`
    ].filter(Boolean).join('\n');

    try {
      await globalSock.sendMessage(targetPhone, { text: reminderMsg });
      console.log(`⏰ [Pengingat H-15 Terkirim] Meeting ID ${m.id} (${m.topic}) ke ${targetPhone}`);
      markMeetingReminderSent(m.id);
    } catch (err) {
      console.error(`Gagal mengirim pengingat H-15 meeting ${m.id} ke ${targetPhone}:`, err.message);
    }
  }
}

// Cek pengingat setiap 45 detik
setInterval(() => {
  pollPendingReminders().catch(() => {});
}, 45 * 1000);

/**
 * Mengirim laporan rekap meeting (peserta yang bergabung dan total durasi aktual) ke pemesan.
 */
async function sendMeetingEndedSummary(meetingId, webhookObject = null, targetRecipient = null, forceB15M = false) {
  if (!globalSock) return false;
  let meeting = getScheduledMeetingById(meetingId);
  const isGMeet = meeting?.platform === 'GMEET' ||
                  String(meetingId).includes('-') ||
                  String(meetingId).startsWith('spaces/') ||
                  String(meetingId).startsWith('conferenceRecords/');

  // Jika meeting tidak terdaftar di database lokal (misal dibuat langsung dari web/aplikasi Zoom atau Google Meet)
  if (!meeting) {
    if (String(meetingId).startsWith('B15M-') || forceB15M) {
      meeting = {
        id: String(meetingId),
        platform: 'ZOOM',
        topic: 'B15M - Fleet & Operations Sync (Koordinasi Armada & Tindak Lanjut)',
        startTime: new Date().toISOString(),
        duration: 25,
        requesterPhone: targetRecipient || process.env.DEFAULT_NOTIFICATION_PHONE || process.env.ADMIN_PHONE || null,
        recordRequesterPhone: null,
        summarySent: false
      };
    } else if (isGMeet) {
      try {
        const pastDetails = await getGooglePastMeetingDetails(meetingId);
        if (pastDetails) {
          meeting = {
            id: pastDetails.meetingCode || String(meetingId),
            platform: 'GMEET',
            spaceName: pastDetails.spaceName || '',
            topic: pastDetails.topic || 'Google Meet',
            startTime: pastDetails.startTime || new Date().toISOString(),
            duration: pastDetails.duration || 60,
            requesterPhone: targetRecipient || process.env.DEFAULT_NOTIFICATION_PHONE || process.env.ADMIN_PHONE || null,
            recordRequesterPhone: null,
            summarySent: false
          };
        }
      } catch (e) {
        // Ignored
      }
    } else {
      try {
        const pastDetails = await getPastMeetingDetails(meetingId);
        meeting = {
          id: String(meetingId),
          platform: 'ZOOM',
          topic: pastDetails?.topic || webhookObject?.topic || 'Zoom Meeting',
          startTime: pastDetails?.startTime || webhookObject?.start_time || new Date().toISOString(),
          duration: pastDetails?.duration || webhookObject?.duration || 60,
          requesterPhone: targetRecipient || process.env.DEFAULT_NOTIFICATION_PHONE || process.env.ADMIN_PHONE || null,
          recordRequesterPhone: null,
          summarySent: false
        };
      } catch (e) {
        // Ignored
      }
    }
  }

  if (!meeting) return false;

  // Jika targetRecipient diberikan secara eksplisit (misal user meminta via chat), kirim meskipun summarySent=true
  if (meeting.summarySent && !targetRecipient) {
    return false; // Sudah pernah dikirim otomatis
  }

  const targetPhone = targetRecipient || meeting.requesterPhone || meeting.recordRequesterPhone || process.env.DEFAULT_NOTIFICATION_PHONE || process.env.ADMIN_PHONE;
  if (!targetPhone) {
    console.warn(`⚠️ Tidak ada nomor tujuan untuk mengirim rekap meeting ${meeting.id}`);
    return false;
  }

  const defaultTopic = isGMeet ? 'Google Meet' : 'Zoom Meeting';
  console.log(`📊 Mengumpulkan data rekap peserta untuk meeting ${meeting.id} (${meeting.topic || defaultTopic})...`);

  let participants = [];
  let pastDetails = null;

  if (isGMeet) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        pastDetails = await getGooglePastMeetingDetails(meeting.spaceName || meeting.id);
        if (pastDetails && pastDetails.conferenceRecordName) {
          participants = await getGoogleMeetingParticipants(pastDetails.conferenceRecordName);
          if (participants.length > 0) break;
        }
      } catch (fetchErr) {
        console.error(`Percobaan ${attempt} mengambil peserta Google Meet ${meeting.id} gagal:`, fetchErr.message);
      }

      if (attempt < 3 && participants.length === 0) {
        await new Promise(r => setTimeout(r, 4000));
      }
    }
  } else {
    // Zoom retry loop
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        pastDetails = await getPastMeetingDetails(meeting.id);
        participants = await getPastMeetingParticipants(meeting.id);

        if (participants.length > 0) {
          break;
        }
      } catch (fetchErr) {
        console.error(`Percobaan ${attempt} mengambil data peserta meeting ${meeting.id} gagal:`, fetchErr.message);
      }

      if (attempt < 3) {
        await new Promise(r => setTimeout(r, 6000));
      }
    }
  }

  const topic = pastDetails?.topic || webhookObject?.topic || meeting.topic || defaultTopic;
  const startTime = pastDetails?.startTime || webhookObject?.start_time || webhookObject?.startTime || meeting.startTime;
  const endTime = pastDetails?.endTime || webhookObject?.end_time || webhookObject?.endTime || null;

  // Hitung durasi aktual meeting dari jam meeting dimulai hingga selesai
  let durationMinutes = 0;
  if (startTime && endTime) {
    const startMs = parseToDate(startTime).getTime();
    const endMs = parseToDate(endTime).getTime();
    if (!isNaN(startMs) && !isNaN(endMs) && endMs > startMs) {
      durationMinutes = Math.round((endMs - startMs) / 60000);
    }
  }

  if (!durationMinutes || durationMinutes <= 0) {
    durationMinutes = pastDetails?.duration || webhookObject?.duration || meeting.duration || 0;
  }

  const timeRange = formatMeetingRange(startTime, endTime);
  const durationText = formatDurationHuman(durationMinutes);

  let participantLines = [];
  if (participants.length > 0) {
    participantLines = participants.map((p, idx) => {
      const dur = p.durationText ? ` (${p.durationText})` : '';
      return `${idx + 1}. ${p.name}${dur}`;
    });
  } else {
    participantLines.push(`_Tidak ada peserta terdeteksi bergabung di ruang meeting._`);
  }

  // Cek apakah ringkasan notula rapat dari AI sudah siap
  let aiSummary = null;
  try {
    if (isGMeet) {
      aiSummary = await getGoogleMeetingSummary(pastDetails?.conferenceRecordName || meeting.spaceName || meeting.id);
    } else {
      aiSummary = await getZoomMeetingSummary(meeting.id);
    }
  } catch (aiErr) {
    // AI mungkin masih memproses ringkasan
  }

  // ---------------------------------------------------------------------------
  // KHUSUS B15M (Fleet & Operations Sync pukul 08:00 WIB / Judul B15M)
  // Menghasilkan format laporan khusus Notula & Pelacak B15M + File Excel (.xlsx) resmi
  // ---------------------------------------------------------------------------
  const isB15M = forceB15M || isB15MMeeting(meeting, topic, startTime);
  if (isB15M) {
    const b15mTopic = /^meeting\s+zoom$|^zoom\s+meeting$|^my\s+meeting$/i.test((topic || '').trim())
      ? 'B15M - Fleet & Operations Sync (Meeting Zoom)'
      : (topic || 'B15M - Fleet & Operations Sync (Koordinasi Armada & Tindak Lanjut)');

    console.log(`📋 [B15M] Memproses notula & pelacak khusus B15M untuk meeting ${meeting.id} (${b15mTopic})...`);

    let actionItems = [];
    try {
      actionItems = await extractB15MActionItems({
        topic: b15mTopic,
        summaryOverview: aiSummary?.summaryOverview,
        summaryDetails: aiSummary?.summaryDetails,
        nextSteps: aiSummary?.nextSteps
      });
    } catch (bErr) {
      console.warn('Gagal ekstrak item B15M via AI:', bErr.message);
      actionItems = getDefaultB15MActionItems();
    }

    const meetingDate = startTime ? parseToDate(startTime) : new Date();
    const fileDateStr = formatB15MFileDate(meetingDate);
    const previousArchives = getMeetingArchives(10);
    actionItems = mergeCarryOverActionItems(actionItems, previousArchives, fileDateStr);

    // Arsipkan ringkasan & action items B15M untuk kebutuhan tanya-jawab (Q&A) via WA
    saveMeetingArchive({
      id: meeting.id,
      platform: meeting.platform,
      topic: b15mTopic,
      startTime: startTime || meetingDate.toISOString(),
      endTime,
      dateWib: fileDateStr,
      duration: durationMinutes,
      isB15M: true,
      participants,
      summaryTitle: aiSummary?.summaryTitle,
      summaryOverview: aiSummary?.summaryOverview,
      summaryDetails: aiSummary?.summaryDetails,
      nextSteps: aiSummary?.nextSteps,
      actionItems,
      summaryDocUrl: aiSummary?.summaryDocUrl
    });

    const b15mMsg = formatB15MWhatsAppMessage({
      meetingDate,
      timeRange,
      durationText,
      facilitator: 'Wajdi Hariyadi',
      meetingTitle: b15mTopic,
      actionItems,
      actualParticipants: participants
    });

    try {
      await globalSock.sendMessage(targetPhone, { text: b15mMsg });
      console.log(`✅ Pesan notula WhatsApp B15M berhasil dikirim ke ${targetPhone}!`);

      // Buat file Excel (.xlsx) resmi B15M (Multi-Tab Kumulatif + Auto-Upload Google Drive jika aktif)
      try {
        const excelBuffer = await generateB15MExcelBuffer({
          meetingDate,
          timeRange,
          facilitator: 'Wajdi Hariyadi',
          meetingTitle: b15mTopic,
          actionItems,
          actualParticipants: participants,
          previousArchives
        });

        const fileName = `Notula_B15M_${fileDateStr}.xlsx`;
        const fileBuf = Buffer.from(excelBuffer);

        let driveInfo = null;
        try {
          driveInfo = await uploadB15MExcelToGoogleDrive({ fileName, buffer: fileBuf });
          if (driveInfo?.webViewLink) {
            console.log(`☁️ File Excel B15M berhasil diunggah ke Google Drive: ${driveInfo.webViewLink}`);
          }
        } catch (driveErr) {
          // Abaikan jika token Google belum punya scope Drive
        }

        let sheetsInfo = null;
        try {
          const b15mCfg = getB15MConfig();
          const targetSheetId = process.env.GOOGLE_SHEETS_B15M_ID || b15mCfg.masterSpreadsheetId || '';
          const pInfo = formatZoomParticipantList(participants);
          sheetsInfo = await syncB15MToGoogleSheetsMaster({
            spreadsheetId: targetSheetId,
            sheetName: formatB15MSheetName(meetingDate),
            formattedDate: formatB15MDate(meetingDate),
            timeRange,
            facilitator: 'Wajdi Hariyadi',
            meetingTitle: b15mTopic,
            participantsList: pInfo.formattedText,
            participantsCount: pInfo.count,
            actionItems
          });
          if (sheetsInfo?.spreadsheetId) {
            saveB15MConfig({
              masterSpreadsheetId: sheetsInfo.spreadsheetId,
              masterSpreadsheetUrl: sheetsInfo.spreadsheetUrl,
              lastSheetTab: sheetsInfo.sheetName
            });
            console.log(`📊 Google Sheets Master B15M diperbarui (Tab "${sheetsInfo.sheetName}"): ${sheetsInfo.spreadsheetUrl}`);
          }
        } catch (sheetsErr) {
          // Abaikan jika token Google belum punya scope Sheets
        }

        const captionParts = [];
        if (sheetsInfo?.spreadsheetUrl) {
          captionParts.push(`📊 *Google Sheets Master B15M (Tab ${sheetsInfo.sheetName}):*\n${sheetsInfo.spreadsheetUrl}`);
        }
        if (driveInfo?.webViewLink) {
          captionParts.push(`☁️ *Arsip Excel Google Drive:*\n${driveInfo.webViewLink}`);
        }

        await globalSock.sendMessage(targetPhone, {
          document: fileBuf,
          mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          fileName: fileName,
          caption: captionParts.length > 0 ? captionParts.join('\n\n') : undefined
        });
        console.log(`📎 File Excel B15M ${fileName} berhasil dikirim ke ${targetPhone}`);
      } catch (excelErr) {
        console.error('Gagal membuat file Excel B15M:', excelErr.message);
        // Fallback kirim file CSV
        const csvContent = generateB15MCSV({
          meetingDate,
          timeRange,
          facilitator: 'Wajdi Hariyadi',
          meetingTitle: b15mTopic,
          actionItems,
          actualParticipants: participants
        });
        await globalSock.sendMessage(targetPhone, {
          document: Buffer.from(csvContent, 'utf-8'),
          mimetype: 'text/csv',
          fileName: `Notula_B15M_${fileDateStr}.csv`
        });
      }

      const aiReady = Boolean(aiSummary);
      const updated = updateMeetingRecording(meeting.id, {
        summarySent: true,
        aiSummarySent: aiReady
      });
      if (!updated && !String(meeting.id).startsWith('B15M-')) {
        saveScheduledMeeting({
          meetingId: meeting.id,
          platform: meeting.platform,
          spaceName: meeting.spaceName || '',
          topic: b15mTopic,
          startTime: startTime || new Date().toISOString(),
          duration: durationMinutes || 30,
          joinUrl: '',
          requesterPhone: targetPhone
        });
        updateMeetingRecording(meeting.id, {
          summarySent: true,
          aiSummarySent: aiReady
        });
      }
      return true;
    } catch (bSendErr) {
      console.error(`Gagal mengirim laporan B15M ke ${targetPhone}:`, bSendErr.message);
      return false;
    }
  }

  const platformTitle = isGMeet ? 'GOOGLE MEET' : 'ZOOM MEETING';
  const aiProvider = isGMeet ? 'Google Gemini AI' : 'Zoom AI';

  const summaryMsg = [
    `📊 *LAPORAN KEHADIRAN ${platformTitle}*`,
    ``,
    `📌 *Topik:* ${topic}`,
    `⏱️ *Waktu:* ${timeRange}`,
    `⏳ *Total Durasi:* ${durationText}`,
    `👥 *Total Peserta Hadir:* ${participants.length} Orang`,
    ``,
    `━━━━━━━━━━━━━━━━━━━`,
    `*DAFTAR PESERTA YANG BERGABUNG:*`,
    ...participantLines,
    `━━━━━━━━━━━━━━━━━━━`
  ];

  if (aiSummary && (aiSummary.summaryOverview || aiSummary.summaryDetails?.length > 0 || aiSummary.nextSteps?.length > 0)) {
    summaryMsg.push(``);
    summaryMsg.push(`🤖 *RINGKASAN & NOTULA RAPAT (${aiProvider.toUpperCase()})*`);
    if (aiSummary.summaryOverview) {
      summaryMsg.push(``);
      summaryMsg.push(`📖 *Rangkuman Pembahasan:*`);
      summaryMsg.push(aiSummary.summaryOverview);
    }
    if (aiSummary.summaryDetails && aiSummary.summaryDetails.length > 0) {
      summaryMsg.push(``);
      summaryMsg.push(`🔍 *Poin-Poin Penting:*`);
      aiSummary.summaryDetails.forEach(d => {
        if (d.label) summaryMsg.push(`• *${d.label}:* ${d.summary}`);
        else summaryMsg.push(`• ${d.summary}`);
      });
    }
    if (aiSummary.nextSteps && aiSummary.nextSteps.length > 0) {
      summaryMsg.push(``);
      summaryMsg.push(`✅ *Tindak Lanjut / Action Items:*`);
      aiSummary.nextSteps.forEach((s, idx) => {
        summaryMsg.push(`${idx + 1}. ${s}`);
      });
    }
    if (aiSummary.summaryDocUrl) {
      summaryMsg.push(``);
      summaryMsg.push(`📄 *Dokumen Notula Lengkap:* ${aiSummary.summaryDocUrl}`);
    }
    summaryMsg.push(``);
    summaryMsg.push(`━━━━━━━━━━━━━━━━━━━`);
    summaryMsg.push(`_Laporan kehadiran & notula otomatis disusun oleh ${aiProvider}._`);
  } else {
    summaryMsg.push(`_Laporan otomatis dibuat setelah meeting berakhir._`);
  }

  try {
    await globalSock.sendMessage(targetPhone, { text: summaryMsg.join('\n') });
    console.log(`✅ Laporan rekap peserta meeting ID ${meeting.id} (${participants.length} peserta) berhasil dikirim ke ${targetPhone}!`);

    // Lampirkan file presensi CSV jika terdapat data peserta yang bergabung
    if (participants && participants.length > 0) {
      try {
        const csvRows = [
          ['No', 'Nama Peserta', 'Email', 'Waktu Masuk', 'Waktu Keluar', 'Durasi Hadir']
        ];
        participants.forEach((p, idx) => {
          csvRows.push([
            idx + 1,
            `"${(p.name || '').replace(/"/g, '""')}"`,
            `"${(p.email || '-').replace(/"/g, '""')}"`,
            `"${(p.joinTime || '-').replace(/"/g, '""')}"`,
            `"${(p.leaveTime || '-').replace(/"/g, '""')}"`,
            `"${(p.durationText || (p.durationMinutes ? `${p.durationMinutes} Menit` : '-')).replace(/"/g, '""')}"`
          ]);
        });
        const csvContent = '\uFEFF' + csvRows.map(r => r.join(',')).join('\r\n');
        const safeTopic = (topic || 'Meeting').replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 30);
        const fileName = `Presensi_${safeTopic}_${meeting.id}.csv`;

        await globalSock.sendMessage(targetPhone, {
          document: Buffer.from(csvContent, 'utf-8'),
          mimetype: 'text/csv',
          fileName: fileName
        });
        console.log(`📎 File presensi ${fileName} berhasil dikirim ke ${targetPhone}`);
      } catch (docErr) {
        console.warn(`Gagal melampirkan file dokumen presensi:`, docErr.message);
      }
    }

    saveMeetingArchive({
      id: meeting.id,
      platform: meeting.platform,
      topic,
      startTime: startTime || new Date().toISOString(),
      endTime,
      duration: durationMinutes,
      isB15M: false,
      participants,
      summaryTitle: aiSummary?.summaryTitle,
      summaryOverview: aiSummary?.summaryOverview,
      summaryDetails: aiSummary?.summaryDetails,
      nextSteps: aiSummary?.nextSteps,
      summaryDocUrl: aiSummary?.summaryDocUrl
    });

    updateMeetingRecording(meeting.id, {
      summarySent: true,
      aiSummarySent: Boolean(aiSummary)
    });
    return true;
  } catch (sendErr) {
    console.error(`Gagal mengirim laporan rekap ke ${targetPhone}:`, sendErr.message);
    return false;
  }
}

/**
 * Mengirimkan pesan ringkasan & notula rapat yang baru selesai disusun oleh AI (Zoom / Google Meet).
 */
async function sendAiSummaryNotification(meetingId, summaryObj = null) {
  if (!globalSock) return;
  const meeting = getScheduledMeetingById(meetingId);
  const targetPhone = meeting?.requesterPhone || meeting?.recordRequesterPhone || process.env.DEFAULT_NOTIFICATION_PHONE || process.env.ADMIN_PHONE;
  if (!targetPhone) return;

  // Jika sudah dikirimkan, jangan kirim ulang agar tidak dobel
  if (meeting?.aiSummarySent) return;

  const isGMeet = meeting?.platform === 'GMEET' ||
                  String(meetingId).includes('-') ||
                  String(meetingId).startsWith('spaces/');
  const aiProvider = isGMeet ? 'Google Gemini AI' : 'Zoom AI';

  let aiSummary = null;
  if (summaryObj && (summaryObj.summary_overview || summaryObj.summary_details || summaryObj.next_steps)) {
    const nextSteps = Array.isArray(summaryObj.next_steps)
      ? summaryObj.next_steps.map(s => typeof s === 'string' ? s : s.step).filter(Boolean)
      : [];
    const summaryDetails = Array.isArray(summaryObj.summary_details)
      ? summaryObj.summary_details.map(d => ({ label: d.label || '', summary: d.summary || '' })).filter(d => d.summary)
      : [];
    aiSummary = {
      summaryTitle: summaryObj.summary_title || '',
      summaryOverview: summaryObj.summary_overview || '',
      summaryDetails,
      nextSteps
    };
  } else if (isGMeet) {
    aiSummary = await getGoogleMeetingSummary(meeting?.spaceName || meetingId);
  } else {
    aiSummary = await getZoomMeetingSummary(meetingId);
  }

  if (!aiSummary || (!aiSummary.summaryOverview && aiSummary.summaryDetails.length === 0 && aiSummary.nextSteps.length === 0)) {
    return;
  }

  let pastDetails = null;
  if (!isGMeet) {
    try {
      pastDetails = await getPastMeetingDetails(meetingId);
    } catch (e) {
      // Ignored
    }
  }

  const defaultTopic = isGMeet ? 'Google Meet' : 'Zoom Meeting';
  const topic = pastDetails?.topic || meeting?.topic || aiSummary.summaryTitle || defaultTopic;
  const effectiveStartTime = pastDetails?.startTime || summaryObj?.start_time || meeting?.startTime || null;

  // Jika meeting tergolong B15M, kirim/perbarui notula & file Excel B15M
  if (isB15MMeeting(meeting, topic, effectiveStartTime)) {
    console.log(`🤖 [B15M] Notula AI untuk B15M telah siap, menyusun laporan & file Excel khusus...`);
    const ok = await sendMeetingEndedSummary(meetingId, pastDetails, targetPhone, true);
    if (ok) {
      const updated = updateMeetingRecording(meetingId, { aiSummarySent: true, summarySent: true });
      if (!updated && !String(meetingId).startsWith('B15M-')) {
        saveScheduledMeeting({
          meetingId,
          platform: isGMeet ? 'GMEET' : 'ZOOM',
          topic,
          startTime: effectiveStartTime || new Date().toISOString(),
          duration: pastDetails?.duration || 30,
          joinUrl: '',
          requesterPhone: targetPhone
        });
        updateMeetingRecording(meetingId, { aiSummarySent: true, summarySent: true });
      }
      return;
    }
  }

  const lines = [
    `🤖 *RINGKASAN & NOTULA RAPAT (${aiProvider.toUpperCase()})*`,
    ``,
    `📌 *Topik:* ${topic}`,
    `🆔 *Meeting ID:* ${meetingId}`,
    ``,
    `━━━━━━━━━━━━━━━━━━━`
  ];

  if (aiSummary.summaryOverview) {
    lines.push(`📖 *Rangkuman Pembahasan:*`);
    lines.push(aiSummary.summaryOverview);
    lines.push(``);
  }

  if (aiSummary.summaryDetails && aiSummary.summaryDetails.length > 0) {
    lines.push(`🔍 *Poin-Poin Penting:*`);
    aiSummary.summaryDetails.forEach(d => {
      if (d.label) lines.push(`• *${d.label}:* ${d.summary}`);
      else lines.push(`• ${d.summary}`);
    });
    lines.push(``);
  }

  if (aiSummary.nextSteps && aiSummary.nextSteps.length > 0) {
    lines.push(`✅ *Tindak Lanjut / Action Items:*`);
    aiSummary.nextSteps.forEach((s, idx) => {
      lines.push(`${idx + 1}. ${s}`);
    });
    lines.push(``);
  }

  if (aiSummary.summaryDocUrl) {
    lines.push(`📄 *Dokumen Notula Lengkap:* ${aiSummary.summaryDocUrl}`);
    lines.push(``);
  }

  lines.push(`━━━━━━━━━━━━━━━━━━━`);
  lines.push(`_Notula otomatis disusun oleh ${aiProvider}._`);

  try {
    await globalSock.sendMessage(targetPhone, { text: lines.join('\n') });
    console.log(`✅ Notula AI meeting ${meetingId} berhasil dikirim ke ${targetPhone}!`);
    saveMeetingArchive({
      id: meetingId,
      platform: isGMeet ? 'GMEET' : 'ZOOM',
      topic,
      startTime: effectiveStartTime || new Date().toISOString(),
      endTime: pastDetails?.endTime || '',
      duration: pastDetails?.duration || meeting?.duration || 0,
      isB15M: false,
      summaryTitle: aiSummary.summaryTitle,
      summaryOverview: aiSummary.summaryOverview,
      summaryDetails: aiSummary.summaryDetails,
      nextSteps: aiSummary.nextSteps,
      summaryDocUrl: aiSummary.summaryDocUrl
    });
    updateMeetingRecording(meetingId, { aiSummarySent: true });
  } catch (err) {
    console.error(`Gagal mengirim notula AI ke ${targetPhone}:`, err.message);
  }
}

// Memori percakapan singkat per chat/grup (maks. 6 giliran terakhir) untuk membantu AI menjawab follow-up
const chatTurnHistory = new Map();

function recordChatTurn(jid, role, sender, text) {
  if (!jid || !text) return;
  const list = chatTurnHistory.get(jid) || [];
  list.push({ role, sender: sender || 'User', text: String(text).trim().slice(0, 400) });
  chatTurnHistory.set(jid, list.slice(-6));
}

function hasRichSummaryContent(archive) {
  if (!archive) return false;
  return Boolean(
    archive.summaryOverview ||
    (Array.isArray(archive.summaryDetails) && archive.summaryDetails.length > 0) ||
    (Array.isArray(archive.nextSteps) && archive.nextSteps.length > 0) ||
    (Array.isArray(archive.actionItems) && archive.actionItems.length > 0)
  );
}

/**
 * Memastikan arsip rapat terbaru (Zoom / Google Meet) tersedia di lokal,
 * termasuk menarik langsung dari Zoom/GMeet API jika container baru restart atau belum tersimpan.
 */
async function ensureRecentMeetingArchives({ wantsToday = false, wantsYesterday = false } = {}) {
  const now = new Date();
  const todayWibStr = formatB15MFileDate(now);
  const yesterdayWibStr = formatB15MFileDate(new Date(now.getTime() - 24 * 3600 * 1000));
  const targetDateStr = wantsToday ? todayWibStr : (wantsYesterday ? yesterdayWibStr : null);

  let existing = getMeetingArchives(15);
  const alreadyHasRichTarget = targetDateStr
    ? existing.some(a => a.dateWib === targetDateStr && hasRichSummaryContent(a))
    : (existing.length > 0 && hasRichSummaryContent(existing[0]));

  if (!alreadyHasRichTarget) {
    try {
      const recentZoom = await getRecentEndedMeetings(8);
      const candidates = targetDateStr
        ? recentZoom.filter(m => m.startTime && formatB15MFileDate(m.startTime) === targetDateStr)
        : recentZoom.slice(0, 2);

      for (const rm of candidates.slice(0, 2)) {
        const rmDate = rm.startTime ? formatB15MFileDate(rm.startTime) : todayWibStr;
        const cached = existing.find(a => String(a.id) === String(rm.id) && a.dateWib === rmDate);
        if (cached && hasRichSummaryContent(cached)) continue;

        const pastDetails = await getPastMeetingDetails(rm.id);
        const participants = await getPastMeetingParticipants(rm.id);
        const aiSummary = await getZoomMeetingSummary(rm.id);

        const rawTopic = pastDetails?.topic || rm.topic || 'Zoom Meeting';
        const effectiveStart = pastDetails?.startTime || rm.startTime || new Date().toISOString();
        const isB15M = isB15MMeeting(rm, rawTopic, effectiveStart);
        const cleanTopic = isB15M && /^meeting\s+zoom$|^zoom\s+meeting$|^my\s+meeting$/i.test(rawTopic.trim())
          ? 'B15M - Fleet & Operations Sync (Meeting Zoom)'
          : rawTopic;

        let actionItems = [];
        if (isB15M && aiSummary && (aiSummary.summaryOverview || aiSummary.summaryDetails?.length || aiSummary.nextSteps?.length)) {
          try {
            actionItems = await extractB15MActionItems({
              topic: cleanTopic,
              summaryOverview: aiSummary.summaryOverview,
              summaryDetails: aiSummary.summaryDetails,
              nextSteps: aiSummary.nextSteps
            });
          } catch (e) {
            // Fallback tetap simpan summaryOverview / nextSteps
          }
        }

        saveMeetingArchive({
          id: rm.id,
          platform: 'ZOOM',
          topic: cleanTopic,
          startTime: effectiveStart,
          endTime: pastDetails?.endTime || '',
          dateWib: rmDate,
          duration: pastDetails?.duration || rm.duration || 0,
          isB15M,
          participants,
          summaryTitle: aiSummary?.summaryTitle,
          summaryOverview: aiSummary?.summaryOverview,
          summaryDetails: aiSummary?.summaryDetails,
          nextSteps: aiSummary?.nextSteps,
          actionItems,
          summaryDocUrl: aiSummary?.summaryDocUrl
        });
      }
    } catch (zoomSyncErr) {
      console.warn('⚠️ Gagal menyinkronkan arsip Zoom untuk Q&A:', zoomSyncErr.message);
    }

    existing = getMeetingArchives(15);
    if (existing.length === 0) {
      try {
        const recentGMeet = await getRecentEndedGoogleMeetings(2);
        for (const gm of recentGMeet) {
          const pastDetails = await getGooglePastMeetingDetails(gm.spaceName || gm.id);
          const participants = pastDetails?.conferenceRecordName
            ? await getGoogleMeetingParticipants(pastDetails.conferenceRecordName)
            : [];
          const aiSummary = await getGoogleMeetingSummary(pastDetails?.conferenceRecordName || gm.spaceName || gm.id);
          saveMeetingArchive({
            id: gm.id || gm.spaceName,
            platform: 'GMEET',
            topic: pastDetails?.topic || gm.topic || 'Google Meet',
            startTime: pastDetails?.startTime || gm.startTime || new Date().toISOString(),
            endTime: pastDetails?.endTime || '',
            duration: pastDetails?.duration || 0,
            isB15M: false,
            participants,
            summaryTitle: aiSummary?.summaryTitle,
            summaryOverview: aiSummary?.summaryOverview,
            summaryDetails: aiSummary?.summaryDetails,
            nextSteps: aiSummary?.nextSteps
          });
        }
      } catch (gmErr) {
        // Ignored
      }
    }
  }

  const all = getMeetingArchives(10);
  if (targetDateStr) {
    const matched = all.filter(a => a.dateWib === targetDateStr);
    const others = all.filter(a => a.dateWib !== targetDateStr);
    return [...matched, ...others];
  }
  return all;
}

/**
 * Fallback deterministik jika Gemini Q&A tidak aktif / timeout.
 */
function formatMeetingQaFallback(qaCmd, archives = []) {
  if (!archives || archives.length === 0) {
    return `Mohon maaf Bapak/Ibu, saat ini belum ditemukan data ringkasan meeting terbaru di sistem maupun Zoom.\nCoba pastikan meeting sudah berakhir dan notula AI Zoom sudah tersedia.`;
  }

  const targetDateStr = qaCmd.wantsToday
    ? formatB15MFileDate(new Date())
    : (qaCmd.wantsYesterday ? formatB15MFileDate(new Date(Date.now() - 24 * 3600 * 1000)) : null);

  const chosen = (targetDateStr && archives.find(a => a.dateWib === targetDateStr)) || archives[0];
  const dateLabel = chosen.startTime ? formatB15MDate(parseToDate(chosen.startTime)) : chosen.dateWib;
  const timeStr = chosen.startTime ? formatMeetingTime(chosen.startTime) : '-';

  const lines = [
    `📋 *RINGKASAN & FOLLOW-UP RAPAT*`,
    `📌 *Topik:* ${chosen.topic || 'Meeting'}`,
    `📅 *Tanggal:* ${dateLabel} (${timeStr})`,
    ``
  ];

  if (qaCmd.asksWhoJoined && Array.isArray(chosen.participants) && chosen.participants.length > 0) {
    lines.push(`👥 *Peserta Hadir (${chosen.participants.length} orang):*`);
    lines.push(chosen.participants.slice(0, 30).join(', '));
    lines.push(``);
  }

  if (qaCmd.asksDiscussion || !qaCmd.asksFollowUp) {
    if (chosen.summaryOverview) {
      lines.push(`📖 *Pembahasan Utama:*`);
      lines.push(chosen.summaryOverview);
      lines.push(``);
    } else if (Array.isArray(chosen.summaryDetails) && chosen.summaryDetails.length > 0) {
      lines.push(`📖 *Poin Pembahasan:*`);
      chosen.summaryDetails.slice(0, 5).forEach((d, idx) => {
        lines.push(`${idx + 1}. ${d.label ? `*${d.label}:* ` : ''}${d.summary}`);
      });
      lines.push(``);
    }
  }

  if (qaCmd.asksFollowUp || !qaCmd.asksDiscussion) {
    if (Array.isArray(chosen.actionItems) && chosen.actionItems.length > 0) {
      const sorted = [...chosen.actionItems].sort((a, b) => {
        const rank = p => /urgent/i.test(p || '') ? 0 : (/high/i.test(p || '') ? 1 : 2);
        return rank(a.prioritas) - rank(b.prioritas);
      });
      lines.push(`⚡ *Daftar Follow-Up / Tindak Lanjut (${sorted.length} Item):*`);
      sorted.slice(0, 12).forEach((it, idx) => {
        const prio = it.prioritas ? `[${String(it.prioritas).toUpperCase()}] ` : '';
        const kapal = it.kapal_proyek ? `*${it.kapal_proyek}* — ` : '';
        const target = it.target_deadline ? ` _(${it.target_deadline})_` : '';
        lines.push(`${idx + 1}. ${prio}${kapal}${it.isu_rangkuman}${target} — *PIC: ${it.pic || '-'}*`);
      });
      if (sorted.length > 12) {
        lines.push(`_...dan ${sorted.length - 12} item lainnya di Excel B15M._`);
      }
      lines.push(``);
    } else if (Array.isArray(chosen.nextSteps) && chosen.nextSteps.length > 0) {
      lines.push(`⚡ *Tindak Lanjut / Follow-Up:*`);
      chosen.nextSteps.slice(0, 12).forEach((s, idx) => lines.push(`${idx + 1}. ${s}`));
      lines.push(``);
    } else {
      lines.push(`⏳ _Catatan AI (pembahasan & tindak lanjut) untuk rapat ini belum tersedia dari server Zoom._`);
      lines.push(``);
    }
  }

  lines.push(`💡 _Ketik *rekap b15m* atau *notula excel* jika ingin mengunduh file Excel lengkapnya._`);
  return lines.join('\n');
}

/**
 * Pengecekan berkala (polling) untuk meeting yang sudah selesai dan belum dikirimkan rekap pesertanya.
 */
async function pollPendingSummaries() {
  if (!globalSock) return;

  // 1. Cek meeting terjadwal di database jadwal lokal
  const pending = getMeetingsPendingSummary();
  for (const m of pending) {
    try {
      if (m.platform === 'GMEET') {
        const pastDetails = await getGooglePastMeetingDetails(m.spaceName || m.id);
        if (pastDetails && pastDetails.isEnded) {
          console.log(`🏁 Mendeteksi meeting Google Meet ${m.id} (${m.topic}) telah selesai, memproses rekap...`);
          await sendMeetingEndedSummary(m.id, pastDetails);
        }
      } else {
        const pastDetails = await getPastMeetingDetails(m.id);
        if (pastDetails && (pastDetails.endTime || pastDetails.duration > 0)) {
          console.log(`🏁 Mendeteksi meeting ${m.id} (${m.topic}) telah selesai di Zoom, memproses rekap...`);
          await sendMeetingEndedSummary(m.id, pastDetails);
        }
      }
    } catch (err) {
      // Ignored
    }
  }

  // 2. Cek meeting Zoom & Google Meet terbaru yang baru saja selesai
  const defaultRecipient = process.env.DEFAULT_NOTIFICATION_PHONE || process.env.ADMIN_PHONE;
  if (defaultRecipient) {
    try {
      const recentEnded = await getRecentEndedMeetings(3);
      for (const rm of recentEnded) {
        const local = getScheduledMeetingById(rm.id);
        if (!local || !local.summarySent) {
          await sendMeetingEndedSummary(rm.id, null, defaultRecipient);
        }
      }
    } catch (err) {
      // Ignored
    }

    try {
      const recentGMeet = await getRecentEndedGoogleMeetings(3);
      for (const gm of recentGMeet) {
        const local = getScheduledMeetingById(gm.id) || getScheduledMeetingById(gm.spaceName);
        if (!local || !local.summarySent) {
          await sendMeetingEndedSummary(gm.spaceName || gm.id, null, defaultRecipient);
        }
      }
    } catch (err) {
      // Ignored
    }
  }
}

/**
 * Pengecekan berkala (polling) untuk notula AI yang baru selesai diproses oleh server.
 */
async function pollPendingAiSummaries() {
  if (!globalSock) return;
  const pending = getMeetingsPendingAiSummary();
  if (pending.length === 0) return;

  for (const m of pending) {
    try {
      if (m.platform === 'GMEET') {
        const summary = await getGoogleMeetingSummary(m.spaceName || m.id);
        if (summary) {
          console.log(`🤖 Mendeteksi notula AI untuk Google Meet ${m.id} (${m.topic}) telah siap, mengirimkan...`);
          await sendAiSummaryNotification(m.id, summary);
        }
      } else {
        const summary = await getZoomMeetingSummary(m.id);
        if (summary) {
          console.log(`🤖 Mendeteksi notula AI untuk meeting ${m.id} (${m.topic}) telah siap, mengirimkan...`);
          await sendAiSummaryNotification(m.id, summary);
        }
      }
    } catch (err) {
      // Ignored
    }
  }
}

let lastAfternoonDigestDate = '';
let lastMorningB15MDate = '';

/**
 * Auto-Jadwal & Pengingat B15M Pagi (hari kerja Senin-Jumat pukul 07:45 - 07:55 WIB).
 * Jika belum ada jadwal Zoom jam 08:00 WIB pada hari tersebut, bot otomatis membuatkan link Zoom B15M
 * dengan Auto Cloud Recording dan mengirimkannya ke grup/nomor target.
 */
async function pollMorningB15MAutoSchedule() {
  if (!globalSock) return;
  if (String(process.env.B15M_AUTO_SCHEDULE || 'true').toLowerCase() === 'false') return;

  const tz = process.env.DEFAULT_TIMEZONE || 'Asia/Jakarta';
  const parts = getDatePartsInTimezone(new Date(), tz);
  const utcDay = new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();
  // Hanya hari kerja (Senin=1 s.d. Jumat=5)
  if (utcDay === 0 || utcDay === 6) return;
  if (parts.hour !== 7 || parts.minute < 45 || parts.minute > 55) return;

  const todayWibStr = `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
  if (lastMorningB15MDate === todayWibStr) return;

  const targetPhone = process.env.B15M_GROUP_JID || process.env.DEFAULT_NOTIFICATION_PHONE || process.env.ADMIN_PHONE;
  if (!targetPhone) return;

  lastMorningB15MDate = todayWibStr;

  try {
    await syncMeetingsWithZoom();
  } catch (e) {
    // Lanjut dengan data lokal
  }

  const active = getActiveMeetings();
  const alreadyHasMorning = active.some(m => {
    if (m.platform === 'GMEET' || !m.startTime) return false;
    return formatB15MFileDate(m.startTime) === todayWibStr && isB15MMeeting(m, m.topic, m.startTime);
  });

  if (alreadyHasMorning) {
    console.log(`☀️ [Auto-B15M 07:45] Jadwal Zoom B15M untuk ${todayWibStr} sudah tersedia, tidak membuat ulang.`);
    return;
  }

  const startTimeISO = `${todayWibStr}T08:00:00+07:00`;
  try {
    const meeting = await createZoomMeeting({
      topic: 'B15M - Fleet & Operations Sync',
      startTime: startTimeISO,
      duration: 60,
      autoRecord: true
    });

    saveScheduledMeeting({
      meetingId: meeting.meetingId,
      platform: 'ZOOM',
      topic: meeting.topic,
      startTime: startTimeISO,
      duration: 60,
      joinUrl: meeting.joinUrl,
      passcode: meeting.passcode,
      autoRecord: true,
      requesterPhone: targetPhone,
      requesterName: 'Bot Otomatis (B15M)',
      requesterJid: targetPhone,
      recordRequesterPhone: targetPhone,
      recordRequesterName: 'Bot Otomatis (B15M)',
      reminderSent: true
    });

    const msgText = [
      `☀️ *AUTO-JADWAL RAPAT PAGI B15M (${formatB15MDate(new Date())})*`,
      ``,
      `Yth. Bapak/Ibu,`,
      `Karena belum ada jadwal Zoom pukul 08.00 WIB, berikut tautan Zoom B15M yang telah disiapkan otomatis:`,
      ``,
      `📌 *Topik Agenda:* ${meeting.topic}`,
      `🗓️ *Waktu Pelaksanaan:* ${formatMeetingTime(startTimeISO)}`,
      `🔗 *Tautan Zoom:*`,
      `${meeting.joinUrl}`,
      `🆔 *Meeting ID:* ${meeting.meetingId}`,
      meeting.passcode ? `🔑 *Passcode:* ${meeting.passcode}` : null,
      `📹 *Perekaman Cloud:* Aktif`,
      ``,
      `_Setelah rapat berakhir, notula & file Excel B15M akan disusun dan dikirim otomatis._`
    ].filter(Boolean).join('\n');

    await globalSock.sendMessage(targetPhone, { text: msgText });
    console.log(`☀️ [Auto-B15M 07:45] Link Zoom B15M (${meeting.meetingId}) otomatis dibuat & dikirim ke ${targetPhone}`);
  } catch (err) {
    console.error('❌ Gagal membuat Auto-Jadwal B15M pagi:', err.message);
  }
}

/**
 * Pengingat sore otomatis (pukul 16:00 WIB) untuk menagih progres item B15M
 * berprioritas Urgent / High / Target Hari Ini yang masih belum selesai (Done).
 */
async function pollAfternoonB15MDigest() {
  if (!globalSock) return;
  const parts = getDatePartsInTimezone(new Date(), process.env.DEFAULT_TIMEZONE || 'Asia/Jakarta');
  // Jalankan pada rentang pukul 16:00 - 16:30 WIB sekali sehari
  if (parts.hour !== 16 || parts.minute > 30) return;

  const todayWibStr = `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
  if (lastAfternoonDigestDate === todayWibStr) return;

  const { archive, items } = getPendingUrgentB15MItems(todayWibStr);
  if (!archive || items.length === 0) return;

  const scheduled = getScheduledMeetingById(archive.id);
  const targetPhone = scheduled?.requesterPhone || process.env.DEFAULT_NOTIFICATION_PHONE || process.env.ADMIN_PHONE;
  if (!targetPhone) return;

  lastAfternoonDigestDate = todayWibStr;

  const lines = [
    `⏰ *PENGINGAT SORE: TINDAK LANJUT B15M (${formatB15MDate(new Date())})*`,
    `Berikut daftar *${items.length} item prioritas (Urgent / High / Target Hari Ini)* dari rapat B15M pagi tadi yang masih berstatus *On Progress / Open*:`,
    ``
  ];

  items.slice(0, 12).forEach((it, idx) => {
    const pct = Math.round((Number(it.progres) || 0) * 100);
    lines.push(`${idx + 1}. *[${it.prioritas || 'HIGH'} | ${it.target_deadline || 'HARI INI'}]* *${it.kapal_proyek || 'Operasional'}* — ${it.isu_rangkuman}`);
    lines.push(`   👤 PIC: *${it.pic || '-'}* | Status: _${it.status || 'On Progress'} (${pct}%)_`);
  });

  lines.push(``);
  lines.push(`💡 _Untuk memperbarui progres lewat chat, ketik contoh:_`);
  lines.push(`• *"update ${items[0]?.kapal_proyek || 'Kasumi'} done"*`);
  lines.push(`• *"progres ${items[0]?.kapal_proyek || 'Kasumi'} 75%"*`);

  try {
    await globalSock.sendMessage(targetPhone, { text: lines.join('\n') });
    console.log(`⏰ [Digest Sore B15M] Pengingat ${items.length} item urgent berhasil dikirim ke ${targetPhone}`);
  } catch (err) {
    console.error('Gagal mengirim pengingat sore B15M:', err.message);
  }
}

// Cek status rekap & notula meeting yang selesai setiap 2 menit
setInterval(() => {
  pollPendingSummaries().catch(() => {});
  pollPendingAiSummaries().catch(() => {});
  pollMorningB15MAutoSchedule().catch(() => {});
  pollAfternoonB15MDigest().catch(() => {});
}, 2 * 60 * 1000);


function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getDashboardHtml() {
  const activeMeetings = getActiveMeetings();
  const activeCount = activeMeetings.length;
  const isConnected = botStatus === 'connected';
  const isWaitingQr = botStatus === 'waiting_qr' && latestQr;
  const refreshInterval = isWaitingQr ? 5 : 25;

  const archives = getMeetingArchives(5);
  const latestB15M = archives.find(a => a.isB15M && Array.isArray(a.actionItems) && a.actionItems.length > 0) || null;
  const b15mItems = latestB15M?.actionItems || [];
  const totalItems = b15mItems.length;
  const urgentItems = b15mItems.filter(i => /urgent|high/i.test(i.prioritas || '')).length;
  const doneItems = b15mItems.filter(i => Number(i.progres) >= 1 || /done|selesai|100%/i.test(i.status || '')).length;
  const pendingPreview = b15mItems
    .filter(i => !(Number(i.progres) >= 1 || /done|selesai|100%/i.test(i.status || '')))
    .slice(0, 6);

  const b15mCfg = getB15MConfig();
  const masterSheetUrl = b15mCfg.masterSpreadsheetUrl || (process.env.GOOGLE_SHEETS_B15M_ID ? `https://docs.google.com/spreadsheets/d/${process.env.GOOGLE_SHEETS_B15M_ID}/edit` : '');

  const meetingsRowsHtml = activeMeetings.length > 0
    ? activeMeetings.slice(0, 6).map(m => {
        const badge = m.platform === 'GMEET' ? '<span class="pill pill-green">GMeet</span>' : '<span class="pill pill-blue">Zoom</span>';
        return `<div class="list-row">
          <div class="list-main"><b>${escapeHtml(m.topic || 'Meeting')}</b> ${badge}</div>
          <div class="list-sub">🗓️ ${escapeHtml(formatMeetingTime(m.startTime))} • ID: ${escapeHtml(m.id)}</div>
        </div>`;
      }).join('')
    : `<div class="empty-note">Belum ada jadwal meeting aktif terdaftar hari ini.</div>`;

  const b15mRowsHtml = pendingPreview.length > 0
    ? pendingPreview.map(it => {
        const pct = Math.round((Number(it.progres) || 0) * 100);
        const isUrg = /urgent|high/i.test(it.prioritas || '');
        return `<div class="list-row">
          <div class="list-main">
            <span class="pill ${isUrg ? 'pill-red' : 'pill-amber'}">${escapeHtml(it.prioritas || 'Medium')}</span>
            <b>${escapeHtml(it.kapal_proyek || 'Operasional')}</b>
            <span class="pct">${pct}%</span>
          </div>
          <div class="list-sub">${escapeHtml(it.isu_rangkuman || '')}</div>
          <div class="list-meta">👤 ${escapeHtml(it.pic || '-')} • ⏱️ ${escapeHtml(it.target_deadline || 'IN PROGRESS')}</div>
        </div>`;
      }).join('')
    : `<div class="empty-note">${latestB15M ? '🎉 Seluruh item tindak lanjut B15M sudah selesai!' : 'Belum ada arsip notula B15M tersimpan.'}</div>`;

  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Bot Zoom AI WhatsApp - Dashboard & B15M Tracker</title>
  <meta http-equiv="refresh" content="${refreshInterval}">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
      background: radial-gradient(circle at 50% 10%, #1a1f35 0%, #0b0f1c 100%);
      color: #e2e8f0;
      min-height: 100vh;
      padding: 28px 16px;
    }
    .wrap { max-width: 980px; margin: 0 auto; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 18px; }
    .card {
      background: rgba(26, 32, 53, 0.78);
      backdrop-filter: blur(14px);
      border: 1px solid rgba(255, 255, 255, 0.09);
      border-radius: 18px;
      padding: 24px;
      box-shadow: 0 18px 36px rgba(0, 0, 0, 0.45);
    }
    .hero { text-align: center; margin-bottom: 18px; }
    .badge {
      display: inline-flex; align-items: center; gap: 8px;
      padding: 6px 14px; border-radius: 9999px; font-size: 13px; font-weight: 600; margin-bottom: 14px;
    }
    .badge-online { background: rgba(34, 197, 94, 0.15); color: #4ade80; border: 1px solid rgba(34, 197, 94, 0.3); }
    .badge-waiting { background: rgba(234, 179, 8, 0.15); color: #facc15; border: 1px solid rgba(234, 179, 8, 0.3); }
    .badge-dot { width: 8px; height: 8px; border-radius: 50%; background: currentColor; }
    h1 { font-size: 22px; font-weight: 700; margin-bottom: 6px; color: #fff; }
    h2 { font-size: 15px; font-weight: 700; color: #f8fafc; margin-bottom: 12px; display: flex; justify-content: space-between; align-items: center; }
    p.desc { font-size: 13px; color: #94a3b8; margin-bottom: 18px; line-height: 1.5; }
    .qr-box { background: #fff; padding: 14px; border-radius: 14px; display: inline-block; margin-bottom: 14px; }
    .qr-box img { display: block; border-radius: 6px; }
    .stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 14px; }
    .stat-box { background: rgba(15, 23, 42, 0.65); border: 1px solid rgba(255,255,255,0.06); border-radius: 12px; padding: 12px 8px; text-align: center; }
    .stat-val { font-size: 20px; font-weight: 700; color: #fff; }
    .stat-lbl { font-size: 11px; color: #94a3b8; margin-top: 2px; }
    .chips { display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; margin-top: 10px; }
    .chip { font-size: 11px; padding: 4px 10px; border-radius: 999px; background: rgba(15, 23, 42, 0.7); border: 1px solid rgba(255,255,255,0.08); color: #cbd5e1; }
    .chip-on { border-color: rgba(74, 222, 128, 0.35); color: #86efac; }
    .list-row { background: rgba(15, 23, 42, 0.55); border: 1px solid rgba(255,255,255,0.05); border-radius: 10px; padding: 10px 12px; margin-bottom: 8px; text-align: left; }
    .list-main { font-size: 13px; color: #f8fafc; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .list-sub { font-size: 12px; color: #94a3b8; margin-top: 4px; line-height: 1.4; }
    .list-meta { font-size: 11px; color: #64748b; margin-top: 4px; }
    .pct { margin-left: auto; font-size: 11px; font-weight: 600; color: #93c5fd; }
    .pill { font-size: 10px; font-weight: 600; padding: 2px 7px; border-radius: 999px; }
    .pill-blue { background: rgba(59, 130, 246, 0.2); color: #93c5fd; }
    .pill-green { background: rgba(34, 197, 94, 0.2); color: #86efac; }
    .pill-red { background: rgba(239, 68, 68, 0.2); color: #fca5a5; }
    .pill-amber { background: rgba(245, 158, 11, 0.2); color: #fcd34d; }
    .empty-note { font-size: 12px; color: #94a3b8; padding: 14px; text-align: center; background: rgba(15, 23, 42, 0.4); border-radius: 10px; }
    .btn-link { display: inline-block; margin-top: 10px; font-size: 12px; color: #60a5fa; text-decoration: none; font-weight: 600; }
    .features { margin-top: 16px; text-align: left; background: rgba(59, 130, 246, 0.08); border: 1px solid rgba(59, 130, 246, 0.2); border-radius: 12px; padding: 12px 14px; font-size: 12px; color: #93c5fd; line-height: 1.7; }
    .footer { margin-top: 18px; text-align: center; font-size: 12px; color: #64748b; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card hero">
      ${isConnected ? `
        <div class="badge badge-online"><span class="badge-dot"></span> WhatsApp Aktif & Siap 24/7</div>
        <h1>Bot Zoom & B15M AI Dashboard</h1>
        <p class="desc">Akun: <b>${escapeHtml(connectedUser || 'Terhubung')}</b> • Uptime: <b>${Math.floor(process.uptime() / 60)} menit</b> • Auto-refresh ${refreshInterval}s</p>
        <div class="chips">
          <span class="chip chip-on">✅ Zoom API</span>
          <span class="chip ${isGoogleConfigured() ? 'chip-on' : ''}">${isGoogleConfigured() ? '✅' : '⚪'} Google Meet / Drive / Sheets</span>
          <span class="chip ${isGeminiEnabled() ? 'chip-on' : ''}">${isGeminiEnabled() ? '✅' : '⚪'} Gemini AI</span>
          <span class="chip ${isSupabaseConfigured() ? 'chip-on' : ''}">${isSupabaseConfigured() ? '✅' : '⚪'} Supabase Cloud Sync</span>
        </div>
      ` : isWaitingQr ? `
        <div class="badge badge-waiting"><span class="badge-dot"></span> Menunggu Scan WhatsApp</div>
        <h1>Scan QR Code WhatsApp</h1>
        <p class="desc">Buka WhatsApp di HP Anda &gt; Perangkat Tertaut &gt; Tautkan Perangkat</p>
        <div class="qr-box">
          <img src="https://api.qrserver.com/v1/create-qr-code/?size=260x260&margin=4&data=${encodeURIComponent(latestQr)}" alt="QR Code" width="260" height="260" />
        </div>
        <p style="font-size: 12px; color: #94a3b8;">Halaman otomatis merefresh setiap 5 detik</p>
      ` : `
        <div class="badge badge-waiting"><span class="badge-dot"></span> Menghubungkan Server...</div>
        <h1>Memulai Layanan Bot</h1>
        <p class="desc">Sedang menginisialisasi WhatsApp Baileys, Zoom API, dan sinkronisasi arsip...</p>
      `}
    </div>

    <div class="grid">
      <div class="card">
        <h2>📅 Jadwal Meeting Aktif <span class="pill pill-blue">${activeCount} Meeting</span></h2>
        ${meetingsRowsHtml}
        <div class="features">
          <b>💡 Perintah Cepat WhatsApp:</b><br>
          • "buatkan zoom jam 10 topik evaluasi" / "buatkan gmeet sekarang"<br>
          • "cek zoom live" • "kapan zoom kosong hari ini?" • "zoom gratisan"<br>
          • "notula excel" • "rekap b15m kemarin" • "notula excel tanggal 10 des"<br>
          • "meeting tadi bahas apa &amp; follow up sekarang apa?"<br>
          • "update RPK &amp; SPP done" • "progres Kasumi 75%"
        </div>
      </div>

      <div class="card">
        <h2>📋 Pelacak Tindak Lanjut B15M <span class="pill pill-green">${escapeHtml(latestB15M?.dateWib || 'Belum Ada')}</span></h2>
        <div class="stats">
          <div class="stat-box"><div class="stat-val">${totalItems}</div><div class="stat-lbl">Total</div></div>
          <div class="stat-box"><div class="stat-val" style="color:#fca5a5;">${urgentItems}</div><div class="stat-lbl">Urgent/High</div></div>
          <div class="stat-box"><div class="stat-val" style="color:#86efac;">${doneItems}</div><div class="stat-lbl">Selesai</div></div>
          <div class="stat-box"><div class="stat-val">${Math.max(0, totalItems - doneItems)}</div><div class="stat-lbl">Pending</div></div>
        </div>
        ${b15mRowsHtml}
        ${masterSheetUrl ? `<a class="btn-link" href="${escapeHtml(masterSheetUrl)}" target="_blank" rel="noopener">📊 Buka Google Sheets Master B15M →</a>` : ''}
      </div>
    </div>

    <div class="footer">Zoom & B15M AI Bot • Seven Oceans • Cloud Deployment</div>
  </div>
</body>
</html>`;
}

// -----------------------------------------------------------------------------
// 1. HEALTH CHECK & ZOOM WEBHOOK HTTP SERVER
// -----------------------------------------------------------------------------
const PORT = process.env.PORT || 8000;
const server = http.createServer(async (req, res) => {
  // Dukungan Webhook Zoom (Event: recording.completed & URL Validation)
  if (req.method === 'POST' && (req.url === '/webhook/zoom' || req.url === '/zoom/webhook')) {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      try {
        const data = JSON.parse(body || '{}');

        // URL Validation challenge dari Zoom Marketplace
        if (data.event === 'endpoint.url_validation') {
          const plainToken = data.payload?.plainToken;
          const secret = process.env.ZOOM_WEBHOOK_SECRET_TOKEN || process.env.ZOOM_CLIENT_SECRET || '';
          const hash = crypto.createHmac('sha256', secret).update(plainToken).digest('hex');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ plainToken, encryptedToken: hash }));
        }

        // Event rekaman selesai dari Zoom Cloud
        if (data.event === 'recording.completed') {
          const obj = data.payload?.object;
          if (obj) {
            console.log(`📹 [Zoom Webhook] Rekaman selesai untuk meeting ID: ${obj.id}`);
            const meetings = getActiveMeetings();
            const targetMeeting = meetings.find(m => String(m.id).trim() === String(obj.id).trim());

            const recData = {
              shareUrl: obj.share_url || '',
              password: obj.password || ''
            };

            if (targetMeeting) {
              await sendRecordingNotification(targetMeeting, recData);
            }
          }
        }

        // Event meeting selesai dari Zoom (Kirim laporan rekap kehadiran & durasi)
        if (data.event === 'meeting.ended') {
          const obj = data.payload?.object;
          if (obj && obj.id) {
            console.log(`🏁 [Zoom Webhook] Meeting selesai untuk meeting ID: ${obj.id}`);
            // Beri jeda 8 detik agar data log peserta selesai diproses oleh Zoom
            setTimeout(() => {
              sendMeetingEndedSummary(obj.id, obj).catch(err => {
                console.error(`Gagal memproses rekap webhook meeting ${obj.id}:`, err.message);
              });
            }, 8000);
          }
        }

        // Event ringkasan notula Zoom AI selesai dibuat (Zoom AI Companion)
        if (data.event === 'meeting.summary_completed') {
          const obj = data.payload?.object;
          const mId = obj?.id || obj?.meeting_id;
          if (mId) {
            console.log(`🤖 [Zoom Webhook] Notula AI selesai untuk meeting ID: ${mId}`);
            sendAiSummaryNotification(mId, obj).catch(err => {
              console.error(`Gagal memproses notula AI webhook meeting ${mId}:`, err.message);
            });
          }
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'success' }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  // API Status Endpoint
  if (req.url === '/health' || req.url === '/status') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({
      status: 'ok',
      botStatus,
      connectedUser,
      activeMeetingsCount: getActiveMeetings().length,
      uptimeSeconds: Math.floor(process.uptime())
    }));
  }

  // API Daftar Semua Grup WhatsApp yang Diikuti Bot (tanpa perlu chat di grup)
  if (req.url === '/api/groups' || req.url.startsWith('/api/groups?')) {
    try {
      if (!globalSock || botStatus !== 'connected') {
        res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'Bot WhatsApp belum terhubung.' }));
      }
      const groupsObj = await globalSock.groupFetchAllParticipating();
      const groups = Object.values(groupsObj || {})
        .map(g => ({
          name: g.subject || '(Tanpa Nama)',
          jid: g.id,
          participantsCount: Array.isArray(g.participants) ? g.participants.length : 0
        }))
        .sort((a, b) => a.name.localeCompare(b.name));

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ total: groups.length, groups }, null, 2));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: err.message }));
    }
  }

  // API Cek Notula & Rekap Meeting Terakhir (JSON)
  if (req.url.startsWith('/api/latest-summary')) {
    try {
      const recent = await getRecentEndedMeetings(1);
      if (recent.length === 0) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'Belum ada meeting yang selesai.' }));
      }
      const mId = recent[0].id;
      const details = await getPastMeetingDetails(mId);
      const participants = await getPastMeetingParticipants(mId);
      const aiSummary = await getZoomMeetingSummary(mId);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({
        meeting: details || recent[0],
        participants,
        aiSummary
      }, null, 2));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: err.message }));
    }
  }

  // API Kirim Rekap Manual ke WhatsApp via HTTP
  if (req.url.startsWith('/api/send-summary')) {
    try {
      const urlObj = new URL(req.url, `http://${req.headers.host}`);
      let meetingId = urlObj.searchParams.get('meetingId');
      const phoneParam = urlObj.searchParams.get('phone');
      const phone = phoneParam ? (phoneParam.includes('@') ? phoneParam : `${phoneParam}@s.whatsapp.net`) : null;

      if (!meetingId) {
        const recent = await getRecentEndedMeetings(1);
        if (recent.length > 0) meetingId = recent[0].id;
      }

      if (!meetingId) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: 'Meeting ID tidak ditemukan.' }));
      }

      const ok = await sendMeetingEndedSummary(meetingId, null, phone);
      res.writeHead(ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ success: ok, meetingId, sentTo: phone }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: err.message }));
    }
  }

  // Dashboard Web / Scan QR
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(getDashboardHtml());
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.log(`⚠️ Port ${PORT} sudah digunakan oleh proses bot lain! Mencegah bot ganda berjalan bersamaan.`);
    process.exit(0);
  } else {
    console.error('HTTP server error:', err);
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`🌐 Health check & Webhook server berjalan di port ${PORT}`);
});

// -----------------------------------------------------------------------------
// 2. WHATSAPP BAILEYS BOT (SCAN QR DI TERMINAL)
// -----------------------------------------------------------------------------
let consecutive405Count = 0;

async function startBot() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_FOLDER);
  let version = [2, 3000, 1056633114];
  let isLatest = false;
  try {
    const waWeb = await fetchLatestWaWebVersion();
    if (waWeb?.version && Array.isArray(waWeb.version)) {
      version = waWeb.version;
      isLatest = Boolean(waWeb.isLatest);
    } else {
      const fetched = await fetchLatestBaileysVersion();
      if (fetched?.version) {
        version = fetched.version;
        isLatest = fetched.isLatest;
      }
    }
  } catch (verErr) {
    try {
      const fetched = await fetchLatestBaileysVersion();
      if (fetched?.version) {
        version = fetched.version;
        isLatest = fetched.isLatest;
      }
    } catch (fallbackErr) {
      console.warn('⚠️ Gagal mengambil versi terbaru WhatsApp Web, menggunakan versi fallback:', verErr.message);
    }
  }

  console.log(`\n🤖 Menjalankan WhatsApp Bot Zoom (WA Web v${version.join('.')}, isLatest: ${isLatest})...`);

  const sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: 'silent' }), // Log bersih tanpa spam Baileys
    printQRInTerminal: false,
    browser: Browsers.ubuntu('Chrome')
  });
  globalSock = sock;

  // Simpan kredensial login setiap kali ada pembaruan sesi
  sock.ev.on('creds.update', saveCreds);

  // Pantau status koneksi & cetak QR Code di terminal
  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      consecutive405Count = 0;
      latestQr = qr;
      botStatus = 'waiting_qr';
      console.log('\n============================================================');
      console.log('📌 SCAN QR CODE DI BAWAH INI DENGAN WHATSAPP ANDA:');
      console.log('   (Buka WA di HP -> Titik Tiga / Pengaturan -> Perangkat Tertaut -> Tautkan Perangkat)');
      console.log('============================================================\n');
      qrcode.generate(qr, { small: true });
    }

    if (connection === 'close') {
      botStatus = 'disconnected';
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      
      // Jika digantikan sesi baru (440), jangan reconnect agar tidak terjadi perang koneksi bolak-balik
      if (statusCode === DisconnectReason.connectionReplaced) {
        console.log('⚠️ Sesi WhatsApp digantikan oleh koneksi bot baru (Status 440). Bot berhenti untuk mencegah konflik.');
        process.exit(0);
      }

      const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
      console.log(`⚠️ Koneksi terputus (Status: ${statusCode}). Reconnect: ${shouldReconnect}`);

      if (statusCode === 405) {
        consecutive405Count++;
        if (consecutive405Count >= 3) {
          console.log('🧹 Terjadi Status 405 berulang (3x), membersihkan sesi auth lama agar QR baru dapat dibuat...');
          try {
            fs.rmSync(AUTH_FOLDER, { recursive: true, force: true });
          } catch (rmErr) {
            console.error('Gagal membersihkan auth folder:', rmErr.message);
          }
          consecutive405Count = 0;
        }
      } else {
        consecutive405Count = 0;
      }

      if (shouldReconnect) {
        const retryDelayMs = statusCode === 405 ? 6000 : 3000;
        console.log(`🔄 Menghubungkan kembali dalam ${retryDelayMs / 1000} detik...`);
        setTimeout(() => launchBotWithRetry(), retryDelayMs);
      } else {
        console.log('❌ Sesi telah logout dari WhatsApp. Membersihkan sesi lama dan menyiapkan QR baru...');
        try {
          fs.rmSync(AUTH_FOLDER, { recursive: true, force: true });
        } catch (rmErr) {
          console.error('Gagal membersihkan auth folder:', rmErr.message);
        }
        setTimeout(() => launchBotWithRetry(), 2000);
      }
    } else if (connection === 'open') {
      consecutive405Count = 0;
      latestQr = null;
      botStatus = 'connected';
      connectedUser = sock?.user?.id ? sock.user.id.split(':')[0] : 'Aktif';
      console.log('\n============================================================');
      console.log('✅ WHATSAPP BOT BERHASIL TERHUBUNG & SIAP DIGUNAKAN 24/7!');
      console.log('   Nomor Anda sekarang siap menerima perintah jadwal meeting Zoom.');
      console.log('============================================================\n');

      // Sinkronisasi storage cloud (Supabase) & jadwal Zoom saat bot terhubung
      try {
        await hydrateStorageFromSupabase();
      } catch (hydErr) {
        console.warn('⚠️ Gagal hydrate Supabase awal:', hydErr.message);
      }

      try {
        await syncMeetingsWithZoom();
      } catch (syncErr) {
        console.error('Gagal sinkronisasi meeting awal:', syncErr.message);
      }

      // Cek rekaman yang sudah selesai & siap dikirimkan
      setTimeout(() => {
        pollPendingRecordings().catch(err => console.error('Gagal poll rekaman awal:', err.message));
        pollPendingSummaries().catch(err => console.error('Gagal poll rekap meeting awal:', err.message));
      }, 3000);
    }
  });

  // Tangani pesan WhatsApp masuk
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    for (const msg of messages) {
      // Abaikan update status atau broadcast
      if (msg.key.remoteJid === 'status@broadcast') continue;

      // Ambil teks pesan atau deteksi pesan audio/Voice Note
      const isAudio = Boolean(msg.message?.audioMessage);
      let messageText =
        msg.message?.conversation ||
        msg.message?.extendedTextMessage?.text ||
        msg.message?.imageMessage?.caption ||
        '';

      if (!messageText && !isAudio) continue;

      const remoteJid = msg.key.remoteJid;
      const senderName = msg.pushName || 'Teman';
      const isFromMe = msg.key.fromMe;
      const isGroup = remoteJid.endsWith('@g.us');
      const isPrivateChat = !isGroup;

      // Cek apakah bot di-tag / di-mention di grup atau membalas (quote) pesan bot
      const contextInfo = msg.message?.extendedTextMessage?.contextInfo ||
                          msg.message?.audioMessage?.contextInfo ||
                          msg.message?.imageMessage?.contextInfo;
      const mentionedJid = contextInfo?.mentionedJid || [];
      const botPhone = (sock.user?.id || sock.authState?.creds?.me?.id || '').split(':')[0].split('@')[0].replace(/\D/g, '');
      const botLid = (sock.user?.lid || sock.authState?.creds?.me?.lid || '').split(':')[0].split('@')[0].replace(/\D/g, '');
      const botName = (sock.user?.name || sock.authState?.creds?.me?.name || '').toLowerCase();

      // Cek apakah peserta yang di-quote adalah bot (via nomor HP, via LID, atau contextInfo.fromMe)
      const quotedParticipant = (contextInfo?.participant || '').split(':')[0].split('@')[0].replace(/\D/g, '');
      const isQuotedParticipantBot = Boolean(
        contextInfo?.fromMe === true ||
        (botPhone && quotedParticipant === botPhone) ||
        (botLid && quotedParticipant === botLid) ||
        (botPhone && (contextInfo?.participant || '').includes(botPhone)) ||
        (botLid && (contextInfo?.participant || '').includes(botLid))
      );

      // Cek apakah teks pesan yang dikutip berasal dari bot (signature check template bot)
      const quotedText = contextInfo?.quotedMessage?.conversation ||
                         contextInfo?.quotedMessage?.extendedTextMessage?.text ||
                         contextInfo?.quotedMessage?.imageMessage?.caption ||
                         '';

      const isQuotedTemplateBot = Boolean(
        quotedText && (
          quotedText.includes('Ketersediaan Jam Akun Zoom') ||
          quotedText.includes('Slot Jam Kosong') ||
          quotedText.includes('Jadwal Terisi') ||
          quotedText.includes('Link Zoom Meeting') ||
          quotedText.includes('Tautan Google Meet') ||
          quotedText.includes('NOTULA RAPAT') ||
          quotedText.includes('LAPORAN KEHADIRAN') ||
          quotedText.includes('Yth. Bapak/Ibu') ||
          quotedText.includes('Jadwal Zoom') ||
          quotedText.includes('Mohon maaf Bapak/Ibu') ||
          quotedText.includes('Pemberitahuan Jadwal') ||
          quotedText.includes('Kode Meeting:') ||
          quotedText.includes('Notula Rapat & Pelacak')
        )
      );

      const isQuotedBot = Boolean(isQuotedParticipantBot || isQuotedTemplateBot);

      // Cek apakah bot di-mention di grup (via mentionedJid HP / LID atau tag teks)
      const isMentionedInJid = mentionedJid.some(jid => {
        const cleanJid = jid.split(':')[0].split('@')[0].replace(/\D/g, '');
        return (botPhone && cleanJid === botPhone) ||
               (botLid && cleanJid === botLid) ||
               (botPhone && jid.includes(botPhone)) ||
               (botLid && jid.includes(botLid));
      });

      const hasBotTagInText = Boolean(
        /@(?:bot|istri\s*tercinta)\b/i.test(messageText) ||
        (botName && messageText.toLowerCase().includes(`@${botName}`)) ||
        (botPhone && messageText.includes(`@${botPhone}`))
      );

      const isBotMentioned = Boolean(isMentionedInJid || hasBotTagInText || isQuotedBot);

      // Cegah looping jika pesan berasal dari akun bot itu sendiri
      if (isFromMe) continue;

      let isVoiceNote = false;
      let voiceTranscription = '';

      // Pemrosesan Voice Note (VN) jika pesan berupa audio
      if (isAudio) {
        const allowAudio = isPrivateChat || isBotMentioned;

        if (allowAudio && isGeminiEnabled()) {
          try {
            console.log(`\n🎙️ [Voice Note Masuk] Mengunduh pesan suara dari ${senderName} (${remoteJid})...`);
            await sock.readMessages([msg.key]);
            const audioBuffer = await downloadMediaMessage(
              msg,
              'buffer',
              {},
              {
                logger: pino({ level: 'silent' }),
                reuploadRequest: sock.updateMediaMessage
              }
            );

            if (audioBuffer && audioBuffer.length > 0) {
              const mimeType = msg.message.audioMessage.mimetype || 'audio/ogg';
              console.log(`🎙️ [Gemini Audio AI] Mentranskripsi suara (${audioBuffer.length} bytes)...`);
              const transcribed = await transcribeAudio(audioBuffer, mimeType, senderName);

              if (transcribed && transcribed.trim()) {
                console.log(`🎙️ [Transkrip Suara Berhasil]: "${transcribed}"`);
                messageText = transcribed.trim();
                isVoiceNote = true;
                voiceTranscription = transcribed.trim();
              }
            }
          } catch (audioErr) {
            console.error('❌ Gagal memproses pesan suara:', audioErr.message);
          }
        }

        if (!messageText || messageText.trim() === '') {
          continue; // Jika audio gagal ditranskrip atau bukan untuk bot, abaikan
        }
      }

      // Bersihkan mention tag bot dari teks (misal "@62812345678", "@Istri tercinta", "@bot")
      let cleanText = (messageText || '').trim();
      if (botPhone) {
        cleanText = cleanText.replace(new RegExp(`@${botPhone}\\b`, 'gi'), '').trim();
      }
      if (botLid) {
        cleanText = cleanText.replace(new RegExp(`@${botLid}\\b`, 'gi'), '').trim();
      }
      cleanText = cleanText.replace(/@(?:bot|istri\s*tercinta)\b/gi, '').trim();
      if (botName) {
        cleanText = cleanText.replace(new RegExp(`@${botName}\\b`, 'gi'), '').trim();
      }

      // Proteksi Grup: Di dalam grup WhatsApp, abaikan obrolan biasa yang BUKAN tentang meeting/jadwal/slot kosong
      // jika bot tidak di-tag/di-mention langsung oleh anggota grup (mencegah bot ikut-ikutan obrolan lain)
      if (isGroup && !isBotMentioned && !isVoiceNote && !isQuotedBot) {
        const hasMeetingContext = /(?:zoom|gmeet|google\s+meet|\bmeet\b|meeting|miting|jadwal|rapat|kosong|slot|b15m|b\s*15m|rekap|notula|notulan|notulensi|follow\s*-?\s*up|tindak\s*lanjut|update|progres|progress|gratis|cadangan|free|rekam|merekam|direkam)/i.test(cleanText) ||
                                  /^[!/#]/.test(cleanText) ||
                                  Boolean(parseEmptySlotsCommand(cleanText)) ||
                                  Boolean(parseFreeZoomCommand(cleanText)) ||
                                  Boolean(parseSummaryCommand(cleanText)) ||
                                  Boolean(parseMeetingQaCommand(cleanText)) ||
                                  Boolean(parseUpdateActionItemCommand(cleanText)) ||
                                  Boolean(parseLiveStatusCommand(cleanText)) ||
                                  Boolean(parseFlexibleMeetingQuery(cleanText));
        if (!hasMeetingContext) {
          continue; // Lewati obrolan biasa antar anggota grup agar bot tidak ikut-ikutan
        }
      }

      // Cegah looping jika pesan merupakan balasan teks template bot
      if (
        messageText.startsWith('Yth. Bapak/Ibu') ||
        messageText.startsWith('Mohon maaf Bapak/Ibu') ||
        messageText.startsWith('Pemberitahuan Jadwal') ||
        messageText.startsWith('Berikut Pak/Bu') ||
        messageText.startsWith('Mohon maaf Pak/Bu') ||
        messageText.startsWith('Untuk di jam') ||
        messageText.startsWith('*✅ Link Zoom Meeting') ||
        messageText.startsWith('✅ *Jadwal Zoom') ||
        messageText.startsWith('✅ *Konfirmasi') ||
        messageText.startsWith('📊 *LAPORAN') ||
        messageText.startsWith('📹 *NOTIFIKASI') ||
        messageText.startsWith('📅') ||
        messageText.startsWith('🎬') ||
        messageText.startsWith('👋 Halo') ||
        messageText.startsWith('Maaf Pak/Bu, terjadi kendala') ||
        messageText.startsWith('Maaf Pak/Bu, tidak ditemukan')
      ) {
        continue;
      }

      // -----------------------------------------------------------------------
      // 0. PERINTAH CEK ID GRUP / CHAT (!groupid / !chatid / !listgrup)
      // -----------------------------------------------------------------------
      if (/^[!/#](?:groupid|chatid|jid)\b/i.test(cleanText)) {
        await sock.readMessages([msg.key]);
        await sock.sendMessage(remoteJid, {
          text: `🆔 *ID Chat / Grup Ini:*\n\`${remoteJid}\`\n\n_Salin kode di atas untuk variabel \`B15M_GROUP_JID\` di Railway jika ingin notifikasi/auto-jadwal B15M masuk ke chat ini._`
        }, { quoted: msg });
        continue;
      }

      if (/^[!/#](?:listgrup|listgroup|groups|daftargrup)\b/i.test(cleanText)) {
        await sock.readMessages([msg.key]);
        try {
          const groupsObj = await sock.groupFetchAllParticipating();
          const groups = Object.values(groupsObj || {})
            .map(g => ({
              name: g.subject || '(Tanpa Nama)',
              jid: g.id,
              count: Array.isArray(g.participants) ? g.participants.length : 0
            }))
            .sort((a, b) => a.name.localeCompare(b.name));

          if (groups.length === 0) {
            await sock.sendMessage(remoteJid, { text: `Belum ada grup WhatsApp yang diikuti akun bot ini.` }, { quoted: msg });
          } else {
            const lines = [
              `📋 *DAFTAR SEMUA GRUP WHATSAPP (${groups.length} Grup)*`,
              `_Diambil langsung tanpa mengirim pesan ke grup mana pun:_`,
              ``
            ];
            groups.forEach((g, idx) => {
              lines.push(`${idx + 1}. *${g.name}* (${g.count} anggota)`);
              lines.push(`   🆔 \`${g.jid}\``);
            });
            lines.push(``);
            lines.push(`_Salin ID yang diinginkan ke variabel \`B15M_GROUP_JID\` di Railway._`);
            await sock.sendMessage(remoteJid, { text: lines.join('\n') }, { quoted: msg });
          }
        } catch (grpErr) {
          await sock.sendMessage(remoteJid, { text: `Maaf Pak/Bu, gagal mengambil daftar grup: ${grpErr.message}` }, { quoted: msg });
        }
        continue;
      }

      // -----------------------------------------------------------------------
      // A. CEK PERINTAH BATALKAN / HAPUS MEETING
      // -----------------------------------------------------------------------
      const cancelCmd = parseCancelCommand(cleanText);
      if (cancelCmd) {
        console.log(`\n🗑️ [Perintah Batal Masuk] Dari: ${senderName} (${remoteJid}): "${cleanText}"`);
        try {
          await sock.readMessages([msg.key]);

          const activeMeetings = getActiveMeetings();
          let matchedMeeting = null;

          if (cancelCmd.meetingId) {
            matchedMeeting = activeMeetings.find(m => String(m.id).includes(cancelCmd.meetingId));
          } else if (cancelCmd.matchedHour !== null) {
            matchedMeeting = activeMeetings.find(m => {
              const parts = getDatePartsInTimezone(m.startTime, process.env.DEFAULT_TIMEZONE || 'Asia/Jakarta');
              const hourMatch = parts.hour === cancelCmd.matchedHour ||
                                (cancelCmd.matchedHour > 12 && parts.hour === cancelCmd.matchedHour - 12) ||
                                (cancelCmd.matchedHour <= 12 && parts.hour === cancelCmd.matchedHour + 12);
              if (!hourMatch) return false;
              if (cancelCmd.matchedMinute !== null && cancelCmd.matchedMinute !== undefined && cancelCmd.matchedMinute > 0) {
                return parts.minute === cancelCmd.matchedMinute;
              }
              return true;
            });
          } else if (cancelCmd.targetTopic) {
            const term = cancelCmd.targetTopic.toLowerCase();
            matchedMeeting = activeMeetings.find(m => {
              const top = (m.topic || '').toLowerCase();
              return top.includes(term) || term.includes(top);
            });
          } else if (activeMeetings.length === 1) {
            matchedMeeting = activeMeetings[0];
          }

          if (!matchedMeeting) {
            const noMatchText = `Mohon maaf Bapak/Ibu, tidak ditemukan jadwal meeting yang cocok untuk dibatalkan.\nKetik *cek jadwal zoom* untuk melihat daftar jadwal yang masih aktif.`;
            await sock.sendMessage(remoteJid, { text: noMatchText }, { quoted: msg });
            continue;
          }

          // Cek otorisasi pengirim (khusus pembuat rapat atau nomor Admin)
          const senderParticipant = msg.key.participant || remoteJid;
          if (!isAuthorizedSender(senderParticipant, matchedMeeting)) {
            const denyCancel = `Mohon maaf Bapak/Ibu, pembatalan jadwal meeting hanya dapat dilakukan oleh pembuat rapat atau nomor Admin.`;
            await sock.sendMessage(remoteJid, { text: denyCancel }, { quoted: msg });
            continue;
          }

          const isGMeet = matchedMeeting.platform === 'GMEET';
          if (!isGMeet) {
            try {
              await deleteZoomMeeting(matchedMeeting.id);
            } catch (delApiErr) {
              console.warn(`Peringatan saat panggil Zoom API delete (${delApiErr.message}), tetap bersihkan lokal.`);
            }
          }

          removeScheduledMeeting(matchedMeeting.id);

          const formattedTime = formatMeetingTime(matchedMeeting.startTime);
          const platformName = isGMeet ? 'Google Meet' : 'Zoom';
          const replyCancel = [
            isVoiceNote ? `🎙️ _Pesan Suara: "${voiceTranscription}"_\n` : null,
            `✅ *Jadwal ${platformName} Berhasil Dibatalkan & Dihapus:*`,
            `📌 *Topik:* ${matchedMeeting.topic}`,
            `🗓️ *Waktu:* ${formattedTime}`,
            `🆔 *ID Meeting:* ${matchedMeeting.id}`,
            ``,
            `Jadwal pada jam tersebut sekarang sudah kosong dan bisa digunakan kembali.`
          ].filter(Boolean).join('\n');

          await sock.sendMessage(remoteJid, { text: replyCancel }, { quoted: msg });
          console.log(`✅ Meeting ${matchedMeeting.id} (${matchedMeeting.topic}) [${platformName}] berhasil dibatalkan.`);
        } catch (cancelErr) {
          console.error('❌ Error memproses pembatalan meeting:', cancelErr);
        }
        continue;
      }

      // -----------------------------------------------------------------------
      // B. CEK PERINTAH UBAH / EDIT / RESCHEDULE JADWAL MEETING
      // -----------------------------------------------------------------------
      const editCmd = parseEditCommand(cleanText);
      if (editCmd) {
        console.log(`\n✏️ [Perintah Edit Masuk] Dari: ${senderName} (${remoteJid}): "${cleanText}"`);
        try {
          await sock.readMessages([msg.key]);

          const activeMeetings = getActiveMeetings();
          let matchedMeeting = null;

          if (editCmd.meetingId) {
            matchedMeeting = activeMeetings.find(m => String(m.id).includes(editCmd.meetingId));
          } else if (editCmd.targetOldHour !== null) {
            matchedMeeting = activeMeetings.find(m => {
              const parts = getDatePartsInTimezone(m.startTime, process.env.DEFAULT_TIMEZONE || 'Asia/Jakarta');
              return parts.hour === editCmd.targetOldHour ||
                     (editCmd.targetOldHour > 12 && parts.hour === editCmd.targetOldHour - 12) ||
                     (editCmd.targetOldHour <= 12 && parts.hour === editCmd.targetOldHour + 12);
            });
          } else if (editCmd.targetTopic) {
            const term = editCmd.targetTopic.toLowerCase();
            matchedMeeting = activeMeetings.find(m => {
              const top = (m.topic || '').toLowerCase();
              return top.includes(term) || term.includes(top);
            });
          }
          
          if (!matchedMeeting && activeMeetings.length === 1 && (editCmd.newStartTime || editCmd.newTopic)) {
            matchedMeeting = activeMeetings[0];
          }

          // Beri tahu user jika meeting yang dimaksud tidak ditemukan atau instruksi perubahan belum jelas
          if (!matchedMeeting) {
            const noEditMatch = `Mohon maaf Bapak/Ibu, tidak ditemukan jadwal meeting yang cocok untuk diubah.\nKetik *cek jadwal zoom* untuk melihat daftar jadwal yang masih aktif.`;
            await sock.sendMessage(remoteJid, { text: noEditMatch }, { quoted: msg });
            continue;
          }
          if (!editCmd.newStartTime && !editCmd.newTopic) {
            continue;
          }

          // Cek otorisasi pengirim (khusus pembuat rapat atau nomor Admin)
          const senderParticipant = msg.key.participant || remoteJid;
          if (!isAuthorizedSender(senderParticipant, matchedMeeting)) {
            const denyEdit = `Mohon maaf Bapak/Ibu, perubahan jadwal meeting hanya dapat dilakukan oleh pembuat rapat atau nomor Admin.`;
            await sock.sendMessage(remoteJid, { text: denyEdit }, { quoted: msg });
            continue;
          }

          const isGMeet = matchedMeeting.platform === 'GMEET';
          const newStartTime = editCmd.newStartTime || matchedMeeting.startTime;
          const newTopic = editCmd.newTopic || matchedMeeting.topic;
          const duration = matchedMeeting.duration || 60;

          // Cek bentrok jika waktu berubah (hanya untuk Zoom, karena host Zoom tidak bisa double meeting)
          if (!isGMeet && editCmd.newStartTime && editCmd.newStartTime !== matchedMeeting.startTime) {
            const { hasConflict, conflictingMeeting } = await checkScheduleConflict(newStartTime, duration, matchedMeeting.id);
            if (hasConflict && conflictingMeeting) {
              const replyConflict = formatConflictSuggestionMessage(conflictingMeeting);
              await sock.sendMessage(remoteJid, { text: replyConflict }, { quoted: msg });
              continue;
            }
          }

          // Panggil Zoom API untuk update meeting jika platform Zoom
          if (!isGMeet) {
            try {
              await updateZoomMeeting(matchedMeeting.id, {
                topic: newTopic,
                startTime: newStartTime,
                duration: duration
              });
            } catch (zoomUpdateErr) {
              console.error('Gagal update meeting di server Zoom:', zoomUpdateErr.message);
              const errMsg = `Mohon maaf, terjadi kendala saat memperbarui meeting di Zoom: ${zoomUpdateErr.message}`;
              await sock.sendMessage(remoteJid, { text: errMsg }, { quoted: msg });
              continue;
            }
          }

          // Perbarui di database lokal
          updateScheduledMeeting(matchedMeeting.id, {
            topic: newTopic,
            startTime: newStartTime,
            duration: duration
          });

          const formattedNewTime = formatMeetingTime(newStartTime);
          const platformName = isGMeet ? 'Google Meet' : 'Zoom';
          const replySuccessEdit = [
            `✅ *Jadwal ${platformName} Berhasil Diperbarui / Reschedule:*`,
            `📌 *Topik:* ${newTopic}`,
            `🗓️ *Waktu Baru:* ${formattedNewTime}`,
            `🆔 *ID Meeting:* ${matchedMeeting.id}`,
            (!isGMeet && matchedMeeting.passcode) ? `🔑 *Passcode:* ${matchedMeeting.passcode}` : null,
            `🔗 *Link ${platformName}:*`,
            `${matchedMeeting.joinUrl}`,
            ``,
            `Link meeting tetap sama dan jadwal sudah diperbarui.`
          ].filter(Boolean).join('\n');

          await sock.sendMessage(remoteJid, { text: replySuccessEdit }, { quoted: msg });
          console.log(`✅ Meeting ${matchedMeeting.id} [${platformName}] berhasil diupdate ke waktu: ${formattedNewTime}, topik: ${newTopic}`);
        } catch (editErr) {
          console.error('❌ Error memproses edit meeting:', editErr);
        }
        continue;
      }

      // -----------------------------------------------------------------------
      // C. CEK PERINTAH LIHAT DAFTAR JADWAL ZOOM
      // -----------------------------------------------------------------------
      const listCmd = parseListCommand(cleanText);
      if (listCmd) {
        console.log(`\n📋 [Perintah Cek Jadwal] Dari: ${senderName} (${remoteJid}): "${cleanText}"`);
        try {
          await sock.readMessages([msg.key]);

          const validMeetings = await syncMeetingsWithZoom();

          if (validMeetings.length === 0) {
            const emptyReply = `📅 Saat ini belum ada jadwal meeting Zoom yang aktif.\nSeluruh jam masih kosong dan siap digunakan!`;
            await sock.sendMessage(remoteJid, { text: emptyReply }, { quoted: msg });
            continue;
          }

          const lines = [
            isVoiceNote ? `🎙️ _Pesan Suara: "${voiceTranscription}"_\n` : null,
            `📅 *Daftar Jadwal Meeting Zoom Aktif:*`,
            ``
          ].filter(Boolean);

          validMeetings.forEach((m, idx) => {
            const fTime = formatMeetingTime(m.startTime);
            lines.push(`${idx + 1}. *${m.topic}*`);
            lines.push(`   🗓️ Waktu: ${fTime}`);
            lines.push(`   🆔 Meeting ID: ${m.id}`);
            lines.push(``);
          });

          const firstMeetingHour = getDatePartsInTimezone(validMeetings[0].startTime, process.env.DEFAULT_TIMEZONE || 'Asia/Jakarta').hour;
          lines.push(`_Untuk membatalkan jadwal, contoh: "hapus zoom jam ${firstMeetingHour}"_`);
          lines.push(`_Untuk mengubah jadwal, contoh: "ubah zoom jam ${firstMeetingHour} jadi jam 4 sore"_`);

          await sock.sendMessage(remoteJid, { text: lines.join('\n') }, { quoted: msg });
        } catch (listErr) {
          console.error('❌ Error menampilkan daftar meeting:', listErr);
        }
        continue;
      }

      // -----------------------------------------------------------------------
      // C2. CEK PERINTAH SLOT WAKTU / JAM KOSONG ("kapan zoom kosong?", "!kosong")
      // -----------------------------------------------------------------------
      const emptySlotsCmd = parseEmptySlotsCommand(cleanText);
      if (emptySlotsCmd) {
        console.log(`\n🔍 [Perintah Cek Slot Kosong Masuk] Dari: ${senderName} (${remoteJid}): "${cleanText}"`);
        try {
          await sock.readMessages([msg.key]);

          try {
            await syncMeetingsWithZoom();
          } catch (e) {
            // Gunakan data lokal jika sync gagal
          }

          const slotsData = getAvailableTimeSlots(emptySlotsCmd.dayOffset, process.env.DEFAULT_TIMEZONE || 'Asia/Jakarta');
          const dayLabel = emptySlotsCmd.dayOffset === 0 ? 'Hari Ini' : (emptySlotsCmd.dayOffset === 1 ? 'Besok' : 'Lusa');

          const lines = [
            isVoiceNote ? `🎙️ _Pesan Suara: "${voiceTranscription}"_\n` : null,
            `📅 *Ketersediaan Jam Akun Zoom (${dayLabel} - ${slotsData.formattedDate}):*`,
            ``
          ].filter(Boolean);

          if (slotsData.booked.length > 0) {
            lines.push(`🔴 *Jadwal Terisi / Sedang Dipakai:*`);
            slotsData.booked.forEach(b => {
              lines.push(`• ${b.formattedStart} - ${b.formattedEnd} WIB: *${b.topic}*`);
            });
            lines.push(``);
          } else {
            lines.push(`✨ _Belum ada jadwal meeting Zoom yang terdaftar untuk hari ini._`);
            lines.push(``);
          }

          if (slotsData.free.length > 0) {
            lines.push(`🟢 *Slot Jam Kosong yang Siap Digunakan:*`);
            slotsData.free.forEach(f => {
              lines.push(`• Pukul *${f.formattedStart} - ${f.formattedEnd} WIB*`);
            });
          } else {
            lines.push(`⚠️ _Seluruh slot jam operasional hari ini sudah terisi penuh._`);
          }

          lines.push(``);
          lines.push(`💡 _Contoh pesan: "buatkan zoom jam 14.00 topik evaluasi"_`);

          await sock.sendMessage(remoteJid, { text: lines.join('\n') }, { quoted: msg });
          console.log(`✅ Informasi slot kosong berhasil dikirim ke ${remoteJid}`);
        } catch (slotErr) {
          console.error('❌ Error menampilkan slot kosong:', slotErr);
        }
        continue;
      }

      // -----------------------------------------------------------------------
      // D. CEK PERINTAH REKAM LIVE (Meeting Sedang Berlangsung)
      // -----------------------------------------------------------------------
      const liveRecCmd = parseLiveRecordCommand(cleanText);
      if (liveRecCmd) {
        console.log(`\n📹 [Perintah Rekam Live Masuk] Dari: ${senderName} (${remoteJid}): "${cleanText}"`);
        try {
          await sock.readMessages([msg.key]);

          const liveMeeting = getCurrentLiveMeeting();
          if (!liveMeeting) {
            const noLiveText = `Mohon maaf Pak/Bu, saat ini tidak terdeteksi meeting Zoom yang sedang aktif untuk direkam.\nKetik *cek jadwal zoom* untuk melihat daftar jadwal meeting.`;
            await sock.sendMessage(remoteJid, { text: noLiveText }, { quoted: msg });
            continue;
          }

          // Nyalakan rekaman via Zoom API
          await startLiveMeetingRecording(liveMeeting.id);

          // Update database jadwal lokal dengan nomor & nama yang meminta rekam
          updateMeetingRecording(liveMeeting.id, {
            autoRecord: true,
            recordRequesterPhone: remoteJid,
            recordRequesterName: senderName
          });

          const replyLive = [
            `🎬 *Perekaman Meeting Zoom Diaktifkan!*`,
            `📌 *Topik:* ${liveMeeting.topic}`,
            `🆔 *Meeting ID:* ${liveMeeting.id}`,
            ``,
            `Zoom meeting saat ini sedang direkam ke cloud. Setelah meeting selesai, link video rekaman dan passwordnya akan otomatis dikirimkan ke nomor ini.`
          ].join('\n');

          await sock.sendMessage(remoteJid, { text: replyLive }, { quoted: msg });
          console.log(`✅ Perekaman live meeting ${liveMeeting.id} (${liveMeeting.topic}) berhasil diaktifkan untuk ${remoteJid}`);
        } catch (recErr) {
          console.error('❌ Error memproses rekam live:', recErr);
        }
        continue;
      }

      // -----------------------------------------------------------------------
      // E. CEK PERINTAH HENTIKAN MEETING (END BOY / END MEETING)
      // -----------------------------------------------------------------------
      const endCmd = parseEndMeetingCommand(cleanText);
      if (endCmd) {
        console.log(`\n🛑 [Perintah End Boy Masuk] Dari: ${senderName} (${remoteJid}): "${cleanText}"`);
        try {
          await sock.readMessages([msg.key]);

          // 1. Cari meeting yang sedang live / berlangsung
          let targetMeetingId = endCmd.meetingId;
          let targetTopic = 'Zoom Meeting';

          if (targetMeetingId) {
            const scheduled = getScheduledMeetingById(targetMeetingId);
            if (scheduled) targetTopic = scheduled.topic;
          } else {
            // Cek ke server Zoom apakah ada meeting live saat ini
            try {
              const liveZoomMeetings = await getLiveZoomMeetings();
              if (liveZoomMeetings.length > 0) {
                targetMeetingId = liveZoomMeetings[0].id;
                targetTopic = liveZoomMeetings[0].topic;
              }
            } catch (liveErr) {
              console.warn('Gagal cek live meetings via Zoom API:', liveErr.message);
            }

            // Fallback ke meeting live terjadwal di lokal
            if (!targetMeetingId) {
              const localLive = getCurrentLiveMeeting();
              if (localLive) {
                targetMeetingId = localLive.id;
                targetTopic = localLive.topic;
              } else {
                // Cek jika hanya ada 1 meeting aktif di database
                const active = getActiveMeetings();
                if (active.length === 1) {
                  targetMeetingId = active[0].id;
                  targetTopic = active[0].topic;
                }
              }
            }
          }

          if (!targetMeetingId) {
            const noLiveMsg = `Mohon maaf Pak/Bu, saat ini tidak terdeteksi adanya meeting Zoom yang sedang aktif/berlangsung untuk dihentikan.\nKetik *cek jadwal zoom* untuk melihat daftar jadwal meeting.`;
            await sock.sendMessage(remoteJid, { text: noLiveMsg }, { quoted: msg });
            continue;
          }

          // Cek otorisasi pengirim untuk menghentikan meeting (khusus pembuat rapat atau nomor Admin)
          const targetMeetingObj = getScheduledMeetingById(targetMeetingId);
          const senderParticipant = msg.key.participant || remoteJid;
          if (targetMeetingObj && !isAuthorizedSender(senderParticipant, targetMeetingObj)) {
            const denyEnd = `Mohon maaf Bapak/Ibu, penghentian rapat yang sedang berlangsung hanya dapat dilakukan oleh pembuat rapat atau nomor Admin.`;
            await sock.sendMessage(remoteJid, { text: denyEnd }, { quoted: msg });
            continue;
          }

          // 2. Kirim sinyal akhiri meeting ke Zoom API
          console.log(`🛑 Menghentikan meeting ID ${targetMeetingId} (${targetTopic}) di Zoom...`);
          try {
            await endZoomMeeting(targetMeetingId);
          } catch (endErr) {
            console.error(`Gagal menghentikan meeting ${targetMeetingId} via Zoom API:`, endErr.message);
            if (endErr.message.includes('404') || endErr.message.includes('3001')) {
              await sock.sendMessage(remoteJid, {
                text: `Meeting ID *${targetMeetingId}* sudah selesai atau tidak aktif lagi di Zoom.`
              }, { quoted: msg });
              continue;
            }
            throw endErr;
          }

          // Format waktu sekarang (WIB/sesuai timezone)
          const nowStr = new Intl.DateTimeFormat('id-ID', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
            timeZone: process.env.DEFAULT_TIMEZONE || 'Asia/Jakarta'
          }).format(new Date());

          const replyEnd = [
            `🛑 *Meeting Zoom Berhasil Dihentikan!*`,
            ``,
            `📌 *Topik:* ${targetTopic}`,
            `🆔 *Meeting ID:* ${targetMeetingId}`,
            `⏱️ *Waktu Selesai:* ${nowStr} WIB`,
            ``,
            `Meeting telah resmi diakhiri untuk semua peserta.`,
            `📊 _Laporan rekap kehadiran & notula rapat sedang disiapkan dan akan otomatis dikirimkan sesaat lagi..._`
          ].join('\n');

          await sock.sendMessage(remoteJid, { text: replyEnd }, { quoted: msg });
          console.log(`✅ Meeting ${targetMeetingId} berhasil dihentikan oleh ${senderName} (${remoteJid})`);

          // Jadwalkan pengiriman laporan rekap kehadiran & notula 8 detik kemudian
          setTimeout(() => {
            sendMeetingEndedSummary(targetMeetingId, null, remoteJid).catch(err => {
              console.error(`Gagal mengirimkan rekap pasca end boy meeting ${targetMeetingId}:`, err.message);
            });
          }, 8000);

        } catch (endCmdErr) {
          console.error('❌ Error saat memproses end boy:', endCmdErr);
          await sock.sendMessage(remoteJid, {
            text: `Maaf Pak/Bu, terjadi kendala saat menghentikan meeting di Zoom: ${endCmdErr.message}`
          }, { quoted: msg });
        }
        continue;
      }

      // -----------------------------------------------------------------------
      // F. CEK PERINTAH REKAP KEHADIRAN & NOTULA ZOOM AI (!rekap, !summary, rekap meeting, rekap b15m)
      // -----------------------------------------------------------------------
      const summaryCmd = parseSummaryCommand(cleanText);
      if (summaryCmd) {
        console.log(`\n📊 [Perintah Rekap/Summary Masuk] Dari: ${senderName} (${remoteJid}): "${cleanText}" (isB15M: ${Boolean(summaryCmd.isB15M)}, targetDate: ${summaryCmd.targetDateStr || '-'})`);
        try {
          await sock.readMessages([msg.key]);

          let targetMeetingId = summaryCmd.meetingId;
          const isB15M = Boolean(summaryCmd.isB15M);
          const wantsExcel = Boolean(summaryCmd.wantsExcel);
          const wantsToday = Boolean(summaryCmd.wantsToday);
          const targetDateStr = summaryCmd.targetDateStr || null;
          const todayWibStr = formatB15MFileDate(new Date());

          // 1. Jika user meminta tanggal spesifik (mis. "rekap b15m kemarin" atau "notula excel tanggal 10 des")
          if (targetDateStr && !targetMeetingId) {
            const archivedForDate = getMeetingArchives(60, { dateWib: targetDateStr });
            const matchedArch = archivedForDate.find(a => a.isB15M) || archivedForDate[0];

            if (matchedArch && (isB15M || matchedArch.isB15M || wantsExcel)) {
              const archDate = matchedArch.startTime ? parseToDate(matchedArch.startTime) : parseToDate(`${targetDateStr}T08:00:00+07:00`);
              const archParticipants = (matchedArch.participants || []).map(p => typeof p === 'string' ? { name: p } : p);
              const archItems = Array.isArray(matchedArch.actionItems) && matchedArch.actionItems.length > 0
                ? matchedArch.actionItems
                : getDefaultB15MActionItems();
              const archRange = formatMeetingRange(matchedArch.startTime || archDate, matchedArch.endTime || null);
              const archDur = formatDurationHuman(matchedArch.duration || 30);
              const archTitle = matchedArch.topic || 'B15M - Fleet & Operations Sync';

              await sock.sendMessage(remoteJid, {
                text: `⏳ Mengambil arsip Notula & Excel B15M untuk tanggal *${formatB15MDate(archDate)}*, mohon tunggu sebentar...`
              }, { quoted: msg });

              const b15mMsg = formatB15MWhatsAppMessage({
                meetingDate: archDate,
                timeRange: archRange,
                durationText: archDur,
                facilitator: 'Wajdi Hariyadi',
                meetingTitle: archTitle,
                actionItems: archItems,
                actualParticipants: archParticipants
              });
              await sock.sendMessage(remoteJid, { text: b15mMsg });

              const excelBuffer = await generateB15MExcelBuffer({
                meetingDate: archDate,
                timeRange: archRange,
                facilitator: 'Wajdi Hariyadi',
                meetingTitle: archTitle,
                actionItems: archItems,
                actualParticipants: archParticipants,
                previousArchives: getMeetingArchives(10).filter(a => a.dateWib !== targetDateStr)
              });
              await sock.sendMessage(remoteJid, {
                document: Buffer.from(excelBuffer),
                mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                fileName: `Notula_B15M_${targetDateStr}.xlsx`
              });
              continue;
            }

            // Jika belum ada di arsip lokal, cari di riwayat Zoom API (hingga 30 rapat terakhir)
            const recent30 = await getRecentEndedMeetings(30);
            const dateEnded = recent30.filter(m => m.startTime && formatB15MFileDate(m.startTime) === targetDateStr);
            const picked = dateEnded.find(m => isB15MMeeting(m, m.topic, m.startTime)) || dateEnded[0];
            if (picked) {
              targetMeetingId = picked.id;
            } else {
              const targetDateLabel = formatB15MDate(parseToDate(`${targetDateStr}T08:00:00+07:00`));
              await sock.sendMessage(remoteJid, {
                text: `Mohon maaf Bapak/Ibu, tidak ditemukan data rapat atau arsip notula untuk tanggal *${targetDateLabel}* (${targetDateStr}).`
              }, { quoted: msg });
              continue;
            }
          }

          if (isB15M && !targetMeetingId) {
            const recent = await getRecentEndedMeetings(15);
            const todayEnded = recent.filter(m => m.startTime && formatB15MFileDate(m.startTime) === todayWibStr);

            let b15mRecent = todayEnded.find(m => isB15MMeeting(m, m.topic, m.startTime));
            if (!b15mRecent && (wantsExcel || wantsToday) && todayEnded.length > 0) {
              const morningToday = todayEnded.find(m => {
                const p = getDatePartsInTimezone(m.startTime, 'Asia/Jakarta');
                return p.hour < 12;
              });
              b15mRecent = morningToday || todayEnded[0];
            }

            if (b15mRecent) {
              targetMeetingId = b15mRecent.id;
            } else {
              const nowMs = Date.now();
              const activeList = getActiveMeetings();
              const todayActiveB15M = activeList.find(m => {
                if (!m.startTime || formatB15MFileDate(m.startTime) !== todayWibStr) return false;
                const startMs = parseToDate(m.startTime).getTime();
                return nowMs >= startMs && isB15MMeeting(m, m.topic, m.startTime);
              });
              if (todayActiveB15M) {
                targetMeetingId = todayActiveB15M.spaceName || todayActiveB15M.id;
              } else if (!wantsToday) {
                const latestB15M = recent.find(m => isB15MMeeting(m, m.topic, m.startTime));
                if (latestB15M) {
                  targetMeetingId = latestB15M.id;
                }
              }
            }

            if (!targetMeetingId && wantsToday) {
              const noTodayMsg = `Mohon maaf Bapak/Ibu, belum ada rapat Zoom yang tercatat selesai untuk tanggal hari ini (*${formatB15MDate(new Date())}*).`;
              await sock.sendMessage(remoteJid, { text: noTodayMsg }, { quoted: msg });
              continue;
            }

            if (!targetMeetingId) {
              targetMeetingId = `B15M-${todayWibStr}`;
            }
          }

          if (!targetMeetingId) {
            const recent = await getRecentEndedMeetings(10);
            const todayEnded = recent.filter(m => m.startTime && formatB15MFileDate(m.startTime) === todayWibStr);

            if (wantsToday) {
              if (todayEnded.length > 0) {
                const b15mToday = todayEnded.find(m => isB15MMeeting(m, m.topic, m.startTime));
                targetMeetingId = (b15mToday || todayEnded[0]).id;
              } else {
                const recentGMeet = await getRecentEndedGoogleMeetings(5);
                const todayGMeet = recentGMeet.find(gm => gm.startTime && formatB15MFileDate(gm.startTime) === todayWibStr);
                if (todayGMeet) {
                  targetMeetingId = todayGMeet.spaceName || todayGMeet.id;
                }
              }
            } else {
              if (todayEnded.length > 0) {
                targetMeetingId = todayEnded[0].id;
              } else if (recent.length > 0) {
                targetMeetingId = recent[0].id;
              } else {
                const nowMs = Date.now();
                const startedActive = getActiveMeetings().filter(m => m.startTime && nowMs >= parseToDate(m.startTime).getTime());
                const lastMeeting = startedActive[startedActive.length - 1];
                if (lastMeeting) {
                  targetMeetingId = lastMeeting.spaceName || lastMeeting.id;
                }
              }
              if (!targetMeetingId) {
                const recentGMeet = await getRecentEndedGoogleMeetings(1);
                if (recentGMeet.length > 0) {
                  targetMeetingId = recentGMeet[0].spaceName || recentGMeet[0].id;
                }
              }
            }
          }

          if (!targetMeetingId) {
            const replyNoMeeting = `Maaf Pak/Bu, tidak ditemukan meeting yang baru selesai di akun Zoom maupun Google Meet.\nAnda bisa menyertakan Meeting ID atau Kode Meet secara spesifik, contoh:\n*!rekap 87103747663* (Zoom)\n*!rekap pcd-gzmt-gco* (Google Meet)\n*!rekap b15m* (Pelacak Rapat B15M Seven Oceans)`;
            await sock.sendMessage(remoteJid, { text: replyNoMeeting }, { quoted: msg });
            continue;
          }

          const infoWait = isB15M
            ? `⏳ Sedang menyusun Notula Rapat & Pelacak Tindak Lanjut B15M beserta file Excel, mohon tunggu sebentar...`
            : `⏳ Sedang mengumpulkan data kehadiran dan notula AI untuk meeting *${targetMeetingId}*, mohon tunggu sebentar...`;

          await sock.sendMessage(remoteJid, { text: infoWait }, { quoted: msg });

          const ok = await sendMeetingEndedSummary(targetMeetingId, null, remoteJid, isB15M);
          if (!ok) {
            const failMsg = `⚠️ Maaf, belum dapat mengambil rekap untuk meeting *${targetMeetingId}*.\nPastikan meeting tersebut sudah berakhir di server Zoom atau Google Meet.`;
            await sock.sendMessage(remoteJid, { text: failMsg }, { quoted: msg });
          }
        } catch (sumErr) {
          console.error('❌ Error memproses perintah rekap/summary:', sumErr);
        }
        continue;
      }

      // -----------------------------------------------------------------------
      // F2. TANYA-JAWAB ISI PEMBAHASAN & FOLLOW-UP RAPAT ("tadi meeting bahas apa?", "yang di follow up sekarang apa?")
      // -----------------------------------------------------------------------
      const qaCmd = parseMeetingQaCommand(cleanText);
      if (qaCmd) {
        console.log(`\n💬 [Tanya-Jawab Notula/Follow-Up] Dari: ${senderName} (${remoteJid}): "${cleanText}"`);
        try {
          await sock.readMessages([msg.key]);
          const archives = await ensureRecentMeetingArchives({
            wantsToday: qaCmd.wantsToday,
            wantsYesterday: qaCmd.wantsYesterday
          });

          let qaReply = null;
          if (isGeminiEnabled() && archives.length > 0) {
            qaReply = await answerMeetingQuestion(cleanText, archives, {
              senderName,
              activeMeetings: getActiveMeetings(),
              quotedText
            });
          }

          if (!qaReply) {
            qaReply = formatMeetingQaFallback(qaCmd, archives);
          }

          const finalReply = (isVoiceNote ? `🎙️ _Pesan Suara: "${voiceTranscription}"_\n\n` : '') + qaReply;
          await sock.sendMessage(remoteJid, { text: finalReply }, { quoted: msg });
          recordChatTurn(remoteJid, 'user', senderName, cleanText);
          recordChatTurn(remoteJid, 'bot', 'Bot', qaReply);
          console.log(`✅ Jawaban Q&A notula & follow-up berhasil dikirim ke ${remoteJid}`);
        } catch (qaErr) {
          console.error('❌ Error memproses tanya-jawab notula rapat:', qaErr);
          await sock.sendMessage(remoteJid, {
            text: `Maaf Pak/Bu, terjadi kendala saat mengambil ringkasan rapat: ${qaErr.message}`
          }, { quoted: msg });
        }
        continue;
      }

      // -----------------------------------------------------------------------
      // F3. UPDATE STATUS / PROGRES ACTION ITEM B15M ("update RPK & SPP done", "progres Kasumi 75%")
      // -----------------------------------------------------------------------
      const updateItemCmd = parseUpdateActionItemCommand(cleanText);
      if (updateItemCmd) {
        console.log(`\n📝 [Update Action Item B15M] Dari: ${senderName} (${remoteJid}): "${cleanText}"`);
        try {
          await sock.readMessages([msg.key]);
          if (getMeetingArchives(5).length === 0) {
            await ensureRecentMeetingArchives({ wantsToday: true });
          }

          const res = updateB15MActionItemStatus({
            keyword: updateItemCmd.keyword,
            status: updateItemCmd.status,
            progres: updateItemCmd.progres
          });

          if (res.updated && res.item) {
            const pct = Math.round((Number(res.item.progres) || 0) * 100);
            const replyUpdate = [
              `✅ *Status Tindak Lanjut B15M Berhasil Diperbarui!*`,
              ``,
              `🚢 *Kapal / Proyek:* ${res.item.kapal_proyek || '-'}`,
              `📌 *Isu / Tugas:* ${res.item.isu_rangkuman || '-'}`,
              `👤 *PIC:* ${res.item.pic || '-'}`,
              `📊 *Status Baru:* *${res.item.status}* (*${pct}%*)`,
              `📅 *Arsip Rapat:* ${res.archiveDate || '-'}`,
              ``,
              `_Perubahan ini telah disimpan dan akan otomatis tampil pada file Excel B15M berikutnya (ketik *notula excel* untuk mengunduh Excel terbaru)._`
            ].join('\n');
            await sock.sendMessage(remoteJid, { text: replyUpdate }, { quoted: msg });
          } else {
            const replyNotFound = `Mohon maaf Bapak/Ibu, tidak ditemukan item tindak lanjut B15M dengan kata kunci *"${updateItemCmd.keyword}"* pada arsip rapat terbaru.\nKetik *tindak lanjut hari ini apa aja* untuk melihat daftar proyek/kapal yang terdaftar.`;
            await sock.sendMessage(remoteJid, { text: replyNotFound }, { quoted: msg });
          }
        } catch (upErr) {
          console.error('❌ Error update action item B15M:', upErr.message);
        }
        continue;
      }

      // -----------------------------------------------------------------------
      // F4. CEK STATUS RUANG ZOOM REAL-TIME ("cek zoom live", "siapa yang lagi pakai zoom?")
      // -----------------------------------------------------------------------
      const liveStatusCmd = parseLiveStatusCommand(cleanText);
      if (liveStatusCmd) {
        console.log(`\n📡 [Cek Status Live Zoom] Dari: ${senderName} (${remoteJid}): "${cleanText}"`);
        try {
          await sock.readMessages([msg.key]);
          const liveMeetings = await getLiveZoomMeetings();
          const localLive = getCurrentLiveMeeting();

          if (liveMeetings.length > 0) {
            const lm = liveMeetings[0];
            const tracked = getScheduledMeetingById(lm.id);
            const startFormatted = lm.startTime ? formatMeetingTime(lm.startTime) : '-';
            let runningMins = 0;
            if (lm.startTime) {
              const diff = Date.now() - parseToDate(lm.startTime).getTime();
              if (diff > 0) runningMins = Math.round(diff / 60000);
            }
            const creatorName = tracked?.requesterName || (tracked?.requesterJid ? `+${tracked.requesterJid.split('@')[0]}` : 'Tidak tercatat (dibuat langsung di Zoom)');
            const recStatusText = tracked?.autoRecord
              ? '🔴 *Aktif / Sedang Direkam (Cloud Recording)*'
              : '⚪ *Belum Diaktifkan Otomatis* _(ketik *"rekam"* untuk mulai merekam sekarang)_';

            const replyLiveStatus = [
              `🔴 *STATUS AKUN ZOOM UTAMA: SEDANG DIPAKAI (LIVE)*`,
              ``,
              `📌 *Topik Rapat:* ${lm.topic}`,
              `👤 *Pembuat Rapat:* ${creatorName}`,
              `🆔 *Meeting ID:* ${lm.id}`,
              `🗓️ *Mulai Sejak:* ${startFormatted}`,
              runningMins > 0 ? `⏱️ *Durasi Berjalan:* ~${runningMins} Menit` : null,
              `📹 *Status Perekaman:* ${recStatusText}`,
              tracked?.joinUrl ? `🔗 *Tautan Zoom:* ${tracked.joinUrl}` : null,
              tracked?.passcode ? `🔑 *Passcode:* ${tracked.passcode}` : null,
              ``,
              `💡 _Jika ingin mengadakan rapat lain secara bersamaan sekarang, Anda dapat menggunakan:_`,
              `1️⃣ *Google Meet* (ketik: _"buatkan gmeet sekarang"_)`,
              `2️⃣ *Zoom Cadangan / Gratisan* (ketik: _"zoom gratisan"_)`
            ].filter(Boolean).join('\n');
            await sock.sendMessage(remoteJid, { text: replyLiveStatus }, { quoted: msg });
          } else if (localLive && localLive.platform !== 'GMEET') {
            const creatorName = localLive.requesterName || (localLive.requesterJid ? `+${localLive.requesterJid.split('@')[0]}` : 'Tidak tercatat');
            const recStatusText = localLive.autoRecord ? '🔴 *Aktif (Auto Cloud Recording)*' : '⚪ *Belum Aktif*';
            const replyScheduledNow = [
              `🟡 *STATUS AKUN ZOOM UTAMA: TERJADWAL SAAT INI (BELUM ADA HOST/PESERTA LIVE)*`,
              ``,
              `📌 *Agenda Terjadwal:* ${localLive.topic}`,
              `👤 *Pembuat Rapat:* ${creatorName}`,
              `🗓️ *Waktu:* ${formatMeetingTime(localLive.startTime)}`,
              `🆔 *Meeting ID:* ${localLive.id}`,
              `📹 *Status Perekaman:* ${recStatusText}`,
              localLive.joinUrl ? `🔗 *Tautan Zoom:* ${localLive.joinUrl}` : null,
              localLive.passcode ? `🔑 *Passcode:* ${localLive.passcode}` : null,
              ``,
              `_Di server Zoom belum terdeteksi peserta yang masuk, namun jam ini sudah dibooking untuk agenda di atas._`
            ].filter(Boolean).join('\n');
            await sock.sendMessage(remoteJid, { text: replyScheduledNow }, { quoted: msg });
          } else {
            const replyIdle = [
              `🟢 *STATUS AKUN ZOOM UTAMA: KOSONG (SIAP DIGUNAKAN)*`,
              ``,
              `Saat ini tidak ada rapat yang sedang berlangsung (live) di akun Zoom utama.`,
              `💡 _Ketik *"buatkan zoom sekarang topik [nama rapat]"* untuk langsung membuat link Zoom._`
            ].join('\n');
            await sock.sendMessage(remoteJid, { text: replyIdle }, { quoted: msg });
          }
        } catch (liveStErr) {
          console.error('❌ Error mengecek status live Zoom:', liveStErr.message);
        }
        continue;
      }

      // -----------------------------------------------------------------------
      // F5. PERTANYAAN FLEKSIBEL TANPA BATASAN AI: SIAPA PEMBUAT, STATUS REKAM, & KIRIM ULANG LINK
      // (Bekerja 100% langsung meskipun Gemini AI tidak aktif / sedang limit)
      // -----------------------------------------------------------------------
      const flexCmd = parseFlexibleMeetingQuery(cleanText);
      if (flexCmd) {
        console.log(`\n🔎 [Pertanyaan Fleksibel Meeting] Dari: ${senderName} (${remoteJid}): "${cleanText}"`, JSON.stringify(flexCmd));
        try {
          await sock.readMessages([msg.key]);
          const activeList = getActiveMeetings();
          let liveList = [];
          try {
            liveList = await getLiveZoomMeetings();
          } catch (e) {}

          // Cari rapat yang paling cocok berdasarkan ID, jam, topik, atau rapat yang sedang live/terdekat
          let target = null;
          let isCurrentlyLive = false;

          if (flexCmd.meetingId) {
            target = activeList.find(m => String(m.id).includes(flexCmd.meetingId)) ||
                     liveList.find(lm => String(lm.id).includes(flexCmd.meetingId));
          }
          if (!target && flexCmd.targetHour !== null) {
            target = activeList.find(m => {
              const p = getDatePartsInTimezone(m.startTime, process.env.DEFAULT_TIMEZONE || 'Asia/Jakarta');
              return p.hour === flexCmd.targetHour ||
                     (flexCmd.targetHour > 12 && p.hour === flexCmd.targetHour - 12) ||
                     (flexCmd.targetHour <= 12 && p.hour === flexCmd.targetHour + 12);
            });
          }
          if (!target && flexCmd.targetTopic) {
            const kw = flexCmd.targetTopic.toLowerCase();
            target = activeList.find(m => (m.topic || '').toLowerCase().includes(kw)) ||
                     liveList.find(lm => (lm.topic || '').toLowerCase().includes(kw));
          }
          if (!target && liveList.length > 0) {
            const lm = liveList[0];
            target = getScheduledMeetingById(lm.id) || {
              id: lm.id,
              platform: 'ZOOM',
              topic: lm.topic,
              startTime: lm.startTime,
              autoRecord: false
            };
            isCurrentlyLive = true;
          }
          if (!target) {
            target = getCurrentLiveMeeting() || activeList[activeList.length - 1] || null;
          }
          if (target && liveList.some(lm => String(lm.id) === String(target.id))) {
            isCurrentlyLive = true;
          }

          if (!target) {
            await sock.sendMessage(remoteJid, {
              text: `Mohon maaf Bapak/Ibu, saat ini tidak ditemukan jadwal atau rapat aktif yang cocok di sistem.\nKetik *cek jadwal zoom* untuk melihat daftar agenda yang terdaftar.`
            }, { quoted: msg });
            continue;
          }

          const creatorName = target.requesterName ||
            (target.requesterJid && !String(target.requesterJid).endsWith('@g.us') ? `+${String(target.requesterJid).split('@')[0]}` : null) ||
            (target.requesterPhone && !String(target.requesterPhone).endsWith('@g.us') ? `+${String(target.requesterPhone).split('@')[0]}` : 'Tidak tercatat (dibuat langsung di Zoom/Grup)');
          const platformName = target.platform === 'GMEET' ? 'Google Meet' : 'Zoom Meeting';
          const recText = target.autoRecord
            ? '🔴 *Aktif (Auto Cloud Recording)*'
            : '⚪ *Belum Aktif* _(ketik *"rekam"* saat rapat berjalan untuk mulai merekam)_';

          const lines = [
            flexCmd.asksResendLink
              ? `🔗 *INFORMASI & TAUTAN ${platformName.toUpperCase()}*`
              : `📋 *DETAIL STATUS RAPAT ${platformName.toUpperCase()}*`,
            ``,
            `📌 *Topik:* ${target.topic || platformName}`,
            `👤 *Pembuat Rapat:* ${creatorName}`,
            `🗓️ *Waktu:* ${formatMeetingTime(target.startTime)}`,
            `📡 *Status Ruang:* ${isCurrentlyLive ? '🔴 Sedang Berlangsung (LIVE)' : '📅 Terjadwal'}`,
            `📹 *Status Perekaman:* ${recText}`,
            `🆔 *Meeting ID:* ${target.id}`,
            target.passcode ? `🔑 *Passcode:* ${target.passcode}` : null,
            target.joinUrl ? `🔗 *Tautan Join:*\n${target.joinUrl}` : `_Tautan join tidak tersimpan (rapat dibuat manual di aplikasi Zoom)._`
          ].filter(Boolean);

          await sock.sendMessage(remoteJid, { text: lines.join('\n') }, { quoted: msg });
          recordChatTurn(remoteJid, 'user', senderName, cleanText);
          recordChatTurn(remoteJid, 'bot', 'Bot', lines.join('\n'));
        } catch (flexErr) {
          console.error('❌ Error memproses pertanyaan fleksibel:', flexErr.message);
        }
        continue;
      }

      // -----------------------------------------------------------------------
      // F. CEK PERINTAH ZOOM CADANGAN / GRATISAN ("zoom gratisan", "zoom cadangan")
      // -----------------------------------------------------------------------
      const freeZoomCmd = parseFreeZoomCommand(cleanText);
      if (freeZoomCmd) {
        console.log(`\n🆓 [Permintaan Zoom Cadangan/Gratisan] Dari: ${senderName} (${remoteJid}): "${cleanText}"`);
        try {
          await sock.readMessages([msg.key]);
          const freeZoom = getFreeZoomDetails();
          const replyFree = [
            `Yth. Bapak/Ibu,`,
            `Berikut informasi tautan Zoom Cadangan (Versi Gratis):`,
            ``,
            `📌 *Topik Agenda:* ${freeZoomCmd.topic || 'Meeting Cadangan'}`,
            `🔗 *Tautan Zoom:*`,
            `${freeZoom.joinUrl}`,
            `🆔 *Meeting ID:* ${freeZoom.meetingId}`,
            `🔑 *Passcode:* ${freeZoom.passcode}`,
            `⏳ *Durasi:* Maksimal 40 Menit per sesi (Akun Gratis)`,
            `🚪 *Akses Masuk:* Langsung Masuk (Tanpa menunggu persetujuan Host)`,
            ``,
            `💡 _Alternatif: Jika butuh rapat lebih dari 40 menit tanpa terputus, gunakan Google Meet (ketik: "buatkan gmeet sekarang")._`
          ].join('\n');

          await sock.sendMessage(remoteJid, { text: replyFree }, { quoted: msg });
          console.log(`✅ Tautan Zoom cadangan berhasil dikirim ke ${remoteJid}`);
        } catch (freeErr) {
          console.error('❌ Gagal mengirim link Zoom cadangan:', freeErr.message);
        }
        continue;
      }

      // -----------------------------------------------------------------------
      // F. CEK PERINTAH BANTUAN / PANDUAN (!info, !help, Mention Grup, Sapaan PC)
      // -----------------------------------------------------------------------
      const helpCmd = parseHelpCommand(cleanText, { isGroup, isBotMentioned, isPrivateChat, isQuotedBot });
      if (helpCmd) {
        console.log(`\n💡 [Petunjuk/Panduan Diminta] Dari: ${senderName} (${remoteJid}, trigger: ${helpCmd.trigger}): "${cleanText}"`);
        try {
          await sock.readMessages([msg.key]);
          const helpText = formatHelpMessage(senderName);
          await sock.sendMessage(remoteJid, { text: helpText }, { quoted: msg });
          console.log(`✅ Pesan bantuan berhasil dikirimkan ke ${remoteJid}`);
        } catch (helpErr) {
          console.error('❌ Error mengirim pesan bantuan:', helpErr);
        }
        continue;
      }

      // -----------------------------------------------------------------------
      // F. PROSES PERINTAH MEMBUAT MEETING (ZOOM & GOOGLE MEET)
      // -----------------------------------------------------------------------
      let command = parseMeetingCommand(cleanText);

      // Fallback Cerdas & Tanya-Jawab AI Interaktif:
      // Aktif jika pengguna chat pribadi (PC), ATAU di grup saat bot di-tag (@bot), ATAU saat pesan bot di-reply / di-quote
      if (!command && isGeminiEnabled()) {
        const allowGemini = isPrivateChat || isBotMentioned || isQuotedBot;
        if (allowGemini) {
          try {
            console.log(`🤖 [Gemini AI Interaktif] Menganalisis pesan dari ${senderName} (${remoteJid}): "${cleanText}" (isQuotedBot: ${isQuotedBot})`);
            recordChatTurn(remoteJid, 'user', senderName, cleanText);
            let archives = getMeetingArchives(5);
            if (
              (archives.length === 0 || /(?:tadi|hari\s+ini|kemarin|kemaren|sekarang|seakrang|skrg)/i.test(cleanText)) &&
              /(?:bahas|pembahasan|follow\s*-?\s*up|tindak\s*lanjut|notula|rekap|rapat|meeting|kemarin|tadi|urgent|pic|peserta|hadir|b15m)/i.test(cleanText)
            ) {
              archives = await ensureRecentMeetingArchives({
                wantsToday: /(?:hari\s+ini|sekarang|seakrang|skrg|tadi|pagi\s+tadi)/i.test(cleanText),
                wantsYesterday: /(?:kemarin|kemaren)/i.test(cleanText)
              });
            }

            let liveEnriched = [];
            try {
              const liveRaw = await getLiveZoomMeetings();
              liveEnriched = liveRaw.map(lm => {
                const tracked = getScheduledMeetingById(lm.id);
                return {
                  ...lm,
                  requesterName: tracked?.requesterName || '',
                  autoRecord: Boolean(tracked?.autoRecord),
                  joinUrl: tracked?.joinUrl || '',
                  passcode: tracked?.passcode || ''
                };
              });
            } catch (e) {}

            const aiRes = await extractMeetingDetails(cleanText, senderName, {
              quotedText,
              activeMeetings: getActiveMeetings(),
              liveMeetings: liveEnriched,
              recentArchives: archives,
              recentHistory: chatTurnHistory.get(remoteJid) || []
            });
            if (aiRes) {
              if (aiRes.intent === 'CREATE_MEETING') {
                if (aiRes.needsMoreInfo) {
                  await sock.readMessages([msg.key]);
                  const needInfoText = (isVoiceNote ? `🎙️ _Pesan Suara: "${voiceTranscription}"_\n\n` : '') + aiRes.replyMessage;
                  await sock.sendMessage(remoteJid, { text: needInfoText }, { quoted: msg });
                  recordChatTurn(remoteJid, 'bot', 'Bot', aiRes.replyMessage);
                  continue;
                }
                command = {
                  platform: aiRes.platform || 'ZOOM',
                  topic: aiRes.topic || (aiRes.platform === 'GMEET' ? 'Google Meet' : 'Zoom Meeting'),
                  startTime: aiRes.startTime,
                  durationMinutes: aiRes.durationMinutes || 60,
                  autoRecord: true,
                  autoSummary: true
                };
                console.log(`🤖 [Gemini AI Berhasil Ekstraksi] Platform: ${command.platform}, Topik: "${command.topic}", Waktu: ${command.startTime}`);
              } else if (aiRes.intent === 'OTHER') {
                await sock.readMessages([msg.key]);
                const replyText = (isVoiceNote ? `🎙️ _Pesan Suara: "${voiceTranscription}"_\n\n` : '') + aiRes.replyMessage;
                await sock.sendMessage(remoteJid, { text: replyText }, { quoted: msg });
                recordChatTurn(remoteJid, 'bot', 'Bot', aiRes.replyMessage);
                continue;
              }
            }
          } catch (aiErr) {
            console.warn('⚠️ Gagal memproses AI Interaktif Gemini:', aiErr.message);
          }
        }
      }

      // Jika TIDAK ADA perintah meeting yang valid, abaikan sama sekali (tidak perlu dijawab)
      if (!command) {
        continue;
      }

      console.log(`\n📩 [Perintah Meeting Masuk] Dari: ${senderName} (${remoteJid}): "${cleanText}"`);
      console.log(`📋 [Hasil Parser Template] Topik: "${command.topic}", Waktu: ${command.startTime}, AutoRecord: ${command.autoRecord}`);

      try {
        // Beri tanda centang biru (read)
        await sock.readMessages([msg.key]);

        // 2. CEK JADWAL BENTROK (Hanya untuk Zoom, karena 1 akun host Zoom tidak bisa double meeting)
        if (command.platform === 'ZOOM') {
          const { hasConflict, conflictingMeeting } = await checkScheduleConflict(command.startTime, command.durationMinutes, null, 'ZOOM');
          if (hasConflict && conflictingMeeting) {
            const replyConflict = formatConflictSuggestionMessage(conflictingMeeting);
            await sock.sendMessage(remoteJid, { text: replyConflict }, { quoted: msg });
            console.log(`⚠️ Ditolak: Jadwal Zoom bentrok dengan tim ${conflictingMeeting.topic} (${conflictingMeeting.startTime})`);
            continue;
          }
        }

        // 3. Buat Meeting di Google Meet atau Zoom
        if (command.platform === 'GMEET') {
          console.log('📞 Menghubungi Google Meet API...');
          try {
            const meeting = await createGoogleMeeting({
              topic: command.topic,
              startTime: command.startTime,
              duration: command.durationMinutes,
              autoRecord: command.autoRecord,
              autoSummary: command.autoSummary
            });

            // Simpan meeting ke database jadwal lokal agar terdeteksi bentrok
            saveScheduledMeeting({
              meetingId: meeting.meetingCode || meeting.spaceName,
              platform: 'GMEET',
              spaceName: meeting.spaceName,
              topic: command.topic,
              startTime: command.startTime,
              duration: command.durationMinutes,
              joinUrl: meeting.joinUrl,
              passcode: '',
              autoRecord: meeting.autoRecord,
              requesterPhone: remoteJid,
              requesterName: senderName,
              requesterJid: msg.key.participant || remoteJid,
              recordRequesterPhone: remoteJid,
              recordRequesterName: senderName
            });

            const formattedTime = formatMeetingTime(command.startTime);

            // Format balasan WhatsApp resmi & formal
            const replySuccess = [
              `Yth. Bapak/Ibu,`,
              (isVoiceNote || command.transcription) ? `🎙️ _Pesan Suara: "${voiceTranscription || command.transcription}"_\n` : null,
              `Berikut informasi tautan Google Meet yang telah berhasil dibuat:`,
              ``,
              `📌 *Topik Agenda:* ${meeting.topic}`,
              `🗓️ *Waktu Pelaksanaan:* ${formattedTime}`,
              `🔗 *Tautan Google Meet:*`,
              `${meeting.joinUrl}`,
              `🆔 *Kode Meeting:* ${meeting.meetingCode || meeting.spaceName}`,
              `🚪 *Akses Masuk:* Langsung Masuk (Tanpa menunggu persetujuan Host)`,
              meeting.autoRecord ? `📹 *Perekaman Otomatis:* Aktif (Tersimpan di Google Drive)` : null,
              meeting.autoSummary ? `📝 *Notula Rapat:* Aktif (Catatan otomatis disusun setelah rapat)` : null,
              ``,
              `Tautan di atas sudah dapat langsung dibagikan kepada seluruh peserta rapat.`
            ].filter(Boolean).join('\n');

            await sock.sendMessage(remoteJid, { text: replySuccess }, { quoted: msg });
            console.log(`✅ Link Google Meet berhasil dikirim ke ${remoteJid}!`);
          } catch (gmeetErr) {
            console.error('❌ Gagal membuat Google Meet:', gmeetErr.message);
            const isAuthError = gmeetErr.message.includes('invalid_grant') || gmeetErr.message.includes('kedaluwarsa');
            let errReply = `Mohon maaf Bapak/Ibu, terjadi kendala saat membuat Google Meet:\n\n${gmeetErr.message}`;
            if (isAuthError) {
              errReply += `\n\n💡 _Solusi Cepat: Anda juga bisa membuat ruang rapat menggunakan Zoom sekarang dengan mengetik "buatkan zoom"._`;
            } else {
              errReply += `\n\n_💡 Tips: Pastikan akun Google sudah terhubung dengan benar di sistem bot._`;
            }
            await sock.sendMessage(remoteJid, { text: errReply }, { quoted: msg });
          }
          continue;
        }

        // 3. Buat Meeting di Zoom via REST API
        console.log('📞 Menghubungi Zoom API...');
        try {
          const meeting = await createZoomMeeting({
            topic: command.topic,
            startTime: command.startTime,
            duration: command.durationMinutes,
            autoRecord: command.autoRecord
          });

          // Simpan meeting ke database jadwal lokal agar dapat mendeteksi bentrok selanjutnya
          saveScheduledMeeting({
            meetingId: meeting.meetingId,
            platform: 'ZOOM',
            topic: command.topic,
            startTime: command.startTime,
            duration: command.durationMinutes,
            joinUrl: meeting.joinUrl,
            passcode: meeting.passcode,
            autoRecord: command.autoRecord,
            requesterPhone: remoteJid,
            requesterName: senderName,
            requesterJid: msg.key.participant || remoteJid,
            recordRequesterPhone: remoteJid,
            recordRequesterName: senderName
          });

          const formattedTime = formatMeetingTime(command.startTime);

          // Template balasan resmi & formal
          const replySuccess = [
            `Yth. Bapak/Ibu,`,
            (isVoiceNote || command.transcription) ? `🎙️ _Pesan Suara: "${voiceTranscription || command.transcription}"_\n` : null,
            `Berikut rincian tautan Zoom Meeting yang telah berhasil dijadwalkan:`,
            ``,
            `📌 *Topik Agenda:* ${meeting.topic}`,
            `🗓️ *Waktu Pelaksanaan:* ${formattedTime}`,
            `🔗 *Tautan Zoom:*`,
            `${meeting.joinUrl}`,
            `🆔 *Meeting ID:* ${meeting.meetingId}`,
            meeting.passcode ? `🔑 *Passcode:* ${meeting.passcode}` : null,
            command.autoRecord ? `📹 *Perekaman Cloud:* Aktif\n_Tautan rekaman video dan passcode akan otomatis dikirimkan setelah pertemuan berakhir._` : null,
            ``,
            `Tautan di atas sudah dapat langsung dibagikan kepada seluruh peserta rapat.`
          ].filter(Boolean).join('\n');

          await sock.sendMessage(remoteJid, { text: replySuccess }, { quoted: msg });
          console.log(`✅ Link Zoom berhasil dikirim ke ${remoteJid}!`);

          // 4. CEK APAKAH ADA MEETING BERIKUTNYA YANG BERJARAK 1-2 JAM
          const nearbyMeeting = await getNearbyUpcomingMeeting(command.startTime, command.durationMinutes);
          if (nearbyMeeting) {
            const nearbyDate = new Date(nearbyMeeting.startTime);
            const nearbyHour = new Intl.DateTimeFormat('id-ID', {
              hour: '2-digit',
              minute: '2-digit',
              hour12: false,
              timeZone: process.env.DEFAULT_TIMEZONE || 'Asia/Jakarta'
            }).format(nearbyDate);

            const followUpText = `Pemberitahuan Jadwal: Pada pukul ${nearbyHour} WIB, akun Zoom akan dipergunakan untuk agenda *${nearbyMeeting.topic}*. Mohon dapat menyesuaikan durasi rapat. Terima kasih.`;
            await sock.sendMessage(remoteJid, { text: followUpText });
            console.log(`📢 Keterangan lanjutan jadwal terdekat berhasil dikirim: "${followUpText}"`);
          }

        } catch (zoomErr) {
          console.error('❌ Gagal membuat Zoom meeting:', zoomErr.message);
          const errReply = `Mohon maaf Bapak/Ibu, terjadi kendala saat membuat pertemuan di Zoom: ${zoomErr.message}`;
          await sock.sendMessage(remoteJid, { text: errReply }, { quoted: msg });
        }

      } catch (err) {
        console.error('❌ Error memproses pesan:', err);
      }
    }
  });
}

// Cegah proses bot mati mendadak akibat unhandled rejection dari library eksternal
process.on('unhandledRejection', (reason) => {
  console.error('⚠️ Unhandled Promise Rejection:', reason instanceof Error ? reason.message : reason);
});

// Jalankan Bot dengan auto-retry bila gagal inisialisasi awal
function launchBotWithRetry() {
  startBot().catch((err) => {
    console.error('❌ Fatal Error saat menjalankan bot, mencoba ulang dalam 5 detik:', err.message || err);
    setTimeout(launchBotWithRetry, 5000);
  });
}

// Hydrate data dari Supabase (jika dikonfigurasi) lalu jalankan Bot
hydrateStorageFromSupabase().catch(() => {}).finally(() => {
  launchBotWithRetry();
});
