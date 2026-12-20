const PENDING_TTL_MS = 10 * 60 * 1000;
const pendingTransactions = new Map();
const pendingReceipts = new Map();

function formatRupiah(amount) {
  return `Rp ${Number(amount || 0).toLocaleString('id-ID')}`;
}

function formatDate(value) {
  return new Date(value).toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Jakarta'
  });
}

function getWibDateKey(date = new Date()) {
  const shifted = new Date(date.getTime() + 7 * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}

function parseDateKey(value) {
  const isoMatch = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const localMatch = value.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  const parts = isoMatch
    ? [Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3])]
    : localMatch
      ? [Number(localMatch[3]), Number(localMatch[2]), Number(localMatch[1])]
      : null;
  if (!parts) return null;

  const [year, month, day] = parts;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) {
    return null;
  }
  return date.toISOString().slice(0, 10);
}

function parseIndonesianAmount(value, unit = '') {
  const separators = [...value.matchAll(/[.,]/g)];
  let normalized = value;

  if (separators.length > 1) {
    const groups = value.split(/[.,]/);
    if (groups.slice(1).every((group) => group.length === 3)) {
      normalized = groups.join('');
    } else {
      const lastSeparator = Math.max(value.lastIndexOf('.'), value.lastIndexOf(','));
      const fraction = value.slice(lastSeparator + 1);
      const usesBothSeparators = value.includes('.') && value.includes(',');
      if (!usesBothSeparators || fraction.length > 2) return null;
      normalized = `${value.slice(0, lastSeparator).replace(/[.,]/g, '')}.${fraction}`;
    }
  } else if (separators.length === 1) {
    const [whole, fraction] = value.split(/[.,]/);
    normalized = fraction.length === 3 ? `${whole}${fraction}` : `${whole}.${fraction}`;
  }

  const multiplier = {
    rb: 1000,
    ribu: 1000,
    k: 1000,
    jt: 1000000,
    juta: 1000000,
  }[unit.toLowerCase()] || 1;
  const amount = Math.round(Number(normalized) * multiplier);
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

function getTransactionCategory(type, description) {
  const text = description.toLowerCase();
  if (type === 'INCOME') {
    if (/\b(gaji|gajian|salary)\b/.test(text)) return 'Gaji';
    if (/\b(bonus|komisi)\b/.test(text)) return 'Bonus';
    return 'Pemasukan';
  }

  const categories = [
    ['Makanan', /\b(makan|minum|bakso|baso|kopi|ngopi|jajan|restoran|warung)\b/],
    ['Transportasi', /\b(bensin|transport|ojek|grab|gojek|parkir|tol)\b/],
    ['Tagihan', /\b(tagihan|listrik|internet|wifi|air)\b/],
    ['Belanja', /\b(belanja|baju|sepatu|marketplace)\b/],
    ['Kesehatan', /\b(obat|dokter|klinik|rumah sakit)\b/],
    ['Pendidikan', /\b(sekolah|kuliah|buku|kursus)\b/],
  ];
  return categories.find(([, pattern]) => pattern.test(text))?.[0] || 'Lainnya';
}

function normalizeDirectTransactionMessage(message, now) {
  const text = message.trim().replace(/\s+/g, ' ');
  if (/^catat\b/i.test(text)) return text;
  const datedExpenseMatch = text.match(/^(?:tgl|tanggal)\s+(\d{1,2})\s+(.+?)\s+((?:rp\.?\s*)?\d[\d.,]*(?:\s*(?:ribu|rb|k|juta|jt))?(?:\s*rupiah)?)$/i);
  if (datedExpenseMatch) {
    const [, dayText, description, amount] = datedExpenseMatch;
    const [yearText, monthText, todayText] = getWibDateKey(now).split('-');
    let year = Number(yearText);
    let month = Number(monthText);
    const day = Number(dayText);
    if (day > Number(todayText)) month -= 1;
    if (month === 0) {
      month = 12;
      year -= 1;
    }
    const date = `${year}-${String(month).padStart(2, '0')}-${dayText.padStart(2, '0')}`;
    return `catat pengeluaran ${date} ${description} ${amount}`;
  }

  if (/^(?:pendapatan|pemasukan)\b/i.test(text)) return `catat pemasukan ${text}`;
  if (/^pengeluaran\b/i.test(text)) {
    return `catat pengeluaran ${text.replace(/^pengeluaran\s*/i, '')}`;
  }
  if (/^(?:(?:buat\s+)?beli|bayar|belanja)\b/i.test(text)) {
    return `catat pengeluaran ${text}`;
  }

  const incomeMatch = text.match(/^(?:tambah|masukkan|masukin)\s+(\d[\d.,]*(?:\s*(?:ribu|rb|k|juta|jt))?)\s+dari\s+(.+)$/i);
  if (incomeMatch && /\b(?:gaji|gajian|pendapatan|pemasukan)\b/i.test(incomeMatch[2])) {
    return `catat pemasukan ${incomeMatch[2]} ${incomeMatch[1]}`;
  }

  return text;
}

function parseDirectTransaction(message, now = new Date(), defaultType) {
  const normalizedMessage = normalizeDirectTransactionMessage(message, now);
  const commandMatch = normalizedMessage.match(/^catat(?:\s+(pengeluaran|pemasukan))?(?=\s|$)/i);
  const amountMatch = normalizedMessage.match(/(?:^|\s)(?:rp\.?\s*)?(\d[\d.,]*)(?:\s*(ribu|rb|k|juta|jt))?(?:\s*(?:rupiah))?\s*$/i);
  if (!amountMatch) return null;

  const amount = parseIndonesianAmount(amountMatch[1], amountMatch[2] || '');
  if (!amount) return null;

  const descriptionBeforeAmount = normalizedMessage.slice(0, amountMatch.index).trim();
  const incomeIntent = /\b(gaji|gajian|pemasukan|pendapatan|bonus|komisi|honor|terima|menerima|dapat|dapet|penjualan)\b/i.test(descriptionBeforeAmount);
  const expenseIntent = /\b(pengeluaran|ngopi|kopi|makan|minum|jajan|beli|belanja|bayar|bensin|parkir|transport|tagihan|listrik|internet|obat|dokter)\b/i.test(descriptionBeforeAmount);
  if (!commandMatch && !defaultType && incomeIntent === expenseIntent) return null;
  if (commandMatch && !commandMatch[1] && !defaultType && incomeIntent === expenseIntent) return null;

  const type = commandMatch?.[1]
    ? commandMatch[1].toLowerCase() === 'pemasukan' ? 'INCOME' : 'EXPENSE'
    : defaultType || (incomeIntent ? 'INCOME' : 'EXPENSE');
  const dateMatch = normalizedMessage.match(/\b(\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{4})\b/);
  const explicitDate = dateMatch ? parseDateKey(dateMatch[1]) : null;
  if (dateMatch && !explicitDate) return null;

  const date = explicitDate
    || (/\bkemarin\b/i.test(normalizedMessage)
      ? getWibDateKey(new Date(now.getTime() - 24 * 60 * 60 * 1000))
      : /\bbesok\b/i.test(normalizedMessage)
        ? getWibDateKey(new Date(now.getTime() + 24 * 60 * 60 * 1000))
        : getWibDateKey(now));
  const description = normalizedMessage
    .slice(commandMatch ? commandMatch[0].length : 0, amountMatch.index)
    .replace(/^(?:pengeluaran|pemasukan|pendapatan)\s+/i, '')
    .replace(/\b(?:hari ini|kemarin|besok)\b/gi, ' ')
    .replace(/\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[/-]\d{1,2}[/-]\d{4}\b/g, ' ')
    .replace(/^(?:sebesar|sebanyak|untuk)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!description) return null;

  return {
    type,
    amount,
    date,
    category: getTransactionCategory(type, description),
    description,
  };
}

function isTransactionIntent(message) {
  const text = String(message || '').trim();
  const amounts = text.match(/\d[\d.,]*(?:\s*(?:ribu|rb|k|juta|jt|rupiah))?/gi) || [];
  const hasAmount = amounts.length === 1
    || (amounts.length === 0 && /\b(?:ribu|rb|juta|rupiah)\b/i.test(text));
  const hasReportContext = /\b(laporan|rekap|evaluasi|ringkasan|rangkuman|total|saldo|cek)\b/i.test(text);
  const hasTransactionLanguage = /\b(catat|pengeluaran|pemasukan|pendapatan|gaji|gajian|bonus|komisi|honor|terima|menerima|dapat|dapet|penjualan|ngopi|kopi|makan|minum|jajan|beli|belanja|bayar|bensin|parkir|transport|tagihan|listrik|internet|obat|dokter)\b/i.test(text);
  return hasAmount && hasTransactionLanguage && !hasReportContext;
}

async function requestTaque(senderId, action, data = {}, timeoutMs = 10000) {
  const baseUrl = process.env.TAQUE_API_URL?.trim();
  const secret = process.env.TAQUE_WEBHOOK_SECRET?.trim();
  if (!baseUrl || !secret) {
    throw new Error('Integrasi TaQue belum dikonfigurasi di .env bot.');
  }

  const endpoint = new URL('/api/webhooks/wa-bot', baseUrl);
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-webhook-secret': secret
    },
    body: JSON.stringify({ action, senderId, ...data }),
    signal: AbortSignal.timeout(timeoutMs)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(result.error || `TaQue merespons dengan status ${response.status}.`);
  }
  return result;
}

function isGeminiQuotaError(error) {
  return /(?:\b429\b|quota|rate.?limit|resource[_\s-]*exhausted|too many requests)/i.test(
    error instanceof Error ? error.message : String(error || '')
  );
}

function friendlyTaqueError(error) {
  const message = error instanceof Error ? error.message : 'TaQue belum bisa dihubungi. Coba lagi sebentar.';
  if (/Nomor WhatsApp ini tidak diizinkan/.test(message)) {
    return `${message}\nDaftarkan akun di web TaQue, lalu tautkan nomor ini dari Profil → WhatsApp Dyna.`;
  }
  return message;
}

async function recordDirectTransaction(senderId, message) {
  try {
    const profile = await requestTaque(senderId, 'profile');
    const accountName = String(profile.name || '').trim();
    let transaction = parseDirectTransaction(message);
    if (!transaction) {
      try {
        const parsed = await requestTaque(senderId, 'parse_transaction', { message });
        transaction = parsed.transaction;
      } catch (error) {
        if (isGeminiQuotaError(error)) {
          return 'Kuota Gemini sedang habis, jadi transaksi ini belum disimpan. Gunakan format offline: `catat pengeluaran makan bakso 24000` atau `catat pemasukan gaji 5000000`.';
        }
        throw error;
      }
    }
    if (!transaction) {
      throw new Error('TaQue tidak memberikan data transaksi yang valid.');
    }

    const result = await requestTaque(senderId, 'record_transaction', { transaction });
    if (!result.transaction) {
      throw new Error('TaQue tidak mengonfirmasi penyimpanan transaksi.');
    }

    const savedTransaction = result.transaction;
    const confirmation = `Transaksi tersimpan di TaQue: ${savedTransaction.type === 'INCOME' ? 'pemasukan' : 'pengeluaran'} ${formatRupiah(savedTransaction.amount)} untuk ${savedTransaction.category}.`;
    return accountName ? `${accountName}, ${confirmation[0].toLowerCase()}${confirmation.slice(1)}` : confirmation;
  } catch (error) {
    console.error('[TaQue Integration] pencatatan langsung gagal:', error instanceof Error ? error.message : 'unknown error');
    return friendlyTaqueError(error);
  }
}

function findReceiptAsset(assets, providerCode) {
  const matches = providerCode ? assets.filter((asset) => asset.providerCode === providerCode) : [];
  return matches.length === 1 ? matches[0] : null;
}

function getReceiptPreview(receipt, assets) {
  const sourceProvider = receipt.paymentProviderCode || receipt.sourceProviderCode;
  const destinationProvider = receipt.destinationProviderCode;
  const sourceAsset = findReceiptAsset(assets, sourceProvider);
  const destinationAsset = findReceiptAsset(assets, destinationProvider);
  const receiptTypes = {
    PURCHASE: 'Pembelian',
    ATM_WITHDRAWAL: 'Tarik tunai ATM',
    ATM_DEPOSIT: 'Setor tunai ATM',
    ASSET_TRANSFER: 'Transfer antar rekening',
    EWALLET_TOP_UP: 'Isi saldo e-wallet',
    INCOMING_TRANSFER: 'Transfer masuk',
    UNKNOWN: 'Jenis transaksi belum dikenali',
  };
  const needsTwoAssets = receipt.receiptType === 'ASSET_TRANSFER' || receipt.receiptType === 'EWALLET_TOP_UP';
  const assetLabel = sourceAsset && destinationAsset
    ? `Akun: ${sourceAsset.name} → ${destinationAsset.name}`
    : sourceAsset
      ? `Akun: ${sourceAsset.name}`
      : destinationAsset
        ? `Akun: ${destinationAsset.name}`
        : 'Akun belum dapat dicocokkan secara unik dengan aset terdaftar';
  const selectionHint = needsTwoAssets
    ? 'Jika akun tidak cocok, pilih dengan `!taque akun Nama Rekening ke Nama E-wallet`.'
    : 'Jika akun tidak cocok, pilih dengan `!taque akun Nama Aset`.';
  return [
    '*Draf hasil baca struk — belum disimpan*',
    `Jenis: ${receiptTypes[receipt.receiptType] || receiptTypes.UNKNOWN}`,
    `Nominal: ${receipt.amount ? formatRupiah(receipt.amount) : 'tidak terbaca'}`,
    `Tanggal: ${receipt.transaction_date || getWibDateKey()}`,
    `Keterangan: ${receipt.merchant || receipt.suggested_category || 'Transaksi'}`,
    assetLabel,
    `Keyakinan baca: ${Math.round(receipt.confidence * 100)}%`,
    '',
    selectionHint,
    'Periksa detailnya. Kirim `!taque simpan` untuk menyimpan atau `!taque batal` untuk membatalkan.',
  ].join('\n');
}

function selectReceiptAssets(senderId, selection) {
  const pending = pendingReceipts.get(senderId);
  if (!pending || pending.expiresAt < Date.now()) {
    pendingReceipts.delete(senderId);
    return 'Tidak ada draf struk yang menunggu pilihan akun.';
  }
  const transfer = pending.receipt.receiptType === 'ASSET_TRANSFER' || pending.receipt.receiptType === 'EWALLET_TOP_UP';
  const names = transfer ? selection.split(/\s+ke\s+/i) : [selection];
  if (transfer && names.length !== 2) {
    return 'Untuk transfer, gunakan format `!taque akun Nama Rekening Sumber ke Nama Rekening Tujuan`.';
  }
  const selectedAssets = names.map((name) =>
    pending.assets.find((asset) => asset.name.toLocaleLowerCase('id-ID') === name.trim().toLocaleLowerCase('id-ID')),
  );
  if (selectedAssets.some((asset) => !asset)) {
    return 'Nama aset tidak ditemukan. Gunakan nama persis seperti yang tercantum di Dompet TaQue.';
  }
  if (transfer) {
    if (selectedAssets[0].id === selectedAssets[1].id) return 'Pilih dua aset yang berbeda.';
    pending.sourceAsset = selectedAssets[0];
    pending.destinationAsset = selectedAssets[1];
  } else if (pending.receipt.receiptType === 'PURCHASE' || pending.receipt.receiptType === 'ATM_WITHDRAWAL') {
    pending.sourceAsset = selectedAssets[0];
  } else {
    pending.destinationAsset = selectedAssets[0];
  }
  return `Akun struk dipilih: ${selectedAssets.map((asset) => asset.name).join(' → ')}. Kirim \`!taque simpan\` untuk mengonfirmasi.`;
}

async function prepareReceipt(senderId, receiptImage) {
  try {
    if (!receiptImage || !Buffer.isBuffer(receiptImage.bytes)) {
      throw new Error('Foto struk tidak tersedia.');
    }
    if (receiptImage.bytes.length > 5 * 1024 * 1024) {
      throw new Error('Ukuran foto struk maksimal 5 MB.');
    }
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(receiptImage.mimeType)) {
      throw new Error('Format foto harus JPG, PNG, atau WEBP.');
    }

    const [parsed, assetResult] = await Promise.all([
      requestTaque(senderId, 'parse_receipt', {
        receipt: {
          mimeType: receiptImage.mimeType,
          imageBase64: receiptImage.bytes.toString('base64'),
        },
      }, 45000),
      requestTaque(senderId, 'asset_summary'),
    ]);
    if (!parsed.receipt) throw new Error('TaQue belum memberikan hasil pembacaan struk.');
    const pending = {
      receipt: parsed.receipt,
      assets: assetResult.assets || [],
      sourceAsset: findReceiptAsset(assetResult.assets || [], parsed.receipt.paymentProviderCode || parsed.receipt.sourceProviderCode),
      destinationAsset: findReceiptAsset(assetResult.assets || [], parsed.receipt.destinationProviderCode),
      expiresAt: Date.now() + PENDING_TTL_MS,
    };
    pendingReceipts.set(senderId, pending);
    return getReceiptPreview(pending.receipt, pending.assets);
  } catch (error) {
    console.error('[TaQue Integration] pembacaan struk gagal:', error instanceof Error ? error.message : 'unknown error');
    return friendlyTaqueError(error);
  }
}

async function savePendingReceipt(senderId) {
  const pending = pendingReceipts.get(senderId);
  if (!pending || pending.expiresAt < Date.now()) {
    pendingReceipts.delete(senderId);
    return 'Tidak ada draf struk yang menunggu konfirmasi. Kirim foto struk dulu, ya.';
  }

  const { receipt, assets } = pending;
  if (!receipt.amount || !Number.isFinite(receipt.amount)) {
    return 'Nominal struk belum terbaca dengan yakin. Catat transaksi secara manual lewat TaQue.';
  }

  const date = receipt.transaction_date || getWibDateKey();
  const note = receipt.merchant || receipt.suggested_category || 'Transaksi dari struk';
  let result;
  if (receipt.receiptType === 'PURCHASE' || receipt.receiptType === 'INCOMING_TRANSFER') {
    const providerCode = receipt.receiptType === 'PURCHASE'
      ? receipt.paymentProviderCode
      : receipt.destinationProviderCode;
    const asset = pending.sourceAsset && receipt.receiptType === 'PURCHASE'
      ? pending.sourceAsset
      : pending.destinationAsset && receipt.receiptType === 'INCOMING_TRANSFER'
        ? pending.destinationAsset
        : findReceiptAsset(assets, providerCode);
    if (!asset) return 'Akun pada struk belum cocok. Pilih dengan `!taque akun Nama Aset` sebelum menyimpan.';
    result = await requestTaque(senderId, 'record_account_transaction', {
      assetId: asset.id,
      accountTransaction: {
        type: receipt.receiptType === 'PURCHASE' ? 'EXPENSE' : 'INCOME',
        amount: receipt.amount,
        date,
        category: receipt.receiptType === 'PURCHASE' ? receipt.suggested_category : 'Transfer masuk',
        description: note,
      },
    });
  } else if (receipt.receiptType === 'ATM_WITHDRAWAL' || receipt.receiptType === 'ATM_DEPOSIT') {
    const providerCode = receipt.receiptType === 'ATM_WITHDRAWAL'
      ? receipt.sourceProviderCode
      : receipt.destinationProviderCode;
    const asset = receipt.receiptType === 'ATM_WITHDRAWAL'
      ? pending.sourceAsset || findReceiptAsset(assets, providerCode)
      : pending.destinationAsset || findReceiptAsset(assets, providerCode);
    if (!asset) return 'Rekening pada struk belum cocok. Pilih dengan `!taque akun Nama Aset` sebelum menyimpan.';
    result = await requestTaque(senderId, 'transfer_wallet_asset', {
      assetId: asset.id,
      assetTransfer: {
        type: receipt.receiptType === 'ATM_WITHDRAWAL' ? 'WITHDRAW' : 'DEPOSIT',
        amount: receipt.amount,
        date,
        notes: note,
      },
    });
  } else if (receipt.receiptType === 'ASSET_TRANSFER' || receipt.receiptType === 'EWALLET_TOP_UP') {
    const fromAsset = pending.sourceAsset || findReceiptAsset(assets, receipt.sourceProviderCode);
    const toAsset = pending.destinationAsset || findReceiptAsset(assets, receipt.destinationProviderCode);
    if (!fromAsset || !toAsset) return 'Rekening sumber atau tujuan belum cocok. Pilih dengan `!taque akun Nama Sumber ke Nama Tujuan` sebelum menyimpan.';
    result = await requestTaque(senderId, 'transfer_assets', {
      assetToAsset: {
        fromAssetId: fromAsset.id,
        toAssetId: toAsset.id,
        amount: receipt.amount,
        date,
        notes: note,
      },
    });
  } else {
    return 'Jenis transaksi belum dikenali. Catat transaksi secara manual di TaQue agar saldonya tidak keliru.';
  }

  if (!result.ok) throw new Error('TaQue belum mengonfirmasi penyimpanan draf struk.');
  pendingReceipts.delete(senderId);
  return `Struk sudah dikonfirmasi dan dicatat di TaQue: ${formatRupiah(receipt.amount)} · ${note}.`;
}

function helpText(name = '') {
  return [
    name ? `*Hai ${name}, shortcut TaQue yang bisa kamu pakai:*` : '*Shortcut TaQue*',
    'Kamu bisa langsung kirim shortcut ini:',
    '• `menu taque` — tampilkan daftar shortcut (khusus nomor tertaut ke akun web TaQue)',
    '• `kirim rekap` atau `cek saldo`',
    '• `cek saldo bank/e-wallet` atau `!taque aset`',
    '• `cek tabungan`',
    '• `cek tagihan`',
    '• `catat pengeluaran makan bakso 24000`',
    '• `catat pemasukan gaji 200000`',
    '',
    'Atau gunakan perintah lengkap:',
    '• `!taque rekap` — ringkasan pemasukan dan pengeluaran hari ini',
    '• `!taque tabungan` — lihat progres target',
    '• `!taque aset` — lihat saldo rekening dan e-wallet',
    '• `!taque tagihan` — lihat utang dan piutang yang belum lunas',
    '• `!taque catat makan siang 25 ribu` — siapkan transaksi untuk diperiksa',
    '• `!taque simpan` — simpan transaksi yang sudah diperiksa',
    '• `!taque batal` — batalkan transaksi yang disiapkan'
  ].join('\n');
}

async function handleTaqueCommand(senderId, argsText, senderName = '') {
  const [command = '', ...rest] = String(argsText || '').trim().split(/\s+/);
  const args = rest.join(' ').trim();
  const action = command.toLowerCase();

  try {
    const profile = await requestTaque(senderId, 'profile');
    const registeredName = String(profile.name || '').trim() || senderName;
    const greeting = registeredName ? `${registeredName}, ` : '';

    if (!action || action === 'bantuan' || action === 'help') return helpText(registeredName);

    if (action === 'aset' || action === 'asset' || action === 'rekening') {
      const data = await requestTaque(senderId, 'asset_summary');
      return data.answer || `${greeting}belum ada saldo rekening atau e-wallet yang tercatat di TaQue.`;
    }

    if (action === 'struk' || action === 'struk-batal') {
      return 'Kirim foto struk langsung ke chat ini. Dyna akan menampilkan draf untuk diperiksa sebelum disimpan.';
    }

    if (action === 'akun') {
      return selectReceiptAssets(senderId, args);
    }

    if (action === 'rekap') {
      const data = await requestTaque(senderId, 'recap_today');
      return [
        `*Rekap keuangan hari ini, ${registeredName || 'Sobat TaQue'}*`,
        `Pemasukan: ${formatRupiah(data.income)}`,
        `Pengeluaran: ${formatRupiah(data.expense)}`,
        `Saldo dompet: ${formatRupiah(data.walletBalance)}`,
        `Transaksi hari ini: ${data.transactions.length}`
      ].join('\n');
    }

    if (action === 'tabungan') {
      const data = await requestTaque(senderId, 'savings_schedule');
      if (!data.goals.length) return `${greeting}belum ada target tabungan di TaQue.`;
      return [
        `*Target tabungan TaQue · ${registeredName || 'Sobat TaQue'}*`,
        ...data.goals.map((goal, index) => {
          const progress = goal.targetAmount > 0 ? Math.min(100, Math.round(goal.currentAmount / goal.targetAmount * 100)) : 0;
          return `${index + 1}. *${goal.name}* — ${formatRupiah(goal.currentAmount)} dari ${formatRupiah(goal.targetAmount)} (${progress}%) · target ${formatDate(goal.targetDate)}`;
        })
      ].join('\n');
    }

    if (action === 'tagihan') {
      const data = await requestTaque(senderId, 'credit_schedule');
      if (!data.credits.length) return `${greeting}tidak ada utang/piutang yang belum lunas.`;
      return [
        `*Tagihan belum lunas · ${registeredName || 'Sobat TaQue'}*`,
        ...data.credits.slice(0, 10).map((credit, index) =>
          `${index + 1}. ${credit.type === 'DEBT' ? 'Utang' : 'Piutang'} · *${credit.title}* (${credit.personName}) — sisa ${formatRupiah(credit.remainingAmount)}, jatuh tempo ${formatDate(credit.dueDate)}`
        )
      ].join('\n');
    }

    if (action === 'catat') {
      if (args.length < 2) return `${greeting}tulis detail transaksi setelah \`!taque catat\`, contohnya: \`!taque catat makan siang 25 ribu\`.`;
      let transaction = parseDirectTransaction(`catat ${args}`, new Date(), 'EXPENSE');
      if (!transaction) {
        try {
          const data = await requestTaque(senderId, 'parse_transaction', { message: args });
          transaction = data.transaction;
        } catch (error) {
          if (isGeminiQuotaError(error)) {
            return 'Kuota Gemini sedang habis. Untuk menyiapkan transaksi tanpa AI, tulis jenis, deskripsi, dan jumlah angka, misalnya `!taque catat pengeluaran makan siang 25000`.';
          }
          throw error;
        }
      }
      if (!transaction) throw new Error('TaQue tidak memberikan data transaksi yang valid.');
      pendingTransactions.set(senderId, { transaction, expiresAt: Date.now() + PENDING_TTL_MS });
      return [
        `*${registeredName || 'Sobat TaQue'}, periksa transaksi sebelum disimpan*`,
        `Jenis: ${transaction.type === 'INCOME' ? 'Pemasukan' : 'Pengeluaran'}`,
        `Nominal: ${formatRupiah(transaction.amount)}`,
        `Kategori: ${transaction.category}`,
        `Tanggal: ${formatDate(transaction.date)}`,
        `Catatan: ${transaction.description || '-'}`,
        '',
        'Ketik `!taque simpan` untuk menyimpan, atau `!taque batal` untuk membatalkan.'
      ].join('\n');
    }

    if (action === 'simpan') {
      if (pendingReceipts.has(senderId)) {
        return await savePendingReceipt(senderId);
      }
      const pending = pendingTransactions.get(senderId);
      if (!pending || pending.expiresAt < Date.now()) {
        pendingTransactions.delete(senderId);
        return `${greeting}tidak ada transaksi TaQue yang menunggu konfirmasi. Siapkan dulu dengan \`!taque catat ...\`.`;
      }
      const result = await requestTaque(senderId, 'record_transaction', { transaction: pending.transaction });
      pendingTransactions.delete(senderId);
      return `${greeting}transaksi tersimpan di TaQue: ${pending.transaction.type === 'INCOME' ? 'pemasukan' : 'pengeluaran'} ${formatRupiah(result.transaction.amount)} untuk ${pending.transaction.category}.`;
    }

    if (action === 'batal') {
      const hadReceipt = pendingReceipts.delete(senderId);
      const existed = pendingTransactions.delete(senderId);
      return existed || hadReceipt
        ? `${greeting}transaksi yang menunggu konfirmasi sudah dibatalkan.`
        : `${greeting}tidak ada transaksi TaQue yang menunggu konfirmasi.`;
    }

    return helpText(registeredName);
  } catch (error) {
    console.error(`[TaQue Integration] action=${action || 'help'} gagal:`, error instanceof Error ? error.message : 'unknown error');
    return friendlyTaqueError(error);
  }
}

module.exports = {
  formatRupiah,
  handleTaqueCommand,
  parseDirectTransaction,
  isTransactionIntent,
  recordDirectTransaction,
  prepareReceipt,
  requestTaque,
};
