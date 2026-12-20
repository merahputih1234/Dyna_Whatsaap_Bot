const crypto = require('node:crypto');
const http = require('node:http');

const MAX_BODY_BYTES = 64 * 1024;
const MAX_RECIPIENTS = 100;

function isAuthorized(provided, expected) {
  if (!provided || !expected) return false;
  const providedBuffer = Buffer.from(provided);
  const expectedBuffer = Buffer.from(expected);
  return providedBuffer.length === expectedBuffer.length
    && crypto.timingSafeEqual(providedBuffer, expectedBuffer);
}

function normalizePhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (!digits) return '';
  return digits.startsWith('0') ? `62${digits.slice(1)}` : digits;
}

function rupiah(value) {
  return `Rp ${Number(value || 0).toLocaleString('id-ID')}`;
}

function dateId(value) {
  return new Date(value).toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Jakarta'
  });
}

async function resolveRecipientJid(socket, phone) {
  const candidates = await socket.onWhatsApp(`${phone}@s.whatsapp.net`);
  const contact = candidates?.find((candidate) => candidate?.exists);
  if (!contact) {
    const error = new Error('Nomor tidak ditemukan di WhatsApp.');
    error.code = 'number_not_registered';
    throw error;
  }

  if (typeof contact.lid === 'string' && contact.lid.trim()) {
    return contact.lid.includes('@') ? contact.lid : `${contact.lid}@lid`;
  }
  if (typeof contact.jid === 'string' && contact.jid.includes('@')) {
    return contact.jid;
  }

  const error = new Error('Alamat WhatsApp penerima tidak tersedia.');
  error.code = 'address_unavailable';
  throw error;
}

function getAnnouncementFailureReason(error) {
  if (error?.code === 'number_not_registered' || error?.code === 'address_unavailable') {
    return error.code;
  }
  if (error?.message === 'bad-request' || error?.output?.statusCode === 400) {
    return 'bad-request';
  }
  if (/timeout|timed out|ETIMEDOUT/i.test(String(error?.message || ''))) {
    return 'timeout';
  }
  return 'send_failed';
}

function sendJson(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error('Payload terlalu besar.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function createTaqueWebhookServer({ getSocket, getConnectionState, secret }) {
  return http.createServer(async (request, response) => {
    const path = new URL(request.url || '/', 'http://127.0.0.1').pathname;
    if (request.method !== 'POST' || path !== '/webhook') {
      sendJson(response, 404, { error: 'Endpoint tidak ditemukan.' });
      return;
    }
    if (!secret) {
      sendJson(response, 503, { error: 'Secret webhook bot belum dikonfigurasi.' });
      return;
    }
    if (!isAuthorized(request.headers['x-webhook-secret'], secret)) {
      sendJson(response, 401, { error: 'Webhook secret tidak valid.' });
      return;
    }

    let payload;
    try {
      payload = await readJson(request);
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : 'Payload JSON tidak valid.' });
      return;
    }

    const eventType = payload?.type;
    if (
      eventType === 'announcement'
      && (typeof payload.message !== 'string' || !payload.message.trim() || payload.message.length > 2000)
    ) {
      sendJson(response, 400, { error: 'Isi pengumuman tidak valid.' });
      return;
    }
    if (eventType === 'welcome') {
      let dashboardUrl;
      try {
        dashboardUrl = new URL(payload.dashboardUrl);
      } catch {
        dashboardUrl = null;
      }
      if (!dashboardUrl || !['http:', 'https:'].includes(dashboardUrl.protocol)) {
        sendJson(response, 400, { error: 'Alamat dashboard untuk pesan sambutan tidak valid.' });
        return;
      }
    }
    const recipients = eventType === 'wa_reminder'
      ? payload.credits
      : eventType === 'daily_recap' || eventType === 'weekly_recap' || eventType === 'recurring_reminder' || eventType === 'welcome' || eventType === 'announcement'
        ? payload.notifications
        : null;
    if (!Array.isArray(recipients) || recipients.length > MAX_RECIPIENTS) {
      sendJson(response, 400, { error: 'Jenis pesan atau jumlah penerima tidak valid.' });
      return;
    }

    const socket = getSocket?.();
    if (!socket?.sendMessage || !socket?.user) {
      sendJson(response, 503, { error: 'Bot WhatsApp belum terhubung.' });
      return;
    }

    if (getConnectionState && getConnectionState() !== 'open') {
      const results = eventType === 'announcement'
        ? recipients
          .filter((recipient) => recipient?.userId)
          .map((recipient) => ({
            userId: recipient.userId,
            status: 'failed',
            reason: 'bot_disconnected',
          }))
        : undefined;
      sendJson(response, 503, {
        ok: false,
        error: 'Koneksi WhatsApp belum siap. Tunggu bot tersambung sebelum mengirim.',
        sent: 0,
        skipped: 0,
        failed: recipients.length,
        ...(results ? { results } : {}),
      });
      return;
    }

    let sent = 0;
    let skipped = 0;
    let failed = 0;
    const deliveryResults = [];
    for (let index = 0; index < recipients.length; index++) {
      const recipient = recipients[index];
      if (getConnectionState && getConnectionState() !== 'open') {
        const remaining = recipients.slice(index);
        failed += remaining.length;
        if (eventType === 'announcement') {
          deliveryResults.push(...remaining
            .filter((item) => item?.userId)
            .map((item) => ({
              userId: item.userId,
              status: 'failed',
              reason: 'bot_disconnected',
            })));
        }
        break;
      }

      const recipientPhone = eventType === 'wa_reminder' ? recipient?.personWa : recipient?.phoneWa;
      const phone = normalizePhone(recipientPhone);
      if (!phone) {
        skipped++;
        if (eventType === 'announcement' && recipient?.userId) {
          deliveryResults.push({ userId: recipient.userId, status: 'skipped' });
        }
        continue;
      }

      const text = eventType === 'wa_reminder'
        ? [
            `Pengingat TaQue untuk ${recipient.personName || 'Anda'}:`,
            `Tagihan *${recipient.title || 'tagihan'}* masih tersisa ${rupiah(recipient.remainingAmount)}.`,
            `Jatuh tempo: ${dateId(recipient.dueDate)}.`,
            'Jika sudah membayar, silakan abaikan pesan ini.'
          ].join('\n')
        : eventType === 'recurring_reminder'
          ? [
              `Pengingat TaQue untuk ${recipient.name || 'Sobat TaQue'}:`,
              `Tagihan rutin *${recipient.title || recipient.category || 'tagihan'}* dijadwalkan hari ini.`,
              `Perkiraan nominal: ${rupiah(recipient.amount)}.`,
              'Jangan lupa cek tagihan sebelum membayar.'
            ].join('\n')
        : eventType === 'weekly_recap'
          ? [
              `Rekap TaQue minggu lalu, ${recipient.name || 'Sobat TaQue'}:`,
              `Total pengeluaran ${rupiah(recipient.weeklyExpense)}.`,
              `Kategori terboros: *${recipient.topCategory || 'Belum ada'}* (${rupiah(recipient.topCategoryExpense)}; minggu sebelumnya ${rupiah(recipient.previousCategoryExpense)}).`,
              `Sisa anggaran mingguan ${rupiah(recipient.weeklyBudgetRemaining)}.`,
              `Streak mencatat transaksi: ${Number(recipient.streakCount || 0)} hari.`
            ].join('\n')
        : eventType === 'welcome'
          ? [
              `Halo ${recipient.name || 'Sobat TaQue'}! Selamat datang di *TaQue* — asisten keuanganmu yang terhubung dengan *Dyna*.`,
              '',
              'Di sini kamu bisa mencatat transaksi pakai bahasa santai (misalnya *"tgl 8 beli baso 15k"*), mengatur target, dan memantau rekap tanpa ribet.',
              '',
              '*Perintah Target*',
              '',
              '- `!target tambah <isi> | <tenggat>` — tambah target baru',
              '- `!target list` — lihat daftar target aktif',
              '- `!target selesai <nomor/ID>` — tandai target selesai',
              '- `!target hapus <nomor/ID>` — hapus target',
              '',
              '*Laporan & Evaluasi*',
              '',
              '- `!evaluasi` — cek progres target dan tugas',
              '- `!rekap hari|bulan|akhir-bulan|YYYY-MM` — rekap target sesuai periode',
              '- `!taque rekap` — ambil rekap keuangan',
              '',
              '*Kontrol Obrolan*',
              '',
              '- `!reset` — hapus memori obrolan bot saja (data keuangan tidak terhapus)',
              '',
              `Buka dashboard web di ${payload.dashboardUrl.replace(/\/+$/, '')}.`
            ].join('\n')
          : eventType === 'announcement'
            ? [`Halo ${recipient.name || 'Sobat TaQue'}!`, '', payload.message.trim()].join('\n')
          : [
            `Rekap TaQue hari ini, ${recipient.name || 'Sobat TaQue'}:`,
            `Pemasukan ${rupiah(recipient.income)} · Pengeluaran ${rupiah(recipient.expense)}.`,
            `Saldo dompet ${rupiah(recipient.walletBalance)}.`
          ].join('\n');

      try {
        const jid = await resolveRecipientJid(socket, phone);
        await socket.sendMessage(jid, {
          text,
          ...(eventType === 'welcome' ? { linkPreview: null } : {}),
        });
        sent++;
        if (eventType === 'announcement' && recipient?.userId) {
          deliveryResults.push({ userId: recipient.userId, status: 'sent' });
        }
      } catch (error) {
        failed++;
        if (eventType === 'announcement' && recipient?.userId) {
          deliveryResults.push({
            userId: recipient.userId,
            status: 'failed',
            reason: getConnectionState && getConnectionState() !== 'open'
              ? 'bot_disconnected'
              : getAnnouncementFailureReason(error),
          });
        }
        const recipientId = eventType === 'announcement' && recipient?.userId ? ` user=${recipient.userId}` : '';
        const errorDetails = error instanceof Error
          ? {
              message: error.message,
              code: error.code,
              statusCode: error.output?.statusCode,
              responseError: error.output?.payload?.error,
              stack: error.stack,
            }
          : { message: String(error) };
        console.error(`[TaQue Webhook] Pengiriman ${eventType}${recipientId} gagal: ${JSON.stringify(errorDetails)}`);
      }
    }

    sendJson(response, failed ? 502 : 200, {
      ok: failed === 0,
      sent,
      skipped,
      failed,
      ...(eventType === 'announcement' ? { results: deliveryResults } : {}),
    });
  });
}

function startTaqueWebhookServer({ getSocket, port = Number(process.env.BOT_WEBHOOK_PORT || 3100) }) {
  const server = createTaqueWebhookServer({
    getSocket,
    secret: process.env.TAQUE_WEBHOOK_SECRET?.trim()
  });
  server.on('error', (error) => {
    console.error('[TaQue Webhook] Server gagal:', error.message);
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`[TaQue Webhook] Mendengarkan di 127.0.0.1:${port}/webhook`);
  });
  return server;
}

module.exports = { createTaqueWebhookServer, isAuthorized, normalizePhone, startTaqueWebhookServer };
