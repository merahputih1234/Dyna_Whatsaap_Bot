const { Controller } = require('pepesan');
const { normalizeSenderId, processIncomingMessage } = require('../src/services/botHandler');

module.exports = class BotController extends Controller {
  async handleIncoming(request) {
    const chatJid = request?.jid || '';
    if (!chatJid || chatJid.includes('@g.us') || chatJid.includes('status@broadcast')) {
      return;
    }

    const text = (request?.text || '').trim();
    if (!text) {
      return;
    }

    const senderId = normalizeSenderId(chatJid);
    const sock = this.handler?.socket;

    await processIncomingMessage({
      senderId,
      chatJid,
      text,
      setTyping: async (isTyping) => {
        if (!sock?.sendPresenceUpdate) return;
        try {
          await sock.sendPresenceUpdate(isTyping ? 'composing' : 'paused', chatJid);
        } catch (_) {
          // Abaikan error presence agar tidak menggagalkan balasan utama
        }
      },
      reply: async (responseText) => {
        await this.reply(responseText);
      }
    });
  }
};
