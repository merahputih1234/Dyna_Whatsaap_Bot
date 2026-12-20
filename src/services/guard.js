const { getWibDateKey } = require('./targets');

const DEFAULT_DAILY_CHAT_LIMIT = 15;
const DEFAULT_ADMIN_NUMBERS = [];

function normalizePhoneNumber(num) {
  const digits = String(num || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0')) {
    return `62${digits.slice(1)}`;
  }
  return digits;
}

function getAdminNumberSet() {
  const raw = process.env.ADMIN_NUMBERS;
  const list =
    raw !== undefined && raw.trim() !== ''
      ? raw.split(',').map((item) => item.trim()).filter(Boolean)
      : DEFAULT_ADMIN_NUMBERS;

  return new Set(list.map(normalizePhoneNumber).filter(Boolean));
}

function isAdmin(senderId) {
  const normalized = normalizePhoneNumber(senderId);
  if (!normalized) return false;
  return getAdminNumberSet().has(normalized);
}

// In-memory daily chat counter per senderId: { dateKey, count }
const dailyUsageMap = new Map();
// Track senderId that already received the one-time off-topic warning
const warnedOffTopicSet = new Set();

const REPORT_KEYWORDS = [
  'laporan', 'lapor', 'progres', 'progress', 'target', 'tugas', 'kerja', 'kerjaan',
  'pekerjaan', 'deadline', 'tenggat', 'jadwal', 'selesai', 'kelar', 'beres', 'belum',
  'telat', 'terlambat', 'molor', 'gagal', 'tunda', 'menunda', 'kendala', 'hambatan',
  'revisi', 'evaluasi', 'rekap', 'rencana', 'agenda', 'hari ini', 'minggu ini',
  'bulan ini', 'besok', 'maaf', 'izin', 'update', 'status', 'capaian', 'pencapaian',
  'fokus', 'belajar', 'skripsi', 'kuliah', 'kantor', 'proyek', 'project', 'klien',
  'client', 'meeting', 'rapat', 'aktivitas', 'kegiatan', 'rutinitas', 'jam', 'pukul'
];

const PERSONAL_FINANCE_KEYWORDS = [
  'keuangan', 'uang', 'duit', 'gaji', 'penghasilan', 'pendapatan', 'pemasukan',
  'pengeluaran', 'belanja', 'jajan', 'tabungan', 'nabung', 'menabung', 'cicilan',
  'utang', 'hutang', 'tagihan', 'bayar', 'budget', 'anggaran', 'saldo', 'dompet',
  'rekening', 'kas', 'dana', 'hemat', 'boros', 'investasi', 'modal', 'biaya',
  'ongkos', 'rupiah', 'rp', 'juta', 'ribu', 'trx', 'transaksi', 'nominal', 'profit',
  'rugi', 'laba', 'boncos', 'transfer'
];

const ABUSE_OR_OFFTOPIC_KEYWORDS = [
  'puisi', 'pantun', 'cerpen', 'dongeng', 'novel', 'resep', 'masak', 'pacar',
  'jodoh', 'gebetan', 'mantan', 'artis', 'gosip', 'film', 'drakor', 'anime',
  'game', 'mobile legends', 'mlbb', 'pubg', 'free fire', 'valorant', 'presiden',
  'politik', 'pemilu', 'partai', 'lirik', 'lagu', 'jokes', 'lawak', 'tebak',
  'zodiak', 'horoskop', 'ramalan', 'buatkan kode', 'codingan', 'script python',
  'kode html', 'sejarah', 'dinosaurus', 'planet', 'cuaca'
];

const GREETING_ONLY_REGEX = /^(halo|hai|hi|hey|p|tes|test|assalamualaikum|pagi|siang|sore|malam)[!.\s]*$/i;

function getDailyChatLimit() {
  const raw = process.env.USER_DAILY_CHAT_LIMIT;
  if (raw === undefined || raw === '') return DEFAULT_DAILY_CHAT_LIMIT;
  const parsed = Number(raw);
  if (Number.isNaN(parsed) || parsed < 0) return DEFAULT_DAILY_CHAT_LIMIT;
  return Math.floor(parsed);
}

function isStrictReportOnly() {
  const raw = String(process.env.STRICT_REPORT_ONLY ?? 'true').trim().toLowerCase();
  return raw !== 'false';
}

function containsAnyKeyword(lowerText, keywords) {
  return keywords.some((kw) => {
    const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|\\b|\\s)${escaped}(\\b|\\s|$|[.,!?])`, 'i').test(lowerText);
  });
}

/**
 * Validasi apakah pesan termasuk laporan tugas/target atau laporan keuangan pribadi.
 */
function validateReportMessage(text) {
  if (!isStrictReportOnly()) {
    return { allowed: true };
  }

  const clean = (text || '').trim();
  if (!clean) {
    return { allowed: false, reason: 'empty' };
  }

  const lower = clean.toLowerCase();

  if (GREETING_ONLY_REGEX.test(lower)) {
    return { allowed: false, reason: 'greeting_only' };
  }

  const hasReportKeyword = containsAnyKeyword(lower, REPORT_KEYWORDS);
  const hasFinanceKeyword = containsAnyKeyword(lower, PERSONAL_FINANCE_KEYWORDS);
  const hasAbuseKeyword = containsAnyKeyword(lower, ABUSE_OR_OFFTOPIC_KEYWORDS);

  if (hasAbuseKeyword && !hasReportKeyword && !hasFinanceKeyword) {
    return { allowed: false, reason: 'off_topic' };
  }

  if (hasReportKeyword || hasFinanceKeyword) {
    return { allowed: true, category: hasFinanceKeyword ? 'finance_report' : 'task_report' };
  }

  return { allowed: false, reason: 'off_topic' };
}

function getUsage(senderId, now = new Date()) {
  const todayKey = getWibDateKey(now);
  const entry = dailyUsageMap.get(senderId);
  if (!entry || entry.dateKey !== todayKey) {
    return { dateKey: todayKey, count: 0 };
  }
  return entry;
}

function checkRateLimit(senderId, now = new Date()) {
  const limit = getDailyChatLimit();
  if (limit === 0) {
    return { allowed: true, limit: 0, used: 0 };
  }
  const usage = getUsage(senderId, now);
  if (usage.count >= limit) {
    return { allowed: false, reason: 'limit', limit, used: usage.count };
  }
  return { allowed: true, limit, used: usage.count };
}

function consumeRateLimit(senderId, now = new Date()) {
  const usage = getUsage(senderId, now);
  const next = { dateKey: usage.dateKey, count: usage.count + 1 };
  dailyUsageMap.set(senderId, next);
  return next.count;
}

function resetDailyUsage(senderId) {
  if (senderId) {
    dailyUsageMap.delete(senderId);
    warnedOffTopicSet.delete(senderId);
  } else {
    dailyUsageMap.clear();
    warnedOffTopicSet.clear();
  }
}

function hasWarnedOffTopic(senderId) {
  return warnedOffTopicSet.has(senderId);
}

function markWarnedOffTopic(senderId) {
  if (senderId) {
    warnedOffTopicSet.add(senderId);
  }
}

function buildBlockedMessage(reason, meta = {}) {
  const sapa = meta.senderName || 'Kamu';
  if (reason === 'limit') {
    return [
      `⛔ *Gagal kirim pesan, ${sapa}.* Batas chat laporan harianmu sudah habis (*${meta.used}/${meta.limit}*).`,
      'Bot ini hanya untuk laporan penting, bukan ngobrol terus. Lanjutkan dulu pekerjaanmu, besok baru lapor lagi.'
    ].join('\n');
  }

  return 'Eh, pakai chat ini untuk kabar tugas, target, atau urusan keuangan saja ya. Kalau mau dibantu, ceritakan yang berkaitan dengan itu.';
}

module.exports = {
  DEFAULT_DAILY_CHAT_LIMIT,
  normalizePhoneNumber,
  isAdmin,
  getDailyChatLimit,
  isStrictReportOnly,
  validateReportMessage,
  checkRateLimit,
  consumeRateLimit,
  resetDailyUsage,
  hasWarnedOffTopic,
  markWarnedOffTopic,
  buildBlockedMessage
};
