const fs = require('node:fs');
const path = require('node:path');
const targetsService = require('./targets');

const MAX_DAILY_ATTEMPTS = 3;
const RETRY_DELAY_MS = 5 * 60 * 1000;
const PROMOTION_WINDOW_MINUTES = 15;
const DEFAULT_CHANNEL_STATE_PATH = path.join(process.cwd(), 'state', 'channel-promotion.json');
const WEBSITE_URL = 'https://taque.my.id';

const promotions = [
  { title: 'Uang kok kayak bocor halus? 👀', body: 'Jajan kecil-kecil sering nggak kerasa, tahu-tahu saldo menipis. Catat pemasukan dan pengeluaran di TaQue biar kelihatan polanya.' },
  { title: 'Anak kos, sini merapat 🍜', body: 'Makan, kopi, ongkir, patungan—semuanya bisa numpuk kalau nggak dicatat. Biar tanggal tua nggak jadi plot twist, mulai rapikan di TaQue.' },
  { title: 'Gajian itu momen bahagia 💸', body: 'Biar uangnya nggak menghilang entah ke mana, pisahkan kebutuhan, tabungan, dan jajan. TaQue bantu kamu memantau catatannya.' },
  { title: 'Nabung nggak harus nunggu sisa 🌱', body: 'Mulai dari nominal kecil juga tetap langkah maju. Buat target tabungan di TaQue dan pantau progresnya pelan-pelan.' },
  { title: 'Punya wishlist yang serius? 🎯', body: 'HP baru, liburan, atau dana darurat—ubah jadi target yang jelas. Catat progres nabungmu di TaQue, biar makin semangat.' },
  { title: 'Biar akhir bulan nggak main tebak-tebakan 🧾', body: 'Catatan transaksi bikin kamu tahu uang paling banyak pergi ke mana. Mulai dari satu transaksi hari ini di TaQue.' },
  { title: 'Budget itu bukan musuh jajan 😌', body: 'Justru dengan tahu batas pengeluaran, kamu bisa jajan lebih tenang tanpa bikin rencana lain berantakan. Coba atur budget di TaQue.' },
  { title: 'Cash flow check, yuk 📊', body: 'Uang masuk dan uang keluar sama-sama penting buat dipantau. TaQue bantu merangkum keduanya supaya keputusanmu nggak cuma pakai feeling.' },
  { title: 'Tagihan jangan sampai jadi jumpscare 😅', body: 'Catat utang, piutang, atau cicilan biar tanggal penting nggak kelewat. Kelola pengingatnya lewat TaQue.' },
  { title: 'Transaksi kecil juga worth dicatat ✍️', body: 'Kopi seribuan sampai belanja bulanan, semuanya kasih gambaran kebiasaanmu. Catat simpel lewat web TaQue atau chat Dyna.' },
  { title: 'Sebelum checkout, pause sebentar 🛒', body: 'Cek dulu budget dan targetmu. Bukan biar nggak boleh belanja, tapi biar tiap keputusan tetap sesuai rencana.' },
  { title: 'Pemasukan sampingan jangan ikut menghilang 💼', body: 'Freelance, jualan, atau uang tambahan lainnya juga enak kalau tercatat rapi. Pantau pemasukan dan pengeluaranmu di TaQue.' },
  { title: 'Mau lebih sadar sama kebiasaan belanja? 🔎', body: 'Nggak perlu menghakimi diri sendiri—mulai dengan melihat datanya. TaQue bantu kamu merangkum transaksi supaya langkah berikutnya lebih jelas.' },
  { title: 'Bikin uang punya tujuan ✨', body: 'Kalau semua uang cuma numpang lewat, coba tentukan target kecil yang ingin kamu capai. Catat dan pantau progresnya di TaQue.' },
  { title: 'Catat duit tanpa buka spreadsheet 😎', body: 'TaQue punya dashboard untuk ringkasan keuangan dan Dyna untuk bantu pencatatan lewat chat. Pilih cara yang paling nyaman buatmu.' },
  { title: 'Target belum kelar? Belum tentu gagal 💪', body: 'Lihat progresnya, evaluasi nominalnya, lalu lanjut lagi. TaQue bantu target tabunganmu tetap kelihatan.' },
  { title: 'Tanggal tua butuh strategi, bukan panik 😭', body: 'Cek dulu pengeluaran bulan ini dan tentukan satu hal yang bisa dirapikan. Mulai pantau cash flow-mu di TaQue.' },
  { title: 'Keuangan rapi dimulai dari kebiasaan kecil 🌿', body: 'Luangkan beberapa detik setelah transaksi untuk mencatatnya. Lama-lama kamu punya gambaran yang lebih jujur tentang uangmu.' },
  { title: 'Lagi nabung bareng pasangan atau keluarga? 🤝', body: 'Bikin tujuan yang jelas dan rutin cek progresnya. TaQue bisa bantu kamu melihat perjalanan menuju target.' },
  { title: 'Jangan cuma cek saldo, cek arahnya juga 🧭', body: 'Saldo menunjukkan posisi sekarang; catatan transaksi bantu kamu memahami kebiasaannya. Lihat ringkasan pemasukan dan pengeluaran di TaQue.' },
  { title: 'Rencana liburan mulai dari sekarang? 🏖️', body: 'Tentukan target, sisihkan sedikit demi sedikit, lalu pantau progresnya. Biar liburan nanti nggak bikin dompet kaget.' },
  { title: 'Punya banyak tanggal jatuh tempo? 📅', body: 'Tulis dan pantau tagihan supaya lebih gampang disiapkan. Kelola catatan utang-piutangmu lewat TaQue.' },
  { title: 'Uang masuk hari ini? Kasih tugas juga 💰', body: 'Sisihkan untuk kebutuhan dan tujuanmu sebelum semuanya habis buat impulsif. Catat rencananya di TaQue.' },
  { title: 'Nggak perlu jago finansial buat mulai 🫶', body: 'Cukup mulai dengan mencatat apa yang masuk dan keluar. TaQue bantu bikin langkah pertamamu terasa lebih simpel.' },
  { title: 'Sering lupa transaksi kemarin? 🫠', body: 'Catat saat masih ingat—bisa lewat dashboard atau chat Dyna. Riwayat yang rapi bikin rekap lebih gampang.' },
  { title: 'Pengen tahu kategori paling boros? 📈', body: 'Kumpulkan catatan transaksi dulu, lalu lihat ringkasannya. Dari situ kamu bisa menentukan perubahan yang realistis.' },
  { title: 'Hemat bukan berarti stop menikmati hidup 🎈', body: 'Yang penting tahu prioritas dan batasnya. Pantau pengeluaranmu supaya tetap bisa menikmati hari ini tanpa melupakan tujuan.' },
  { title: 'Satu target kecil minggu ini? ✅', body: 'Pilih tujuan yang realistis, catat progresnya, dan rayakan langkah kecilmu. TaQue siap bantu kamu tetap on track.' },
  { title: 'Rekap keuangan bikin keputusan lebih pede ✨', body: 'Daripada mengandalkan ingatan, pakai catatan yang bisa kamu cek kapan saja. Mulai rapikan transaksi di TaQue.' },
  { title: 'Mulai aja dulu, nggak harus langsung sempurna 🚀', body: 'Satu transaksi yang tercatat lebih baik daripada terus menunda. Yuk kenalan dengan TaQue dan bikin uangmu lebih terpantau.' }
];

function getChannelInviteCode(channelUrl) {
  let parsedUrl;
  try {
    parsedUrl = new URL(channelUrl);
  } catch {
    throw new Error('WHATSAPP_CHANNEL_URL bukan URL yang valid.');
  }

  if (
    parsedUrl.protocol !== 'https:'
    || !['whatsapp.com', 'www.whatsapp.com'].includes(parsedUrl.hostname)
  ) {
    throw new Error('WHATSAPP_CHANNEL_URL harus berupa tautan kanal WhatsApp HTTPS.');
  }

  const match = parsedUrl.pathname.match(/^\/channel\/([A-Za-z0-9]+)\/?$/);
  if (!match) {
    throw new Error('WHATSAPP_CHANNEL_URL harus menggunakan format https://whatsapp.com/channel/<kode>.');
  }

  return match[1];
}

function getDailyPromotion(now = new Date()) {
  const wib = targetsService.getWibParts(now);
  const dayOrdinal = Math.floor(Date.UTC(wib.year, wib.month - 1, wib.day) / 86400000);
  return promotions[dayOrdinal % promotions.length];
}

function buildDailyPromotionMessage(now, channelUrl) {
  const promotion = getDailyPromotion(now);
  getChannelInviteCode(channelUrl);
  return [
    `*${promotion.title}*`,
    promotion.body,
    '',
    `🌐 Web TaQue: ${WEBSITE_URL}`,
    '🤖 Chat Dyna untuk mencatat transaksi dan cek ringkasan.',
    `📣 Ikuti dan bagikan channel Dyna: ${channelUrl}`
  ].join('\n');
}

function readState(statePath) {
  try {
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    if (
      typeof state.dateKey !== 'string'
      || !Number.isInteger(state.attempts)
      || typeof state.sent !== 'boolean'
      || !Number.isFinite(state.nextAttemptAt)
    ) {
      throw new Error('Format state promosi kanal tidak valid.');
    }
    return state;
  } catch (error) {
    if (error.code === 'ENOENT') {
      return { dateKey: '', attempts: 0, sent: false, nextAttemptAt: 0 };
    }
    throw error;
  }
}

function writeState(statePath, state) {
  fs.mkdirSync(path.dirname(statePath), { recursive: true, mode: 0o700 });
  const temporaryPath = `${statePath}.${process.pid}.tmp`;
  fs.writeFileSync(temporaryPath, JSON.stringify(state), { mode: 0o600 });
  fs.renameSync(temporaryPath, statePath);
}

function isPromotionTime(now, promotionTime) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(promotionTime)) {
    throw new Error('CHANNEL_PROMOTION_TIME tidak valid. Gunakan format HH:mm WIB, misalnya 09:00.');
  }
  const [targetHour, targetMinute] = promotionTime.split(':').map(Number);
  const wib = targetsService.getWibParts(now);
  const currentMinute = wib.hour * 60 + wib.minute;
  const scheduledMinute = targetHour * 60 + targetMinute;
  return currentMinute >= scheduledMinute && currentMinute <= scheduledMinute + PROMOTION_WINDOW_MINUTES;
}

async function runDailyChannelPromotionCycle(sendChannelPost, now = new Date(), promotionTime = '09:00', statePath = DEFAULT_CHANNEL_STATE_PATH) {
  if (typeof sendChannelPost !== 'function') {
    throw new TypeError('sendChannelPost harus berupa fungsi.');
  }
  if (!isPromotionTime(now, promotionTime)) return false;

  const dateKey = targetsService.getWibDateKey(now);
  const storedState = readState(statePath);
  const state = storedState.dateKey === dateKey
    ? storedState
    : { dateKey, attempts: 0, sent: false, nextAttemptAt: 0 };

  if (
    state.sent
    || state.attempts >= MAX_DAILY_ATTEMPTS
    || state.nextAttemptAt > now.getTime()
  ) {
    return false;
  }

  state.attempts += 1;
  state.nextAttemptAt = now.getTime() + RETRY_DELAY_MS;
  writeState(statePath, state);

  try {
    await sendChannelPost(buildDailyPromotionMessage(now, process.env.WHATSAPP_CHANNEL_URL || ''));
    state.sent = true;
    state.nextAttemptAt = 0;
    writeState(statePath, state);
    console.log(`[Scheduler Channel Promotion] Post kanal berhasil dikirim (${dateKey}).`);
    return true;
  } catch (error) {
    if (error?.code === 'channel_not_admin' || error?.code === 'channel_not_found') {
      state.attempts = MAX_DAILY_ATTEMPTS;
      state.nextAttemptAt = 0;
    }
    writeState(statePath, state);
    console.error(
      '[Scheduler Channel Promotion Error]:',
      error instanceof Error ? error.message : 'unknown error'
    );
    return false;
  }
}

function createChannelPostSender(pepesan, channelUrl) {
  const inviteCode = getChannelInviteCode(channelUrl);

  return async (text) => {
    const sock = pepesan.socks.get('default');
    if (!sock?.sendMessage || !sock?.newsletterMetadata || !sock.user) {
      throw new Error('Koneksi WhatsApp Channel belum siap.');
    }

    const metadata = await sock.newsletterMetadata('invite', inviteCode);
    if (!metadata?.id) {
      const error = new Error('Channel WhatsApp tidak ditemukan dari tautan yang diberikan.');
      error.code = 'channel_not_found';
      throw error;
    }
    await sock.sendMessage(metadata.id, { text });
  };
}

module.exports = {
  MAX_DAILY_ATTEMPTS,
  PROMOTION_WINDOW_MINUTES,
  buildDailyPromotionMessage,
  createChannelPostSender,
  getChannelInviteCode,
  getDailyPromotion,
  runDailyChannelPromotionCycle
};
