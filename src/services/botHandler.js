const aiService = require('./ai');
const targetsService = require('./targets');
const guard = require('./guard');
const taqueService = require('./taque');

function normalizeSenderId(jidOrNumber) {
  if (!jidOrNumber) return '';
  return String(jidOrNumber).split('@')[0].split(':')[0].trim();
}

function extractTextFromMessageInfo(messageInfo) {
  const msg = messageInfo?.message;
  if (!msg) return '';
  return (
    msg.conversation ||
    msg.extendedTextMessage?.text ||
    msg.imageMessage?.caption ||
    msg.videoMessage?.caption ||
    msg.documentMessage?.caption ||
    ''
  ).trim();
}

function getMentionedJids(messageInfo) {
  const msg = messageInfo?.message;
  if (!msg) return [];
  return (
    msg.extendedTextMessage?.contextInfo?.mentionedJid ||
    msg.imageMessage?.contextInfo?.mentionedJid ||
    msg.videoMessage?.contextInfo?.mentionedJid ||
    []
  );
}

function isBotMentioned(messageInfo, sock) {
  const mentionedJids = getMentionedJids(messageInfo);
  if (!mentionedJids.length || !sock?.user) return false;

  const botIds = new Set(
    [sock.user.id, sock.user.lid]
      .filter(Boolean)
      .map((id) => normalizeSenderId(id))
  );

  return mentionedJids.some((jid) => botIds.has(normalizeSenderId(jid)));
}

function stripGroupTrigger(rawText, sock) {
  let text = rawText.trim();
  if (/^!ai\s+/i.test(text)) {
    text = text.replace(/^!ai\s+/i, '').trim();
  }
  if (sock?.user) {
    const botIds = [sock.user.id, sock.user.lid]
      .filter(Boolean)
      .map((id) => normalizeSenderId(id));
    for (const botId of botIds) {
      if (botId) {
        const mentionRegex = new RegExp(`@${botId}\\b`, 'gi');
        text = text.replace(mentionRegex, '').trim();
      }
    }
  }
  return text || 'Halo';
}

function getTaqueShortcut(text) {
  const command = String(text || '').toLowerCase().trim().replace(/[.!?]+$/, '');
  const mentionsAccount = /\b(aset|rekening|bank|e[\s-]?wallet|ewallet|gopay|shopeepay|dana|ovo|linkaja|astrapay|i\.saku|sakuku|doku|motionpay)\b/i.test(command);
  const asksForAccount = /\b(cek|lihat|berapa|tampilkan|daftar|ringkas|punya|saya|total)\b/i.test(command);
  if ((command.includes('aset') || mentionsAccount) && asksForAccount) return 'aset';
  if (/^(?:(?:tolong|bisa|boleh)\s+)?(?:kirim\s+)?rekap(?:\s+(?:keuangan|taque|hari\s+ini))?$/.test(command)
    || /^(?:(?:tolong|bisa|boleh)\s+)?cek\s+saldo(?:\s+taque)?$/.test(command)) {
    return 'rekap';
  }
  if (/^(?:(?:tolong|bisa|boleh)\s+)?(?:(?:cek|lihat|tampilkan)\s+)?tabungan(?:\s+taque)?$/.test(command)) {
    return 'tabungan';
  }
  if (/^(?:(?:tolong|bisa|boleh)\s+)?(?:(?:cek|lihat|tampilkan)\s+)?(?:tagihan|utang|piutang)(?:\s+taque)?$/.test(command)) {
    return 'tagihan';
  }
  if (/^(?:menu|bantuan|shortcut)\s+taque$/.test(command) || /^taque\s+(?:menu|bantuan|shortcut)$/.test(command)) {
    return 'bantuan';
  }
  return null;
}

function formatTargetList(targets, now = new Date(), senderName = '') {
  const sapa = senderName || 'Kamu';
  if (!targets.length) {
    return [
      `${sapa}, kamu belum punya target sama sekali.`,
      'Jangan cuma jalan tanpa arah. Tambah sekarang pakai:',
      '• *!target tambah* <isi target> | <jam/tenggat>'
    ].join('\n');
  }

  const nowMs = now.getTime();
  const active = [];
  const completed = [];

  targets.forEach((t, index) => {
    const num = index + 1;
    const deadlineText = targetsService.formatWibDisplay(t.tenggat);
    if (t.status === 'done') {
      completed.push(`${num}. [Selesai] *${t.teks}* (ID: \`${t.id}\`)`);
    } else {
      const isLate = new Date(t.tenggat).getTime() < nowMs;
      const lateTag = isLate ? ' *[LEWAT TENGGAT]*' : '';
      active.push(`${num}. *${t.teks}*${lateTag}\n   Tenggat: ${deadlineText} | ID: \`${t.id}\``);
    }
  });

  const lines = [`*Daftar Target ${senderName || 'Kamu'}:*`];
  if (active.length) {
    lines.push('', '*Target Aktif:*', ...active);
  }
  if (completed.length) {
    lines.push('', '*Sudah Selesai:*', ...completed);
  }
  lines.push('', 'Ketik *!target selesai <nomor/id>* kalau beres, atau *!evaluasi* buat dicek.');
  return lines.join('\n');
}

async function handleTargetCommand(senderId, argsText, senderName = '') {
  const sapa = senderName || 'Kamu';
  const trimmed = argsText.trim();
  const [subCmdRaw, ...restParts] = trimmed.split(/\s+/);
  const subCmd = (subCmdRaw || '').toLowerCase();
  const rest = restParts.join(' ').trim();

  if (!subCmd || subCmd === 'help') {
    return [
      `${sapa}, pakai perintah target yang benar:`,
      '• *!target tambah* <isi target> | <tenggat opsional>',
      '• *!target list*',
      '• *!target selesai* <nomor atau id>',
      '• *!target hapus* <nomor atau id>'
    ].join('\n');
  }

  if (subCmd === 'tambah') {
    if (!rest) {
      return [
        `${sapa}, mau nambah target kok kosong begitu?`,
        'Contoh yang benar: *!target tambah* Kirim laporan | 17:00'
      ].join('\n');
    }

    const pipeIndex = rest.indexOf('|');
    const teks = pipeIndex >= 0 ? rest.slice(0, pipeIndex).trim() : rest;
    const rawTenggat = pipeIndex >= 0 ? rest.slice(pipeIndex + 1).trim() : '';

    const result = targetsService.addTarget(senderId, teks, rawTenggat);
    if (result.error) {
      return `${sapa}, inputmu keliru: ${result.error}\nContoh: *!target tambah* Belajar React | 20:00`;
    }

    return [
      `Baik ${sapa}, target baru sudah dicatat.`,
      `• Nomor: *${result.index}* (ID: \`${result.target.id}\`)`,
      `• Target: *${result.target.teks}*`,
      `• Tenggat: *${targetsService.formatWibDisplay(result.target.tenggat)}*`,
      'Jangan cuma dicatat lalu dilupakan. Kerjakan tepat waktu!'
    ].join('\n');
  }

  if (subCmd === 'list') {
    const targets = targetsService.getTargets(senderId);
    return formatTargetList(targets, new Date(), senderName);
  }

  if (subCmd === 'selesai') {
    if (!rest) {
      return `${sapa}, sebutkan nomor atau ID target yang selesai. Contoh: *!target selesai 1*`;
    }
    const result = targetsService.completeTarget(senderId, rest);
    if (result.error) {
      return `${sapa}, ${result.error}`;
    }
    if (result.alreadyDone) {
      return `Target *${result.target.teks}* memang sudah selesai sebelumnya, ${sapa}. Fokus ke target berikutnya.`;
    }
    return `Bagus, ${sapa}. Target *${result.target.teks}* sudah selesai. Jangan langsung santai, cek lagi sisa tugasmu dengan *!target list*.`;
  }

  if (subCmd === 'hapus') {
    if (!rest) {
      return `${sapa}, sebutkan nomor atau ID target yang mau dihapus. Contoh: *!target hapus 1*`;
    }
    const result = targetsService.deleteTarget(senderId, rest);
    if (result.error) {
      return `${sapa}, ${result.error}`;
    }
    return `Target *${result.target.teks}* sudah dihapus, ${sapa}. Jangan kebiasaan menghapus target cuma karena malas mengerjakan ya.`;
  }

  return `Perintah *!target* tidak dikenali, ${sapa}. Gunakan: \`tambah\`, \`list\`, \`selesai\`, atau \`hapus\`.`;
}

async function handleEvaluasiCommand(senderId, senderName = '') {
  const sapa = senderName || 'Kamu';
  const evalResult = targetsService.evaluateTargets(senderId);

  if (evalResult.total === 0) {
    return `${sapa}, kamu belum mencatat target apa pun. Mau evaluasi apa kalau tidak ada rencana? Tambah dulu pakai *!target tambah*.`;
  }

  if (evalResult.overdue.length > 0) {
    const overdueLines = evalResult.overdue.map(
      (item, idx) =>
        `${idx + 1}. "${item.teks}" (tenggat: ${targetsService.formatWibDisplay(item.tenggat)}, terlambat: ${item.lateText})`
    );

    const prompt = [
      'Evaluasi target harian saya sekarang.',
      `Total target: ${evalResult.total}, selesai: ${evalResult.done.length}, masih pending: ${evalResult.pending.length}, lewat tenggat: ${evalResult.overdue.length}.`,
      'Daftar target yang sudah lewat tenggat:',
      ...overdueLines
    ].join('\n');

    const extraSystemContext = [
      'Pengguna meminta evaluasi target (!evaluasi) dan ada target yang lewat tenggat.',
      'Omeli pengguna secara spesifik: sebutkan nama target yang terlambat dan berapa lama lewat tenggatnya.',
      'Tutup dengan 1-2 langkah perbaikan konkret yang bisa langsung dikerjakan sekarang.'
    ].join(' ');
    const fallbackReply = [
      `${sapa}, ini catatan targetmu. Jangan cuma dibaca—kasih kabar apa yang akan kamu bereskan dulu.`,
      `Selesai ${evalResult.done.length}, masih berjalan ${evalResult.pending.length}, terlambat ${evalResult.overdue.length}.`,
      ...evalResult.overdue.map((item) => `• ${item.teks}: terlambat ${item.lateText}.`),
      'Pilih yang paling lama tertunda, kerjakan satu langkah kecil, lalu kabari perkembangannya. Kalau beres, tandai dengan `!target selesai <nomor/ID>`.'
    ].join('\n');

    return aiService.generateReply(senderId, prompt, { extraSystemContext, fallbackReply, senderName });
  }

  if (evalResult.pending.length > 0) {
    const pendingLines = evalResult.pending.map(
      (item, idx) => `${idx + 1}. *${item.teks}* (tenggat: ${targetsService.formatWibDisplay(item.tenggat)})`
    );
    return [
      `Belum ada yang lewat tenggat, ${sapa}, tapi jangan lengah dulu.`,
      `Masih ada *${evalResult.pending.length}* target yang belum beres:`,
      ...pendingLines,
      'Segera selesaikan sebelum waktunya habis!'
    ].join('\n');
  }

  return [
    `Bagus, ${sapa}! Semua *${evalResult.done.length}* targetmu sudah selesai tepat waktu.`,
    'Pertahankan disiplin ini, lalu siapkan target berikutnya pakai *!target tambah*.'
  ].join('\n');
}

async function handleRekapCommand(senderId, argsText, senderName = '', options = {}) {
  const sapa = senderName || 'Kamu';
  const arg = (argsText || '').trim().toLowerCase();
  let stats;
  let periodLabel;

  if (!arg || arg === 'hari') {
    stats = targetsService.getDailyStats(senderId, options);
    periodLabel = `hari ini (${stats.periodKey})`;
  } else if (arg === 'bulan' || arg === 'akhir-bulan') {
    stats = targetsService.getMonthlyStats(senderId, undefined, options);
    periodLabel = `bulan ${stats.periodKey}`;
  } else if (/^\d{4}-\d{2}$/.test(arg)) {
    stats = targetsService.getMonthlyStats(senderId, arg, options);
    periodLabel = `bulan ${arg}`;
  } else {
    return `${sapa}, format *!rekap* salah. Gunakan *!rekap*, *!rekap hari*, *!rekap bulan*, *!rekap akhir-bulan*, atau *!rekap YYYY-MM*.`;
  }

  if (stats.error) {
    return `${sapa}, ${stats.error}`;
  }

  if (stats.total === 0) {
    return `${sapa}, belum ada catatan target sama sekali untuk ${periodLabel}. Tidak ada yang bisa dievaluasi kalau kamu tidak pernah mencatat target!`;
  }

  const delayedLines = stats.delayedTargets.length
    ? stats.delayedTargets.map((item, idx) => {
        const lateInfo = item.lateText ? ` | terlambat hingga ${item.lateText}` : '';
        return `${idx + 1}. "${item.teks}" (tertunda ${item.count}x, lewat tenggat ${item.overdueCount}x${lateInfo})`;
      })
    : ['Tidak ada target yang tertunda.'];

  const isUnderperforming = stats.completionRate < 70 || stats.overdue > 0;

  const prompt = [
    `Buat evaluasi rekap untuk ${periodLabel}.`,
    `Statistik: Total target = ${stats.total}, Selesai (done) = ${stats.done}, Pending = ${stats.pending}, Lewat tenggat (overdue) = ${stats.overdue}, Persentase selesai = ${stats.completionRate}%.`,
    'Daftar target yang tertunda/sering molor:',
    ...delayedLines
  ].join('\n');

  const extraSystemContext = isUnderperforming
    ? [
        `Ini adalah evaluasi rekap ${periodLabel}.`,
        `Karena persentase selesai (${stats.completionRate}%) di bawah 70% atau masih ada target lewat tenggat (${stats.overdue}), WAJIB omeli pengguna dengan tegas.`,
        'Sebutkan angka persentase penyelesaian dan nama target yang gagal/tertunda, lalu berikan rencana perbaikan konkret untuk periode/bulan berikutnya.'
      ].join(' ')
    : [
        `Ini adalah evaluasi rekap ${periodLabel}.`,
        `Persentase selesai (${stats.completionRate}%) sudah >= 70% dan tidak ada tunggakan lewat tenggat.`,
        'Berikan apresiasi singkat dengan nada orang tua yang tetap hangat tapi realistis, lalu ingatkan satu kebiasaan baik yang harus terus dijaga.'
      ].join(' ');

  const fallbackReply = [
    `Dengar, ${sapa}—ini rekap targetmu ${periodLabel}.`,
    `Selesai ${stats.done}/${stats.total} (${stats.completionRate}%), tertunda ${stats.pending}, lewat tenggat ${stats.overdue}.`,
    ...stats.delayedTargets.map((item) =>
      `• ${item.teks}: tertunda ${item.count}x, terlambat ${item.overdueCount}x${item.lateText ? `; paling lama ${item.lateText}` : ''}.`
    ),
    'Jangan menghilang kalau ada yang molor. Kabari kendalanya dan pilih satu yang mau dibereskan dulu. Kelola dengan `!target list` atau `!target selesai <nomor/ID>`.'
  ].join('\n');

  return aiService.generateReply(senderId, prompt, { extraSystemContext, fallbackReply, senderName });
}

/**
 * Memproses pesan teks masuk (baik dari chat pribadi maupun grup).
 */
async function processIncomingMessage({ senderId, senderName = '', chatJid, text, receiptImage, receiptError, setTyping, reply }) {
  const cleanText = (text || '').trim();
  if ((!cleanText && !receiptImage && !receiptError) || !senderId) return;

  const sapa = senderName || 'Kamu';
  const lower = cleanText.toLowerCase();
  const taqueShortcut = getTaqueShortcut(cleanText);

  try {
    if (typeof setTyping === 'function') {
      await setTyping(true);
    }

    let responseText = '';

    if (receiptError) {
      responseText = receiptError;
    } else if (receiptImage) {
      responseText = await taqueService.prepareReceipt(senderId, receiptImage);
    } else if (lower === '!reset') {
      aiService.resetHistory(senderId);
      responseText =
        `Memori obrolan kita sudah dihapus, ${sapa}. Tapi ingat, target dan tanggung jawabmu jangan ikut dilupakan. Ayo mulai lagi dengan disiplin!`;
    } else if (
      /^catat\s+(?:pengeluaran|pemasukan)\b/i.test(cleanText)
      || taqueService.parseDirectTransaction(cleanText)
      || taqueService.isTransactionIntent(cleanText)
    ) {
      responseText = await taqueService.recordDirectTransaction(senderId, cleanText);
    } else if (lower === '!taque' || lower.startsWith('!taque ')) {
      responseText = await taqueService.handleTaqueCommand(
        senderId,
        cleanText.slice('!taque'.length).trim(),
        senderName
      );
    } else if (taqueShortcut) {
      responseText = await taqueService.handleTaqueCommand(senderId, taqueShortcut, senderName);
    } else if (lower === '!target' || lower.startsWith('!target ')) {
      responseText = await handleTargetCommand(senderId, cleanText.slice('!target'.length), senderName);
    } else if (lower === '!evaluasi') {
      responseText = await handleEvaluasiCommand(senderId, senderName);
    } else if (lower === '!rekap' || lower.startsWith('!rekap ')) {
      responseText = await handleRekapCommand(senderId, cleanText.slice('!rekap'.length), senderName);
    } else if (
      !lower.startsWith('!')
      && /^(?:tgl|tanggal|pendapatan|pemasukan|pengeluaran|(?:buat\s+)?beli|bayar|belanja)\b/i.test(cleanText)
      && /\d/.test(cleanText)
    ) {
      responseText = 'Transaksi belum disimpan. Gunakan format `catat pemasukan gaji 200000` atau `catat pengeluaran makan bakso 25000`, lalu tunggu konfirmasi TaQue.';
    } else if (guard.isAdmin(senderId)) {
      responseText = await aiService.generateReply(senderId, cleanText, { bypassScopeGuard: true, senderName });
    } else {
      const topicCheck = guard.validateReportMessage(cleanText);
      if (!topicCheck.allowed) {
        if (!guard.hasWarnedOffTopic(senderId)) {
          guard.markWarnedOffTopic(senderId);
          responseText = guard.buildBlockedMessage(topicCheck.reason, { senderName });
        }
      } else {
        const rateCheck = guard.checkRateLimit(senderId);
        if (!rateCheck.allowed) {
          responseText = guard.buildBlockedMessage('limit', { ...rateCheck, senderName });
        } else {
          guard.consumeRateLimit(senderId);
          responseText = await aiService.generateReply(senderId, cleanText, { senderName });
        }
      }
    }

    if (responseText) {
      await reply(responseText);
    }
  } finally {
    if (typeof setTyping === 'function') {
      await setTyping(false);
    }
  }
}

module.exports = {
  normalizeSenderId,
  extractTextFromMessageInfo,
  isBotMentioned,
  stripGroupTrigger,
  formatTargetList,
  handleTargetCommand,
  handleEvaluasiCommand,
  handleRekapCommand,
  handleTaqueCommand: taqueService.handleTaqueCommand,
  processIncomingMessage
};
