const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const aiService = require('../src/services/ai');
const targetsService = require('../src/services/targets');
const botHandler = require('../src/services/botHandler');
const scheduler = require('../src/services/scheduler');
const guard = require('../src/services/guard');
const channelPromotions = require('../src/services/channelPromotions');

async function withTempTargetsFile(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-wa-test-'));
  const filePath = path.join(dir, 'targets.json');
  const prev = process.env.TARGETS_DATA_PATH;
  process.env.TARGETS_DATA_PATH = filePath;
  try {
    return await fn(filePath);
  } finally {
    if (prev === undefined) {
      delete process.env.TARGETS_DATA_PATH;
    } else {
      process.env.TARGETS_DATA_PATH = prev;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('formatForWhatsApp converts markdown bold and headings', () => {
  const input = '## Evaluasi\nKamu **terlambat** lagi, Nak.';
  const output = aiService.formatForWhatsApp(input);
  assert.equal(output, '*Evaluasi*\nKamu *terlambat* lagi, Nak.');
});

test('Gemini quota fallback suggests local finance, target, and billing features', () => {
  const budgetReply = aiService.buildFallbackMessage(
    { status: 429, message: 'quota exceeded' },
    'Dina',
    'Bagaimana mengatur budget dan tabungan?'
  );
  assert.match(budgetReply, /aku belum bisa bantu jawab panjang sekarang/i);
  assert.match(budgetReply, /Dina/);
  assert.doesNotMatch(budgetReply, /Gemini|AI/i);
  assert.match(budgetReply, /!taque rekap/);

  const targetReply = aiService.buildFallbackMessage(
    { code: 'RESOURCE_EXHAUSTED', message: 'resource_exhausted' },
    'Dina',
    'Bagaimana progres target saya?'
  );
  assert.match(targetReply, /!target list/);

  const billingReply = aiService.buildFallbackMessage(
    { status: 429 },
    'Dina',
    'Cek tagihan saya'
  );
  assert.match(billingReply, /!taque tagihan/);
});

test('parseTenggatWib handles default, HH:mm, YYYY-MM-DD HH:mm, and invalid input', () => {
  const now = new Date('2026-12-18T03:00:00Z'); // 10:00 WIB

  const def = targetsService.parseTenggatWib('', now);
  assert.equal(def.iso, '2026-12-18T23:59:59+07:00');

  const hhmm = targetsService.parseTenggatWib('17:30', now);
  assert.equal(hhmm.iso, '2026-12-18T17:30:00+07:00');

  const full = targetsService.parseTenggatWib('2026-11-25 09:00', now);
  assert.equal(full.iso, '2026-11-25T09:00:00+07:00');

  const invalid = targetsService.parseTenggatWib('25:99', now);
  assert.ok(invalid.error);
});

test('targets CRUD, persistence, evaluation, and cross-month recap', async () => {
  await withTempTargetsFile(() => {
    const sender = '6281234567890';
    const novNow = new Date('2026-11-20T03:00:00Z'); // 10:00 WIB
    const decNow = new Date('2026-12-18T11:00:00Z'); // 18:00 WIB

    const nov1 = targetsService.addTarget(sender, 'Laporan November', '2026-11-25 17:00', { now: novNow });
    const nov2 = targetsService.addTarget(sender, 'Bayar Listrik', '2026-11-28 12:00', { now: novNow });
    assert.ok(nov1.target.id);
    targetsService.completeTarget(sender, nov1.target.id, { now: novNow });

    const dec1 = targetsService.addTarget(sender, 'Deploy Bot', '12:00', { now: decNow });
    const dec2 = targetsService.addTarget(sender, 'Review PR', '20:00', { now: decNow });
    assert.equal(targetsService.getTargets(sender).length, 4);

    // Evaluasi di bulan Desember: Laporan November (pending) dan Deploy Bot (12:00 WIB < 18:00 WIB) overdue
    const evalRes = targetsService.evaluateTargets(sender, { now: decNow });
    assert.equal(evalRes.total, 4);
    assert.equal(evalRes.done.length, 1);
    assert.equal(evalRes.pending.length, 3);
    assert.equal(evalRes.overdue.length, 2);
    assert.equal(evalRes.overdue[0].teks, 'Bayar Listrik');

    // Rekap lintas bulan 2026-11
    const novStats = targetsService.getMonthlyStats(sender, '2026-11', { now: decNow });
    assert.equal(novStats.total, 2);
    assert.equal(novStats.done, 1);
    assert.equal(novStats.pending, 1);
    assert.equal(novStats.overdue, 1);
    assert.equal(novStats.completionRate, 50);

    // Rekap bulan 2026-12
    const decStats = targetsService.getMonthlyStats(sender, '2026-12', { now: decNow });
    assert.equal(decStats.total, 2);
    assert.equal(decStats.done, 0);
    assert.equal(decStats.pending, 2);
    assert.equal(decStats.overdue, 1);
    assert.equal(decStats.completionRate, 0);

    // Hapus target pertama
    const delRes = targetsService.deleteTarget(sender, '1');
    assert.equal(delRes.target.id, nov1.target.id);
    assert.equal(targetsService.getTargets(sender).length, 3);
  });
});

test('isLastDayOfMonthWib detects end of month in WIB', () => {
  assert.equal(targetsService.isLastDayOfMonthWib(new Date('2026-12-31T13:00:00Z')), true); // 20:00 WIB 31 Des
  assert.equal(targetsService.isLastDayOfMonthWib(new Date('2026-12-30T13:00:00Z')), false);
  assert.equal(targetsService.isLastDayOfMonthWib(new Date('2026-02-28T13:00:00Z')), true); // 2026 non-leap
});

test('botHandler processes !target, !reset, and group mention stripping', async () => {
  await withTempTargetsFile(async () => {
    const sender = '628999888777';
    const replies = [];

    await botHandler.processIncomingMessage({
      senderId: sender,
      chatJid: `${sender}@s.whatsapp.net`,
      text: '!target tambah Belajar Node | 21:00',
      reply: async (msg) => replies.push(msg)
    });
    assert.match(replies[0], /target baru sudah dicatat/i);

    await botHandler.processIncomingMessage({
      senderId: sender,
      chatJid: `${sender}@s.whatsapp.net`,
      text: '!target list',
      reply: async (msg) => replies.push(msg)
    });
    assert.match(replies[1], /Belajar Node/);

    await botHandler.processIncomingMessage({
      senderId: sender,
      chatJid: `${sender}@s.whatsapp.net`,
      text: '!reset',
      reply: async (msg) => replies.push(msg)
    });
    assert.match(replies[2], /Memori obrolan kita sudah dihapus/i);
    assert.equal(aiService.getHistory(sender).length, 0);

    // Group trigger checks
    const fakeSock = { user: { id: '628111222333:1@s.whatsapp.net' } };
    const mentionedMsg = {
      message: {
        extendedTextMessage: {
          text: '@628111222333 !target list',
          contextInfo: { mentionedJid: ['628111222333@s.whatsapp.net'] }
        }
      }
    };
    assert.equal(botHandler.isBotMentioned(mentionedMsg, fakeSock), true);
    assert.equal(botHandler.stripGroupTrigger('@628111222333 !target list', fakeSock), '!target list');
    assert.equal(botHandler.stripGroupTrigger('!ai halo ibu', fakeSock), 'halo ibu');
  });
});

test('scheduler sends overdue reminder once per cycle and month-end rekap on last day >= 20:00 WIB', async () => {
  await withTempTargetsFile(async () => {
    const sender = '628555444333';
    const createdNow = new Date('2026-12-31T02:00:00Z'); // 09:00 WIB
    targetsService.addTarget(sender, 'Tutup Buku', '10:00', { now: createdNow });

    const prevKey = process.env.AI_API_KEY;
    delete process.env.AI_API_KEY; // Gunakan fallback deterministik tanpa network call

    try {
      const sent = [];
      const sendFn = async (to, text) => sent.push({ to, text });

      // Jam 20:05 WIB tanggal 31 Des 2026
      const evalNow = new Date('2026-12-31T13:05:00Z');
      await scheduler.runOverdueReminderCycle(sendFn, evalNow);
      assert.equal(sent.length, 1);
      assert.match(sent[0].text, /Tutup Buku/);
      assert.match(sent[0].text, /jangan didiamkan/i);
      assert.match(sent[0].text, /kasih kabar/i);

      // Panggil lagi 5 menit kemudian -> tidak spam karena sudah ditandai diomeli
      await scheduler.runOverdueReminderCycle(sendFn, new Date('2026-12-31T13:10:00Z'));
      assert.equal(sent.length, 1);

      // Rekap akhir bulan jam 20:05 WIB tanggal 31 Des 2026
      await scheduler.runMonthEndRekapCycle(sendFn, evalNow);
      assert.equal(sent.length, 2);
      assert.match(sent[1].text, /rekap targetmu/i);
      assert.match(sent[1].text, /jangan menghilang/i);

      // Panggil lagi -> tidak dikirim dua kali di bulan yang sama
      await scheduler.runMonthEndRekapCycle(sendFn, new Date('2026-12-31T13:20:00Z'));
      assert.equal(sent.length, 2);
    } finally {
      if (prevKey !== undefined) {
        process.env.AI_API_KEY = prevKey;
      }
    }
  });
});

test('scheduler sends one daily target evaluation after the configured WIB time', async () => {
  await withTempTargetsFile(async () => {
    const sender = '628555444333';
    const createdNow = new Date('2026-12-31T02:00:00Z');
    targetsService.addTarget(sender, 'Selesaikan laporan', '10:00', { now: createdNow });

    const previousKey = process.env.AI_API_KEY;
    delete process.env.AI_API_KEY;
    try {
      const sent = [];
      const sendFn = async (to, text) => sent.push({ to, text });
      const beforeTime = new Date('2026-12-31T13:59:00Z'); // 20:59 WIB
      const afterTime = new Date('2026-12-31T14:01:00Z'); // 21:01 WIB

      await scheduler.runDailyRekapCycle(sendFn, beforeTime, '21:00');
      assert.equal(sent.length, 0);

      await scheduler.runDailyRekapCycle(sendFn, afterTime, '21:00');
      assert.equal(sent.length, 1);
      assert.equal(sent[0].to, sender);
      assert.match(sent[0].text, /rekap targetmu hari ini/i);
      assert.match(sent[0].text, /Selesaikan laporan/);

      await scheduler.runDailyRekapCycle(sendFn, new Date('2026-12-31T14:05:00Z'), '21:00');
      assert.equal(sent.length, 1);
      assert.equal(targetsService.hasDailyRekapSent(sender, '2026-12-31'), true);
    } finally {
      if (previousKey === undefined) delete process.env.AI_API_KEY;
      else process.env.AI_API_KEY = previousKey;
    }
  });
});

test('daily target recap includes a target completed today even when created earlier', async () => {
  await withTempTargetsFile(() => {
    const sender = '628555444333';
    const created = new Date('2026-12-29T02:00:00Z');
    const completed = new Date('2026-12-31T14:01:00Z');
    const target = targetsService.addTarget(sender, 'Rapikan laporan', '2027-01-02 18:00', { now: created });
    targetsService.completeTarget(sender, target.target.id, { now: completed });

    const stats = targetsService.getDailyStats(sender, { now: completed });
    assert.equal(stats.total, 1);
    assert.equal(stats.done, 1);
    assert.equal(stats.pending, 0);
  });
});

test('target evaluation and recap remain data-aware without an AI key', async () => {
  await withTempTargetsFile(async () => {
    const sender = '6281212121212';
    const previousKey = process.env.AI_API_KEY;
    delete process.env.AI_API_KEY;

    try {
      const past = new Date(Date.now() - 2 * 60 * 60 * 1000);
      targetsService.addTarget(sender, 'Tinjau anggaran', targetsService.toWibIsoString(past), { now: past });
      const replies = [];

      await botHandler.processIncomingMessage({
        senderId: sender,
        text: '!evaluasi',
        reply: async (message) => replies.push(message)
      });
      assert.match(replies[0], /kasih kabar/i);
      assert.match(replies[0], /Tinjau anggaran/);

      await botHandler.processIncomingMessage({
        senderId: sender,
        text: '!rekap bulan',
        reply: async (message) => replies.push(message)
      });
      assert.match(replies[1], /jangan menghilang/i);
      assert.match(replies[1], /Tinjau anggaran/);
    } finally {
      if (previousKey === undefined) delete process.env.AI_API_KEY;
      else process.env.AI_API_KEY = previousKey;
    }
  });
});

test('guard allows task/finance reports, blocks off-topic abuse, and enforces daily user limit', async () => {
  const sender = '628777666555';
  const prevLimit = process.env.USER_DAILY_CHAT_LIMIT;
  const prevKey = process.env.AI_API_KEY;
  process.env.USER_DAILY_CHAT_LIMIT = '2';
  delete process.env.AI_API_KEY;
  guard.resetDailyUsage(sender);

  try {
    // Topik tugas -> diizinkan
    assert.equal(guard.validateReportMessage('Laporan hari ini tugas backend belum selesai karena bug').allowed, true);
    // Topik keuangan pribadi -> diizinkan (pengecualian)
    assert.equal(guard.validateReportMessage('Laporan keuangan saya bulan ini pengeluaran 2 juta').allowed, true);
    // Topik lain / penyalahgunaan -> ditolak
    assert.equal(guard.validateReportMessage('Buatkan puisi cinta untuk pacar saya').allowed, false);
    assert.equal(guard.validateReportMessage('Siapa presiden pertama Indonesia?').allowed, false);

    const replies = [];
    // Pesan 1: penyalahgunaan -> dibalas sekali dengan pengingat batas penggunaan yang alami
    await botHandler.processIncomingMessage({
      senderId: sender,
      chatJid: `${sender}@s.whatsapp.net`,
      text: 'Buatkan resep nasi goreng enak',
      reply: async (msg) => replies.push(msg)
    });
    assert.match(replies[0], /pakai chat ini untuk kabar tugas, target, atau urusan keuangan/i);

    // Pesan 1b: penyalahgunaan lagi -> tidak dibalas lagi (diam)
    await botHandler.processIncomingMessage({
      senderId: sender,
      chatJid: `${sender}@s.whatsapp.net`,
      text: 'Buatkan puisi dong',
      reply: async (msg) => replies.push(msg)
    });
    assert.equal(replies.length, 1);

    // Pesan 2 & 3: laporan valid -> memakai kuota 2/2
    await botHandler.processIncomingMessage({
      senderId: sender,
      chatJid: `${sender}@s.whatsapp.net`,
      text: 'Laporan keuangan: gaji masuk 5 juta, pengeluaran 2 juta',
      reply: async (msg) => replies.push(msg)
    });
    await botHandler.processIncomingMessage({
      senderId: sender,
      chatJid: `${sender}@s.whatsapp.net`,
      text: 'Progres tugas hari ini baru 50 persen',
      reply: async (msg) => replies.push(msg)
    });

    // Pesan 4: melebihi batas harian 2/2 -> gagal kirim
    await botHandler.processIncomingMessage({
      senderId: sender,
      chatJid: `${sender}@s.whatsapp.net`,
      text: 'Laporan tambahan target saya sudah beres',
      reply: async (msg) => replies.push(msg)
    });
    assert.match(replies[3], /Batas chat laporan harianmu sudah habis \(\*2\/2\*\)/i);
  } finally {
    guard.resetDailyUsage(sender);
    if (prevLimit === undefined) delete process.env.USER_DAILY_CHAT_LIMIT;
    else process.env.USER_DAILY_CHAT_LIMIT = prevLimit;
    if (prevKey !== undefined) process.env.AI_API_KEY = prevKey;
  }
});

test('admin allowlist is read from private environment configuration', () => {
  const previous = process.env.ADMIN_NUMBERS;
  process.env.ADMIN_NUMBERS = '6281230000000';
  try {
    assert.equal(guard.isAdmin('081230000000'), true);
    assert.equal(guard.isAdmin('628123999999'), false);
  } finally {
    if (previous === undefined) delete process.env.ADMIN_NUMBERS;
    else process.env.ADMIN_NUMBERS = previous;
  }
});

test('daily channel promotions rotate by WIB date and include both TaQue links', () => {
  const channelUrl = 'https://whatsapp.com/channel/0029Vb9Ufq36mYPVLwGFHn23';
  const firstDay = new Date('2026-12-20T02:00:00Z');
  const secondDay = new Date('2026-12-21T02:00:00Z');
  const firstMessage = channelPromotions.buildDailyPromotionMessage(firstDay, channelUrl);
  const secondMessage = channelPromotions.buildDailyPromotionMessage(secondDay, channelUrl);

  assert.notEqual(channelPromotions.getDailyPromotion(firstDay), channelPromotions.getDailyPromotion(secondDay));
  assert.notEqual(firstMessage, secondMessage);
  assert.match(firstMessage, /https:\/\/taque\.my\.id/);
  assert.match(firstMessage, /https:\/\/whatsapp\.com\/channel\/0029Vb9Ufq36mYPVLwGFHn23/);
  assert.equal(channelPromotions.getChannelInviteCode(channelUrl), '0029Vb9Ufq36mYPVLwGFHn23');
  assert.throws(() => channelPromotions.getChannelInviteCode('https://example.com/channel/abc'), /tautan kanal WhatsApp/);
});

test('daily channel promotion sends once per WIB day and persists delivery state', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'channel-promotion-test-'));
  const statePath = path.join(directory, 'channel-promotion.json');
  const previousUrl = process.env.WHATSAPP_CHANNEL_URL;
  const channelUrl = 'https://whatsapp.com/channel/0029Vb9Ufq36mYPVLwGFHn23';
  process.env.WHATSAPP_CHANNEL_URL = channelUrl;

  try {
    const sent = [];
    const sendPost = async (text) => sent.push(text);
    const beforeSchedule = new Date('2026-12-20T01:59:00Z');
    const scheduledTime = new Date('2026-12-20T02:00:00Z');
    const afterSchedule = new Date('2026-12-20T02:01:00Z');

    assert.equal(
      await channelPromotions.runDailyChannelPromotionCycle(sendPost, beforeSchedule, '09:00', statePath),
      false
    );
    assert.equal(
      await channelPromotions.runDailyChannelPromotionCycle(sendPost, scheduledTime, '09:00', statePath),
      true
    );
    assert.equal(
      await channelPromotions.runDailyChannelPromotionCycle(sendPost, afterSchedule, '09:00', statePath),
      false
    );
    assert.equal(sent.length, 1);
    assert.equal(JSON.parse(fs.readFileSync(statePath, 'utf8')).sent, true);
  } finally {
    if (previousUrl === undefined) delete process.env.WHATSAPP_CHANNEL_URL;
    else process.env.WHATSAPP_CHANNEL_URL = previousUrl;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('daily channel promotion retries temporary failures once the delay passes', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'channel-promotion-test-'));
  const statePath = path.join(directory, 'channel-promotion.json');
  const previousUrl = process.env.WHATSAPP_CHANNEL_URL;
  process.env.WHATSAPP_CHANNEL_URL = 'https://whatsapp.com/channel/0029Vb9Ufq36mYPVLwGFHn23';

  try {
    let attempts = 0;
    const sendPost = async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('Temporary channel network error.');
    };

    assert.equal(
      await channelPromotions.runDailyChannelPromotionCycle(
        sendPost,
        new Date('2026-12-20T02:00:00Z'),
        '09:00',
        statePath
      ),
      false
    );
    assert.equal(
      await channelPromotions.runDailyChannelPromotionCycle(
        sendPost,
        new Date('2026-12-20T02:04:00Z'),
        '09:00',
        statePath
      ),
      false
    );
    assert.equal(
      await channelPromotions.runDailyChannelPromotionCycle(
        sendPost,
        new Date('2026-12-20T02:05:00Z'),
        '09:00',
        statePath
      ),
      true
    );
    assert.equal(attempts, 2);
  } finally {
    if (previousUrl === undefined) delete process.env.WHATSAPP_CHANNEL_URL;
    else process.env.WHATSAPP_CHANNEL_URL = previousUrl;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('channel posting lets WhatsApp validate permissions instead of trusting viewer metadata', async () => {
  let sendCount = 0;
  const permissionError = new Error('WhatsApp rejected posting: not authorized');
  const socket = {
    user: { id: 'bot@s.whatsapp.net' },
    newsletterMetadata: async () => ({
      id: 'channel@newsletter',
      viewer_metadata: { role: 'SUBSCRIBER' }
    }),
    sendMessage: async () => {
      sendCount += 1;
      throw permissionError;
    }
  };
  const sendPost = channelPromotions.createChannelPostSender(
    { socks: new Map([['default', socket]]) },
    'https://whatsapp.com/channel/0029Vb9Ufq36mYPVLwGFHn23'
  );

  await assert.rejects(sendPost('test'), /not authorized/);
  assert.equal(sendCount, 1);
});

test('channel posting resolves the invite link and sends to the channel JID', async () => {
  const calls = [];
  const socket = {
    user: { id: 'bot@s.whatsapp.net' },
    newsletterMetadata: async (type, code) => {
      calls.push(['metadata', type, code]);
      return {
        id: 'channel@newsletter',
        viewer_metadata: { role: 'OWNER' }
      };
    },
    sendMessage: async (jid, message) => {
      calls.push(['send', jid, message]);
    }
  };
  const sendPost = channelPromotions.createChannelPostSender(
    { socks: new Map([['default', socket]]) },
    'https://whatsapp.com/channel/0029Vb9Ufq36mYPVLwGFHn23'
  );

  await sendPost('Promo hari ini');
  assert.deepEqual(calls, [
    ['metadata', 'invite', '0029Vb9Ufq36mYPVLwGFHn23'],
    ['send', 'channel@newsletter', { text: 'Promo hari ini' }]
  ]);
});
