import dotenv from 'dotenv';
import { query } from '../config/db';

dotenv.config();

const GOOGLE_SCRIPT_URL =
  process.env.GOOGLE_SCRIPT_URL ||
  'https://script.google.com/macros/s/AKfycbxIN0yxGmHN2GELHmaiGkfeekOyQt8sJjUNU_gRqOBtgcqZfb98P6J3qQK_pGWlGG0l/exec';

export const syncToGoogleSheetAsync = (action: string, payload: any) => {
  if (!GOOGLE_SCRIPT_URL || process.env.DISABLE_GOOGLE_SYNC === 'true') return;

  // Run in background (fire-and-forget / non-blocking)
  setImmediate(async () => {
    try {
      const response = await fetch(GOOGLE_SCRIPT_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action, ...payload })
      });

      if (!response.ok) {
        console.warn(`[GoogleSync] Warning: Response status ${response.status} for action ${action}`);
      } else {
        console.log(`[GoogleSync] Successfully synced action ${action} to Google Sheet`);
      }
    } catch (error) {
      console.error(`[GoogleSync] Failed to sync action ${action} to Google Sheet:`, error);
      if (payload && payload.id) {
        try {
          await query('UPDATE orders SET sync_google_status = $1 WHERE id = $2', ['FAILED', payload.id]);
        } catch (dbErr) {
          console.error('[GoogleSync] Failed to mark sync status in DB:', dbErr);
        }
      }
    }
  });
};

// ==========================================================
// ĐỒNG BỘ CHIỀU VỀ: GOOGLE SHEETS (BIZPOS / POS WEBHOOK + DỮ LIỆU CŨ) -> POSTGRESQL
// ==========================================================

const VALID_STATUSES = new Set(['ASSIGNED', 'DELIVERING', 'ARRIVED', 'DELIVERED', 'CANCELED']);

/**
 * Chuẩn hóa chuỗi ngày giờ từ Google Sheets ("2026-12-05T07:31:00.000Z", "10:20:26 31/08/2026", "27/7/2026"...)
 * sang ISO UTC chuẩn cho cột TIMESTAMPTZ của PostgreSQL.
 */
export function parseSheetDateToISO(input: any): string {
  if (!input) return new Date().toISOString();
  if (typeof input === 'number') {
    const d = new Date(input);
    return isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
  }
  const str = String(input).trim();
  if (!str) return new Date().toISOString();

  // Định dạng có dấu "/" kiểu Việt Nam (mặc định múi giờ +07:00)
  if (str.includes('/')) {
    const parts = str.split(/[ ,/:]+/).filter(Boolean);
    const pad = (n: string | number) => String(parseInt(String(n), 10) || 0).padStart(2, '0');
    if (parts.length >= 6) {
      const p5 = parseInt(parts[5], 10);
      const p2 = parseInt(parts[2], 10);
      if (p5 > 2000) {
        // HH:mm:ss DD/MM/YYYY
        const iso = `${p5}-${pad(parts[4])}-${pad(parts[3])}T${pad(parts[0])}:${pad(parts[1])}:${pad(parts[2])}+07:00`;
        const d = new Date(iso);
        if (!isNaN(d.getTime())) return d.toISOString();
      } else if (p2 > 2000) {
        // DD/MM/YYYY HH:mm:ss
        const iso = `${p2}-${pad(parts[1])}-${pad(parts[0])}T${pad(parts[3])}:${pad(parts[4])}:${pad(parts[5])}+07:00`;
        const d = new Date(iso);
        if (!isNaN(d.getTime())) return d.toISOString();
      }
    } else if (parts.length >= 3) {
      const p2 = parseInt(parts[2], 10);
      if (p2 > 2000) {
        const iso = `${p2}-${pad(parts[1])}-${pad(parts[0])}T00:00:00+07:00`;
        const d = new Date(iso);
        if (!isNaN(d.getTime())) return d.toISOString();
      }
    }
  }

  const parsed = new Date(str);
  return isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
}

const cleanStr = (val: any, maxLen: number): string => String(val ?? '').trim().slice(0, maxLen);

/** Chuẩn hóa SĐT POS / Google Sheets (tách SĐT khi kèm ghi chú chữ, thêm số 0 đầu bị mất, tự tách SĐT ghi trong tên KH) */
function normalizeSheetPhone(rawPhone: any, fallbackText?: any): string {
  const rawStr = String(rawPhone ?? '');
  const embedded = rawStr.match(/\b(0[35789]\d{8})\b/);
  if (embedded) return embedded[1];

  const digits = rawStr.replace(/[^\d+]/g, '');
  if (/^0\d{9,10}$/.test(digits)) return digits;
  if (/^[35789]\d{8}$/.test(digits)) return `0${digits}`;
  if (digits.length >= 9 && digits.length <= 12) return digits;
  if (fallbackText) {
    const m = String(fallbackText).match(/\b(0[35789]\d{8})\b/);
    if (m) return m[1];
  }
  return '';
}

/** Loại bỏ tọa độ mặc định TP.HCM (10.762622, 106.660172) khi đơn chưa có tọa độ thật */
function sanitizeSheetCoords(loc: any): { lat: number | null; lng: number | null } {
  const lat = loc?.lat !== undefined && loc?.lat !== null && loc?.lat !== '' ? Number(loc.lat) : null;
  const lng = loc?.lng !== undefined && loc?.lng !== null && loc?.lng !== '' ? Number(loc.lng) : null;
  if (!lat || !lng || isNaN(lat) || isNaN(lng)) return { lat: null, lng: null };
  if (Math.abs(lat - 10.762622) < 0.005 && Math.abs(lng - 106.660172) < 0.005) {
    return { lat: null, lng: null };
  }
  return { lat, lng };
}

/** Mốc 00:00:00 hôm nay theo giờ Việt Nam (Asia/Ho_Chi_Minh) tính bằng ms */
function getVietnamStartOfTodayMs(now = new Date()): number {
  const vnDateStr = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });
  return new Date(`${vnDateStr}T00:00:00+07:00`).getTime();
}

let isPullSyncRunning = false;
let hasCompletedFullBootstrap = false;

async function fetchSheetAction(action: string, timeoutMs = 25000): Promise<any[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${GOOGLE_SCRIPT_URL}?action=${encodeURIComponent(action)}`, {
      method: 'GET',
      signal: controller.signal
    });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data) ? data : [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Đồng bộ đơn hàng mới vừa đổ vào Google Sheet và dữ liệu lịch sử về PostgreSQL.
 * Sử dụng ON CONFLICT (id) DO NOTHING để KHÔNG BAO GIỜ ghi đè trạng thái đơn hàng đã được xử lý trên PostgreSQL.
 */
export async function syncFromGoogleSheetToPostgres(mode: 'FULL' | 'RECENT' = 'RECENT'): Promise<{
  importedOrders: number;
  importedCustomers: number;
  importedShifts: number;
  importedExpenses: number;
}> {
  if (!GOOGLE_SCRIPT_URL || process.env.DISABLE_GOOGLE_SYNC === 'true') {
    return { importedOrders: 0, importedCustomers: 0, importedShifts: 0, importedExpenses: 0 };
  }
  if (isPullSyncRunning) {
    return { importedOrders: 0, importedCustomers: 0, importedShifts: 0, importedExpenses: 0 };
  }

  isPullSyncRunning = true;
  let importedOrders = 0;
  let importedCustomers = 0;
  let importedShifts = 0;
  let importedExpenses = 0;

  try {
    // 1. Lấy bảng ánh xạ nhân sự từ PostgreSQL để khớp driver_id chính xác (tránh lỗi khóa ngoại do lệch 1 chữ số cuối ở dữ liệu cũ)
    const usersRes = await query('SELECT id, username, full_name FROM users');
    const userIds = new Set<string>();
    const userByName = new Map<string, { id: string; fullName: string }>();
    const usersList: Array<{ id: string; fullName: string }> = [];

    for (const u of usersRes.rows) {
      userIds.add(u.id);
      const fullName = String(u.full_name || '').trim();
      if (fullName) userByName.set(fullName.toLowerCase(), { id: u.id, fullName });
      usersList.push({ id: u.id, fullName });
    }

    const resolveDriver = (rawId: any, rawName: any): { driverId: string | null; driverName: string | null } => {
      const idStr = String(rawId ?? '').trim();
      const nameStr = String(rawName ?? '').trim();
      const hasMeaningfulName = nameStr && nameStr !== 'Chưa gán' && nameStr !== 'unknown';

      if (idStr && userIds.has(idStr)) {
        const found = usersList.find((u) => u.id === idStr);
        return { driverId: idStr, driverName: hasMeaningfulName ? cleanStr(nameStr, 100) : found?.fullName || null };
      }
      if (idStr && idStr.startsWith('U') && idStr.length >= 12) {
        const prefixMatch = usersList.find((u) => idStr.startsWith(u.id) || u.id.startsWith(idStr));
        if (prefixMatch) {
          return { driverId: prefixMatch.id, driverName: prefixMatch.fullName };
        }
      }
      if (hasMeaningfulName) {
        const byName = userByName.get(nameStr.toLowerCase());
        if (byName) return { driverId: byName.id, driverName: byName.fullName };
      }
      return { driverId: null, driverName: null };
    };

    // 2. Khi chạy FULL (lúc khởi động hoặc khi DB trống): đồng bộ cả Khách hàng, Chốt ca cũ và Khoản chi cũ
    if (mode === 'FULL') {
      const [sheetCustomers, sheetShifts, sheetExpenses] = await Promise.all([
        fetchSheetAction('getCustomers').catch(() => []),
        fetchSheetAction('getShiftReports').catch(() => []),
        fetchSheetAction('getExpenses').catch(() => [])
      ]);

      for (const c of sheetCustomers) {
        if (!c || !c.name) continue;
        const cid = cleanStr(c.id || `CUST-${Date.now()}-${Math.floor(Math.random() * 1000)}`, 100);
        const coords = sanitizeSheetCoords(c.location);
        const r = await query(
          `INSERT INTO customers (id, name, phone, address, lat, lng)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (id) DO NOTHING`,
          [cid, cleanStr(c.name, 150), normalizeSheetPhone(c.phone, c.name), String(c.address ?? '').trim(), coords.lat, coords.lng]
        );
        importedCustomers += r.rowCount || 0;
      }

      for (const s of sheetShifts) {
        if (!s || !s.id) continue;
        const sid = cleanStr(s.id, 100);
        const createdIso = parseSheetDateToISO(s.createdAt || s.timestamp);
        const isLegacyTest = new Date(createdIso).getTime() < new Date('2026-12-01T00:00:00+07:00').getTime();
        const isConf = s.status === 'Đã xác nhận' || s.status === 'CONFIRMED' || isLegacyTest;
        const imgs = Array.isArray(s.shiftImages)
          ? s.shiftImages.map((x: any) => String(x).trim()).filter(Boolean)
          : s.shiftImages
          ? String(s.shiftImages)
              .split(/[\r\n,]+/)
              .map((x) => x.trim())
              .filter(Boolean)
          : [];
        const orderIds = Array.isArray(s.orderIds)
          ? s.orderIds.map((x: any) => String(x).trim()).filter(Boolean)
          : [];
        const totalCod = Number(s.totalCOD) || 0;
        const resolved = resolveDriver(s.driverId, s.driverName);
        const r = await query(
          `INSERT INTO shift_reports (
             id, driver_id, driver_name, driver_username, shift_name,
             total_delivered, total_order_value, total_cod, total_cash, total_bank,
             additional_fee, fee_note, fee_image, shift_images, order_ids, route_breakdown,
             status, confirmed_at, created_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,0,$10,$11,$12,$13,$14,$15,$16,$17,$18)
           ON CONFLICT (id) DO NOTHING`,
          [
            sid,
            resolved.driverId,
            cleanStr(s.driverName || resolved.driverName || 'Tài xế', 100),
            cleanStr(s.driverUsername, 100),
            cleanStr(s.shiftName || 'Nộp tuyến', 150),
            parseInt(s.totalDelivered || 0, 10) || 0,
            Number(s.totalOrderValue) || 0,
            totalCod,
            totalCod,
            Number(s.additionalFee) || 0,
            String(s.feeNote ?? ''),
            String(s.feeImage ?? ''),
            JSON.stringify(imgs),
            JSON.stringify(orderIds),
            JSON.stringify(Array.isArray(s.routeBreakdown) ? s.routeBreakdown : []),
            isConf ? 'CONFIRMED' : 'PENDING',
            isConf ? createdIso : null,
            createdIso
          ]
        );
        importedShifts += r.rowCount || 0;
      }

      for (const e of sheetExpenses) {
        if (!e || !e.id || !e.note) continue;
        const eid = cleanStr(e.id, 100);
        const createdIso = parseSheetDateToISO(e.createdAt || e.timestamp);
        const r = await query(
          `INSERT INTO expenses (id, note, amount, image_url, accountant_name, created_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (id) DO NOTHING`,
          [
            eid,
            String(e.note).trim(),
            Number(e.amount) || 0,
            String(e.image ?? ''),
            cleanStr(e.createdBy || e.accountantName || 'Kế Toán', 100),
            createdIso
          ]
        );
        importedExpenses += r.rowCount || 0;
      }
    }

    // 3. Đồng bộ Đơn hàng (hóa đơn POS mới đổ về ở cuối Sheet + đơn lịch sử khi chạy FULL)
    const sheetOrders = await fetchSheetAction('getOrders', 35000);
    if (sheetOrders.length > 0) {
      // Ở chế độ RECENT (chạy định kỳ mỗi 20s): chỉ quét 300 dòng cuối (nơi ghi hóa đơn mới) để siêu nhẹ
      const sliceToProcess = mode === 'FULL' ? sheetOrders : sheetOrders.slice(-300);

      // Lọc trùng theo id (giữ bản ghi xuất hiện sau cùng trên Sheet)
      const dedupMap = new Map<string, any>();
      for (const raw of sliceToProcess) {
        if (raw && raw.id) {
          dedupMap.set(cleanStr(raw.id, 100), raw);
        }
      }
      const candidates = Array.from(dedupMap.values());

      // Chia lô 250 đơn / câu lệnh SQL để nạp 10,000+ đơn trong ~1 giây mà không nghẽn kết nối
      const startOfTodayMs = getVietnamStartOfTodayMs();
      const BATCH_SIZE = 250;
      for (let start = 0; start < candidates.length; start += BATCH_SIZE) {
        const chunk = candidates.slice(start, start + BATCH_SIZE);
        const values: any[] = [];
        const placeholders: string[] = [];
        let p = 1;

        for (const o of chunk) {
          const id = cleanStr(o.id, 100);
          const customerName = cleanStr(o.customerName || 'Khách lẻ', 150);
          const address = String(o.address ?? '').trim();
          const customerPhone = cleanStr(normalizeSheetPhone(o.customerPhone, `${customerName} ${address}`), 50);
          const coords = sanitizeSheetCoords(o.location);
          const lat = coords.lat;
          const lng = coords.lng;
          const orderValue = Number(o.orderValue ?? o.totalAmount ?? 0) || 0;
          const rawStatus = cleanStr(o.status || 'ASSIGNED', 30).toUpperCase();
          const status = VALID_STATUSES.has(rawStatus) ? rawStatus : 'ASSIGNED';
          const codAmount =
            status === 'DELIVERED' && o.codTransaction?.amount !== undefined
              ? Number(o.codTransaction.amount) || 0
              : Number(o.codAmount ?? orderValue) || 0;
          const itemsSummary =
            o.itemsString !== undefined && o.itemsString !== null
              ? String(o.itemsString)
              : Array.isArray(o.items)
              ? o.items.join(', ')
              : '';
          const note = String(o.note ?? '');
          const { driverId, driverName } = resolveDriver(o.driverId, o.driverName);
          const podImageUrl = o.proofOfDelivery?.imageUrl ? String(o.proofOfDelivery.imageUrl) : null;
          const podTimestamp = o.proofOfDelivery?.timestamp ? Number(o.proofOfDelivery.timestamp) || null : null;
          const orderImage = o.orderImage ? String(o.orderImage) : null;
          const routeId = cleanStr(o.routeId, 100);
          const paymentMethod = cleanStr(o.codTransaction?.method || o.paymentMethod || 'CASH', 30) || 'CASH';
          const completedAtFormatted = cleanStr(o.completedAtFormatted, 100);
          const createdIso = parseSheetDateToISO(o.createdAt);
          const createdMs = new Date(createdIso).getTime();
          const isHistoricalDelivered = status === 'DELIVERED' && createdMs < startOfTodayMs;
          const isSettled = Boolean(o.isSettled) || isHistoricalDelivered;

          placeholders.push(
            `($${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},0,$${p++},$${p++},'[]'::jsonb,$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},'SYNCED',$${p++},$${p++})`
          );
          values.push(
            id,
            customerName,
            customerPhone,
            address,
            lat,
            lng,
            codAmount,
            orderValue,
            itemsSummary,
            note,
            status,
            driverId,
            driverName,
            podImageUrl,
            podTimestamp,
            orderImage,
            routeId,
            paymentMethod,
            isSettled,
            completedAtFormatted,
            createdIso,
            createdIso
          );
        }

        if (placeholders.length > 0) {
          const ins = await query(
            `INSERT INTO orders (
               id, customer_name, customer_phone, address, lat, lng,
               cod_amount, shipping_fee, total_amount, items_summary, items_detail,
               note, status, driver_id, driver_name, pod_image_url, pod_timestamp, order_image,
               route_id, payment_method, is_settled, completed_at_formatted, sync_google_status, created_at, updated_at
             ) VALUES ${placeholders.join(',')}
             ON CONFLICT (id) DO NOTHING`,
            values
          );
          importedOrders += ins.rowCount || 0;
        }
      }
    }

    if (importedOrders > 0 || importedCustomers > 0 || importedShifts > 0 || importedExpenses > 0) {
      console.log(
        `[GoogleSync<-Sheet] Mode=${mode}: +${importedOrders} orders, +${importedCustomers} customers, +${importedShifts} shifts, +${importedExpenses} expenses`
      );
    }
  } catch (err) {
    console.warn(`[GoogleSync<-Sheet] Pull sync warning (${mode}):`, err);
  } finally {
    isPullSyncRunning = false;
  }

  return { importedOrders, importedCustomers, importedShifts, importedExpenses };
}

/**
 * Khởi chạy đồng bộ tự động 2 chiều:
 * - Lần đầu khi bật server: nạp toàn bộ dữ liệu lịch sử & hóa đơn POS từ Google Sheets về PostgreSQL.
 * - Mỗi 20 giây: quét nhanh các hóa đơn mới vừa đổ vào cuối Google Sheet.
 */
export function startGoogleSheetPolling(intervalMs = 20000) {
  if (!GOOGLE_SCRIPT_URL || process.env.DISABLE_GOOGLE_SYNC === 'true') return;

  setTimeout(async () => {
    await syncFromGoogleSheetToPostgres('FULL');
    hasCompletedFullBootstrap = true;
  }, 1500);

  setInterval(() => {
    if (!hasCompletedFullBootstrap) return;
    syncFromGoogleSheetToPostgres('RECENT').catch(() => {});
  }, intervalMs);
}
