require('dotenv').config();
const fs = require('fs');
const path = require('path');
const Pepesan = require('pepesan');
const { fetchLatestBaileysVersion, downloadMediaMessage } = require('@whiskeysockets/baileys');
const QRCode = require('qrcode');
const router = require('./router');
const { createQrPreviewServer } = require('./src/services/qrPreview');
const {
  normalizeSenderId,
  extractTextFromMessageInfo,
  isBotMentioned,
  stripGroupTrigger,
  processIncomingMessage
} = require('./src/services/botHandler');
const { startSchedulers } = require('./src/services/scheduler');
const { startTaqueWebhookServer } = require('./src/services/taqueWebhook');

const { ALLOWED_NUMBERS } = process.env;
const BOT_PROFILE_NAME = 'Dyna BOT Taque';
const QR_IMAGE_PATH = path.join(process.cwd(), 'qr.png');
const QR_PREVIEW_PORT = Number(process.env.QR_PREVIEW_PORT || 3102);
const qrPreview = createQrPreviewServer({ port: QR_PREVIEW_PORT });

qrPreview.listen()
  .then((address) =>
    console.log(`[QR Preview] Siap di http://127.0.0.1:${address.port} (akses melalui SSH tunnel saja).`)
  )
  .catch((error) => console.error('[QR Preview] Gagal membuka server lokal:', error.message));

async function removeQrImage() {
  try {
    await fs.promises.unlink(QR_IMAGE_PATH);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.error('[QR] Gagal menghapus gambar QR lama:', error.message);
    }
  }
}

(async () => {
  let pepesanInstance = null;
  let schedulerHandle = null;
  let profileUpdated = false;

  let waVersion;
  try {
    const latest = await fetchLatestBaileysVersion();
    waVersion = latest.version;
    console.log(`[WhatsApp] Menggunakan versi WA Web terbaru: ${waVersion.join('.')}`);
  } catch (error) {
    console.warn('[WhatsApp] Gagal mengambil versi terbaru, pakai default:', error.message);
  }

  const allowedList = ALLOWED_NUMBERS
    ? ALLOWED_NUMBERS.split(',').map((n) => n.trim()).filter(Boolean)
    : [];

  const config = {
    ...(allowedList.length ? { allowedNumbers: allowedList } : {}),
    browserName: 'Dyna Bot Serbaguna',
    server: {
      port: Number(process.env.BOT_SERVER_PORT || 3101),
      authKey: process.env.TAQUE_WEBHOOK_SECRET?.trim()
    },
    ...(waVersion ? { version: waVersion } : {}),
    printQRInTerminal: false,
    typingBeforeReply: true,
    onQR: async (_clientId, state) => {
      if (!state?.qr) return;
      try {
        qrPreview.clear();
        const qrImage = await QRCode.toBuffer(state.qr, {
          type: 'png',
          width: 600,
          margin: 4,
          errorCorrectionLevel: 'Q'
        });
        qrPreview.setImage(qrImage);
        await fs.promises.writeFile(QR_IMAGE_PATH, qrImage, { mode: 0o600 });
        await fs.promises.chmod(QR_IMAGE_PATH, 0o600);
        console.log(`[QR] QR terbaru tersedia melalui preview privat di http://127.0.0.1:${QR_PREVIEW_PORT}.`);
      } catch (error) {
        qrPreview.clear();
        console.error('[QR Error]', error.message);
      }
    },
    onOpen: async (clientId) => {
      qrPreview.clear();
      await removeQrImage();
      console.log('[WhatsApp] Koneksi berhasil.');

      if (!schedulerHandle && pepesanInstance) {
        schedulerHandle = startSchedulers(pepesanInstance);
      }

      if (!profileUpdated && pepesanInstance) {
        profileUpdated = true;
        const sock = pepesanInstance.socks.get(clientId || 'default');
        const profileRelPath = process.env.BOT_PROFILE_PICTURE || 'assets/profile.jpg';
        const profilePath = path.isAbsolute(profileRelPath)
          ? profileRelPath
          : path.join(process.cwd(), profileRelPath);

        if (sock?.updateProfileName) {
          try {
            await sock.updateProfileName(BOT_PROFILE_NAME);
            console.log(`[Profile] Nama bot berhasil diperbarui menjadi "${BOT_PROFILE_NAME}"`);
          } catch (error) {
            console.error('[Profile] Gagal memperbarui nama bot:', error.message);
          }
        }

        if (sock?.user?.id && sock?.updateProfilePicture && fs.existsSync(profilePath)) {
          const tryUpdateProfile = async (attempt = 1) => {
            try {
              const botNumber = normalizeSenderId(sock.user.id);
              const botJid = `${botNumber}@s.whatsapp.net`;
              await sock.updateProfilePicture(botJid, fs.readFileSync(profilePath));
              console.log(`[Profile] Foto profil bot berhasil diperbarui dari ${profileRelPath}`);
            } catch (error) {
              if (attempt < 2 && /timed out/i.test(error.message)) {
                setTimeout(() => tryUpdateProfile(attempt + 1), 5000);
                return;
              }
              console.error(
                '[Profile] Gagal memperbarui foto profil otomatis:',
                error.message,
                '(Anda bisa pasang langsung assets/profile.jpg dari HP di akun WhatsApp bot)'
              );
            }
          };

          // Tunggu 5 detik setelah koneksi terbuka agar tidak bentrok dengan init queries Baileys
          setTimeout(() => tryUpdateProfile(1), 5000);
        }
      }
    },
    onMessage: async (clientId, messageInfo) => {
      try {
        if (!messageInfo || messageInfo.key?.fromMe) return;

        const chatJid = messageInfo.key?.remoteJid || '';
        if (!chatJid || chatJid.includes('status@broadcast')) return;

        const sock = pepesanInstance?.socks?.get(clientId);
        const rawText = extractTextFromMessageInfo(messageInfo);
        const imageMessage = messageInfo.message?.imageMessage;
        if (!rawText && !imageMessage) return;

        const isGroup = chatJid.endsWith('@g.us');
        if (isGroup) {
          const hasAiPrefix = /^!ai\s+/i.test(rawText);
          const mentioned = isBotMentioned(messageInfo, sock);
          if (!hasAiPrefix && !mentioned) return;
        }

        const rawSenderJid = isGroup
          ? messageInfo.key?.participantAlt || messageInfo.key?.participant || chatJid
          : messageInfo.key?.remoteJidAlt || messageInfo.key?.senderPn || chatJid;
        const replyJid = isGroup
          ? chatJid
          : messageInfo.key?.remoteJidAlt || messageInfo.key?.senderPn || chatJid;
        const senderId = normalizeSenderId(rawSenderJid);

        const rawPushName = (messageInfo.pushName || '').trim();
        const senderName = /[a-zA-Z0-9]/.test(rawPushName) ? rawPushName : '';
        const cleanText = isGroup ? stripGroupTrigger(rawText, sock) : rawText;
        let receiptImage;
        let receiptError = '';
        if (imageMessage) {
          const mimeType = imageMessage.mimetype;
          if (Number(imageMessage.fileLength || 0) > 5 * 1024 * 1024) {
            receiptError = 'Ukuran foto struk maksimal 5 MB.';
          } else if (!['image/jpeg', 'image/png', 'image/webp'].includes(mimeType)) {
            receiptError = 'Format foto struk harus JPG, PNG, atau WEBP.';
          } else {
            try {
              const bytes = await downloadMediaMessage(messageInfo, 'buffer', {});
              if (bytes.length > 5 * 1024 * 1024) {
                receiptError = 'Ukuran foto struk maksimal 5 MB.';
              } else {
                receiptImage = { bytes, mimeType };
              }
            } catch (error) {
              console.error('[WhatsApp Media] Gagal mengunduh foto struk:', error.message);
              receiptError = 'Foto struk belum bisa diunduh. Coba kirim ulang fotonya.';
            }
          }
        }

        console.log(`[WhatsApp Masuk] pesan diterima (${isGroup ? 'grup' : 'pribadi'}).`);

        await processIncomingMessage({
          senderId,
          senderName,
          chatJid: replyJid,
          text: cleanText,
          receiptImage,
          receiptError,
          setTyping: async (isTyping) => {
            if (!sock?.sendPresenceUpdate) return;
            try {
              await sock.sendPresenceUpdate(isTyping ? 'composing' : 'paused', replyJid);
            } catch (_) {
              // Abaikan error presence
            }
          },
          reply: async (responseText) => {
            if (!sock?.sendMessage) return;
            try {
              const sent = await sock.sendMessage(chatJid, { text: responseText }, { quoted: messageInfo });
              console.log('[WhatsApp Balas] pesan terkirim.');
            } catch (primaryErr) {
              if (replyJid && replyJid !== chatJid) {
                const sent = await sock.sendMessage(replyJid, { text: responseText });
                console.log('[WhatsApp Balas Fallback] pesan terkirim.');
                return;
              }
              throw primaryErr;
            }
          }
        });
      } catch (error) {
        console.error('[Group Message Error]', error.message);
      }
    }
  };

  pepesanInstance = Pepesan.init(router, config);
  startTaqueWebhookServer({
    getSocket: () => pepesanInstance?.socks?.get('default'),
    getConnectionState: () => pepesanInstance?.connectionStates?.get('default')?.connection
  });
  await removeQrImage();
  await pepesanInstance.connect();
})();
