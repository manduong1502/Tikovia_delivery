import {
  parseFlexibleDate,
  getStartOfDay,
  getShiftReportNetCash,
  getShiftReportBank,
  isShiftReportConfirmed
} from '../types';

/**
 * Phiên bản công thức chốt sổ:
 * 1 = bản cũ (cộng mọi báo cáo nộp ca theo ngày tài xế gửi, gồm cả CK/QR và báo cáo chưa duyệt)
 * 2 = bản hiện tại (chỉ cộng TIỀN MẶT của báo cáo đã được Kế toán xác nhận, theo thời điểm xác nhận)
 */
export const SUMMARY_CALC_VERSION = 2;

const DAY_MS = 24 * 60 * 60 * 1000;

const toMs = (value: any): number | null => {
  if (value === undefined || value === null || value === '') return null;
  const d = parseFlexibleDate(value);
  return d ? d.getTime() : null;
};

/** Ngày chốt sổ lưu dạng DD/MM/YYYY */
export const parseReportDate = (value: any): Date | null => {
  const str = String(value || '').trim();
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(str);
  if (m) return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
  return parseFlexibleDate(str);
};

export const formatDMY = (d: Date): string =>
  `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;

interface CashEntry {
  time: number;
  amount: number;
  kind: 'THU' | 'CHI';
}

export type PreviousBalanceSource = 'SAVED_TODAY' | 'CARRIED_FROM_PRIOR' | 'ALL_HISTORY';

export interface CashbookResult {
  previousBalance: number;
  autoPreviousBalance: number;
  previousBalanceSource: PreviousBalanceSource;
  priorSummaryDate: string | null;
  /** Thu/chi phát sinh sau lần chốt sổ gần nhất nhưng trước hôm nay (các ngày quên chốt sổ) */
  carriedGapAmount: number;
  todayThu: number;
  todayChi: number;
  currentBalance: number;
  /** Tiền mặt tài xế đã báo nộp nhưng Kế toán chưa xác nhận đã nhận => chưa cộng vào quỹ */
  pendingCash: number;
  pendingCount: number;
  /** CK/QR trong các báo cáo gửi hôm nay (tiền vào tài khoản, không nằm trong quỹ tiền mặt) */
  bankToday: number;
}

export const computeCashbook = (params: {
  shiftReports: any[];
  expenses: any[];
  summaries: any[];
  now?: Date;
  customPreviousBalance?: number | null;
}): CashbookResult => {
  const now = params.now || new Date();
  const startToday = getStartOfDay(now);
  const endToday = startToday + DAY_MS;

  const summaries = (params.summaries || [])
    .map((s: any) => {
      const day = parseReportDate(s.reportDate || s.date);
      const dayStart = day ? getStartOfDay(day) : null;
      const savedAt =
        toMs(s.updatedAt) ?? toMs(s.createdAt) ?? (dayStart !== null ? dayStart + DAY_MS - 1 : null);
      return { raw: s, dayStart, savedAt, version: Number(s.calcVersion) || 1 };
    })
    .filter((s) => s.dayStart !== null)
    .sort((a, b) => (b.dayStart as number) - (a.dayStart as number));

  // Sổ bản cũ đã cộng mọi báo cáo gửi trong ngày tính đến lúc lưu sổ => các báo cáo đó giữ nguyên ngày cũ, không cộng lại lần nữa
  const legacySnapshotByDay = new Map<number, number>();
  summaries.forEach((s) => {
    if (s.version < 2 && s.savedAt !== null) {
      const prev = legacySnapshotByDay.get(s.dayStart as number) || 0;
      legacySnapshotByDay.set(s.dayStart as number, Math.max(prev, s.savedAt));
    }
  });

  const entries: CashEntry[] = [];
  let pendingCash = 0;
  let pendingCount = 0;
  let bankToday = 0;

  (params.shiftReports || []).forEach((r: any) => {
    const createdAt = toMs(r.createdAt) ?? toMs(r.timestamp);
    const netCash = getShiftReportNetCash(r);
    let time: number | null = null;

    if (createdAt !== null) {
      const legacySavedAt = legacySnapshotByDay.get(getStartOfDay(new Date(createdAt)));
      if (legacySavedAt !== undefined && createdAt <= legacySavedAt) time = createdAt;
      if (createdAt >= startToday && createdAt < endToday) bankToday += getShiftReportBank(r);
    }
    if (time === null && isShiftReportConfirmed(r)) {
      time = toMs(r.confirmedAt) ?? createdAt;
    }

    if (time === null) {
      pendingCash += netCash;
      pendingCount += 1;
    } else {
      entries.push({ time, amount: netCash, kind: 'THU' });
    }
  });

  (params.expenses || []).forEach((e: any) => {
    const t = toMs(e.createdAt) ?? toMs(e.timestamp);
    if (t === null) return;
    entries.push({ time: t, amount: Number(e.amount) || 0, kind: 'CHI' });
  });

  const netBetween = (fromExclusive: number, toExclusive: number) =>
    entries.reduce((sum, x) => {
      if (x.time > fromExclusive && x.time < toExclusive) {
        return sum + (x.kind === 'THU' ? x.amount : -x.amount);
      }
      return sum;
    }, 0);

  const todayThu = entries
    .filter((x) => x.kind === 'THU' && x.time >= startToday && x.time < endToday)
    .reduce((s, x) => s + x.amount, 0);
  const todayChi = entries
    .filter((x) => x.kind === 'CHI' && x.time >= startToday && x.time < endToday)
    .reduce((s, x) => s + x.amount, 0);

  const todaySaved = summaries.find((s) => s.dayStart === startToday);
  const prior = summaries.find((s) => (s.dayStart as number) < startToday);

  let autoPreviousBalance = 0;
  let previousBalanceSource: PreviousBalanceSource = 'ALL_HISTORY';
  let carriedGapAmount = 0;

  if (todaySaved) {
    autoPreviousBalance = Number(todaySaved.raw.previousBalance) || 0;
    previousBalanceSource = 'SAVED_TODAY';
  } else if (prior) {
    const from = Math.min(prior.savedAt as number, startToday - 1);
    carriedGapAmount = netBetween(from, startToday);
    autoPreviousBalance = (Number(prior.raw.currentBalance) || 0) + carriedGapAmount;
    previousBalanceSource = 'CARRIED_FROM_PRIOR';
  } else {
    autoPreviousBalance = netBetween(-Infinity, startToday);
  }

  const previousBalance =
    params.customPreviousBalance !== undefined && params.customPreviousBalance !== null
      ? params.customPreviousBalance
      : autoPreviousBalance;

  return {
    previousBalance,
    autoPreviousBalance,
    previousBalanceSource,
    priorSummaryDate: prior ? formatDMY(new Date(prior.dayStart as number)) : null,
    carriedGapAmount,
    todayThu,
    todayChi,
    currentBalance: previousBalance + todayThu - todayChi,
    pendingCash,
    pendingCount,
    bankToday
  };
};
