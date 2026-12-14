import { getTimezoneOffsetString, getNowInTimezone } from './datetime.js';

/**
 * Menormalkan jam (1-12) ke format 24 jam dengan pemahaman waktu meeting di Indonesia (AM/PM).
 * 
 * Aturan:
 * 1. Jika sudah 24 jam (misal 13-23), biarkan.
 * 2. Jika ada penanda eksplisit:
 *    - 'siang', 'sore', 'malam': jika 1 s.d. 11, tambah 12. (12 siang tetap 12, 12 malam jadi 0).
 *    - 'pagi', 'subuh': jika 12, jadi 0. Jika 1 s.d. 11, tetap.
 * 3. Jika TANPA penanda waktu (misal hanya "jam 3", "jam 1", "jam 8"):
 *    - jam 1 s.d. 6: otomatis dianggap SIANG/SORE (13.00 - 18.00) karena meeting bisnis tidak diadakan jam 1-6 pagi.
 *    - jam 7 s.d. 11:
 *      * Jika hari ini (dayOffset === 0) dan jam sekarang sudah melewati jam tersebut (currentHour > h): otomatis MALAM (+12).
 *      * Contoh: saat ini jam 13.00, user mengetik "zoom jam 8", berarti jam 20.00 (malam).
 *      * Jika belum lewat atau untuk besok: tetap pagi (07.00 - 11.00).
 *    - jam 12: tetap 12 (siang).
 */
export function normalizeHour(hour, period = null, { dayOffset = 0, currentHour = 12 } = {}) {
  let h = parseInt(hour, 10);
  if (isNaN(h)) return null;

  // Jika sudah dalam format 24 jam (misal jam 13 s.d 23)
  if (h > 12) return h;

  const p = period ? period.toLowerCase().trim() : null;

  if (p) {
    if (p === 'pagi' || p === 'subuh') {
      return h === 12 ? 0 : h;
    }
    if (p === 'siang' || p === 'sore' || p === 'malam') {
      if (h === 12) {
        return p === 'malam' ? 0 : 12;
      }
      return h < 12 ? h + 12 : h;
    }
  }

  // Tanpa penanda eksplisit (konteks cerdas meeting)
  if (h >= 1 && h <= 6) {
    // 1 s.d 6 sore/siang (13:00 - 18:00)
    return h + 12;
  }

  if (h >= 7 && h <= 11) {
    // Jika hari ini dan jam pagi tersebut sudah lewat, otomatis jadikan malam (+12)
    if (dayOffset === 0 && currentHour >= 12 && currentHour > h) {
      return h + 12;
    }
    return h;
  }

  if (h === 12) {
    return 12; // 12 siang
  }

  return h;
}

/**
 * Parser berbasis Rule/Template (Regex & Keyword Matching).
 * Mengerti perintah Zoom maupun Meeting (misal: "buatkan link meeting jam 1 siang dengan finance").
 * Jika pesan tidak terkait pembuatan meeting, pesan akan diabaikan (tidak dijawab).
 */

export function parseMeetingCommand(messageText, defaultTz = process.env.DEFAULT_TIMEZONE || 'Asia/Jakarta') {
  if (!messageText || typeof messageText !== 'string') return null;

  const text = messageText.trim();
  const lower = text.toLowerCase();

  // 1. Abaikan jika ini adalah perintah pembatalan / hapus, cek jadwal, edit, summary/rekap, hentikan meeting, atau info/panduan
  const isCancel = /(?:hapus|batal(?:kan)?|cancel|delete)/i.test(lower);
  const isList = /(?:cek\s+jadwal|lihat\s+jadwal|daftar\s+jadwal|list\s+jadwal|jadwal\s+(?:zoom|gmeet|meet)|daftar\s+(?:zoom|gmeet|meet)|list\s+(?:zoom|gmeet|meet)|ada\s+jadwal\s+apa|!jadwal|!list)/i.test(lower);
  const isEdit = /(?:ubah|ganti|edit|reschedule|geser)\s+(?:jadwal|jam|waktu|link)?\s*(?:zoom|gmeet|meet|google\s+meet|meeting|miting)\b/i.test(lower) || /^[!/](?:edit|ubah|reschedule)\b/i.test(lower);
  const isHelp = /^[!/#](?:info|help|bantuan|menu|panduan|petunjuk)\b/i.test(lower) || /^(?:info|help|menu|panduan|petunjuk|bantuan|cara\s+pakai|halo|hai|hi|p)$/i.test(lower);
  const isSummary = Boolean(parseSummaryCommand(messageText));
  const isEnd = /(?:end\s+boy|(?:end|akhiri|stop|hentikan|selesaikan|tutup)\s+(?:meeting|zoom|gmeet|meet|miting))/i.test(lower);
  const isSlot = /(?:kapan|cek|lihat|daftar|ada|info)?\s*(?:jadwal|jam|slot|waktu)\s*(?:yang\s+)?kosong/i.test(lower) ||
                 /(?:jam|waktu)\s+berapa\s+(?:yang\s+)?kosong/i.test(lower) ||
                 /(?:kapan\s+(?:zoom|meet|meeting)\s+kosong|slot\s+kosong|!kosong|!slots)/i.test(lower);
  const isFreeZoom = /(?:zoom|link\s+zoom)\s+(?:gratis(?:an)?|cadangan|free|pmi|personal)/i.test(lower) ||
                     /(?:buat(?:kan)?|bikin|minta|bagi|kirim(?:kan)?)\s+(?:link\s+)?zoom\s+(?:gratis(?:an)?|cadangan|free)/i.test(lower) ||
                     /^[!/#](?:zoomgratis|zoomfree|zoomcadangan)\b/i.test(lower);
  if (isCancel || isList || isEdit || isHelp || isSummary || isEnd || isSlot || isFreeZoom) {
    return null;
  }

  // 2. Abaikan negasi eksplisit (misal: "jangan buat zoom", "bukan zoom", "gak usah zoom", "nggak usah buat zoom")
  const isNegation = /(?:jangan|bukan|gak\s*usah|nggak\s*usah|tidak\s*usah|gak\s*perlu|nggak\s*perlu)\s+(?:(?:buat(?:kan)?|bikin(?:in)?|minta|jadwal(?:kan)?)\s+)?(?:link\s+)?(?:zoom|gmeet|google\s+meet|meet|meeting|miting)/i.test(lower);
  if (isNegation) {
    return null;
  }

  // Abaikan pengumuman/broadcast panjang di grup (misal "Selamat Siang Bapak Ibu sekalian, Izin menginformasikan...")
  const isLongAnnouncement = text.length > 220 ||
                             /\b(?:selamat\s+(?:pagi|siang|sore|malam)\s+bapak|izin\s+menginformasikan|adapun\s+agenda|yth\.\s*bapak|dengan\s+hormat|demikian\s+kami\s+sampaikan)\b/i.test(lower);
  if (isLongAnnouncement) {
    return null;
  }

  // 3. Deteksi apakah ini hanya obrolan biasa / pengumuman yang menyebut kata zoom / meeting (BUKAN perintah membuat)
  const isCasualChatAboutZoom = /(?:^|\s)(?:di|pada|dalam)\s+(?:zoom|gmeet|meet)(?:nya)?(?:\s|$)/i.test(lower) ||
                                /(?:(?:zoom|gmeet|meet)(?:nya)?\s+(?:error|rusak|lemot|bermasalah|ngefreeze|lag|putus|aman|bagus|bisa|gabisa|gak\s+bisa))/i.test(lower) ||
                                /(?:lagi|sedang)\s+(?:buka|masuk|ikut|ada\s+di)\s+(?:zoom|gmeet|meet)/i.test(lower) ||
                                /(?:buka|tutup|update|install|download)\s+(?:zoom|gmeet|meet)/i.test(lower) ||
                                /(?:(?:zoom|gmeet)\s+(?:siapa|apa|kenapa|kok|mana))/i.test(lower) ||
                                /\b(?:ada\s+(?:meeting|miting|rapat|zoom|gmeet)|jangan\s+lupa\s+(?:hadir|join|ikut|masuk)|harap\s+(?:hadir|join|ikut)|mengikuti\s+(?:meeting|rapat|zoom|sosialisasi)|diundang)\b/i.test(lower);

  // 4. Periksa apakah ada INTENSI EKSPLISIT untuk membuat meeting / meminta link zoom atau google meet:
  const isCommandPrefix = /^[!/](?:meeting|zoom|gmeet|meet)/i.test(lower);

  // Kata kerja permintaan pembuatan meeting:
  const hasActionVerb = /(?:buat(?:kan)?|buatin|bikin(?:in)?|minta|jadwal(?:kan|in)?|tolong(?:\s+buat(?:kan)?|\s+buatin|\s+bikin(?:in)?|\s+link)?|order|pesan|booking|create|generate|setup|siapkan)\s+(?:(?:aku|saya|kami|kita)\s+)?(?:link\s+|room\s+|ruang\s+)?(?:zoom|gmeet|google\s+meet|meet|meeting|miting)/i.test(lower) ||
                        /(?:ada\s+)?(?:link\s+)(?:zoom|gmeet|google\s+meet|meet|meeting|miting)\s+(?:untuk|buat|jam|besok|sekarang|dong|ya|gak|kah)/i.test(lower) ||
                        /^(?:minta\s+)?link\s+(?:zoom|gmeet|google\s+meet|meet|meeting|miting)(?:\s+(?:dong|ya|kak|pak|bu|min|bang))?$/i.test(lower);

  // Kata "zoom", "gmeet", "meet" yang diikuti penunjuk waktu spesifik (dan bukan cerita masa lalu/keluhan)
  const looksLikePastOrQuestion = /\b(?:tadi|kemarin|kemaren|barusan|sudah|udah|selesai|habis|bubar|siapa|kenapa|kok|gimana)\b/i.test(lower);
  const hasZoomWithTime = !looksLikePastOrQuestion &&
                          /(?:zoom|gmeet|google\s+meet|meet|meeting|miting)\b[^.!?\n]{0,35}\b(?:jam\s*\d{1,2}|nanti\s+jam|\d{1,2}[.:]\d{2})/i.test(lower);

  // Jika tidak memenuhi satu pun kriteria intensi membuat meeting:
  if (!isCommandPrefix && !hasActionVerb && !hasZoomWithTime) {
    return null;
  }

  // Jika terkena pola obrolan santai DAN tidak ada kata kerja perintah yang tegas:
  if (isCasualChatAboutZoom && !hasActionVerb && !isCommandPrefix) {
    return null;
  }

  // Deteksi Platform Target: GMEET vs ZOOM
  const isGMeet = /(?:google\s+meet|gmeet|g-meet|\bmeet\b)/i.test(lower) && !lower.includes('zoom');
  const platform = isGMeet ? 'GMEET' : 'ZOOM';

  // 5. Ekstraksi Waktu (Jam, Menit, Hari)
  const nowTz = getNowInTimezone(defaultTz);
  let targetYear = nowTz.year;
  let targetMonth = nowTz.month;
  let targetDay = nowTz.day;

  // Cek Hari (relatif terhadap hari ini dalam timezone target)
  let dayOffset = 0;
  if (lower.includes('besok')) {
    dayOffset = 1;
  } else if (lower.includes('lusa')) {
    dayOffset = 2;
  }

  if (dayOffset > 0) {
    const d = new Date(targetYear, targetMonth - 1, targetDay + dayOffset);
    targetYear = d.getFullYear();
    targetMonth = d.getMonth() + 1;
    targetDay = d.getDate();
  }

  // Cek Jam & Menit
  let matchedHour = null;
  let matchedMinute = 0;

  const timeRegex = /(?:jam\s*)?(\d{1,2})[.:](\d{2})(?:\s*(?:wib|wita|wit))?(?:\s*(pagi|siang|sore|malam|subuh))?/i;
  const hourSimpleRegex = /jam\s*(\d{1,2})(?:\s*(?:wib|wita|wit))?(?:\s*(pagi|siang|sore|malam|subuh))?/i;

  const matchFull = lower.match(timeRegex);
  const matchSimple = lower.match(hourSimpleRegex);

  if (matchFull) {
    let hour = parseInt(matchFull[1], 10);
    matchedMinute = parseInt(matchFull[2], 10);
    const period = matchFull[3];
    matchedHour = normalizeHour(hour, period, { dayOffset, currentHour: nowTz.hour });
  } else if (matchSimple) {
    let hour = parseInt(matchSimple[1], 10);
    const period = matchSimple[2];
    matchedHour = normalizeHour(hour, period, { dayOffset, currentHour: nowTz.hour });
  }

  // Jika TIDAK ADA JAM yang disebutkan:
  // Hanya buat meeting "sekarang" jika memang ada kata perintah aksi yang jelas atau kata "sekarang"
  if (matchedHour === null) {
    const hasNowIntent = lower.includes('sekarang') || lower.includes('now') || lower.includes('langsung') || hasActionVerb || isCommandPrefix;
    if (!hasNowIntent) {
      return null; // Abaikan jika waktu tidak jelas dan bukan perintah eksplisit
    }
    matchedHour = nowTz.hour;
    matchedMinute = nowTz.minute;
  }

  // Format ISO dengan offset timezone yang pasti (+07:00) agar server di UTC tidak salah mengonversi jam
  const offset = getTimezoneOffsetString(defaultTz);
  const yStr = String(targetYear).padStart(4, '0');
  const mStr = String(targetMonth).padStart(2, '0');
  const dStr = String(targetDay).padStart(2, '0');
  const hhStr = String(matchedHour).padStart(2, '0');
  const mmStr = String(matchedMinute).padStart(2, '0');

  const startTimeISO = `${yStr}-${mStr}-${dStr}T${hhStr}:${mmStr}:00${offset}`;

  // 6. Ekstraksi Topik / Judul / Nama Tim
  let topic = platform === 'GMEET' ? 'Google Meet' : 'Meeting Zoom';
  const fillerWords = [
    'dong', 'ya', 'yah', 'kak', 'bang', 'mas', 'mbak', 'min', 'bro', 'sis', 'pls', 'please',
    'tolong', 'minta', 'buatkan', 'buatin', 'bikin', 'bikinin', 'jadwal', 'jadwalkan', 'jadwalin',
    'aku', 'saya', 'kami', 'kita', 'link', 'room', 'ruang', 'zoom', 'gmeet', 'google', 'meet', 'meeting', 'miting',
    'rekam', 'direkam', 'record', 'recording', 'nanti', 'sekalian', 'jangan', 'lupa', 'di', 'juga',
    'pagi', 'siang', 'sore', 'malam', 'subuh',
    'wib', 'wita', 'wit', 'untuk', 'buat', 'dengan', 'sama', 'bahas', 'tentang', 'topik', 'judul'
  ];

  const recordCleanerRegex = /(?:jangan\s+lupa\s+)?(?:tolong\s+|nanti\s+|sekalian\s+|sambil\s+|mohon\s+)?(?:di\s*)?rekam(?:\s+ya)?|(?:auto\s*)?record(?:ing)?/gi;

  // Bersihkan kata perintah aksi di awal kalimat (seperti "Buat link zoom sekarang untuk SSS")
  // agar kata "Buat" di awal kalimat tidak keliru dianggap sebagai kata penunjuk topik
  const textWithoutCommand = text.replace(/^(?:tolong\s+)?(?:buat(?:kan)?|buatin|bikin(?:in)?|minta|jadwal(?:kan|in)?)\s+(?:(?:aku|saya|kami|kita)\s+)?(?:link\s+|room\s+|ruang\s+)?(?:zoom|gmeet|google\s+meet|meet|meeting|miting)?\s*/i, '');

  // Pola A: dengan/sama/buat/untuk/bahas/tentang/judul/topik/nama/agenda [tim / topik]
  const topicPrefixRegex = /(?:dengan|sama|untuk|bahas|tentang|judul|topik|buat|nama|agenda)\s+([a-zA-Z0-9\s-_]+)/i;
  const matchPrefix = textWithoutCommand.match(topicPrefixRegex) || text.match(topicPrefixRegex);

  if (matchPrefix && matchPrefix[1]) {
    let candidate = matchPrefix[1]
      .replace(/sekarang|besok|lusa|jam\s*\d+([.:]\d+)?\s*(pagi|siang|sore|malam)?/gi, '')
      .replace(/\b(?:wib|wita|wit)\b/gi, '')
      .replace(recordCleanerRegex, '')
      .trim();

    const words = candidate.split(/\s+/).filter(w => !fillerWords.includes(w.toLowerCase()));
    if (words.length > 0) {
      topic = words.join(' ');
      topic = topic.charAt(0).toUpperCase() + topic.slice(1);
    }
  }

  // Jika pola A belum mendapatkan topik, bersihkan kata perintah umum
  if (topic === 'Meeting Zoom' || topic === 'Google Meet') {
    let cleaned = text
      .replace(/^[!/](?:meeting|zoom|gmeet|meet)\s*/i, '')
      .replace(/\b(?:buatkan|buatin|bikin|bikinin|tolong|minta|buat|link|room|ruang|zoom|gmeet|google|meeting|miting|meet|jadwal(?:kan|in)?)\b/gi, '')
      .replace(/\b(?:sekarang|besok|lusa|juga)\b/gi, '')
      .replace(/(?:jam\s*)?\d{1,2}[.:]\d{2}(?:\s*(?:wib|wita|wit))?(?:\s*(?:pagi|siang|sore|malam))?/gi, '')
      .replace(/jam\s*\d{1,2}(?:\s*(?:wib|wita|wit))?(?:\s*(?:pagi|siang|sore|malam))?/gi, '')
      .replace(/\b(?:wib|wita|wit)\b/gi, '')
      .replace(recordCleanerRegex, '')
      .replace(/\s+/g, ' ')
      .trim();

    const cleanedWords = cleaned.split(/\s+/).filter(w => !fillerWords.includes(w.toLowerCase()));
    cleaned = cleanedWords.join(' ');

    if (cleaned.length > 2) {
      topic = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
    }
  }

  // 7. Ekstraksi Durasi (opsional, default 60 menit / 1 jam)
  let durationMinutes = Number(process.env.DEFAULT_MEETING_DURATION) || 60;
  const durMatch = text.match(/(\d+)\s*(menit|jam)/i);
  if (durMatch) {
    const val = parseInt(durMatch[1], 10);
    if (durMatch[2].toLowerCase() === 'jam') {
      durationMinutes = val * 60;
    } else {
      durationMinutes = val;
    }
  }

  // 8. Ekstraksi Permintaan Rekam Otomatis (Cloud Recording)
  // Menangkap 'di rekam', 'direkam', 'rekam', 'record', 'jangan lupa di rekam', dll.
  // Untuk Google Meet Pro, default autoRecord dan autoSummary otomatis aktif
  const autoRecord = /(?:jangan\s+lupa\s+)?(?:di\s*)?rekam|record(?:ing)?|auto\s*record/i.test(lower);

  return {
    isMeetingCommand: true,
    platform: platform,
    topic: topic,
    startTime: startTimeISO,
    durationMinutes: durationMinutes,
    autoRecord: autoRecord || platform === 'GMEET',
    autoSummary: platform === 'GMEET'
  };
}


/**
 * Parsing perintah rekam meeting yang sedang berlangsung (live).
 * Contoh: "rekam", "rekam pak", "tolong rekam", "rekam zoom sekarang", "!rekam"
 */
export function parseLiveRecordCommand(messageText) {
  if (!messageText || typeof messageText !== 'string') return null;

  const text = messageText.trim();
  const lower = text.toLowerCase();

  // Pola trigger perintah rekam live:
  // 1. Pesan sangat pendek yang hanya berisi kata rekam/record (misal: "rekam", "rekam pak", "rekam dong", "record min")
  // 2. Perintah spesifik merekam meeting yang sedang berjalan
  const isShortRecord = /^(?:tolong\s+)?(?:jangan\s+lupa\s+)?(?:di\s*)?rekam(?:\s+(?:ya|yah|dong|pak|bu|kak|bang|mas|min|bro|zoom|meeting))?[.!]?$/i.test(lower);
  const isSpecificRecord = /(?:tolong\s+)?(?:mulai\s+)?(?:di\s*)?rekam\s+(?:meeting|zoom|sekarang|yang\s+ini|saat\s+ini)/i.test(lower) ||
                           /^!(?:rekam|record)/i.test(lower);

  if (!isShortRecord && !isSpecificRecord) {
    return null;
  }

  // Jangan trigger jika itu adalah perintah pembuatan meeting (misal: "buatkan zoom jam 1 siang nanti direkam ya")
  if (/(?:buat(?:kan)?|bikin|jadwal(?:kan)?|link)\s+.*zoom/i.test(lower) || /(?:jam|besok|lusa)\s+\d+/i.test(lower)) {
    return null;
  }

  return {
    isLiveRecordCommand: true
  };
}

/**
 * Parsing perintah pembatalan / penghapusan jadwal meeting.
 * Contoh: "hapus zoom jam 10", "batalkan meeting jam 1 siang", "batal zoom 82242480038"
 */
export function parseCancelCommand(messageText) {
  if (!messageText || typeof messageText !== 'string') return null;

  const text = messageText.trim();
  const lower = text.toLowerCase();

  const isCancelTrigger = /(?:hapus|batal(?:kan)?|cancel|delete)\s+(?:link\s+)?(?:zoom|meeting|miting|jadwal)/i.test(lower) ||
                          /(?:zoom|meeting|miting)\s+(?:dibatalkan|dihapus)/i.test(lower) ||
                          /^!(?:hapus|batal|cancel)/i.test(lower);

  if (!isCancelTrigger) return null;

  // 1. Cek apakah ada nomor ID Meeting langsung (biasanya 9-11 digit angka)
  const idMatch = text.match(/\b\d{9,11}\b/);
  const meetingId = idMatch ? idMatch[0] : null;

  // 2. Cek jam jika ada
  let matchedHour = null;
  let matchedMinute = 0;
  const timeRegex = /(?:jam\s*)?(\d{1,2})[.:](\d{2})\s*(pagi|siang|sore|malam|subuh)?/i;
  const hourSimpleRegex = /jam\s*(\d{1,2})\s*(pagi|siang|sore|malam|subuh)?/i;

  const matchFull = lower.match(timeRegex);
  const matchSimple = lower.match(hourSimpleRegex);

  if (matchFull) {
    let hour = parseInt(matchFull[1], 10);
    matchedMinute = parseInt(matchFull[2], 10);
    const period = matchFull[3];
    matchedHour = normalizeHour(hour, period);
  } else if (matchSimple) {
    let hour = parseInt(matchSimple[1], 10);
    const period = matchSimple[2];
    matchedHour = normalizeHour(hour, period);
  }

  // 3. Cek nama tim / topik jika ada
  let targetTopic = null;
  const topicMatch = text.match(/(?:tim|buat|untuk|dengan|bahas|tentang)\s+([a-zA-Z0-9\s-_]+)/i);
  if (topicMatch && topicMatch[1]) {
    targetTopic = topicMatch[1]
      .replace(/sekarang|besok|lusa|jam\s*\d+([.:]\d+)?\s*(pagi|siang|sore|malam|subuh)?/gi, '')
      .trim();
  } else {
    let cleaned = text
      .replace(/^!(?:hapus|batal|cancel)\s*/i, '')
      .replace(/(?:hapus|batal(?:kan)?|cancel|delete)\s+(?:link\s+)?(?:zoom|meeting|miting|jadwal)?/gi, '')
      .replace(/sekarang|besok|lusa|hari ini/gi, '')
      .replace(/(?:jam\s*)?\d{1,2}[.:]\d{2}\s*(pagi|siang|sore|malam|subuh)?/gi, '')
      .replace(/jam\s*\d{1,2}\s*(pagi|siang|sore|malam|subuh)?/gi, '')
      .replace(/\b\d{9,11}\b/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned.length > 1) {
      targetTopic = cleaned;
    }
  }

  return {
    isCancelCommand: true,
    meetingId,
    matchedHour,
    matchedMinute,
    targetTopic
  };
}

/**
 * Parsing perintah melihat daftar meeting aktif / hari ini.
 * Contoh: "cek jadwal zoom", "lihat daftar meeting", "!jadwal"
 */
export function parseListCommand(messageText) {
  if (!messageText || typeof messageText !== 'string') return null;
  const lower = messageText.trim().toLowerCase();

  const isListTrigger = /(?:cek\s+jadwal|lihat\s+jadwal|daftar\s+jadwal|list\s+jadwal|jadwal\s+zoom|daftar\s+zoom|list\s+zoom|ada\s+jadwal\s+apa|jadwal\s+meeting|!jadwal|!list)/i.test(lower);

  if (!isListTrigger) return null;

  return {
    isListCommand: true
  };
}

/**
 * Parsing perintah ubah / edit / reschedule jadwal meeting Zoom.
 * Contoh:
 * - "ubah zoom jam 2 siang jadi jam 4 sore"
 * - "ganti jadwal zoom tim marketing ke besok jam 10 pagi"
 * - "reschedule zoom 89234567890 ke jam 3 sore"
 * - "edit topik zoom jam 2 jadi Review Project Alpha"
 * - "ganti jadwal zoom tim finance jadi sekarang saja"
 * 
 * @param {string} messageText 
 * @param {string} defaultTz 
 * @returns {object|null}
 */
export function parseEditCommand(messageText, defaultTz = process.env.DEFAULT_TIMEZONE || 'Asia/Jakarta') {
  if (!messageText || typeof messageText !== 'string') return null;

  const text = messageText.trim();
  const lower = text.toLowerCase();

  const isEditTrigger = /(?:ubah|ganti|edit|reschedule|geser)\s+(?:jadwal|jam|waktu|link|topik|judul|nama|agenda)?\s*(?:zoom|meeting|miting|gmeet|meet)\b/i.test(lower) ||
                        /(?:ubah|ganti|edit|reschedule|geser)\s+(?:jadwal|jam|waktu|link|topik|judul|nama|agenda)\b/i.test(lower) ||
                        /(?:zoom|meeting|miting|gmeet|meet)\s+(?:diubah|diganti|di-reschedule)\b/i.test(lower) ||
                        /^[!/](?:edit|ubah|reschedule)\b/i.test(lower);

  if (!isEditTrigger) return null;

  // 1. Ekstrak Meeting ID (9-11 digit) jika ada
  const idMatch = text.match(/\b\d{9,11}\b/);
  const meetingId = idMatch ? idMatch[0] : null;

  // 2. Pemisahan bagian LAMA (target yang mau diubah) dan bagian BARU (perubahan)
  // Dipisahkan oleh kata: "jadi", "menjadi", "ke", "pindah ke", "to"
  let oldPart = '';
  let newPart = '';

  const splitMatch = text.match(/(.*?)\s+(?:jadi|menjadi|ke|pindah\s+ke|to)\s+(.*)/i);
  if (splitMatch) {
    oldPart = splitMatch[1];
    newPart = splitMatch[2].trim();
  } else {
    oldPart = text;
    newPart = text;
  }

  // 3. Ekstrak waktu/target lama dari oldPart
  let targetOldHour = null;
  let targetTopic = null;

  if (oldPart) {
    const oldPartLower = oldPart.toLowerCase();
    const oldTimeRegex = /(?:jam\s*)?(\d{1,2})[.:](\d{2})?(?:\s*(pagi|siang|sore|malam|subuh))?/i;
    const oldHourSimpleRegex = /jam\s*(\d{1,2})(?:\s*(pagi|siang|sore|malam|subuh))?/i;

    const matchOldFull = oldPartLower.match(oldTimeRegex);
    const matchOldSimple = oldPartLower.match(oldHourSimpleRegex);

    if (matchOldFull && matchOldFull[1]) {
      let h = parseInt(matchOldFull[1], 10);
      const period = matchOldFull[3];
      targetOldHour = normalizeHour(h, period);
    } else if (matchOldSimple && matchOldSimple[1]) {
      let h = parseInt(matchOldSimple[1], 10);
      const period = matchOldSimple[2];
      targetOldHour = normalizeHour(h, period);
    }

    const topicMatch = oldPart.match(/(?:tim|untuk|dengan|buat|topik|judul|agenda|nama)\s+([a-zA-Z0-9\s-_]+)/i);
    if (topicMatch && topicMatch[1]) {
      const candidate = topicMatch[1]
        .replace(/jam\s*\d+([.:]\d+)?\s*(pagi|siang|sore|malam|subuh)?/gi, '')
        .replace(/\b(?:zoom|meeting|miting|gmeet|meet)\b/gi, '')
        .trim();
      if (candidate.length > 1) {
        targetTopic = candidate;
      }
    }
  }

  // 4. Ekstrak waktu baru dari newPart
  let newHour = null;
  let newMinute = 0;
  let dayOffset = 0;
  const newPartLower = newPart.toLowerCase();

  if (newPartLower.includes('besok')) dayOffset = 1;
  else if (newPartLower.includes('lusa')) dayOffset = 2;

  const nowTz = getNowInTimezone(defaultTz);

  // Cek apakah meminta waktu "sekarang" / "sekarang saja" / "now" / "langsung"
  const isNow = /(?:sekarang(?:\s+saja)?|now|langsung)/i.test(newPartLower);

  if (isNow) {
    newHour = nowTz.hour;
    newMinute = nowTz.minute;
    dayOffset = 0;
  } else {
    const timeRegex = /(?:jam\s*)?(\d{1,2})[.:](\d{2})(?:\s*(?:wib|wita|wit))?(?:\s*(pagi|siang|sore|malam|subuh))?/i;
    const hourSimpleRegex = /jam\s*(\d{1,2})(?:\s*(?:wib|wita|wit))?(?:\s*(pagi|siang|sore|malam|subuh))?/i;

    const matchFull = newPartLower.match(timeRegex);
    const matchSimple = newPartLower.match(hourSimpleRegex);

    if (matchFull) {
      let hour = parseInt(matchFull[1], 10);
      newMinute = parseInt(matchFull[2], 10);
      const period = matchFull[3];
      newHour = normalizeHour(hour, period, { dayOffset, currentHour: nowTz.hour });
    } else if (matchSimple) {
      let hour = parseInt(matchSimple[1], 10);
      const period = matchSimple[2];
      newHour = normalizeHour(hour, period, { dayOffset, currentHour: nowTz.hour });
    }
  }

  // 5. Cek apakah ada perubahan topik baru
  let newTopic = null;

  // Kasus A: Jika di bagian baru ada penunjuk topik eksplisit (misal "topik Evaluasi", "nama Kickoff", "agenda Review")
  const newPartTopicMatch = newPart.match(/(?:topik|judul|nama|agenda)\s*(?:baru\s*)?[:=]?\s*([a-zA-Z0-9\s-_]+)/i);
  if (newPartTopicMatch && newPartTopicMatch[1]) {
    let cleanCand = newPartTopicMatch[1]
      .replace(/(?:jam\s*)?\d{1,2}[.:]\d{2}(?:\s*(?:wib|wita|wit))?(?:\s*(pagi|siang|sore|malam))?/gi, '')
      .replace(/jam\s*\d{1,2}(?:\s*(?:wib|wita|wit))?(?:\s*(pagi|siang|sore|malam))?/gi, '')
      .replace(/\b(?:besok|lusa|hari ini|sekarang)\b/gi, '')
      .replace(/\b(?:zoom|meeting|miting|gmeet|meet)\b/gi, '')
      .trim();
    if (cleanCand.length > 1) {
      newTopic = cleanCand;
    }
  } else if (/(?:topik|judul|nama|agenda)/i.test(oldPart)) {
    // Kasus B: Bagian perintah lama meminta ganti topik/nama/judul (misal "ubah topik zoom jam 10 jadi Evaluasi Q3")
    let cleanCand = newPart
      .replace(/(?:jam\s*)?\d{1,2}[.:]\d{2}(?:\s*(?:wib|wita|wit))?(?:\s*(pagi|siang|sore|malam))?/gi, '')
      .replace(/jam\s*\d{1,2}(?:\s*(?:wib|wita|wit))?(?:\s*(pagi|siang|sore|malam))?/gi, '')
      .replace(/\b(?:besok|lusa|hari ini|sekarang)\b/gi, '')
      .replace(/\b(?:zoom|meeting|miting|gmeet|meet)\b/gi, '')
      .trim();
    if (cleanCand.length > 1) {
      newTopic = cleanCand;
    }
  }

  // Hitung ISO waktu baru jika jam baru terdeteksi
  let newStartTime = null;
  if (newHour !== null) {
    const nowTz = getNowInTimezone(defaultTz);
    let targetYear = nowTz.year;
    let targetMonth = nowTz.month;
    let targetDay = nowTz.day;

    if (dayOffset > 0) {
      const d = new Date(targetYear, targetMonth - 1, targetDay + dayOffset);
      targetYear = d.getFullYear();
      targetMonth = d.getMonth() + 1;
      targetDay = d.getDate();
    }

    const yyyy = targetYear;
    const mm = String(targetMonth).padStart(2, '0');
    const dd = String(targetDay).padStart(2, '0');
    const hh = String(newHour).padStart(2, '0');
    const min = String(newMinute).padStart(2, '0');
    const offset = getTimezoneOffsetString(defaultTz);

    newStartTime = `${yyyy}-${mm}-${dd}T${hh}:${min}:00${offset}`;
  }

  return {
    isEditCommand: true,
    meetingId,
    targetOldHour,
    targetTopic,
    newStartTime,
    newHour,
    newMinute,
    newTopic
  };
}

/**
 * Parsing perintah bantuan / panduan (!info, !help, !menu, dll),
 * sapaan di Personal Chat (PC), atau bot di-tag di grup tanpa perintah tertentu.
 * 
 * @param {string} messageText 
 * @param {object} options
 * @param {boolean} options.isGroup
 * @param {boolean} options.isBotMentioned
 * @param {boolean} options.isPrivateChat
 * @returns {object|null}
 */
export function parseHelpCommand(messageText, { isGroup = false, isBotMentioned = false, isPrivateChat = false, isQuotedBot = false } = {}) {
  // Jika sedang membalas (quote) pesan bot, ini adalah percakapan/tanya jawab konteks, BUKAN perintah bantuan
  if (isQuotedBot) {
    return null;
  }

  // Jika bot di-mention di grup dan teks kosong / hanya whitespace
  if (isGroup && isBotMentioned && (!messageText || typeof messageText !== 'string' || messageText.trim() === '')) {
    return { isHelpCommand: true, trigger: 'group_mention' };
  }

  if (!messageText || typeof messageText !== 'string') return null;

  const text = messageText.trim();
  const lower = text.toLowerCase();

  // 1. Perintah eksplisit untuk panduan / bantuan
  const isExplicitHelp = /^[!/#](?:info|help|menu|panduan|bantuan|petunjuk)\b/i.test(lower) ||
                         /^(?:info\s+zoom|menu\s+bot|bantuan|panduan|petunjuk|cara\s+(?:pakai|booking|pesan|buat|jadwal(?:kan)?|edit|ubah|hapus|batal)|help|info)$/i.test(lower);

  if (isExplicitHelp) {
    return { isHelpCommand: true, trigger: 'explicit' };
  }

  // 2. Jika bot di-tag/di-mention di grup
  if (isGroup && isBotMentioned) {
    // Jika user mengajukan pertanyaan (tanda tanya atau kata tanya), jangan potong dengan menu panduan
    const isQuestionOrInquiry = /[?]|^(?:siapa|apa|kapan|kenapa|mengapa|bagaimana|gimana|ada\s+apa|bisa\s+bantu|tolong)/i.test(lower);
    if (isQuestionOrInquiry) {
      return null;
    }

    // Periksa apakah pesan hanya sapaan singkat
    const isBriefGreeting = /^(?:halo|hai|hi|hey|hello|p|ping|tes|test|bot|min)[!.,? ]*$/i.test(lower);
    if (isBriefGreeting) {
      return { isHelpCommand: true, trigger: 'group_mention' };
    }

    const hasSpecificAction = /(?:buat|bikin|buatin|bikinin|jadwal|pesan|order|minta|booking|hapus|batal|cancel|delete|cek|lihat|daftar|list|ubah|ganti|edit|reschedule|geser|rekam|record|end\s+boy|akhiri|stop|hentikan|kosong|slot|rekap|notula|notulan|notulensi|excel|b15m|bahas|follow|tindak\s*lanjut|urgent|pic|hadir|update|progres|progress|done|selesai|live)/i.test(lower);
    if (!hasSpecificAction) {
      // Biarkan pertanyaan/percakapan mengalir ke Gemini AI interaktif
      return null;
    }
  }

  // 3. Jika di Personal Chat (PC)
  if (isPrivateChat) {
    const isGreeting = /^(?:halo|hai|hi|hey|hello|assalamu['’]?alaikum|selamat\s+(?:pagi|siang|sore|malam)|permisi|p|ping|tes|test|min|bot|admin|assalamualaikum)[!.,? ]*$/i.test(lower) ||
                       /^(?:halo|hai|hi|hello|permisi|assalamu['’]?alaikum)\b/i.test(lower) ||
                       /(?:mau\s+tanya|bisa\s+bantu|tolong\s+bantu|butuh\s+bantuan|gimana\s+caranya|apa\s+menu(?:nya)?)/i.test(lower);

    const hasSpecificAction = /(?:buat|bikin|buatin|bikinin|jadwal|pesan|order|minta|booking|hapus|batal|cancel|delete|cek|lihat|daftar|list|ubah|ganti|edit|reschedule|geser|rekam|record|end\s+boy|akhiri|stop|hentikan|kosong|slot|rekap|notula|notulan|notulensi|excel|b15m|bahas|follow|tindak\s*lanjut|urgent|pic|hadir|update|progres|progress|done|selesai|live)/i.test(lower);

    if (isGreeting && !hasSpecificAction) {
      return { isHelpCommand: true, trigger: 'private_greeting' };
    }
  }

  return null;
}

/**
 * Memeriksa apakah pesan adalah perintah untuk melihat rekap kehadiran atau notula AI Zoom.
 * Contoh:
 * - "!rekap", "!summary", "!notula", "!ringkasan"
 * - "rekap meeting", "summary meeting", "rekap zoom", "notula rapat", "ringkasan zoom"
 * - "rekap 87103747663", "!summary 87103747663"
 * 
 * @param {string} messageText
 * @returns {{ isSummaryCommand: boolean, meetingId: string|null }|null}
 */
/**
 * Mengekstrak tanggal spesifik (YYYY-MM-DD dalam WIB) dari teks bahasa Indonesia.
 * Mendukung: "kemarin", "tanggal 10 des", "tgl 10 desember 2026", "10/12", "2026-12-10".
 */
function extractTargetDateFromText(lowerText, defaultTz = process.env.DEFAULT_TIMEZONE || 'Asia/Jakarta') {
  const nowParts = getNowInTimezone(defaultTz);
  const pad2 = n => String(n).padStart(2, '0');

  if (/\b(?:kemarin|kemaren)\b/i.test(lowerText)) {
    const d = new Date(Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day - 1));
    return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
  }

  // Format ISO YYYY-MM-DD
  const isoMatch = lowerText.match(/\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/);
  if (isoMatch) {
    return `${isoMatch[1]}-${pad2(isoMatch[2])}-${pad2(isoMatch[3])}`;
  }

  // Format nama bulan Indonesia/Inggris: "10 des", "tanggal 10 desember 2026", "tgl 5 nov"
  const monthMap = {
    jan: 1, januari: 1, january: 1,
    feb: 2, februari: 2, february: 2,
    mar: 3, maret: 3, march: 3,
    apr: 4, april: 4,
    mei: 5, may: 5,
    jun: 6, juni: 6, june: 6,
    jul: 7, juli: 7, july: 7,
    agu: 8, agt: 8, agustus: 8, aug: 8, august: 8,
    sep: 9, sept: 9, september: 9,
    okt: 10, oktober: 10, oct: 10, october: 10,
    nov: 11, november: 11,
    des: 12, desember: 12, dec: 12, december: 12
  };
  const namedMatch = lowerText.match(/(?:\b(?:tanggal|tgl)\s*)?\b(\d{1,2})\s+(jan(?:uari|uary)?|feb(?:ruari|ruary)?|mar(?:et|ch)?|apr(?:il)?|mei|may|jun(?:i|e)?|jul(?:i|y)?|agu(?:stus)?|agt|aug(?:ust)?|sep(?:t|tember)?|okt(?:ober)?|oct(?:ober)?|nov(?:ember)?|des(?:ember)?|dec(?:ember)?)(?:\s+(20\d{2}))?\b/i);
  if (namedMatch) {
    const day = parseInt(namedMatch[1], 10);
    const month = monthMap[namedMatch[2].toLowerCase()];
    const year = namedMatch[3] ? parseInt(namedMatch[3], 10) : nowParts.year;
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
      return `${year}-${pad2(month)}-${pad2(day)}`;
    }
  }

  // Format DD/MM atau DD/MM/YYYY
  const slashMatch = lowerText.match(/(?:\b(?:tanggal|tgl)\s*)\b(\d{1,2})[/-](\d{1,2})(?:[/-](20\d{2}))?\b/i);
  if (slashMatch) {
    const day = parseInt(slashMatch[1], 10);
    const month = parseInt(slashMatch[2], 10);
    const year = slashMatch[3] ? parseInt(slashMatch[3], 10) : nowParts.year;
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
      return `${year}-${pad2(month)}-${pad2(day)}`;
    }
  }

  return null;
}

export function parseSummaryCommand(messageText) {
  if (!messageText || typeof messageText !== 'string') return null;
  const text = messageText.trim();
  const lower = text.toLowerCase();

  // Selalu hormati perintah eksplisit membuat/menjadwalkan Zoom atau Google Meet baru
  // (mis. "buatkan zoom jam 10 bahas excel", "Buatkan zoom untuk B15M REKAM", "Buatkan link zoom untuk B15M")
  const explicitCreateSchedule =
    /\b(?:buat(?:kan)?|buatin|bikin(?:in)?|jadwal(?:kan|in)?|pesan|booking)\s+(?:(?:aku|saya|kami|kita)\s+)?(?:link\s+|room\s+|ruang\s+)?(?:zoom|gmeet|google\s*meet|meet|meeting|miting)\b/i.test(lower) ||
    (/\b(?:zoom|gmeet|google\s*meet)\b/i.test(lower) && /\b(?:jam|pukul)\s+\d{1,2}/i.test(lower));
  if (explicitCreateSchedule) {
    return null;
  }

  const wantsExcel = /\b(?:excel(?:nya)?|xlsx|spreadsheet|xlxs)\b/i.test(lower);
  const hasNotulaWord = /\b(?:rekap(?:an|nya)?|summary|notula(?:nya)?|notulan(?:nya)?|notulensi|ringkasan(?:nya)?|laporan(?:nya)?|absen(?:si)?)\b/i.test(lower);
  const hasSummaryWord = wantsExcel || hasNotulaWord;
  const wantsToday = /\b(?:sekarang|hari\s+ini|today|skrg|tgl\s*(?:ini|sekarang)|tanggal\s+(?:ini|sekarang))\b/i.test(lower);
  const wantsYesterday = /\b(?:kemarin|kemaren)\b/i.test(lower);
  const targetDateStr = extractTargetDateFromText(lower);

  const isPrefix = /^[!/#](?:rekap|summary|notula|notulan|notulensi|ringkasan|excel|b15m)\b/i.test(lower);

  // Jangan cegat perintah aksi meeting atau tanya link yang tidak menyebut kata notula/excel
  if (!isPrefix && !hasSummaryWord) {
    const looksLikeMeetingAction =
      /\b(?:buat(?:kan)?|buatin|bikin(?:in)?|jadwal(?:kan|in)?|pesan|order|booking|hapus|batal(?:kan)?|cancel|delete|ubah|ganti|edit|reschedule|geser|akhiri|stop|hentikan)\b/i.test(lower) ||
      /\b(?:link|tautan|room|ruang)\b/i.test(lower) ||
      (/\b(?:zoom|gmeet|google\s*meet|meet|meeting|miting)\b/i.test(lower) && /\b(?:jam|pukul|besok|lusa|rekam|record)\b/i.test(lower));
    if (looksLikeMeetingAction) {
      return null;
    }
  }

  const mentionsB15M = /\bb15m\b|b 15 m|b-15m|b 15m/i.test(lower);

  const isNatural = /^(?:rekap(?:an|nya)?|summary|notula(?:nya)?|notulan(?:nya)?|notulensi|ringkasan(?:nya)?|absen(?:si)?|laporan(?:nya)?)\s+(?:kehadiran|peserta|meeting|rapat|zoom|gmeet|google\s*meet|hasil|excel(?:nya)?|tanggal|tgl|hari\s+ini|kemarin|kemaren|b15m|b\s*15m)?\b/i.test(lower) ||
                    /^(?:rekap(?:an|nya)?|summary|notula(?:nya)?|notulan(?:nya)?|notulensi|ringkasan(?:nya)?|absen(?:si)?)$/i.test(lower) ||
                    /\b(?:minta|kirim(?:kan)?|lihat|cek|buat(?:kan)?|buatin|mana|kasih|tolong|download|unduh|export|ekspor)\b\s+.*?\b(?:rekap(?:an|nya)?|summary|notula(?:nya)?|notulan(?:nya)?|notulensi|ringkasan(?:nya)?|laporan(?:nya)?|absen(?:si)?|excel(?:nya)?)\b/i.test(lower) ||
                    (hasNotulaWord && (wantsExcel || wantsToday || wantsYesterday || Boolean(targetDateStr) || mentionsB15M || /\b(?:meeting|rapat|zoom|gmeet|google\s*meet|kehadiran|peserta)\b/i.test(lower))) ||
                    (wantsExcel && (wantsToday || wantsYesterday || Boolean(targetDateStr) || mentionsB15M || /\b(?:mana|kirim(?:kan)?|buat(?:kan)?|buatin|minta|notula|notulan|notulensi|rekap|ringkasan|rapat|meeting|zoom)\b/i.test(lower))) ||
                    (mentionsB15M && (hasSummaryWord || /\b(?:hadir|hasil)\b/i.test(lower) || /^(?:minta|kirim(?:kan)?|lihat|cek|mana|hasil)\s+(?:hasil\s+)?(?:rapat\s+)?(?:b\s*-?15\s*m)\b/i.test(lower))) ||
                    /^b\s*-?15\s*m$/i.test(lower);

  if (!isPrefix && !isNatural) {
    return null;
  }

  const isB15M = mentionsB15M || wantsExcel;

  // Cari apakah user menyertakan Meeting ID Zoom (angka 9-11 digit) atau Google Meet code (xxx-yyyy-zzz atau spaces/...)
  const zoomMatch = text.match(/\b(\d{9,11})\b/);
  const gmeetMatch = text.match(/\b([a-z]{3}-[a-z]{4}-[a-z]{3})\b/i) || text.match(/\bspaces\/([a-zA-Z0-9_-]+)\b/i);
  const meetingId = zoomMatch ? zoomMatch[1] : (gmeetMatch ? gmeetMatch[0] : null);

  return {
    isSummaryCommand: true,
    meetingId,
    isB15M,
    wantsExcel,
    wantsToday,
    wantsYesterday,
    targetDateStr
  };
}

/**
 * Parsing perintah untuk mengakhiri / menghentikan meeting Zoom yang sedang berlangsung.
 * Contoh perintah:
 * - "end boy" (sesuai permintaan user)
 * - "end boy!", "end boy ya", "end boy dong", "end boy sekarang", "tolong end boy", "!end boy", "/end boy"
 * - "end boy 82242480038" (dengan meeting id spesifik)
 * - Alias: "end meeting", "akhiri meeting", "stop meeting", "hentikan meeting", "stop zoom", "!end"
 * 
 * @param {string} messageText
 * @returns {{ isEndMeetingCommand: boolean, meetingId: string|null }|null}
 */
export function parseEndMeetingCommand(messageText) {
  if (!messageText || typeof messageText !== 'string') return null;

  const text = messageText.trim();
  const lower = text.toLowerCase();

  // 1. Cek pola utama "end boy" (bisa diawali/diakhiri kata sopan/tanda baca)
  const isEndBoy = /(?:^|\b)(?:tolong\s+)?(?:[!/#])?end\s+boy\b/i.test(lower);

  // 2. Cek alias natural penutup meeting
  const isAliasEnd = /(?:^|\b)(?:[!/#])?(?:end\s+(?:meeting|zoom|miting)|akhiri\s+(?:meeting|zoom|miting|rapat)|stop\s+(?:meeting|zoom|miting)|hentikan\s+(?:meeting|zoom|miting)|selesaikan\s+(?:meeting|zoom|miting)|tutup\s+(?:meeting|zoom|miting))\b/i.test(lower) ||
                     /^[!/#](?:end|stop|akhiri|selesai)\b/i.test(lower);

  if (!isEndBoy && !isAliasEnd) {
    return null;
  }

  // Cari apakah ada nomor ID Meeting tertentu (9-11 digit angka)
  const idMatch = text.match(/\b(\d{9,11})\b/);
  const meetingId = idMatch ? idMatch[1] : null;

  return {
    isEndMeetingCommand: true,
    meetingId
  };
}

/**
 * Parsing perintah pengecekan slot waktu / jam kosong (misal "kapan zoom kosong hari ini?", "cek jam kosong", "!kosong")
 * 
 * @param {string} messageText
 * @returns {{ isEmptySlotsCommand: boolean, dayOffset: number }|null}
 */
export function parseEmptySlotsCommand(messageText) {
  if (!messageText || typeof messageText !== 'string') return null;

  const text = messageText.trim();
  const lower = text.toLowerCase();

  const isSlotQuery = /(?:kapan|cek|lihat|daftar|ada|info)?\s*(?:jadwal|jam|slot|waktu)\s*(?:yang\s+)?kosong/i.test(lower) ||
                      /(?:jam|waktu)\s+berapa\s+(?:yang\s+)?kosong/i.test(lower) ||
                      /(?:kapan\s+(?:zoom|meet|meeting)\s+kosong|slot\s+kosong|!kosong|!slots)/i.test(lower);

  if (!isSlotQuery) return null;

  let dayOffset = 0;
  if (/besok/i.test(lower)) {
    dayOffset = 1;
  } else if (/lusa/i.test(lower)) {
    dayOffset = 2;
  }

  return {
    isEmptySlotsCommand: true,
    dayOffset
  };
}

/**
 * Parsing perintah permintaan link Zoom Cadangan / Gratisan.
 * Contoh:
 * - "zoom gratisan", "buatkan zoom gratisan", "zoom gratis", "minta zoom gratisan"
 * - "zoom cadangan", "link zoom cadangan", "!zoom gratis", "!zoom cadangan"
 * 
 * @param {string} messageText
 * @returns {{ isFreeZoom: boolean, topic?: string }|null}
 */
export function parseFreeZoomCommand(messageText) {
  if (!messageText || typeof messageText !== 'string') return null;
  const text = messageText.trim();
  const lower = text.toLowerCase();

  const isFreeZoom = /(?:zoom|link\s+zoom)\s+(?:gratis(?:an)?|cadangan|free|pmi|personal)/i.test(lower) ||
                     /(?:buat(?:kan)?|bikin|minta|bagi|kirim(?:kan)?)\s+(?:link\s+)?zoom\s+(?:gratis(?:an)?|cadangan|free)/i.test(lower) ||
                     /^[!/#](?:zoomgratis|zoomfree|zoomcadangan)\b/i.test(lower);

  if (!isFreeZoom) return null;

  // Ekstrak topik jika ada (misal: "zoom gratisan topik koordinasi tim")
  const topicMatch = text.match(/(?:topik|agenda|judul|untuk)\s+([^\n\r]+)/i);
  const topic = topicMatch ? topicMatch[1].trim() : 'Meeting Cadangan (Zoom Gratis)';

  return {
    isFreeZoom: true,
    topic
  };
}

/**
 * Parsing pertanyaan Q&A seputar isi pembahasan meeting atau daftar follow-up / tindak lanjut.
 * Contoh:
 * - "di meeting tadi bahas apa saja dan yang di follow up sekarang apa"
 * - "meeting pagi tadi bahas apa?"
 * - "yang harus di follow up hari ini apa aja?"
 * - "kemarin b15m bahas apa soal Kasumi?"
 * - "tadi yang ikut meeting siapa saja?"
 *
 * @param {string} messageText
 * @returns {{
 *   isMeetingQaCommand: boolean,
 *   asksDiscussion: boolean,
 *   asksFollowUp: boolean,
 *   asksWhoJoined: boolean,
 *   wantsToday: boolean,
 *   wantsYesterday: boolean,
 *   query: string
 * }|null}
 */
export function parseMeetingQaCommand(messageText) {
  if (!messageText || typeof messageText !== 'string') return null;
  const text = messageText.trim();
  const lower = text.toLowerCase();

  // Jangan ambil alih jika ini perintah dokumen/rekap Excel, buat meeting, batal, edit, cek jadwal, update item, cek live, atau free zoom
  if (
    parseSummaryCommand(text) ||
    parseCancelCommand(text) ||
    parseEditCommand(text) ||
    parseListCommand(text) ||
    parseEmptySlotsCommand(text) ||
    parseFreeZoomCommand(text) ||
    parseLiveRecordCommand(text) ||
    parseEndMeetingCommand(text) ||
    parseUpdateActionItemCommand(text) ||
    parseLiveStatusCommand(text)
  ) {
    return null;
  }

  const looksLikeCreate =
    /\b(?:buat(?:kan)?|buatin|bikin(?:in)?|jadwal(?:kan|in)?|pesan|booking)\s+(?:(?:aku|saya|kami|kita)\s+)?(?:link\s+|room\s+|ruang\s+)?(?:zoom|gmeet|google\s*meet|meet|meeting|miting)\b/i.test(lower);
  if (looksLikeCreate) {
    return null;
  }

  const hasMeetingWord = /\b(?:meeting(?:nya)?|miting(?:nya)?|rapat(?:nya)?|zoom(?:nya)?|gmeet|google\s*meet|b\s*-?15\s*m|pagi\s+tadi|tadi\s+pagi)\b/i.test(lower);
  const asksDiscussion = /\b(?:bahas(?:an)?\s+apa|membahas\s+apa|ngebahas\s+apa|ngomongin\s+apa|dibahas|pembahasan(?:nya)?|topik(?:nya)?\s+apa|isi(?:nya)?\s+apa|hasil(?:nya)?\s+apa|kesimpulan(?:nya)?|poin(?:-poin)?(?:nya)?|agendanya\s+apa)\b/i.test(lower);
  const asksFollowUp = /\b(?:follow\s*-?\s*up(?:nya)?|difollow\s*-?\s*up|di\s+follow\s*-?\s*up|tindak\s*lanjut(?:nya)?|ditindaklanjuti|action\s*item(?:s)?|yang\s+harus\s+(?:dikerjakan|ditindaklanjuti|dilakukan|diselesaikan)|tugas(?:nya)?|pekerjaan(?:nya)?|pr\s+(?:hari\s+ini|rapat|meeting|tadi)|deadline(?:nya)?)\b/i.test(lower);
  const asksWhoJoined = /\b(?:siapa\s+(?:aja|saja)\s+(?:yang\s+)?(?:hadir|ikut|masuk|join|datang|absen)|yang\s+(?:hadir|ikut|masuk|join|datang|absen)\b[^.!?\n]{0,30}\bsiapa)\b/i.test(lower);
  const hasQuestionIntent = /\b(?:apa|apa\s+aja|apa\s+saja|apaan|mana|siapa|bagaimana|gimana|gmn|berapa|sebutkan|tolong\s+jelaskan|ceritain|rangkumin)\b|[?]$/i.test(lower);

  const wantsToday = /\b(?:hari\s+ini|sekarang|seakrang|skrg|skrang|today|tadi|barusan|pagi\s+ini|pagi\s+tadi|tadi\s+pagi)\b/i.test(lower);
  const wantsYesterday = /\b(?:kemarin|kemaren)\b/i.test(lower);

  const isMatched =
    (hasMeetingWord && (asksDiscussion || asksFollowUp || asksWhoJoined)) ||
    (asksFollowUp && hasQuestionIntent && (wantsToday || wantsYesterday || /\b(?:urgent|prioritas|b\s*-?15\s*m)\b/i.test(lower)));

  if (!isMatched) {
    return null;
  }

  return {
    isMeetingQaCommand: true,
    asksDiscussion,
    asksFollowUp,
    asksWhoJoined,
    wantsToday,
    wantsYesterday,
    query: text
  };
}

/**
 * Parsing perintah update status / progres action item B15M via WhatsApp.
 * Contoh:
 * - "update RPK & SPP done"
 * - "update progres Kasumi 75%"
 * - "progres To Michel selesai"
 * - "!update CP17 done"
 *
 * @param {string} messageText
 * @returns {{ isUpdateActionItem: boolean, keyword: string, status: string, progres: number }|null}
 */
export function parseUpdateActionItemCommand(messageText) {
  if (!messageText || typeof messageText !== 'string') return null;
  const text = messageText.trim();
  const lower = text.toLowerCase();

  // Jangan bentrok dengan perintah edit jadwal Zoom/Meet
  if (parseEditCommand(text) || /\b(?:jadwal|zoom|gmeet|google\s*meet|link|jam\s+\d)\b/i.test(lower)) {
    return null;
  }

  const prefixMatch = text.match(/^[!/#](?:update|progres|progress)\s+(.+)$/i);
  const naturalMatch = text.match(/^(?:tolong\s+)?(?:update(?:\s+status|\s+progres|\s+progress)?|lapor\s+progres|set\s+status|progres|progress)\s+(?:item\s+|tindak\s*lanjut\s+|kapal\s+|proyek\s+)?(.+)$/i);

  const rawRest = (prefixMatch && prefixMatch[1]) || (naturalMatch && naturalMatch[1]);
  if (!rawRest) return null;

  const pctMatch = rawRest.match(/\b(\d{1,3})\s*%/);
  const isDone = /\b(?:done|selesai|beres|clear|complete|completed|100\s*%)\b/i.test(rawRest);
  const isPending = /\b(?:pending|hold|tunda|tertunda|unggu)\b/i.test(rawRest);
  const isProgress = /\b(?:on\s*progress|proses|jalan|lanjut)\b/i.test(rawRest) || Boolean(pctMatch);

  if (!isDone && !isPending && !isProgress) {
    return null;
  }

  let status = 'On Progress';
  let progres = 0.5;

  if (isDone) {
    status = 'Done';
    progres = 1.0;
  } else if (isPending) {
    status = 'Pending';
    progres = pctMatch ? Math.min(100, parseInt(pctMatch[1], 10)) / 100 : 0.0;
  } else if (pctMatch) {
    const pct = Math.max(0, Math.min(100, parseInt(pctMatch[1], 10)));
    progres = pct / 100;
    status = pct >= 100 ? 'Done' : 'On Progress';
  }

  const keyword = rawRest
    .replace(/\b(?:\d{1,3}\s*%|sudah|udah|jadi|menjadi|status(?:nya)?|progres(?:nya)?|progress(?:nya)?|done|selesai|beres|clear|complete|completed|pending|hold|tunda|tertunda|on\s*progress|proses)\b/gi, ' ')
    .replace(/[:=\-_,]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!keyword || keyword.length < 2) return null;

  return {
    isUpdateActionItem: true,
    keyword,
    status,
    progres
  };
}

/**
 * Parsing perintah cek status ruang Zoom secara real-time (apakah sedang ada meeting live).
 * Contoh:
 * - "cek zoom live", "status zoom sekarang", "siapa yang lagi pakai zoom?"
 * - "apakah zoom sedang dipakai?", "zoom lagi dipakai gak?", "!live"
 *
 * @param {string} messageText
 * @returns {{ isLiveStatusCommand: boolean }|null}
 */
export function parseLiveStatusCommand(messageText) {
  if (!messageText || typeof messageText !== 'string') return null;
  const text = messageText.trim();
  const lower = text.toLowerCase();

  if (parseEmptySlotsCommand(text) || parseListCommand(text)) {
    return null;
  }

  const isPrefix = /^[!/#](?:live|zoomlive|statuszoom|cekzoom)\b/i.test(lower);
  const isNatural =
    /\b(?:cek|lihat|info|status)\s+(?:ruang\s+|akun\s+|room\s+)?zoom\s+(?:live|aktif|sekarang|saat\s+ini)\b/i.test(lower) ||
    /\b(?:siapa\s+yang\s+(?:lagi|sedang)\s+(?:pakai|menggunakan|meeting\s+di|rapat\s+di)\s+zoom)\b/i.test(lower) ||
    /\b(?:apakah\s+)?zoom\s+(?:lagi|sedang)\s+(?:dipakai|digunakan|live|aktif|ada\s+orang|ada\s+meeting)\b/i.test(lower);

  if (!isPrefix && !isNatural) return null;

  return {
    isLiveStatusCommand: true
  };
}

/**
 * Parsing pertanyaan fleksibel seputar meeting aktif (bekerja 100% tanpa perlu Gemini AI):
 * - Siapa yang buat rapat jam X / rapat sekarang ("siapa yang buat zoom jam 10?", "jam 13 itu siapa yang buat?")
 * - Apakah rapat sedang direkam atau belum ("udah direkam belum?", "posisinya udah merekam atau belum?")
 * - Minta kirim ulang link meeting yang sudah dibuat ("kirim linknya lagi", "mana link zoom jam 10?", "share ulang link b15m")
 *
 * @param {string} messageText
 * @returns {{
 *   isFlexibleQuery: boolean,
 *   asksCreator: boolean,
 *   asksRecordingStatus: boolean,
 *   asksResendLink: boolean,
 *   targetHour: number|null,
 *   targetTopic: string|null,
 *   meetingId: string|null
 * }|null}
 */
export function parseFlexibleMeetingQuery(messageText) {
  if (!messageText || typeof messageText !== 'string') return null;
  const text = messageText.trim();
  const lower = text.toLowerCase();

  // Jangan bentrok dengan perintah aksi yang lebih spesifik
  if (
    parseSummaryCommand(text) ||
    parseCancelCommand(text) ||
    parseEditCommand(text) ||
    parseListCommand(text) ||
    parseEmptySlotsCommand(text) ||
    parseFreeZoomCommand(text) ||
    parseLiveRecordCommand(text) ||
    parseEndMeetingCommand(text) ||
    parseUpdateActionItemCommand(text) ||
    parseLiveStatusCommand(text)
  ) {
    return null;
  }

  // Jangan ambil alih perintah membuat meeting baru (kecuali permintaan "kirim link lagi" / "mana linknya")
  const looksLikeCreateNew = /\b(?:buat(?:kan)?|buatin|bikin(?:in)?|jadwal(?:kan|in)?|pesan|booking)\s+(?:(?:aku|saya|kami|kita)\s+)?(?:link\s+)?(?:zoom|gmeet|google\s*meet|meet|meeting|miting)\b/i.test(lower);
  if (looksLikeCreateNew) {
    return null;
  }

  const asksCreator = /\b(?:siapa\s+(?:yang\s+)?(?:buat|bikin|pesan|booking|jadwal(?:kan|in)?|punya)|pembuat(?:nya)?\s+siapa|buatan\s+siapa|yang\s+(?:buat|bikin)\s+siapa)\b/i.test(lower);
  const asksRecordingStatus = /\b(?:(?:udah|sudah|lagi|sedang|apakah|posisi(?:nya)?)\s+.*?(?:rekam|direkam|merekam|record(?:ing)?)|(?:rekam(?:an)?|record(?:ing)?)\s+(?:udah|sudah)\s+(?:aktif|jalan|nyala|belum|blm)|(?:direkam|merekam)\s+(?:atau\s+)?(?:belum|blm|gak|nggak|tidak))\b/i.test(lower);
  const asksResendLink = /\b(?:kirim(?:kan)?|share|bagi(?:kan)?|kasih|minta|mana)\s+(?:ulang\s+)?(?:link(?:nya)?|tautan(?:nya)?)\b/i.test(lower) ||
                         /\b(?:link(?:nya)?|tautan(?:nya)?)\s+(?:lagi|dong|mana|tadi|yang\s+tadi|jam\s+\d)\b/i.test(lower);

  if (!asksCreator && !asksRecordingStatus && !asksResendLink) {
    return null;
  }

  // Ekstrak ID meeting jika disebut
  const idMatch = text.match(/\b(\d{9,11})\b/);
  const meetingId = idMatch ? idMatch[1] : null;

  // Ekstrak jam jika disebut (mis. "jam 13", "jam 10.30", "jam 2 siang")
  let targetHour = null;
  const timeMatch = lower.match(/(?:jam|pukul)\s*(\d{1,2})(?:[.:](\d{2}))?(?:\s*(pagi|siang|sore|malam|subuh))?/i);
  if (timeMatch) {
    targetHour = normalizeHour(parseInt(timeMatch[1], 10), timeMatch[3]);
  }

  // Ekstrak kata kunci topik jika disebut (mis. "link b15m", "link zoom finance", "rapat sots")
  let targetTopic = null;
  if (/\bb\s*-?15\s*m\b/i.test(lower)) {
    targetTopic = 'b15m';
  } else {
    const topicHint = text.match(/\b(?:link|tautan|zoom|gmeet|meet|meeting|rapat)\s+(?:yang\s+)?(?:untuk\s+|tim\s+|topik\s+)?([a-zA-Z0-9_-]{3,25})\b/i);
    const stopWords = new Set(['nya', 'lagi', 'ulang', 'dong', 'mana', 'tadi', 'sekarang', 'hari', 'ini', 'besok', 'jam', 'pukul', 'udah', 'sudah', 'belum', 'blm', 'aktif', 'direkam', 'merekam', 'rekam', 'siapa', 'yang', 'buat', 'bikin', 'zoom', 'gmeet', 'meet', 'meeting', 'rapat']);
    if (topicHint && topicHint[1] && !stopWords.has(topicHint[1].toLowerCase())) {
      targetTopic = topicHint[1].trim();
    }
  }

  return {
    isFlexibleQuery: true,
    asksCreator,
    asksRecordingStatus,
    asksResendLink,
    targetHour,
    targetTopic,
    meetingId
  };
}

