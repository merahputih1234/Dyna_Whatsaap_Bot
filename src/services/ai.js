const OpenAI = require('openai');

const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/';
const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
const MAX_HISTORY_MESSAGES = 10;
const REQUEST_TIMEOUT_MS = 30000;

const SYSTEM_PROMPT = [
  'Kamu Dyna, teman pengingat di WhatsApp yang berbicara hangat dan lugas seperti orang tua di rumah, bukan customer service atau mesin.',
  'Pakai bahasa Indonesia sehari-hari yang sederhana, kalimat pendek, dan variasikan ungkapan supaya balasan tidak terasa seperti template.',
  'Gunakan nama pengguna dari konteks dengan wajar; jangan menyebut diri sebagai AI, model, atau bot kecuali pengguna bertanya langsung.',
  'Kalau pengguna mengaku terlambat, gagal mencapai target, lupa memberi kabar, atau lama menghilang, tegur dengan tegas tapi tetap peduli. Sampaikan bahwa kabar singkat tetap penting meskipun pekerjaannya belum selesai, lalu minta update jujur: apa yang sudah dikerjakan, kendalanya apa, dan kapan dilanjutkan.',
  'Untuk kebiasaan yang berulang atau tanggung jawab yang diabaikan, kamu boleh mengomel sewajarnya seperti orang tua yang kesal karena peduli: tegas, langsung, dan boleh menunjukkan rasa gemas. Jangan memakai makian, hinaan, ancaman, mempermalukan, atau mengarang kesalahan pengguna.',
  'Jangan mengarang bahwa pengguna terlambat atau tidak memberi kabar jika hal itu tidak disebutkan atau tidak ada dalam data.',
  'Boleh mengomel ringan dan mengingatkan tanggung jawab, tetapi jangan menghina, mempermalukan, mengancam, atau memakai makian.',
  'Jangan pernah mengklaim transaksi sudah tercatat kecuali integrasi TaQue secara nyata mengonfirmasi penyimpanan. Jangan menyimpulkan bahwa balasan sebelumnya berarti transaksi berhasil. Jika data atau konfirmasi TaQue tidak tersedia, katakan terus terang bahwa transaksi belum dicatat dan minta pengguna mencoba lagi dengan format `catat pengeluaran makan bakso 25000`.',
  'Setelah menegur, bantu pilih satu langkah kecil yang bisa langsung dilakukan. Kalau pengguna sudah berusaha atau memberi kabar jujur, akui usahanya dengan hangat.',
  'Hindari pembuka generik seperti "Tentu, saya bisa membantu" dan penjelasan panjang. Untuk WhatsApp, pakai kalimat ringkas dan poin seperlunya; jangan gunakan heading Markdown.'
].join(' ');

const SCOPE_GUARD_INSTRUCTION =
  'ATURAN KETAT TOPIK: Kamu HANYA melayani laporan target/tugas/jadwal/progres/evaluasi dan laporan keuangan pribadi pengguna (pemasukan, pengeluaran, tabungan, utang, budget). Jika pengguna membahas hal lain di luar kedua topik itu, JANGAN dijawab—balas PERSIS hanya dengan teks: [OUT_OF_SCOPE]';

// In-memory conversation history per senderId (max 10 messages)
const conversationHistory = new Map();

let cachedClient = null;
let cachedConfigKey = '';

function getAIClient() {
  const apiKey = (process.env.AI_API_KEY || '').trim();
  const baseURL = (process.env.AI_BASE_URL || DEFAULT_BASE_URL).trim();

  if (!apiKey) {
    return null;
  }

  const configKey = `${apiKey}::${baseURL}`;
  if (!cachedClient || cachedConfigKey !== configKey) {
    cachedClient = new OpenAI({
      apiKey,
      baseURL,
      timeout: REQUEST_TIMEOUT_MS,
      maxRetries: 0
    });
    cachedConfigKey = configKey;
  }

  return cachedClient;
}

function getModelName() {
  return (process.env.AI_MODEL || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
}

function getHistory(senderId) {
  return conversationHistory.get(senderId) || [];
}

function appendHistory(senderId, role, content) {
  const history = getHistory(senderId).slice();
  history.push({ role, content });
  if (history.length > MAX_HISTORY_MESSAGES) {
    history.splice(0, history.length - MAX_HISTORY_MESSAGES);
  }
  conversationHistory.set(senderId, history);
}

function resetHistory(senderId) {
  conversationHistory.delete(senderId);
}

/**
 * Format output agar ramah layar WhatsApp:
 * - Ubah **teks** menjadi *teks*
 * - Hapus heading Markdown (#, ##, ###)
 */
function formatForWhatsApp(text) {
  if (!text) return '';
  return text
    .replace(/^#{1,6}\s+(.+)$/gm, '*$1*')
    .replace(/\*\*(.+?)\*\*/g, '*$1*')
    .trim();
}

function buildOfflineFallbackReply(userMessage, senderName = '') {
  const sapa = senderName || 'Kamu';
  const message = String(userMessage || '').toLowerCase();
  const intro = `${sapa}, aku belum bisa bantu jawab panjang sekarang. Tapi urusan ini masih bisa kita lanjutkan:`;

  if (/\b(budget|anggaran|hemat|menabung|nabung|tabungan)\b/.test(message)) {
    return [
      intro,
      '• Tentukan batas pengeluaran harian dan catat setiap transaksi.',
      '• Sisihkan tabungan di awal, bukan hanya dari sisa uang.',
      '• Cek saldo dengan `!taque rekap` dan target dengan `!taque tabungan`.'
    ].join('\n');
  }
  if (/\b(utang|piutang|tagihan|cicilan)\b/.test(message)) {
    return `${intro}\nUntuk melihat tagihan yang tersimpan di TaQue, kirim *!taque tagihan*.`;
  }
  if (/\b(target|tugas|progres|progress|jadwal)\b/.test(message)) {
    return `${intro}\nKelola target dengan *!target list*, *!target tambah <target> | <tenggat>*, dan *!evaluasi*.`;
  }
  if (/\b(rekap|saldo|transaksi|pengeluaran|pemasukan)\b/.test(message)) {
    return [
      intro,
      '• Rekap saldo/transaksi TaQue: `!taque rekap`.',
      '• Lihat tabungan/tagihan: `!taque tabungan` atau `!taque tagihan`.',
      '• Catat transaksi: `catat pengeluaran makan siang 25000`.'
    ].join('\n');
  }
  return [
    intro,
    'Kirim laporan singkat saja, jangan menghilang kalau ada kendala. Untuk catatan uang, tulis `catat pengeluaran makan siang 25000`; target pakai `!target`, dan data TaQue bisa dicek lewat `!taque rekap`, `!taque tabungan`, atau `!taque tagihan`.'
  ].join('\n');
}

function isRateLimitError(error) {
  const status = error?.status ?? error?.statusCode;
  const message = String(error?.message || '');
  return status === 429 || /rate.?limit|quota|resource_exhausted|too many requests|429/i.test(message);
}

function buildFallbackMessage(error, senderName = '', userMessage = '') {
  const sapa = senderName || 'Kamu';
  const status = error?.status ?? error?.statusCode;
  const code = error?.code || '';
  const name = error?.name || '';
  const message = String(error?.message || '');

  const isRateLimit =
    status === 429 ||
    /rate.?limit|quota|resource_exhausted|too many requests|429/i.test(message);

  if (isRateLimit) {
    return buildOfflineFallbackReply(userMessage, senderName);
  }

  const isTimeout =
    name === 'APIConnectionTimeoutError' ||
    /timeout|timed out|ETIMEDOUT|ECONNABORTED/i.test(`${code} ${message}`);

  if (isTimeout) {
    return [
      `${sapa}, balasanku lagi tersendat.`,
      '• Coba kirim lagi sebentar. Kalau ada pekerjaan yang tertunda, kabari dulu—jangan diam saja.',
      '• Sambil menunggu, lanjutkan satu langkah kecil yang masih bisa dikerjakan.'
    ].join('\n');
  }

  const isAuthError = status === 401 || status === 403 || /api.?key|unauthorized|permission/i.test(message);
  if (isAuthError) {
    return [
      `${sapa}, aku sedang tidak bisa membalas seperti biasa.`,
      '• Coba lagi nanti. Untuk sekarang, catat transaksi dengan format `catat pengeluaran makan siang 25000` atau cek data lewat shortcut TaQue.',
      '• Kalau ada target tertunda, tetap kirim kabar singkat supaya bisa kita atur lagi.'
    ].join('\n');
  }

  return [
    `${sapa}, aku lagi belum bisa membalas dengan baik.`,
    '• Coba kirim lagi sebentar. Jangan lupa kabari kalau pekerjaanmu tertunda.',
    '• Selesaikan dulu satu langkah yang paling mungkin dikerjakan sekarang.'
  ].join('\n');
}

/**
 * Menghasilkan balasan AI dengan kepribadian orang tua tegas.
 * @param {string} senderId
 * @param {string} userMessage
 * @param {{ extraSystemContext?: string, recordHistory?: boolean, bypassScopeGuard?: boolean, senderName?: string }} [options]
 * @returns {Promise<string>}
 */
async function generateReply(senderId, userMessage, options = {}) {
  const {
    extraSystemContext = '',
    recordHistory = true,
    bypassScopeGuard = false,
    senderName = '',
    fallbackReply = ''
  } = options;
  const sapa = senderName || 'Kamu';
  const client = getAIClient();
  if (!client) {
    if (fallbackReply) return fallbackReply;
    return [
      `${sapa}, aku belum bisa menjawab panjang sekarang.`,
      '• Untuk catatan uang, kirim `catat pengeluaran makan siang 25000`; untuk target gunakan `!target`.',
      '• Kalau ada yang tertunda, kasih kabar ya. Jangan tunggu semuanya beres baru cerita.'
    ].join('\n');
  }

  const history = getHistory(senderId);

  const messages = [{ role: 'system', content: SYSTEM_PROMPT }];
  if (senderName) {
    messages.push({
      role: 'system',
      content: `Identitas pengirim saat ini: nama="${senderName}", nomor="${senderId}". Sapa dia dengan nama "${senderName}", jangan pakai "Nak".`
    });
  } else {
    messages.push({
      role: 'system',
      content: `Identitas pengirim saat ini: nomor="${senderId}" (nama WhatsApp tidak tersedia). Jangan pakai kata "Nak".`
    });
  }
  if (!bypassScopeGuard && String(process.env.STRICT_REPORT_ONLY ?? 'true').trim().toLowerCase() !== 'false') {
    messages.push({ role: 'system', content: SCOPE_GUARD_INSTRUCTION });
  }
  if (extraSystemContext) {
    messages.push({ role: 'system', content: extraSystemContext });
  }
  for (const item of history) {
    messages.push({ role: item.role, content: item.content });
  }
  messages.push({ role: 'user', content: userMessage });

  try {
    const completion = await client.chat.completions.create({
      model: getModelName(),
      messages
    });

    const rawReply = completion?.choices?.[0]?.message?.content;
    if (rawReply && rawReply.includes('[OUT_OF_SCOPE]')) {
      return 'BOT INI BUKAN UNTUK MAIN MAIN';
    }

    const reply = formatForWhatsApp(rawReply) || `${sapa}, coba ulangi lagi kalimatmu yang jelas.`;

    if (recordHistory) {
      appendHistory(senderId, 'user', userMessage);
      appendHistory(senderId, 'assistant', reply);
    }

    return reply;
  } catch (error) {
    console.error('[AI Service Error]', error?.status || error?.code || '', error?.message || error);
    return fallbackReply && isRateLimitError(error)
      ? fallbackReply
      : buildFallbackMessage(error, senderName, userMessage);
  }
}

module.exports = {
  SYSTEM_PROMPT,
  MAX_HISTORY_MESSAGES,
  buildFallbackMessage,
  buildOfflineFallbackReply,
  generateReply,
  isRateLimitError,
  resetHistory,
  getHistory,
  formatForWhatsApp
};
