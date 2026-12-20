const test = require('node:test');
const assert = require('node:assert/strict');
const { createTaqueWebhookServer, normalizePhone } = require('../src/services/taqueWebhook');
const { handleTaqueCommand, isTransactionIntent, parseDirectTransaction, prepareReceipt } = require('../src/services/taque');
const { processIncomingMessage } = require('../src/services/botHandler');

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return `http://127.0.0.1:${server.address().port}/webhook`;
}

test('TaQue webhook requires its shared secret before sending a recap', async (t) => {
  const sentMessages = [];
  const server = createTaqueWebhookServer({
    secret: 'integration-test-secret',
    getSocket: () => ({
      user: { id: 'bot-session' },
      onWhatsApp: async (jid) => [{ jid, exists: true, lid: '123000000000@lid' }],
      sendMessage: async (jid, message) => sentMessages.push({ jid, message }),
    }),
  });
  const url = await listen(server);
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const payload = {
    type: 'daily_recap',
    notifications: [{ phoneWa: '081230000000', name: 'Test', income: 10000, expense: 4000, walletBalance: 6000 }],
  };
  const denied = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  assert.equal(denied.status, 401);
  assert.equal(sentMessages.length, 0);

  const accepted = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-webhook-secret': 'integration-test-secret' },
    body: JSON.stringify(payload),
  });
  assert.equal(accepted.status, 200);
  assert.deepEqual(await accepted.json(), { ok: true, sent: 1, skipped: 0, failed: 0 });
  assert.equal(sentMessages[0].jid, '123000000000@lid');
  assert.match(sentMessages[0].message.text, /Pengeluaran Rp 4\.000/);
});

test('TaQue due-date reminder resolves the recipient to the current WhatsApp LID', async (t) => {
  const sentMessages = [];
  const lookedUp = [];
  const server = createTaqueWebhookServer({
    secret: 'integration-test-secret',
    getSocket: () => ({
      user: { id: 'bot-session' },
      onWhatsApp: async (jid) => {
        lookedUp.push(jid);
        return [{ jid, exists: true, lid: '456000000000@lid' }];
      },
      sendMessage: async (jid, message) => sentMessages.push({ jid, message }),
    }),
  });

  const url = await listen(server);
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-webhook-secret': 'integration-test-secret',
    },
    body: JSON.stringify({
      type: 'wa_reminder',
      credits: [{
        personWa: '081230000001',
        personName: 'Ayu',
        title: 'Tagihan listrik',
        remainingAmount: 50000,
        dueDate: '2026-12-27T00:00:00.000Z',
      }],
    }),
  });

  assert.equal(response.status, 200);
  assert.deepEqual(lookedUp, ['6281230000001@s.whatsapp.net']);
  assert.equal(sentMessages[0].jid, '456000000000@lid');
  assert.match(sentMessages[0].message.text, /Tagihan listrik/);
});

test('TaQue webhook sends weekly financial summaries', async (t) => {
  const sentMessages = [];
  const server = createTaqueWebhookServer({
    secret: 'integration-test-secret',
    getSocket: () => ({
      user: { id: 'bot-session' },
      onWhatsApp: async (jid) => [{ jid, exists: true, lid: '789000000000@lid' }],
      sendMessage: async (jid, message) => sentMessages.push({ jid, message }),
    }),
  });
  const url = await listen(server);
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-webhook-secret': 'integration-test-secret' },
    body: JSON.stringify({
      type: 'weekly_recap',
      notifications: [{
        phoneWa: '081230000002',
        name: 'Ayu',
        weeklyExpense: 125000,
        topCategory: 'Makan',
        topCategoryExpense: 75000,
        previousCategoryExpense: 60000,
        weeklyBudgetRemaining: 50000,
        streakCount: 4,
      }],
    }),
  });

  assert.equal(response.status, 200);
  assert.match(sentMessages[0].message.text, /Rekap TaQue minggu lalu/);
  assert.match(sentMessages[0].message.text, /Kategori terboros: \*Makan\*/);
  assert.match(sentMessages[0].message.text, /Streak mencatat transaksi: 4 hari/);
});

test('TaQue webhook sends detected recurring bill reminders to the owner', async (t) => {
  const sentMessages = [];
  const server = createTaqueWebhookServer({
    secret: 'integration-test-secret',
    getSocket: () => ({
      user: { id: 'bot-session' },
      onWhatsApp: async (jid) => [{ jid, exists: true, lid: '789000000001@lid' }],
      sendMessage: async (jid, message) => sentMessages.push({ jid, message }),
    }),
  });
  const url = await listen(server);
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-webhook-secret': 'integration-test-secret' },
    body: JSON.stringify({
      type: 'recurring_reminder',
      notifications: [{
        phoneWa: '081230000003',
        name: 'Ayu',
        title: 'Tagihan listrik',
        category: 'Tagihan',
        amount: 150000,
      }],
    }),
  });

  assert.equal(response.status, 200);
  assert.match(sentMessages[0].message.text, /Tagihan rutin \*Tagihan listrik\* dijadwalkan hari ini/);
  assert.match(sentMessages[0].message.text, /Rp 150\.000/);
});

test('TaQue welcome uses the registered account name and includes direct shortcuts', async (t) => {
  const sentMessages = [];
  const server = createTaqueWebhookServer({
    secret: 'integration-test-secret',
    getSocket: () => ({
      user: { id: 'bot-session' },
      onWhatsApp: async (jid) => [{ jid, exists: true, lid: '123000000000@lid' }],
      sendMessage: async (jid, message) => sentMessages.push({ jid, message }),
    }),
  });
  const url = await listen(server);
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-webhook-secret': 'integration-test-secret' },
    body: JSON.stringify({
      type: 'welcome',
      dashboardUrl: 'https://taque.my.id',
      notifications: [{ phoneWa: '081230000000', name: 'Ayu Prameswari' }],
    }),
  });

  assert.equal(response.status, 200);
  assert.equal(sentMessages[0].jid, '123000000000@lid');
  assert.equal(sentMessages[0].message.linkPreview, null);
  assert.match(sentMessages[0].message.text, /Halo Ayu Prameswari/);
  assert.match(sentMessages[0].message.text, /terhubung dengan \*Dyna\*/);
  assert.match(sentMessages[0].message.text, /!target tambah/);
  assert.match(sentMessages[0].message.text, /!taque rekap/);
  assert.match(sentMessages[0].message.text, /https:\/\/taque\.my\.id/);
});

test('TaQue announcement sends only the supplied message to registered recipients', async (t) => {
  const sentMessages = [];
  let connectionState = 'open';
  const server = createTaqueWebhookServer({
    secret: 'integration-test-secret',
    getConnectionState: () => connectionState,
    getSocket: () => ({
      user: { id: 'bot-session' },
      onWhatsApp: async (jid) => (
        jid.startsWith('628880000000')
          ? []
          : [{
              jid,
              exists: true,
              lid: jid.startsWith('629990000000') ? '999000000000@lid' : '123000000000@lid',
            }]
      ),
      sendMessage: async (jid, message) => {
        if (jid === '999000000000@lid') throw new Error('bad-request');
        sentMessages.push({ jid, message });
      },
    }),
  });
  const url = await listen(server);
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const headers = {
    'Content-Type': 'application/json',
    'x-webhook-secret': 'integration-test-secret',
  };
  const invalid = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ type: 'announcement', notifications: [{ phoneWa: '081230000000' }] }),
  });
  assert.equal(invalid.status, 400);
  assert.equal(sentMessages.length, 0);

  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      type: 'announcement',
      message: 'Shortcut baru tersedia. Kirim menu taque untuk melihat daftar.',
      notifications: [{ userId: 'user-ayu', phoneWa: '081230000000', name: 'Ayu' }],
    }),
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    sent: 1,
    skipped: 0,
    failed: 0,
    results: [{ userId: 'user-ayu', status: 'sent' }],
  });
  assert.equal(sentMessages[0].jid, '123000000000@lid');
  assert.equal(
    sentMessages[0].message.text,
    'Halo Ayu!\n\nShortcut baru tersedia. Kirim menu taque untuk melihat daftar.'
  );

  const partial = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      type: 'announcement',
      message: 'Pengumuman.',
      notifications: [
        { userId: 'user-ayu', phoneWa: '081230000000', name: 'Ayu' },
        { userId: 'user-bima', phoneWa: '099900000000', name: 'Bima' },
        { userId: 'user-cici', phoneWa: '088800000000', name: 'Cici' },
      ],
    }),
  });
  assert.equal(partial.status, 502);
  assert.deepEqual(await partial.json(), {
    ok: false,
    sent: 1,
    skipped: 0,
    failed: 2,
    results: [
      { userId: 'user-ayu', status: 'sent' },
      { userId: 'user-bima', status: 'failed', reason: 'bad-request' },
      { userId: 'user-cici', status: 'failed', reason: 'number_not_registered' },
    ],
  });

  connectionState = 'connecting';
  const unavailable = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      type: 'announcement',
      message: 'Pengumuman saat bot offline.',
      notifications: [{ userId: 'user-ayu', phoneWa: '081230000000', name: 'Ayu' }],
    }),
  });
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), {
    ok: false,
    error: 'Koneksi WhatsApp belum siap. Tunggu bot tersambung sebelum mengirim.',
    sent: 0,
    skipped: 0,
    failed: 1,
    results: [{ userId: 'user-ayu', status: 'failed', reason: 'bot_disconnected' }],
  });
  assert.equal(sentMessages.length, 2);
});

test('TaQue announcement stops after the WhatsApp connection drops mid-broadcast', async (t) => {
  const sentMessages = [];
  let connectionState = 'open';
  const server = createTaqueWebhookServer({
    secret: 'integration-test-secret',
    getConnectionState: () => connectionState,
    getSocket: () => ({
      user: { id: 'bot-session' },
      onWhatsApp: async (jid) => [{ jid, exists: true, lid: '123000000000@lid' }],
      sendMessage: async (jid, message) => {
        sentMessages.push({ jid, message });
        connectionState = 'close';
      },
    }),
  });
  const url = await listen(server);
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-webhook-secret': 'integration-test-secret',
    },
    body: JSON.stringify({
      type: 'announcement',
      message: 'Pengumuman.',
      notifications: [
        { userId: 'user-ayu', phoneWa: '081230000000', name: 'Ayu' },
        { userId: 'user-bima', phoneWa: '081230000001', name: 'Bima' },
      ],
    }),
  });

  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), {
    ok: false,
    sent: 1,
    skipped: 0,
    failed: 1,
    results: [
      { userId: 'user-ayu', status: 'sent' },
      { userId: 'user-bima', status: 'failed', reason: 'bot_disconnected' },
    ],
  });
  assert.equal(sentMessages.length, 1);
});

test('phone normalization converts Indonesian local numbers to international format', () => {
  assert.equal(normalizePhone('+62 812-3000-0000'), '6281230000000');
  assert.equal(normalizePhone('0812-3000-0000'), '6281230000000');
});

test('TaQue chat command previews a transaction and only records after confirmation', async (t) => {
  const requests = [];
  const draft = {
    type: 'EXPENSE',
    amount: 25000,
    date: '2026-12-18',
    category: 'Makanan',
    description: 'Makan siang',
    confidence: 0.9,
  };
  const server = require('node:http').createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    requests.push(body);
    response.writeHead(body.action === 'record_transaction' ? 201 : 200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(body.action === 'parse_transaction'
      ? { ok: true, transaction: draft }
      : { ok: true, transaction: draft }));
  });
  const webhookUrl = await listen(server);
  const previousUrl = process.env.TAQUE_API_URL;
  const previousSecret = process.env.TAQUE_WEBHOOK_SECRET;
  process.env.TAQUE_API_URL = new URL(webhookUrl).origin;
  process.env.TAQUE_WEBHOOK_SECRET = 'command-test-secret';
  t.after(() => {
    if (previousUrl === undefined) delete process.env.TAQUE_API_URL;
    else process.env.TAQUE_API_URL = previousUrl;
    if (previousSecret === undefined) delete process.env.TAQUE_WEBHOOK_SECRET;
    else process.env.TAQUE_WEBHOOK_SECRET = previousSecret;
    return new Promise((resolve) => server.close(resolve));
  });

  const preview = await handleTaqueCommand('6281230000000', 'catat makan siang 25 ribu');
  assert.match(preview, /periksa transaksi sebelum disimpan/i);
  assert.deepEqual(requests.map((item) => item.action), ['profile']);

  const saved = await handleTaqueCommand('6281230000000', 'simpan');
  assert.match(saved, /transaksi tersimpan di TaQue/i);
  assert.deepEqual(requests.map((item) => item.action), ['profile', 'profile', 'record_transaction']);
});

test('WhatsApp receipt parsing creates a draft and saves an account purchase only after confirmation', async (t) => {
  const requests = [];
  const receipt = {
    receiptType: 'PURCHASE',
    merchant: 'Belanja minimarket',
    transaction_date: '2026-12-18',
    transaction_time: '10:15',
    amount: 25000,
    paymentProviderCode: 'BCA',
    sourceProviderCode: null,
    destinationProviderCode: null,
    suggested_category: 'Belanja',
    raw_text: 'Belanja minimarket Rp 25.000',
    confidence: 0.94,
  };
  const assets = [
    { id: 'asset-bca', name: 'BCA Utama', providerCode: 'BCA', category: 'BANK_ACCOUNT', balance: 100000 },
    { id: 'asset-bca-secondary', name: 'BCA Tabungan', providerCode: 'BCA', category: 'BANK_ACCOUNT', balance: 200000 },
  ];
  const server = require('node:http').createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    requests.push(body);
    response.writeHead(body.action === 'record_account_transaction' ? 201 : 200, { 'Content-Type': 'application/json' });
    const result = body.action === 'parse_receipt'
      ? { ok: true, receipt }
      : body.action === 'asset_summary'
        ? { ok: true, assets, answer: 'Saldo BCA Utama Rp 100.000' }
        : body.action === 'profile'
          ? { ok: true, name: 'Nama Akun' }
          : { ok: true, transaction: body.accountTransaction };
    response.end(JSON.stringify(result));
  });
  const webhookUrl = await listen(server);
  const previousUrl = process.env.TAQUE_API_URL;
  const previousSecret = process.env.TAQUE_WEBHOOK_SECRET;
  process.env.TAQUE_API_URL = new URL(webhookUrl).origin;
  process.env.TAQUE_WEBHOOK_SECRET = 'receipt-test-secret';
  t.after(() => {
    if (previousUrl === undefined) delete process.env.TAQUE_API_URL;
    else process.env.TAQUE_API_URL = previousUrl;
    if (previousSecret === undefined) delete process.env.TAQUE_WEBHOOK_SECRET;
    else process.env.TAQUE_WEBHOOK_SECRET = previousSecret;
    return new Promise((resolve) => server.close(resolve));
  });

  const preview = await prepareReceipt('6281230000000', {
    bytes: Buffer.from('test image'),
    mimeType: 'image/jpeg',
  });
  assert.match(preview, /belum disimpan/i);
  assert.match(preview, /belum dapat dicocokkan secara unik/i);
  assert.deepEqual(requests.map((item) => item.action).sort(), ['asset_summary', 'parse_receipt']);

  const selected = await handleTaqueCommand('6281230000000', 'akun BCA Utama');
  assert.match(selected, /Akun struk dipilih: BCA Utama/);
  const saved = await handleTaqueCommand('6281230000000', 'simpan');
  assert.match(saved, /sudah dikonfirmasi dan dicatat/i);
  const recordRequest = requests.find((item) => item.action === 'record_account_transaction');
  assert.equal(recordRequest.assetId, 'asset-bca');
  assert.equal(recordRequest.accountTransaction.type, 'EXPENSE');
  assert.equal(recordRequest.accountTransaction.amount, 25000);
  assert.equal(recordRequest.accountTransaction.date, '2026-12-18');
});

test('WhatsApp account balance shortcut returns the same TaQue asset summary', async (t) => {
  const requests = [];
  const summary = 'Saldo rekening dan e-wallet tercatat: Rp 100.000.\n• Bank · BCA · BCA Utama: Rp 100.000';
  const server = require('node:http').createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    requests.push(body);
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(body.action === 'profile'
      ? { ok: true, name: 'Nama Akun' }
      : { ok: true, answer: summary, assets: [] }));
  });
  const webhookUrl = await listen(server);
  const previousUrl = process.env.TAQUE_API_URL;
  const previousSecret = process.env.TAQUE_WEBHOOK_SECRET;
  process.env.TAQUE_API_URL = new URL(webhookUrl).origin;
  process.env.TAQUE_WEBHOOK_SECRET = 'asset-summary-test-secret';
  t.after(() => {
    if (previousUrl === undefined) delete process.env.TAQUE_API_URL;
    else process.env.TAQUE_API_URL = previousUrl;
    if (previousSecret === undefined) delete process.env.TAQUE_WEBHOOK_SECRET;
    else process.env.TAQUE_WEBHOOK_SECRET = previousSecret;
    return new Promise((resolve) => server.close(resolve));
  });

  const replies = [];
  await processIncomingMessage({
    senderId: '6281230000000',
    text: 'cek saldo rekening saya',
    reply: async (message) => replies.push(message),
  });
  assert.deepEqual(requests.map((item) => item.action), ['profile', 'asset_summary']);
  assert.equal(replies[0], summary);
});

test('local transaction parser handles Indonesian amounts, categories, and relative dates', () => {
  const now = new Date('2026-12-18T03:00:00Z');
  assert.deepEqual(
    parseDirectTransaction('catat pengeluaran hari ini makan bakso 24.000', now),
    {
      type: 'EXPENSE',
      amount: 24000,
      date: '2026-12-18',
      category: 'Makanan',
      description: 'makan bakso',
    }
  );
  assert.deepEqual(
    parseDirectTransaction('catat pemasukan kemarin gaji 5 juta', now),
    {
      type: 'INCOME',
      amount: 5000000,
      date: '2026-12-17',
      category: 'Gaji',
      description: 'gaji',
    }
  );
  assert.deepEqual(
    parseDirectTransaction('pendapatan gaji 200k', now),
    {
      type: 'INCOME',
      amount: 200000,
      date: '2026-12-18',
      category: 'Gaji',
      description: 'pendapatan gaji',
    }
  );
  assert.deepEqual(
    parseDirectTransaction('tgl 8 beli baso 15k', now),
    {
      type: 'EXPENSE',
      amount: 15000,
      date: '2026-12-08',
      category: 'Makanan',
      description: 'beli baso',
    }
  );
  assert.deepEqual(
    parseDirectTransaction('tambah 200rb dari gajian', now),
    {
      type: 'INCOME',
      amount: 200000,
      date: '2026-12-18',
      category: 'Gaji',
      description: 'gajian',
    }
  );
  assert.deepEqual(
    parseDirectTransaction('buat beli bakso 25000', now),
    {
      type: 'EXPENSE',
      amount: 25000,
      date: '2026-12-18',
      category: 'Makanan',
      description: 'buat beli bakso',
    }
  );
  assert.deepEqual(
    parseDirectTransaction('ngopi 50 ribu', now),
    {
      type: 'EXPENSE',
      amount: 50000,
      date: '2026-12-18',
      category: 'Makanan',
      description: 'ngopi',
    }
  );
  assert.deepEqual(
    parseDirectTransaction('pengeluaran ngopi 50k', now),
    {
      type: 'EXPENSE',
      amount: 50000,
      date: '2026-12-18',
      category: 'Makanan',
      description: 'ngopi',
    }
  );
  assert.deepEqual(
    parseDirectTransaction('gaji 200k', now),
    {
      type: 'INCOME',
      amount: 200000,
      date: '2026-12-18',
      category: 'Gaji',
      description: 'gaji',
    }
  );
  assert.deepEqual(
    parseDirectTransaction('catat makan siang 25 ribu', now, 'EXPENSE'),
    {
      type: 'EXPENSE',
      amount: 25000,
      date: '2026-12-18',
      category: 'Makanan',
      description: 'makan siang',
    }
  );
  assert.equal(parseDirectTransaction('catat pengeluaran makan bakso dua puluh ribu', now), null);
  assert.equal(isTransactionIntent('ngopi 50 ribu'), true);
  assert.equal(isTransactionIntent('Laporan keuangan: gaji masuk 5 juta, pengeluaran 2 juta'), false);
});

test('plain explicit expense messages are recorded in TaQue before the bot confirms', async (t) => {
  const requests = [];
  const server = require('node:http').createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    requests.push(body);
    response.writeHead(201, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ ok: true, transaction: body.transaction }));
  });
  const webhookUrl = await listen(server);
  const previousUrl = process.env.TAQUE_API_URL;
  const previousSecret = process.env.TAQUE_WEBHOOK_SECRET;
  process.env.TAQUE_API_URL = new URL(webhookUrl).origin;
  process.env.TAQUE_WEBHOOK_SECRET = 'command-test-secret';
  t.after(() => {
    if (previousUrl === undefined) delete process.env.TAQUE_API_URL;
    else process.env.TAQUE_API_URL = previousUrl;
    if (previousSecret === undefined) delete process.env.TAQUE_WEBHOOK_SECRET;
    else process.env.TAQUE_WEBHOOK_SECRET = previousSecret;
    return new Promise((resolve) => server.close(resolve));
  });

  const replies = [];
  await processIncomingMessage({
    senderId: '6281230000000',
    text: 'catat pengeluaran hari ini makan bakso 24000',
    reply: async (message) => replies.push(message),
  });

  assert.deepEqual(requests.map((item) => item.action), ['profile', 'record_transaction']);
  assert.equal(requests[1].transaction.amount, 24000);
  assert.match(requests[1].transaction.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(replies[0], /transaksi tersimpan di TaQue/i);
});

test('natural explicit transaction messages save through TaQue without AI parsing', async (t) => {
  const requests = [];
  const server = require('node:http').createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    requests.push(body);
    response.writeHead(body.action === 'record_transaction' ? 201 : 200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(body.action === 'profile'
      ? { ok: true, name: 'Nama Akun TaQue' }
      : { ok: true, transaction: body.transaction }));
  });
  const webhookUrl = await listen(server);
  const previousUrl = process.env.TAQUE_API_URL;
  const previousSecret = process.env.TAQUE_WEBHOOK_SECRET;
  process.env.TAQUE_API_URL = new URL(webhookUrl).origin;
  process.env.TAQUE_WEBHOOK_SECRET = 'natural-command-test-secret';
  t.after(() => {
    if (previousUrl === undefined) delete process.env.TAQUE_API_URL;
    else process.env.TAQUE_API_URL = previousUrl;
    if (previousSecret === undefined) delete process.env.TAQUE_WEBHOOK_SECRET;
    else process.env.TAQUE_WEBHOOK_SECRET = previousSecret;
    return new Promise((resolve) => server.close(resolve));
  });

  const replies = [];
  await processIncomingMessage({
    senderId: '6281230000000',
    text: 'pendapatan gaji 200k',
    reply: async (message) => replies.push(message),
  });

  assert.deepEqual(requests.map((item) => item.action), ['profile', 'record_transaction']);
  assert.equal(requests[1].transaction.type, 'INCOME');
  assert.equal(requests[1].transaction.amount, 200000);
  assert.match(replies[0], /transaksi tersimpan di TaQue/i);
});

test('natural short transaction is only confirmed after TaQue accepts it', async (t) => {
  const requests = [];
  const server = require('node:http').createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    requests.push(body);
    if (body.action === 'record_transaction') {
      response.writeHead(409, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: 'Transaksi melewati batas budget harian.' }));
      return;
    }
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ ok: true, name: 'Nama Akun TaQue' }));
  });
  const webhookUrl = await listen(server);
  const previousUrl = process.env.TAQUE_API_URL;
  const previousSecret = process.env.TAQUE_WEBHOOK_SECRET;
  process.env.TAQUE_API_URL = new URL(webhookUrl).origin;
  process.env.TAQUE_WEBHOOK_SECRET = 'short-command-test-secret';
  t.after(() => {
    if (previousUrl === undefined) delete process.env.TAQUE_API_URL;
    else process.env.TAQUE_API_URL = previousUrl;
    if (previousSecret === undefined) delete process.env.TAQUE_WEBHOOK_SECRET;
    else process.env.TAQUE_WEBHOOK_SECRET = previousSecret;
    return new Promise((resolve) => server.close(resolve));
  });

  const replies = [];
  await processIncomingMessage({
    senderId: '6281230000000',
    text: 'ngopi 50 ribu',
    reply: async (message) => replies.push(message),
  });

  assert.deepEqual(requests.map((item) => item.action), ['profile', 'record_transaction']);
  assert.equal(requests[1].transaction.type, 'EXPENSE');
  assert.equal(requests[1].transaction.amount, 50000);
  assert.match(replies[0], /melewati batas budget harian/i);
  assert.doesNotMatch(replies[0], /tersimpan di TaQue/i);
});

test('explicit transaction uses local parsing when Gemini quota is unavailable', async (t) => {
  const requests = [];
  const server = require('node:http').createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    requests.push(body);
    if (body.action === 'profile') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ ok: true, name: 'Nama Akun TaQue' }));
      return;
    }
    response.writeHead(429, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ error: 'Gemini quota exceeded (429).' }));
  });
  const webhookUrl = await listen(server);
  const previousUrl = process.env.TAQUE_API_URL;
  const previousSecret = process.env.TAQUE_WEBHOOK_SECRET;
  process.env.TAQUE_API_URL = new URL(webhookUrl).origin;
  process.env.TAQUE_WEBHOOK_SECRET = 'command-test-secret';
  t.after(() => {
    if (previousUrl === undefined) delete process.env.TAQUE_API_URL;
    else process.env.TAQUE_API_URL = previousUrl;
    if (previousSecret === undefined) delete process.env.TAQUE_WEBHOOK_SECRET;
    else process.env.TAQUE_WEBHOOK_SECRET = previousSecret;
    return new Promise((resolve) => server.close(resolve));
  });

  const replies = [];
  await processIncomingMessage({
    senderId: '6281230000000',
    text: 'catat pengeluaran makan bakso dua puluh ribu',
    reply: async (message) => replies.push(message),
  });

  assert.deepEqual(requests.map((item) => item.action), ['profile', 'parse_transaction']);
  assert.match(replies[0], /Kuota Gemini sedang habis/);
  assert.doesNotMatch(replies[0], /tersimpan di TaQue/i);
});

test('plain expense messages report TaQue authorization errors instead of claiming success', async (t) => {
  const requests = [];
  const server = require('node:http').createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    response.writeHead(403, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ error: 'Nomor WhatsApp ini tidak diizinkan untuk data TaQue.' }));
  });
  const webhookUrl = await listen(server);
  const previousUrl = process.env.TAQUE_API_URL;
  const previousSecret = process.env.TAQUE_WEBHOOK_SECRET;
  process.env.TAQUE_API_URL = new URL(webhookUrl).origin;
  process.env.TAQUE_WEBHOOK_SECRET = 'command-test-secret';
  t.after(() => {
    if (previousUrl === undefined) delete process.env.TAQUE_API_URL;
    else process.env.TAQUE_API_URL = previousUrl;
    if (previousSecret === undefined) delete process.env.TAQUE_WEBHOOK_SECRET;
    else process.env.TAQUE_WEBHOOK_SECRET = previousSecret;
    return new Promise((resolve) => server.close(resolve));
  });

  const replies = [];
  await processIncomingMessage({
    senderId: '6281230000000',
    text: 'catat pengeluaran hari ini makan bakso 24000',
    reply: async (message) => replies.push(message),
  });

  assert.equal(requests.length, 1);
  assert.match(replies[0], /Nomor WhatsApp ini tidak diizinkan/);
  assert.match(replies[0], /tautkan nomor ini/);
  assert.doesNotMatch(replies[0], /tersimpan di TaQue/i);
});

test('kirim rekap shortcut uses the TaQue account name and checks account registration', async (t) => {
  const requests = [];
  const server = require('node:http').createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    requests.push(body);
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(body.action === 'profile'
      ? { ok: true, name: 'Nama Terdaftar' }
      : { ok: true, income: 200000, expense: 24000, walletBalance: 176000, transactions: [] }));
  });
  const webhookUrl = await listen(server);
  const previousUrl = process.env.TAQUE_API_URL;
  const previousSecret = process.env.TAQUE_WEBHOOK_SECRET;
  process.env.TAQUE_API_URL = new URL(webhookUrl).origin;
  process.env.TAQUE_WEBHOOK_SECRET = 'command-test-secret';
  t.after(() => {
    if (previousUrl === undefined) delete process.env.TAQUE_API_URL;
    else process.env.TAQUE_API_URL = previousUrl;
    if (previousSecret === undefined) delete process.env.TAQUE_WEBHOOK_SECRET;
    else process.env.TAQUE_WEBHOOK_SECRET = previousSecret;
    return new Promise((resolve) => server.close(resolve));
  });

  const replies = [];
  await processIncomingMessage({
    senderId: '6281230000000',
    senderName: 'Nama WhatsApp',
    text: 'kirim rekap',
    reply: async (message) => replies.push(message),
  });

  assert.deepEqual(requests.map((item) => item.action), ['profile', 'recap_today']);
  assert.match(replies[0], /Nama Terdaftar/);
  assert.doesNotMatch(replies[0], /Nama WhatsApp/);
});

test('menu taque shortcut does not expose TaQue commands to an unregistered number', async (t) => {
  const requests = [];
  const server = require('node:http').createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    response.writeHead(403, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ error: 'Nomor WhatsApp ini tidak diizinkan untuk data TaQue.' }));
  });
  const webhookUrl = await listen(server);
  const previousUrl = process.env.TAQUE_API_URL;
  const previousSecret = process.env.TAQUE_WEBHOOK_SECRET;
  process.env.TAQUE_API_URL = new URL(webhookUrl).origin;
  process.env.TAQUE_WEBHOOK_SECRET = 'command-test-secret';
  t.after(() => {
    if (previousUrl === undefined) delete process.env.TAQUE_API_URL;
    else process.env.TAQUE_API_URL = previousUrl;
    if (previousSecret === undefined) delete process.env.TAQUE_WEBHOOK_SECRET;
    else process.env.TAQUE_WEBHOOK_SECRET = previousSecret;
    return new Promise((resolve) => server.close(resolve));
  });

  const replies = [];
  await processIncomingMessage({
    senderId: '6281230000000',
    text: 'menu taque',
    reply: async (message) => replies.push(message),
  });

  assert.deepEqual(requests.map((item) => item.action), ['profile']);
  assert.match(replies[0], /tautkan nomor ini/);
  assert.doesNotMatch(replies[0], /kirim rekap/);
});
