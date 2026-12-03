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

/**
 * Kiểm tra đơn hàng thuộc về hôm nay HOẶC là đơn tồn chưa hoàn thành từ ngày trước
 */
export const isOrderActiveOrToday = (order: Order): boolean => {
  if (
    order.status === OrderStatus.ASSIGNED ||
    order.status === OrderStatus.DELIVERING ||
    order.status === OrderStatus.ARRIVED
  ) {
    return true;
  }
  const dateObj = parseFlexibleDate(order.createdAt, order.id);
  if (!dateObj) return true;
  return isTodayDate(dateObj);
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
 * Chuẩn hóa tên hiển thị hình thức thanh toán
 */
export const formatPaymentMethod = (method?: string | null): string => {
  if (!method) return 'Tiền mặt';
  const upper = String(method).toUpperCase().trim();
  if (upper === 'TRANSFER' || upper === 'BANK_TRANSFER') return 'Chuyển khoản';
  if (upper === 'QR' || upper === 'VIETQR') return 'Mã QR';
  return 'Tiền mặt';
};
