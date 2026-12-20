const aiService = require('./ai');
const targetsService = require('./targets');
const { handleRekapCommand } = require('./botHandler');
const {
  createChannelPostSender,
  runDailyChannelPromotionCycle
} = require('./channelPromotions');

const REMINDER_INTERVAL_MS = 60 * 1000;
const DEFAULT_DAILY_EVALUATION_TIME = '21:00';
const DEFAULT_CHANNEL_PROMOTION_TIME = '09:00';

function isEnabled(envVar, defaultValue = false) {
  if (process.env[envVar] === undefined || !process.env[envVar].trim()) return defaultValue;
  return String(process.env[envVar] || '').trim().toLowerCase() === 'true';
}

function getDailyEvaluationTime() {
  const value = (process.env.DAILY_EVALUATION_TIME || DEFAULT_DAILY_EVALUATION_TIME).trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    throw new Error('DAILY_EVALUATION_TIME tidak valid. Gunakan format HH:mm WIB, misalnya 21:00.');
  }
  return value;
}

function getChannelPromotionTime() {
  const value = (process.env.CHANNEL_PROMOTION_TIME || DEFAULT_CHANNEL_PROMOTION_TIME).trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    throw new Error('CHANNEL_PROMOTION_TIME tidak valid. Gunakan format HH:mm WIB, misalnya 09:00.');
  }
  return value;
}

async function runOverdueReminderCycle(sendPrivateMessage, now = new Date()) {
  const userIds = targetsService.getAllUserIds();
  for (const senderId of userIds) {
    try {
      const overdueItems = targetsService.getUnnotifiedOverdueTargets(senderId, { now });
      if (!overdueItems.length) continue;

      const listText = overdueItems
        .map(
          (item, idx) =>
            `${idx + 1}. "${item.teks}" (tenggat: ${targetsService.formatWibDisplay(item.tenggat)}, lewat: ${item.lateText})`
        )
        .join('\n');

      const prompt = [
        'Pengingat otomatis: target berikut sudah lewat tenggat waktu:',
        listText
      ].join('\n');

      const extraSystemContext = [
        'Ini adalah teguran otomatis karena target pengguna sudah lewat tenggat.',
        'Omeli dengan singkat, tegas, sebutkan target yang telat, dan suruh segera selesaikan atau update pakai !target selesai.'
      ].join(' ');
      const fallbackReply = [
        'Hei, ada target yang sudah lewat waktunya. Jangan didiamkan begitu saja—kalau belum selesai, kasih kabar kendalanya.',
        ...overdueItems.map((item) => `• *${item.teks}*: lewat ${item.lateText}.`),
        'Pilih satu langkah kecil untuk dikerjakan sekarang, lalu update di sini. Kalau sudah selesai, tandai dengan `!target selesai <nomor/ID>`.'
      ].join('\n');

      const message = await aiService.generateReply(senderId, prompt, { extraSystemContext, fallbackReply });
      await sendPrivateMessage(senderId, message);
      targetsService.markTargetsNotified(
        senderId,
        overdueItems.map((item) => item.id),
        { now }
      );
    } catch (error) {
      console.error(`[Scheduler Reminder Error] user=${senderId}:`, error.message);
    }
  }
}

async function runMonthEndRekapCycle(sendPrivateMessage, now = new Date()) {
  if (!targetsService.isLastDayOfMonthWib(now)) return;

  const wib = targetsService.getWibParts(now);
  if (wib.hour < 20) return;

  const monthKey = targetsService.getWibMonthKey(now);
  const userIds = targetsService.getAllUserIds();

  for (const senderId of userIds) {
    try {
      if (targetsService.hasMonthEndRekapSent(senderId, monthKey)) continue;

      const stats = targetsService.getMonthlyStats(senderId, monthKey, { now });
      if (!stats || stats.error || stats.total === 0) continue;

      const message = await handleRekapCommand(senderId, 'akhir-bulan');
      await sendPrivateMessage(senderId, message);
      targetsService.markMonthEndRekapSent(senderId, monthKey, undefined, now);
    } catch (error) {
      console.error(`[Scheduler MonthEnd Rekap Error] user=${senderId}:`, error.message);
    }
  }
}

async function runDailyRekapCycle(sendPrivateMessage, now = new Date(), dailyTime = getDailyEvaluationTime()) {
  const [targetHour, targetMinute] = dailyTime.split(':').map(Number);
  const wib = targetsService.getWibParts(now);
  if (wib.hour < targetHour || (wib.hour === targetHour && wib.minute < targetMinute)) return;

  const dateKey = targetsService.getWibDateKey(now);
  for (const senderId of targetsService.getAllUserIds()) {
    try {
      if (targetsService.hasDailyRekapSent(senderId, dateKey)) continue;
      const stats = targetsService.getDailyStats(senderId, { now, dateKey });
      if (stats.total === 0) continue;

      const message = await handleRekapCommand(senderId, 'hari', '', { now, dateKey });
      await sendPrivateMessage(senderId, message);
      targetsService.markDailyRekapSent(senderId, dateKey, undefined, now);
    } catch (error) {
      console.error(`[Scheduler Daily Rekap Error] user=${senderId}:`, error instanceof Error ? error.message : 'unknown error');
    }
  }
}

function startSchedulers(pepesan) {
  const reminderEnabled = isEnabled('ENABLE_TARGET_REMINDER', true);
  const monthEndEnabled = isEnabled('ENABLE_MONTH_END_REKAP');
  const dailyRekapEnabled = isEnabled('ENABLE_DAILY_REKAP', true);
  const channelPromotionEnabled = isEnabled('ENABLE_CHANNEL_PROMOTIONS');
  const dailyEvaluationTime = dailyRekapEnabled ? getDailyEvaluationTime() : null;
  const channelPromotionTime = channelPromotionEnabled ? getChannelPromotionTime() : null;
  const channelUrl = process.env.WHATSAPP_CHANNEL_URL?.trim() || '';
  const sendChannelPost = channelPromotionEnabled
    ? createChannelPostSender(pepesan, channelUrl)
    : null;

  if (!reminderEnabled && !monthEndEnabled && !dailyRekapEnabled && !channelPromotionEnabled) {
    return null;
  }

  const sendPrivateMessage = async (senderId, text) => {
    const sock = pepesan.socks.get('default');
    if (!sock?.sendMessage || !sock.user) throw new Error('Koneksi WhatsApp belum siap.');
    await pepesan.send({ text }, senderId);
  };

  let isRunning = false;
  const tick = async () => {
    if (isRunning) return;
    isRunning = true;
    try {
      const now = new Date();
      if (reminderEnabled) {
        await runOverdueReminderCycle(sendPrivateMessage, now);
      }
      if (monthEndEnabled) {
        await runMonthEndRekapCycle(sendPrivateMessage, now);
      }
      if (dailyRekapEnabled) {
        await runDailyRekapCycle(sendPrivateMessage, now, dailyEvaluationTime);
      }
      if (channelPromotionEnabled) {
        try {
          await runDailyChannelPromotionCycle(sendChannelPost, now, channelPromotionTime);
        } catch (error) {
          console.error(
            '[Scheduler Channel Promotion Error]:',
            error instanceof Error ? error.message : 'unknown error'
          );
        }
      }
    } finally {
      isRunning = false;
    }
  };

  const timer = setInterval(tick, REMINDER_INTERVAL_MS);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  console.log(
    `[Scheduler] Aktif (Reminder=${reminderEnabled ? 'ON' : 'OFF'}, EvaluasiHarian=${dailyRekapEnabled ? `ON ${dailyEvaluationTime} WIB` : 'OFF'}, MonthEndRekap=${monthEndEnabled ? 'ON' : 'OFF'}, ChannelPromotions=${channelPromotionEnabled ? `ON ${channelPromotionTime} WIB` : 'OFF'})`
  );

  return {
    stop: () => clearInterval(timer),
    tick
  };
}

module.exports = {
  REMINDER_INTERVAL_MS,
  runOverdueReminderCycle,
  runMonthEndRekapCycle,
  runDailyRekapCycle,
  startSchedulers
};
