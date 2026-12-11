export enum OrderStatus {
  ASSIGNED = 'ASSIGNED',
  DELIVERING = 'DELIVERING',
  ARRIVED = 'ARRIVED',
  DELIVERED = 'DELIVERED',
  CANCELED = 'CANCELED'
}

export enum PaymentMethod {
  CASH = 'CASH',
  TRANSFER = 'TRANSFER',
  QR = 'QR'
}

export enum UserRole {
  MANAGER = 'MANAGER',
  DRIVER = 'DRIVER',
  ACCOUNTANT = 'ACCOUNTANT'
}

export interface User {
  id: string;
  username: string;
  password?: string;
  fullName: string;
  phone?: string;
  status?: string;
  role: UserRole;
  token?: string;
}

export interface Customer {
  id: string;
  name: string;
  phone: string;
  address: string;
  location?: { lat: number; lng: number };
}

export interface GeoLocation {
  lat: number;
  lng: number;
  timestamp: number;
  accuracy?: number;
}

export interface ProofOfDelivery {
  imageUrl: string;
  timestamp: number;
  location: GeoLocation;
  address?: string; // Human readable address at point of capture
}

export interface CODTransaction {
  amount: number;
  method: PaymentMethod;
  collectedAt: number;
  discrepancy: number; // difference between order value and collected amount
}

export interface Order {
  id: string;
  customerName: string;
  customerPhone?: string;
  address: string;
  location: { lat: number; lng: number }; // Target location
  orderValue: number;
  codAmount?: number;
  status: OrderStatus;
  driverLocation?: GeoLocation; // Last known driver location for this order
  proofOfDelivery?: ProofOfDelivery;
  codTransaction?: CODTransaction;
  paymentMethod?: PaymentMethod | string;
  items: string[];
  driverId?: string; // ID of the assigned driver
  driverName?: string; // Display name
  orderImage?: string;
  note?: string;
  cancelReason?: string;
  isSettled?: boolean;
  shiftReportId?: string;
  createdAt?: string | number;
  updatedAt?: string | number;
  routeId?: string; // Thuộc tính tuyến giao hàng (ví dụ: Tuyến 1, Tuyến Sáng...)
  completedAtFormatted?: string; // Thời gian hoàn thành dạng dễ nhìn (VD: 18:30 21/03/2026)
  overtimeString?: string; // Thời gian tăng ca (VD: 30 phút)
}

export interface DriverStats {
  totalDelivered: number;
  totalCashCollected: number;
  totalTransferCollected: number;
  distanceTraveled: number; // in km
}

/**
 * Hàm chuẩn hóa parse mọi định dạng ngày giờ (ISO, timestamp, "HH:mm:ss DD/MM/YYYY", "DD/MM/YYYY HH:mm:ss", "DD/MM/YYYY")
 */
export const parseFlexibleDate = (dateInput: any, fallbackOrderId?: string): Date | null => {
  let dateObj: Date | null = null;

  if (typeof dateInput === 'number') {
    dateObj = new Date(dateInput);
  } else if (dateInput) {
    const dateString = String(dateInput).trim();
    if (dateString.includes('/')) {
      const parts = dateString.split(/[ ,/:]+/);
      if (parts.length >= 6) {
        const p5 = parseInt(parts[5], 10);
        const p2 = parseInt(parts[2], 10);
        if (p5 > 2000) {
          // Format: HH:mm:ss DD/MM/YYYY
          dateObj = new Date(
            p5,
            parseInt(parts[4], 10) - 1,
            parseInt(parts[3], 10),
            parseInt(parts[0], 10) || 0,
            parseInt(parts[1], 10) || 0,
            parseInt(parts[2], 10) || 0
          );
        } else if (p2 > 2000) {
          // Format: DD/MM/YYYY HH:mm:ss
          dateObj = new Date(
            p2,
            parseInt(parts[1], 10) - 1,
            parseInt(parts[0], 10),
            parseInt(parts[3], 10) || 0,
            parseInt(parts[4], 10) || 0,
            parseInt(parts[5], 10) || 0
          );
        } else {
          dateObj = new Date(dateString);
        }
      } else if (parts.length >= 3) {
        const p2 = parseInt(parts[2], 10);
        if (p2 > 2000) {
          // Format: DD/MM/YYYY
          dateObj = new Date(p2, parseInt(parts[1], 10) - 1, parseInt(parts[0], 10));
        } else {
          dateObj = new Date(dateString);
        }
      } else {
        dateObj = new Date(dateString);
      }
    } else {
      dateObj = new Date(dateInput);
    }
  }

  // Fallback: parse từ mã đơn DH-<timestamp> nếu có
  if ((!dateObj || isNaN(dateObj.getTime())) && fallbackOrderId && fallbackOrderId.startsWith('DH-')) {
    const idPart = fallbackOrderId.split('-')[1];
    if (idPart && idPart.length >= 12) {
      const ts = parseInt(idPart, 10);
      if (!isNaN(ts)) {
        dateObj = new Date(ts);
      }
    }
  }

  if (!dateObj || isNaN(dateObj.getTime())) {
    return null;
  }
  return dateObj;
};

export const isTodayDate = (dateInput: any, fallbackOrderId?: string): boolean => {
  const dateObj = parseFlexibleDate(dateInput, fallbackOrderId);
  if (!dateObj) return false;

  const today = new Date();
  return (
    dateObj.getDate() === today.getDate() &&
    dateObj.getMonth() === today.getMonth() &&
    dateObj.getFullYear() === today.getFullYear()
  );
};

export const isOrderUnfinished = (order: Order): boolean => {
  if (order.status === OrderStatus.DELIVERING || order.status === OrderStatus.ARRIVED) {
    return true;
  }
  if (order.status === OrderStatus.ASSIGNED) {
    const hasDriver =
      Boolean(order.driverId) &&
      order.driverId !== '' &&
      order.driverId !== 'unknown' &&
      order.driverId !== 'Chưa gán';
    // Đơn đã gán cho tài xế hoặc đơn hẹn giao lại
    return hasDriver || Boolean(order.cancelReason);
  }
  return false;
};

/**
 * Thời điểm giao thành công của đơn (ưu tiên giờ hoàn tất ghi trên đơn, sau đó giờ chụp ảnh POD)
 */
export const getOrderCompletedDate = (order: Order): Date | null => {
  if (order.status !== OrderStatus.DELIVERED) return null;
  const fromText = order.completedAtFormatted ? parseFlexibleDate(order.completedAtFormatted) : null;
  if (fromText) return fromText;
  const podTs = Number(order.proofOfDelivery?.timestamp);
  if (podTs && !isNaN(podTs)) return new Date(podTs);
  return null;
};

/**
 * Ngày "phát sinh nghiệp vụ" của đơn: đơn đã giao tính theo ngày giao (để doanh thu rơi đúng ngày thu tiền),
 * các đơn khác tính theo ngày tạo.
 */
export const getOrderBusinessDate = (order: Order): Date | null => {
  if (order.status === OrderStatus.DELIVERED) {
    return getOrderCompletedDate(order) || parseFlexibleDate(order.createdAt, order.id);
  }
  return parseFlexibleDate(order.createdAt, order.id);
};

export type OrderDateFilter = 'TODAY' | 'YESTERDAY' | 'WEEK' | 'CUSTOM' | 'ALL';

const DAY_MS = 24 * 60 * 60 * 1000;

export const getStartOfDay = (d: Date = new Date()): number =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

const parseInputDateStart = (ymd?: string): number | null => {
  if (!ymd) return null;
  const parts = ymd.split('-').map((n) => parseInt(n, 10));
  if (parts.length !== 3 || parts.some(isNaN)) return null;
  return new Date(parts[0], parts[1] - 1, parts[2], 0, 0, 0, 0).getTime();
};

/**
 * Bộ lọc ngày dùng chung cho Quản lý & Kế toán (mỗi ngày tự động reset từ 00:00):
 * - TODAY: chỉ các đơn phát sinh / hoàn tất trong ngày hôm nay
 * - YESTERDAY: đơn phát sinh / hoàn tất hôm qua
 * - WEEK: 7 ngày gần nhất (hôm nay + 6 ngày trước)
 * - CUSTOM: tra cứu khoảng từ ngày -> đến ngày bất kỳ trong lịch sử
 * - ALL: toàn bộ lịch sử
 */
export const matchesOrderDateFilter = (
  order: Order,
  filter: OrderDateFilter,
  now: Date = new Date(),
  customRange?: { from?: string; to?: string }
): boolean => {
  if (filter === 'ALL') return true;
  const d = getOrderBusinessDate(order);
  if (!d) return false;
  const t = d.getTime();
  if (filter === 'CUSTOM') {
    const fromStart = parseInputDateStart(customRange?.from);
    const toStart = parseInputDateStart(customRange?.to);
    if (fromStart !== null && t < fromStart) return false;
    if (toStart !== null && t >= toStart + DAY_MS) return false;
    return true;
  }
  const startToday = getStartOfDay(now);
  if (filter === 'TODAY') return t >= startToday && t < startToday + DAY_MS;
  if (filter === 'YESTERDAY') return t >= startToday - DAY_MS && t < startToday;
  if (filter === 'WEEK') return t >= startToday - 6 * DAY_MS && t < startToday + DAY_MS;
  return true;
};

/** Kiểm tra đơn hàng đã có tài xế nhận / được phân công tài xế hay chưa */
export const hasAssignedDriver = (order: Pick<Order, 'driverId' | 'driverName'>): boolean => {
  const id = String(order.driverId ?? '').trim();
  const name = String(order.driverName ?? '').trim();
  const validId = Boolean(id && id !== 'unknown' && id !== 'Chưa gán' && id !== '0');
  const validName = Boolean(name && name !== 'unknown' && name !== 'Chưa gán');
  return validId || validName;
};

const DRIVER_STATUS_PRIORITY: Record<string, number> = {
  [OrderStatus.DELIVERING]: 4,
  [OrderStatus.ARRIVED]: 3,
  [OrderStatus.ASSIGNED]: 2,
  [OrderStatus.DELIVERED]: 1,
  [OrderStatus.CANCELED]: 0
};

/**
 * Sắp xếp bảng Tổng quan (Quản lý & Kế toán):
 * - Đưa toàn bộ đơn ĐÃ ĐƯỢC TÀI XẾ NHẬN / GÁN TÀI XẾ lên trên cùng (ưu tiên Đang giao -> Đã đến -> Đã nhận chờ giao -> Hoàn tất).
 * - Các đơn "Chưa gán" xếp phía dưới theo thời gian mới nhất.
 */
export const sortOverviewOrders = (list: Order[]): Order[] => {
  return [...list].sort((a, b) => {
    const aAssigned = hasAssignedDriver(a) ? 1 : 0;
    const bAssigned = hasAssignedDriver(b) ? 1 : 0;
    if (aAssigned !== bAssigned) return bAssigned - aAssigned;

    if (aAssigned === 1) {
      const pA = DRIVER_STATUS_PRIORITY[a.status] ?? 0;
      const pB = DRIVER_STATUS_PRIORITY[b.status] ?? 0;
      if (pA !== pB) return pB - pA;
    }

    const tA = getOrderBusinessDate(a)?.getTime() ?? 0;
    const tB = getOrderBusinessDate(b)?.getTime() ?? 0;
    return tB - tA;
  });
};

/** Định dạng ngắn ngày giờ đơn hàng (VD: "05/12/2026 14:30") để dễ tra cứu lịch sử */
export const formatOrderShortDate = (order: Order): string => {
  const d = getOrderBusinessDate(order);
  if (!d) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/**
 * Kiểm tra đơn hàng thuộc về ngày hôm nay (mỗi ngày mới 00:00 tự động reset danh sách)
 */
export const isOrderActiveOrToday = (order: Order): boolean => {
  const dateObj = getOrderBusinessDate(order);
  if (!dateObj) return false;
  return isTodayDate(dateObj, order.id);
};

/**
 * Lấy số tiền COD thực thu của đơn hàng một cách nhất quán giữa Local và Server
 */
export const getOrderActualCOD = (order: Order): number | null => {
  if (order.status !== OrderStatus.DELIVERED) {
    return null;
  }
  if (order.codTransaction?.amount !== undefined && order.codTransaction?.amount !== null) {
    return Number(order.codTransaction.amount);
  }
  const rawCod = order.codAmount ?? (order as any).cod_amount;
  if (rawCod !== undefined && rawCod !== null && rawCod !== '') {
    return Number(rawCod);
  }
  return null;
};

/**
 * Kiểm tra tọa độ mặc định/giả (VD: 10.762622, 106.660172 ở TP.HCM gán sẵn khi "Tại cửa hàng",
 * hoặc tọa độ tâm Đà Nẵng mặc định khi chưa ghim vị trí thật).
 */
export const isPlaceholderCoord = (lat?: number | null, lng?: number | null): boolean => {
  if (!lat || !lng || isNaN(lat) || isNaN(lng)) return true;
  if (Math.abs(lat - 10.762622) < 0.005 && Math.abs(lng - 106.660172) < 0.005) return true;
  if (Math.abs(lat - 16.047079) < 0.0005 && Math.abs(lng - 108.20623) < 0.0005) return true;
  return false;
};

/**
 * Chuẩn hóa SĐT Việt Nam từ dữ liệu POS / Google Sheets:
 * - Tách đúng SĐT 10 số khi ô SĐT có kèm ghi chú chữ & số nhà (VD: "0348697836 số kế toán 118 tbd" -> "0348697836")
 * - Bỏ ký tự thừa cuối chuỗi (VD: "0905481238." -> "0905481238")
 * - Khôi phục số 0 đầu bị Google Sheets làm mất (VD: "975977617" -> "0975977617")
 * - Nếu ô SĐT trống mà thu ngân ghi SĐT ngay trong Tên KH / Địa chỉ -> tự tách SĐT ra để tài xế bấm gọi ngay
 */
export const normalizeVNPhone = (rawPhone?: any, fallbackText?: string): string => {
  const rawStr = String(rawPhone ?? '');
  const embedded = rawStr.match(/\b(0[35789]\d{8})\b/);
  if (embedded) return embedded[1];

  const cleaned = rawStr.replace(/[^\d+]/g, '');
  if (/^0\d{9,10}$/.test(cleaned)) return cleaned;
  if (/^[35789]\d{8}$/.test(cleaned)) return `0${cleaned}`;
  if (cleaned.length >= 9 && cleaned.length <= 12) return cleaned;

  if (fallbackText) {
    const match = String(fallbackText).match(/\b(0[35789]\d{8})\b/);
    if (match) return match[1];
  }
  return '';
};

/**
 * Tạo chuỗi tìm kiếm địa chỉ thông minh trên Google Maps cho các hóa đơn có địa chỉ "Tại cửa hàng"
 * (thu ngân thường ghi địa chỉ thật trong ô Tên khách hàng, VD: "192 Nguyễn Phước Lan Bún Bò Sơn Thủy")
 */
export const getSmartMapSearchQuery = (order: Pick<Order, 'customerName' | 'address'>): string => {
  const addr = String(order.address || '').trim();
  const isCounterPlaceholder = !addr || addr.toLowerCase() === 'tại cửa hàng' || addr === '---';

  let base = isCounterPlaceholder ? String(order.customerName || '').trim() : addr;
  // Loại bỏ SĐT hoặc ghi chú giao hàng khỏi câu tìm đường để Google Maps định vị chuẩn hơn
  base = base
    .replace(/\b(sdt|sđt)\s*[:.]?\s*0?\d{8,10}\.?/gi, '')
    .replace(/\b0[35789]\d{8}\b\.?/g, '')
    .replace(/\b(không giao bill|bỏ hàng.*|lấy tiền.*)\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[-–,\s]+|[-–,\s]+$/g, '')
    .trim();

  if (!base) base = addr || order.customerName || 'Đà Nẵng';
  if (!/đà nẵng|quảng nam|việt nam/i.test(base)) {
    base = `${base}, Đà Nẵng`;
  }
  return base;
};

/**
 * Chuẩn hóa tên hiển thị hình thức thanh toán
 */
export const formatPaymentMethod = (method?: string | null): string => {
  if (!method) return 'Tiền mặt';
  const upper = String(method).toUpperCase().trim();
  if (upper === 'TRANSFER' || upper === 'BANK_TRANSFER') return 'Chuyển khoản';
  if (upper === 'QR' || upper === 'VIETQR') return 'Mã QR';
  return 'Tiền mặt';
};

/** CK / QR đi thẳng vào tài khoản công ty, tài xế không cầm tiền mặt */
export const isBankPaymentMethod = (method?: string | null): boolean => {
  const upper = String(method || '').toUpperCase().trim();
  return upper === 'TRANSFER' || upper === 'BANK_TRANSFER' || upper === 'QR' || upper === 'VIETQR';
};

export const getOrderPaymentMethod = (order: Order): string =>
  String(order.codTransaction?.method || order.paymentMethod || PaymentMethod.CASH);

/**
 * Tổng hợp tiền đã thu của danh sách đơn: tổng thu, phần tiền mặt (tài xế đang giữ) và phần CK/QR (đã vào tài khoản)
 */
export const summarizeCollections = (orders: Order[]) => {
  let total = 0;
  let cash = 0;
  let bank = 0;
  let orderValue = 0;
  let delivered = 0;
  for (const o of orders) {
    const cod = getOrderActualCOD(o);
    if (cod === null) continue;
    delivered += 1;
    orderValue += Number(o.orderValue) || 0;
    total += cod;
    if (isBankPaymentMethod(getOrderPaymentMethod(o))) bank += cod;
    else cash += cod;
  }
  return { delivered, orderValue, total, cash, bank };
};

/** Tiền mặt trong một báo cáo nộp ca (báo cáo cũ chưa tách thì coi toàn bộ là tiền mặt) */
export const getShiftReportCash = (r: any): number => {
  const cash = r?.totalCash;
  if (cash !== undefined && cash !== null && cash !== '' && !isNaN(Number(cash))) return Number(cash);
  return Number(r?.totalCOD) || 0;
};

export const getShiftReportBank = (r: any): number => {
  const bank = r?.totalBank;
  if (bank !== undefined && bank !== null && bank !== '' && !isNaN(Number(bank))) return Number(bank);
  return Math.max(0, (Number(r?.totalCOD) || 0) - getShiftReportCash(r));
};

/** Tiền mặt tài xế thực nộp = tiền mặt thu hộ - phí phát sinh đã ứng (âm nghĩa là công ty phải hoàn cho tài xế) */
export const getShiftReportNetCash = (r: any): number => getShiftReportCash(r) - (Number(r?.additionalFee) || 0);

export const isShiftReportConfirmed = (r: any): boolean =>
  r?.status === 'Đã xác nhận' || r?.status === 'CONFIRMED' || r?.rawStatus === 'CONFIRMED';

// ==========================================================
// CHUẨN HÓA & TỰ ĐỘNG ĐÁNH SỐ TUYẾN (Tuyến 1 -> Tuyến 2 -> Tuyến 3...)
// ==========================================================

/** Tách số thứ tự N từ tên "Tuyến N" (VD: "Tuyến 1" -> 1, "Tuyến Hòa Xuân" -> null) */
export const parseRouteNumber = (routeName?: string | null): number | null => {
  const raw = String(routeName ?? '').trim();
  const match = raw.match(/^tuyến\s*(\d+)$/i);
  if (!match) return null;
  const n = parseInt(match[1], 10);
  return n > 0 ? n : null;
};

/** Kiểm tra tên tuyến rỗng hoặc tên tạm mặc định ("Tuyến mới", "Đơn lẻ / Chưa phân tuyến"...) */
export const isGenericRoutePlaceholder = (routeName?: string | null): boolean => {
  const raw = String(routeName ?? '').trim().toLowerCase();
  if (!raw) return true;
  return (
    raw === 'tuyến mới' ||
    raw === 'nộp tuyến' ||
    raw === 'chưa đặt tên tuyến' ||
    raw === 'đơn lẻ' ||
    raw === 'chưa phân tuyến' ||
    raw === 'đơn lẻ / chưa phân tuyến' ||
    /^báo cáo tuyến(\s*\d+)?$/i.test(raw)
  );
};

/** Sắp xếp danh sách tên tuyến theo đúng thứ tự Tuyến 1 -> Tuyến 2 -> Tuyến 3... */
export const compareRouteNames = (a: string, b: string): number => {
  const aGen = isGenericRoutePlaceholder(a);
  const bGen = isGenericRoutePlaceholder(b);
  if (aGen !== bGen) return aGen ? 1 : -1;
  const nA = parseRouteNumber(a);
  const nB = parseRouteNumber(b);
  if (nA !== null && nB !== null) return nA - nB;
  if (nA !== null) return -1;
  if (nB !== null) return 1;
  return a.localeCompare(b, 'vi');
};

const ACTIVE_ROUTE_STORAGE_PREFIX = 'tikovia_active_route_';

export const getDriverPreferredRouteNumToday = (driverId?: string | null): number => {
  if (!driverId || typeof window === 'undefined') return 0;
  try {
    const raw = localStorage.getItem(`${ACTIVE_ROUTE_STORAGE_PREFIX}${driverId}`);
    if (!raw) return 0;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.date === new Date().toDateString() && Number(parsed.routeNum) > 0) {
      return Number(parsed.routeNum);
    }
    localStorage.removeItem(`${ACTIVE_ROUTE_STORAGE_PREFIX}${driverId}`);
  } catch {}
  return 0;
};

export const setDriverPreferredRouteNumToday = (driverId: string, routeNum: number): void => {
  if (!driverId || typeof window === 'undefined') return;
  try {
    localStorage.setItem(
      `${ACTIVE_ROUTE_STORAGE_PREFIX}${driverId}`,
      JSON.stringify({ date: new Date().toDateString(), routeNum })
    );
  } catch {}
};

/**
 * Xác định Tuyến đang chạy & danh sách Tuyến đã khóa (đã chốt ca) trong ngày hôm nay của tài xế:
 * - Nếu tài xế không chọn tuyến thủ công: mọi đơn tự động gắn vào Tuyến đang chạy CHO ĐẾN KHI nộp chốt ca tuyến đó.
 * - Sau khi đã nộp chốt ca tuyến nào: tuyến đó bị KHÓA hoàn toàn, không còn đơn nào sau đó được gắn vào tuyến đã chốt nữa.
 */
export const computeDriverActiveRouteToday = (params: {
  driverId?: string | null;
  driverName?: string | null;
  driverUsername?: string | null;
  orders: Order[];
  shiftReports?: any[];
  ignoreLocalOverride?: boolean;
}) => {
  const driverId = String(params.driverId ?? '').trim();
  const driverNameLower = String(params.driverName ?? '').trim().toLowerCase();
  const driverUserLower = String(params.driverUsername ?? '').trim().toLowerCase();

  const lockedNumsSet = new Set<number>();
  const lockedNamesLowerSet = new Set<string>();
  let maxLockedNum = 0;
  let maxExistingRouteNum = 0;

  // 1. Các tuyến đã nộp chốt ca trong hôm nay -> KHÓA VĨNH VIỄN trong ngày
  if (Array.isArray(params.shiftReports)) {
    const todayDriverReports = params.shiftReports.filter((r: any) => {
      if (!isTodayDate(r?.createdAt || r?.timestamp)) return false;
      if (driverId && r?.driverId && String(r.driverId) === driverId) return true;
      if (driverUserLower && r?.driverUsername && String(r.driverUsername).toLowerCase() === driverUserLower) return true;
      if (driverNameLower && r?.driverName && String(r.driverName).trim().toLowerCase() === driverNameLower) return true;
      return false;
    });

    let totalSubmittedRoutes = 0;
    let hasGenericSubmitted = false;
    for (const r of todayDriverReports) {
      const bList =
        Array.isArray(r?.routeBreakdown) && r.routeBreakdown.length > 0
          ? r.routeBreakdown
          : [{ routeName: r?.shiftName }];
      for (const b of bList) {
        totalSubmittedRoutes += 1;
        const cleanName = String(b?.routeName ?? '').replace(/^Nộp tuyến:\s*/i, '').trim();
        const n = parseRouteNumber(cleanName);
        if (n !== null) {
          lockedNumsSet.add(n);
          lockedNamesLowerSet.add(`tuyến ${n}`);
          maxLockedNum = Math.max(maxLockedNum, n);
          maxExistingRouteNum = Math.max(maxExistingRouteNum, n);
        } else if (!isGenericRoutePlaceholder(cleanName)) {
          lockedNamesLowerSet.add(cleanName.toLowerCase());
        } else {
          hasGenericSubmitted = true;
        }
      }
    }
    if (hasGenericSubmitted && totalSubmittedRoutes > maxLockedNum) {
      for (let k = 1; k <= totalSubmittedRoutes; k++) {
        lockedNumsSet.add(k);
        lockedNamesLowerSet.add(`tuyến ${k}`);
      }
      maxLockedNum = Math.max(maxLockedNum, totalSubmittedRoutes);
      maxExistingRouteNum = Math.max(maxExistingRouteNum, maxLockedNum);
    }
  }

  // 2. Quét các đơn hôm nay của tài xế: tuyến nào có đơn isSettled = true cũng đã chốt ca -> KHÓA
  const unsettledRouteOrderCounts = new Map<number, number>();
  for (const o of params.orders || []) {
    if (!isOrderActiveOrToday(o)) continue;
    const matchDriver =
      (driverId && o.driverId === driverId) ||
      (!driverId && driverNameLower && String(o.driverName ?? '').trim().toLowerCase() === driverNameLower);
    if (!matchDriver) continue;

    const cleanRoute = String(o.routeId ?? '').trim();
    const num = parseRouteNumber(cleanRoute);
    if (num !== null) {
      maxExistingRouteNum = Math.max(maxExistingRouteNum, num);
    }

    if (o.isSettled) {
      if (num !== null) {
        lockedNumsSet.add(num);
        lockedNamesLowerSet.add(`tuyến ${num}`);
        maxLockedNum = Math.max(maxLockedNum, num);
      } else if (cleanRoute && !isGenericRoutePlaceholder(cleanRoute)) {
        lockedNamesLowerSet.add(cleanRoute.toLowerCase());
      }
    } else if (o.status !== OrderStatus.CANCELED && num !== null) {
      unsettledRouteOrderCounts.set(num, (unsettledRouteOrderCounts.get(num) || 0) + 1);
    }
  }

  // Tìm tuyến chưa chốt ca đang mở nhỏ nhất (VD: chốt Tuyến 2 trước trong khi Tuyến 1 vẫn còn đơn chưa chốt -> giữ Tuyến 1; còn bình thường là maxLockedNum + 1)
  let earliestOpenUnsettled: number | null = null;
  unsettledRouteOrderCounts.forEach((count, num) => {
    if (count > 0 && !lockedNumsSet.has(num)) {
      if (earliestOpenUnsettled === null || num < earliestOpenUnsettled) {
        earliestOpenUnsettled = num;
      }
    }
  });

  let fallbackUnlocked = maxLockedNum + 1;
  while (lockedNumsSet.has(fallbackUnlocked)) {
    fallbackUnlocked += 1;
  }

  const autoRouteNum = earliestOpenUnsettled ?? fallbackUnlocked;
  const preferred = params.ignoreLocalOverride ? 0 : getDriverPreferredRouteNumToday(driverId);
  const currentRouteNum =
    preferred > 0 && !lockedNumsSet.has(preferred) ? preferred : autoRouteNum;

  let nextStepRouteNum = Math.max(currentRouteNum, maxExistingRouteNum, maxLockedNum) + 1;
  while (lockedNumsSet.has(nextStepRouteNum)) {
    nextStepRouteNum += 1;
  }

  // Danh sách các Tuyến ĐÃ CHỐT CA (đã khóa) để hiển thị rõ trạng thái khóa
  const lockedRouteNums = Array.from(lockedNumsSet).sort((a, b) => a - b);
  const lockedRouteNames = lockedRouteNums.map((n) => `Tuyến ${n}`);

  // Danh sách các Tuyến CHƯA CHỐT CA để tài xế bấm chọn trong chi tiết đơn
  const upperCandidate = Math.max(currentRouteNum + 1, maxExistingRouteNum, fallbackUnlocked + 1);
  const selectableNums: number[] = [];
  for (let n = 1; n <= upperCandidate; n++) {
    if (!lockedNumsSet.has(n)) {
      selectableNums.push(n);
    }
  }
  if (!selectableNums.includes(currentRouteNum)) {
    selectableNums.push(currentRouteNum);
    selectableNums.sort((a, b) => a - b);
  }
  const selectableRouteNames = selectableNums.map((n) => `Tuyến ${n}`);

  const isRouteLocked = (routeName?: string | null): boolean => {
    const clean = String(routeName ?? '').trim();
    if (!clean) return false;
    const n = parseRouteNumber(clean);
    if (n !== null) return lockedNumsSet.has(n);
    return lockedNamesLowerSet.has(clean.toLowerCase());
  };

  const hasUnsettledOrdersInCurrentRoute = (unsettledRouteOrderCounts.get(currentRouteNum) || 0) > 0;

  return {
    currentRouteNum,
    currentRouteName: `Tuyến ${currentRouteNum}`,
    nextStepRouteNum,
    nextStepRouteName: `Tuyến ${nextStepRouteNum}`,
    closedFloor: maxLockedNum,
    activeOpenRouteNum: hasUnsettledOrdersInCurrentRoute ? currentRouteNum : null,
    maxExistingRouteNum,
    lockedRouteNums,
    lockedRouteNames,
    selectableRouteNames,
    isRouteLocked
  };
};
