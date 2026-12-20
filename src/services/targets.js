const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const DEFAULT_DATA_PATH = path.join(process.cwd(), 'data', 'targets.json');

function getDataFilePath(customPath) {
  return customPath || process.env.TARGETS_DATA_PATH || DEFAULT_DATA_PATH;
}

function pad2(num) {
  return String(num).padStart(2, '0');
}

/**
 * Mengembalikan komponen waktu WIB (UTC+7) secara deterministik.
 */
function getWibParts(date = new Date()) {
  const shifted = new Date(date.getTime() + WIB_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds()
  };
}

function toWibIsoString(date = new Date()) {
  const p = getWibParts(date);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}T${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}+07:00`;
}

function buildWibIso(year, month, day, hour, minute, second = 0) {
  const utcMs = Date.UTC(year, month - 1, day, hour, minute, second) - WIB_OFFSET_MS;
  const check = getWibParts(new Date(utcMs));
  if (
    check.year !== year ||
    check.month !== month ||
    check.day !== day ||
    check.hour !== hour ||
    check.minute !== minute
  ) {
    return null;
  }
  return `${year}-${pad2(month)}-${pad2(day)}T${pad2(hour)}:${pad2(minute)}:${pad2(second)}+07:00`;
}

function getWibDateKey(dateOrIso = new Date()) {
  const d = dateOrIso instanceof Date ? dateOrIso : new Date(dateOrIso);
  if (Number.isNaN(d.getTime())) return '';
  const p = getWibParts(d);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

function getWibMonthKey(dateOrIso = new Date()) {
  const d = dateOrIso instanceof Date ? dateOrIso : new Date(dateOrIso);
  if (Number.isNaN(d.getTime())) return '';
  const p = getWibParts(d);
  return `${p.year}-${pad2(p.month)}`;
}

function formatWibDisplay(isoString) {
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return String(isoString);
  const p = getWibParts(d);
  return `${pad2(p.day)}/${pad2(p.month)}/${p.year} ${pad2(p.hour)}:${pad2(p.minute)} WIB`;
}

function formatDurationLate(ms) {
  const totalMinutes = Math.max(1, Math.floor(ms / 60000));
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;

  const parts = [];
  if (days > 0) parts.push(`${days} hari`);
  if (hours > 0) parts.push(`${hours} jam`);
  if (minutes > 0 && days === 0) parts.push(`${minutes} menit`);
  return parts.join(' ') || 'kurang dari 1 menit';
}

function isLastDayOfMonthWib(date = new Date()) {
  const p = getWibParts(date);
  const nextDay = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
  return nextDay.getUTCMonth() + 1 !== p.month;
}

/**
 * Parsing input tenggat dalam WIB:
 * - Kosong -> akhir hari ini (23:59:59+07:00)
 * - HH:mm atau HH.mm -> hari ini jam tersebut WIB
 * - YYYY-MM-DD HH:mm / YYYY-MM-DDTHH:mm -> tanggal & jam WIB
 * - YYYY-MM-DD -> tanggal tersebut 23:59:59 WIB
 * - DD/MM/YYYY [HH:mm] atau DD-MM-YYYY [HH:mm] -> tanggal & jam WIB
 * - ISO string valid -> dikonversi ke WIB ISO
 */
function parseTenggatWib(rawInput, now = new Date()) {
  const input = (rawInput || '').trim();
  const today = getWibParts(now);

  if (!input) {
    return {
      iso: buildWibIso(today.year, today.month, today.day, 23, 59, 59)
    };
  }

  // Format HH:mm atau HH.mm
  let match = input.match(/^(\d{1,2})[:.](\d{2})$/);
  if (match) {
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
      return { error: 'Jam tenggat tidak valid. Gunakan format `HH:mm` (contoh `17:00`).' };
    }
    const iso = buildWibIso(today.year, today.month, today.day, hour, minute, 0);
    return iso ? { iso } : { error: 'Jam tenggat tidak valid.' };
  }

  // Format YYYY-MM-DD [HH:mm]
  match = input.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2})[:.](\d{2}))?$/);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = match[4] !== undefined ? Number(match[4]) : 23;
    const minute = match[5] !== undefined ? Number(match[5]) : 59;
    const second = match[4] !== undefined ? 0 : 59;
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
      return { error: 'Jam pada tenggat tidak valid.' };
    }
    const iso = buildWibIso(year, month, day, hour, minute, second);
    return iso ? { iso } : { error: 'Tanggal tenggat tidak valid. Gunakan `YYYY-MM-DD HH:mm`.' };
  }

  // Format DD/MM/YYYY [HH:mm] atau DD-MM-YYYY [HH:mm]
  match = input.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:\s+(\d{1,2})[:.](\d{2}))?$/);
  if (match) {
    const day = Number(match[1]);
    const month = Number(match[2]);
    const year = Number(match[3]);
    const hour = match[4] !== undefined ? Number(match[4]) : 23;
    const minute = match[5] !== undefined ? Number(match[5]) : 59;
    const second = match[4] !== undefined ? 0 : 59;
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
      return { error: 'Jam pada tenggat tidak valid.' };
    }
    const iso = buildWibIso(year, month, day, hour, minute, second);
    return iso ? { iso } : { error: 'Tanggal tenggat tidak valid. Gunakan `DD/MM/YYYY HH:mm`.' };
  }

  // ISO string lengkap dengan timezone
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(input)) {
    const parsed = new Date(input);
    if (!Number.isNaN(parsed.getTime())) {
      return { iso: toWibIsoString(parsed) };
    }
  }

  return {
    error:
      'Format tenggat tidak dikenali. Gunakan `HH:mm` (misal `17:00`), `YYYY-MM-DD HH:mm`, atau `DD/MM/YYYY HH:mm`.'
  };
}

function ensureStoreShape(raw) {
  const store = raw && typeof raw === 'object' ? raw : {};
  if (!store.users || typeof store.users !== 'object') {
    store.users = {};
  }
  if (!store.meta || typeof store.meta !== 'object') {
    store.meta = { monthEndSent: {} };
  }
  if (!store.meta.monthEndSent || typeof store.meta.monthEndSent !== 'object') {
    store.meta.monthEndSent = {};
  }
  if (!store.meta.dailyRekapSent || typeof store.meta.dailyRekapSent !== 'object') {
    store.meta.dailyRekapSent = {};
  }
  return store;
}

function readStore(filePath) {
  const targetPath = getDataFilePath(filePath);
  try {
    if (!fs.existsSync(targetPath)) {
      return ensureStoreShape({});
    }
    const content = fs.readFileSync(targetPath, 'utf8').trim();
    if (!content) {
      return ensureStoreShape({});
    }
    return ensureStoreShape(JSON.parse(content));
  } catch (error) {
    console.error('[Targets Store Read Error]', error.message);
    return ensureStoreShape({});
  }
}

function writeStore(store, filePath) {
  const targetPath = getDataFilePath(filePath);
  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tempPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(ensureStoreShape(store), null, 2), 'utf8');
  fs.renameSync(tempPath, targetPath);
}

function generateTargetId() {
  return crypto.randomBytes(3).toString('hex');
}

function getTargets(senderId, filePath) {
  const store = readStore(filePath);
  return Array.isArray(store.users[senderId]) ? store.users[senderId] : [];
}

function getAllUserIds(filePath) {
  const store = readStore(filePath);
  return Object.keys(store.users);
}

function addTarget(senderId, teks, rawTenggat, options = {}) {
  const cleanText = (teks || '').trim();
  if (!cleanText) {
    return { error: 'Isi target tidak boleh kosong.' };
  }

  const now = options.now instanceof Date ? options.now : new Date();
  const parsedDeadline = parseTenggatWib(rawTenggat, now);
  if (parsedDeadline.error) {
    return { error: parsedDeadline.error };
  }

  const store = readStore(options.filePath);
  const userTargets = Array.isArray(store.users[senderId]) ? store.users[senderId] : [];

  const target = {
    id: generateTargetId(),
    teks: cleanText,
    tenggat: parsedDeadline.iso,
    status: 'pending',
    dibuatPada: toWibIsoString(now),
    selesaiPada: null,
    terakhirDiomeliPada: null
  };

  userTargets.push(target);
  store.users[senderId] = userTargets;
  writeStore(store, options.filePath);

  return { target, index: userTargets.length };
}

function findTargetIndex(userTargets, numberOrId) {
  const query = String(numberOrId || '').trim();
  if (!query) return -1;

  if (/^\d+$/.test(query)) {
    const idx = Number(query) - 1;
    if (idx >= 0 && idx < userTargets.length) {
      return idx;
    }
  }

  return userTargets.findIndex((t) => t.id.toLowerCase() === query.toLowerCase());
}

function completeTarget(senderId, numberOrId, options = {}) {
  const store = readStore(options.filePath);
  const userTargets = Array.isArray(store.users[senderId]) ? store.users[senderId] : [];
  const idx = findTargetIndex(userTargets, numberOrId);

  if (idx === -1) {
    return { error: `Target "${numberOrId}" tidak ditemukan. Cek nomor/ID lewat *!target list*.` };
  }

  const target = userTargets[idx];
  const alreadyDone = target.status === 'done';
  if (!alreadyDone) {
    const now = options.now instanceof Date ? options.now : new Date();
    target.status = 'done';
    target.selesaiPada = toWibIsoString(now);
    store.users[senderId] = userTargets;
    writeStore(store, options.filePath);
  }

  return { target, alreadyDone };
}

function deleteTarget(senderId, numberOrId, options = {}) {
  const store = readStore(options.filePath);
  const userTargets = Array.isArray(store.users[senderId]) ? store.users[senderId] : [];
  const idx = findTargetIndex(userTargets, numberOrId);

  if (idx === -1) {
    return { error: `Target "${numberOrId}" tidak ditemukan. Cek nomor/ID lewat *!target list*.` };
  }

  const [removed] = userTargets.splice(idx, 1);
  store.users[senderId] = userTargets;
  writeStore(store, options.filePath);

  return { target: removed };
}

function evaluateTargets(senderId, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const nowMs = now.getTime();
  const targets = getTargets(senderId, options.filePath);

  const pending = [];
  const done = [];
  const overdue = [];

  for (const target of targets) {
    if (target.status === 'done') {
      done.push(target);
      continue;
    }

    pending.push(target);
    const deadlineMs = new Date(target.tenggat).getTime();
    if (!Number.isNaN(deadlineMs) && deadlineMs < nowMs) {
      const lateMs = nowMs - deadlineMs;
      overdue.push({
        ...target,
        lateMs,
        lateText: formatDurationLate(lateMs)
      });
    }
  }

  overdue.sort((a, b) => b.lateMs - a.lateMs);

  return {
    total: targets.length,
    pending,
    done,
    overdue
  };
}

/**
 * Mengambil target yang lewat tenggat dan belum pernah diomeli pada siklus reminder ini.
 */
function getUnnotifiedOverdueTargets(senderId, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const cooldownMs = options.cooldownMs ?? 60 * 60 * 1000; // 1 jam per siklus reminder
  const evaluation = evaluateTargets(senderId, options);

  return evaluation.overdue.filter((item) => {
    if (!item.terakhirDiomeliPada) return true;
    const lastNotifiedMs = new Date(item.terakhirDiomeliPada).getTime();
    if (Number.isNaN(lastNotifiedMs)) return true;
    return now.getTime() - lastNotifiedMs >= cooldownMs;
  });
}

function markTargetsNotified(senderId, targetIds, options = {}) {
  if (!Array.isArray(targetIds) || targetIds.length === 0) return;
  const now = options.now instanceof Date ? options.now : new Date();
  const nowIso = toWibIsoString(now);
  const idSet = new Set(targetIds);

  const store = readStore(options.filePath);
  const userTargets = Array.isArray(store.users[senderId]) ? store.users[senderId] : [];
  let changed = false;

  for (const target of userTargets) {
    if (idSet.has(target.id)) {
      target.terakhirDiomeliPada = nowIso;
      changed = true;
    }
  }

  if (changed) {
    store.users[senderId] = userTargets;
    writeStore(store, options.filePath);
  }
}

/**
 * Menghitung statistik target untuk 1 hari (hari ini WIB).
 */
function getDailyStats(senderId, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const nowMs = now.getTime();
  const dateKey = options.dateKey || getWibDateKey(now);
  const targets = getTargets(senderId, options.filePath).filter((t) => {
    const deadlineKey = getWibDateKey(t.tenggat);
    const createdKey = getWibDateKey(t.dibuatPada);
    const completedKey = t.selesaiPada ? getWibDateKey(t.selesaiPada) : '';
    return deadlineKey === dateKey || createdKey === dateKey || completedKey === dateKey;
  });

  return computeStatsFromList(targets, nowMs, { periodType: 'day', periodKey: dateKey });
}

/**
 * Menghitung statistik rekap bulanan (default bulan berjalan WIB, atau YYYY-MM).
 */
function getMonthlyStats(senderId, monthParam, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const nowMs = now.getTime();
  const monthKey = monthParam ? String(monthParam).trim() : getWibMonthKey(now);

  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)) {
    return { error: 'Format bulan tidak valid. Gunakan `YYYY-MM`, misalnya `2026-12`.' };
  }

  const targets = getTargets(senderId, options.filePath).filter((t) => {
    const targetMonth = getWibMonthKey(t.tenggat || t.dibuatPada);
    return targetMonth === monthKey;
  });

  return computeStatsFromList(targets, nowMs, { periodType: 'month', periodKey: monthKey });
}

function computeStatsFromList(targets, nowMs, meta) {
  let doneCount = 0;
  let pendingCount = 0;
  let overdueCount = 0;
  const delayTracker = new Map();

  for (const t of targets) {
    if (t.status === 'done') {
      doneCount += 1;
      continue;
    }

    pendingCount += 1;
    const deadlineMs = new Date(t.tenggat).getTime();
    const isOverdue = !Number.isNaN(deadlineMs) && deadlineMs < nowMs;
    if (isOverdue) {
      overdueCount += 1;
    }

    const key = t.teks.trim().toLowerCase();
    const existing = delayTracker.get(key) || {
      teks: t.teks,
      count: 0,
      overdueCount: 0,
      maxLateMs: 0,
      tenggat: t.tenggat
    };
    existing.count += 1;
    if (isOverdue) {
      existing.overdueCount += 1;
      existing.maxLateMs = Math.max(existing.maxLateMs, nowMs - deadlineMs);
    }
    delayTracker.set(key, existing);
  }

  const total = targets.length;
  const completionRate = total > 0 ? Math.round((doneCount / total) * 100) : 0;

  const delayedTargets = Array.from(delayTracker.values())
    .sort((a, b) => {
      if (b.overdueCount !== a.overdueCount) return b.overdueCount - a.overdueCount;
      if (b.count !== a.count) return b.count - a.count;
      return b.maxLateMs - a.maxLateMs;
    })
    .slice(0, 5)
    .map((item) => ({
      teks: item.teks,
      count: item.count,
      overdueCount: item.overdueCount,
      lateText: item.maxLateMs > 0 ? formatDurationLate(item.maxLateMs) : null
    }));

  return {
    ...meta,
    total,
    done: doneCount,
    pending: pendingCount,
    overdue: overdueCount,
    completionRate,
    delayedTargets
  };
}

function hasMonthEndRekapSent(senderId, monthKey, filePath) {
  const store = readStore(filePath);
  return Boolean(store.meta.monthEndSent[`${senderId}::${monthKey}`]);
}

function markMonthEndRekapSent(senderId, monthKey, filePath, now = new Date()) {
  const store = readStore(filePath);
  store.meta.monthEndSent[`${senderId}::${monthKey}`] = toWibIsoString(now);
  writeStore(store, filePath);
}

function hasDailyRekapSent(senderId, dateKey, filePath) {
  const store = readStore(filePath);
  return Boolean(store.meta.dailyRekapSent[`${senderId}::${dateKey}`]);
}

function markDailyRekapSent(senderId, dateKey, filePath, now = new Date()) {
  const store = readStore(filePath);
  store.meta.dailyRekapSent[`${senderId}::${dateKey}`] = toWibIsoString(now);
  writeStore(store, filePath);
}

module.exports = {
  getWibParts,
  toWibIsoString,
  getWibDateKey,
  getWibMonthKey,
  formatWibDisplay,
  formatDurationLate,
  isLastDayOfMonthWib,
  parseTenggatWib,
  getTargets,
  getAllUserIds,
  addTarget,
  completeTarget,
  deleteTarget,
  evaluateTargets,
  getUnnotifiedOverdueTargets,
  markTargetsNotified,
  getDailyStats,
  getMonthlyStats,
  hasMonthEndRekapSent,
  markMonthEndRekapSent,
  hasDailyRekapSent,
  markDailyRekapSent
};
