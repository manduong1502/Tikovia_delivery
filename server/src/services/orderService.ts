import { query } from '../config/db';
import { syncToGoogleSheetAsync } from './googleSyncService';
import { hashPassword, verifyPassword, signToken, saveBase64ImageIfPresent } from '../utils/security';

export const formatVNDateTime = (input?: Date | string | number): string => {
  const d = input ? new Date(input) : new Date();
  if (isNaN(d.getTime())) return '';
  return d.toLocaleString('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  });
};

export const formatVNDateOnly = (input?: Date | string | number): string => {
  const d = input ? new Date(input) : new Date();
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  });
};

export const formatVNDateKey = (input?: Date | string | number): string => {
  const d = input ? new Date(input) : new Date();
  if (isNaN(d.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(d);
  const y = parts.find((p) => p.type === 'year')?.value || '';
  const m = parts.find((p) => p.type === 'month')?.value || '';
  const day = parts.find((p) => p.type === 'day')?.value || '';
  return y && m && day ? `${y}-${m}-${day}` : '';
};

export const parseRouteNum = (routeName?: string | null): number | null => {
  const raw = String(routeName ?? '').trim();
  const m = raw.match(/^tuyến\s*(\d+)$/i);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  return n > 0 ? n : null;
};

export const isGenericRoute = (routeName?: string | null): boolean => {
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

/**
 * Ngữ cảnh Tuyến trong ngày hôm nay của một tài xế trên PostgreSQL:
 * - Chỉ các Tuyến ĐÃ NỘP CHỐT CA (shift_reports hôm nay hoặc có đơn is_settled = TRUE hôm nay) mới bị KHÓA.
 * - Khi chưa nộp chốt ca: mọi đơn chưa chọn tuyến sẽ tự động gắn vào Tuyến đang chạy.
 * - Sau khi đã chốt ca tuyến nào: tuyến đó bị khóa hoàn toàn, không còn đơn nào sau đó được gắn vào tuyến đó nữa.
 */
export const getDriverRouteContextToday = async (driverId: string, driverName?: string | null) => {
  const lockedNums = new Set<number>();
  const lockedNamesLower = new Set<string>();
  let maxLockedNum = 0;

  // 1. Các tuyến đã nộp chốt ca hôm nay của tài xế -> KHÓA
  const shiftRes = await query(
    `
    SELECT shift_name, route_breakdown
    FROM shift_reports
    WHERE (driver_id = $1 OR ($2::text != '' AND LOWER(TRIM(driver_name)) = LOWER(TRIM($2::text))))
      AND created_at >= (date_trunc('day', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh')
  `,
    [driverId, driverName || '']
  );

  let totalSubmittedRoutes = 0;
  let hasGenericSubmitted = false;
  for (const sr of shiftRes.rows) {
    const bList =
      Array.isArray(sr.route_breakdown) && sr.route_breakdown.length > 0
        ? sr.route_breakdown
        : [{ routeName: String(sr.shift_name || '').replace(/^Nộp tuyến:\s*/i, '').trim() }];
    for (const b of bList) {
      totalSubmittedRoutes += 1;
      const cleanName = String(b?.routeName || '').trim();
      const n = parseRouteNum(cleanName);
      if (n !== null) {
        lockedNums.add(n);
        lockedNamesLower.add(`tuyến ${n}`);
        maxLockedNum = Math.max(maxLockedNum, n);
      } else if (!isGenericRoute(cleanName)) {
        lockedNamesLower.add(cleanName.toLowerCase());
      } else {
        hasGenericSubmitted = true;
      }
    }
  }
  if (hasGenericSubmitted && totalSubmittedRoutes > maxLockedNum) {
    for (let k = 1; k <= totalSubmittedRoutes; k++) {
      lockedNums.add(k);
      lockedNamesLower.add(`tuyến ${k}`);
    }
    maxLockedNum = Math.max(maxLockedNum, totalSubmittedRoutes);
  }

  // 2. Các đơn hôm nay của tài xế: tuyến nào đã is_settled = TRUE cũng đã chốt ca -> KHÓA
  const ordRes = await query(
    `
    SELECT route_id, status, COALESCE(is_settled, FALSE) AS is_settled
    FROM orders
    WHERE driver_id = $1
      AND (
        created_at >= (date_trunc('day', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh')
        OR (
          status = 'DELIVERED'
          AND pod_timestamp IS NOT NULL
          AND pod_timestamp >= EXTRACT(EPOCH FROM (date_trunc('day', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh')) * 1000
        )
      )
  `,
    [driverId]
  );

  const unsettledRouteCounts = new Map<number, number>();
  for (const row of ordRes.rows) {
    const cleanRoute = String(row.route_id || '').trim();
    const num = parseRouteNum(cleanRoute);
    if (row.is_settled) {
      if (num !== null) {
        lockedNums.add(num);
        lockedNamesLower.add(`tuyến ${num}`);
        maxLockedNum = Math.max(maxLockedNum, num);
      } else if (cleanRoute && !isGenericRoute(cleanRoute)) {
        lockedNamesLower.add(cleanRoute.toLowerCase());
      }
    } else if (row.status !== 'CANCELED' && num !== null) {
      unsettledRouteCounts.set(num, (unsettledRouteCounts.get(num) || 0) + 1);
    }
  }

  let earliestOpenUnsettled: number | null = null;
  unsettledRouteCounts.forEach((count, num) => {
    if (count > 0 && !lockedNums.has(num)) {
      if (earliestOpenUnsettled === null || num < earliestOpenUnsettled) {
        earliestOpenUnsettled = num;
      }
    }
  });

  let fallbackUnlocked = maxLockedNum + 1;
  while (lockedNums.has(fallbackUnlocked)) {
    fallbackUnlocked += 1;
  }

  const activeRouteNum = earliestOpenUnsettled ?? fallbackUnlocked;
  const activeRunningRouteName = `Tuyến ${activeRouteNum}`;

  const isRouteLocked = (routeName?: string | null): boolean => {
    const clean = String(routeName ?? '').trim();
    if (!clean) return false;
    const n = parseRouteNum(clean);
    if (n !== null) return lockedNums.has(n);
    return lockedNamesLower.has(clean.toLowerCase());
  };

  return {
    lockedNums,
    lockedNamesLower,
    maxLockedNum,
    activeRouteNum,
    activeRunningRouteName,
    isRouteLocked
  };
};

export const resolveActiveDriverRouteToday = async (
  driverId: string,
  driverName?: string | null,
  preferredRouteId?: string | null,
  options?: { strictRejectLocked?: boolean }
): Promise<string> => {
  const ctx = await getDriverRouteContextToday(driverId, driverName);

  const cleanPref = String(preferredRouteId ?? '').trim();
  if (cleanPref && !isGenericRoute(cleanPref)) {
    const prefNum = parseRouteNum(cleanPref);
    const normalizedCandidate = prefNum !== null ? `Tuyến ${prefNum}` : cleanPref;

    if (ctx.isRouteLocked(normalizedCandidate)) {
      if (options?.strictRejectLocked) {
        const lockedErr: any = new Error(
          `${normalizedCandidate} đã nộp chốt ca trong hôm nay nên đã khóa, không thể gắn thêm đơn vào tuyến này!`
        );
        lockedErr.statusCode = 409;
        throw lockedErr;
      }
      return ctx.activeRunningRouteName;
    }

    return normalizedCandidate;
  }

  return ctx.activeRunningRouteName;
};

// ==========================================================
// 1. ORDERS SERVICE
// ==========================================================

export const mapOrderToFrontend = (row: any) => {
  const codAmount = parseFloat(row.cod_amount || 0);
  const orderValue = parseFloat(row.total_amount || row.cod_amount || 0);
  const podTimestamp = row.pod_timestamp
    ? Number(row.pod_timestamp)
    : new Date(row.created_at || Date.now()).getTime();

  return {
    id: row.id,
    customerName: row.customer_name || '',
    customerPhone: row.customer_phone || '',
    address: row.address || '',
    lat: row.lat !== null && row.lat !== undefined ? parseFloat(row.lat) : undefined,
    lng: row.lng !== null && row.lng !== undefined ? parseFloat(row.lng) : undefined,
    location:
      row.lat !== null && row.lng !== null && row.lat !== undefined && row.lng !== undefined
        ? { lat: parseFloat(row.lat), lng: parseFloat(row.lng) }
        : { lat: 16.047079, lng: 108.20623 },
    codAmount,
    orderValue,
    shippingFee: parseFloat(row.shipping_fee || 0),
    totalAmount: orderValue,
    itemsSummary: row.items_summary || '',
    items: row.items_summary
      ? String(row.items_summary)
          .split(/[|,]/)
          .map((s: string) => s.trim())
          .filter(Boolean)
      : [],
    itemsDetail: row.items_detail || [],
    note: row.note || '',
    status: row.status,
    driverId: row.driver_id || undefined,
    driverName: row.driver_name || undefined,
    podImageUrl: row.pod_image_url || undefined,
    proofOfDelivery: row.pod_image_url
      ? {
          imageUrl: row.pod_image_url,
          timestamp: podTimestamp,
          location: { lat: parseFloat(row.lat || 0), lng: parseFloat(row.lng || 0), timestamp: podTimestamp },
          address: row.pod_address || undefined
        }
      : undefined,
    codTransaction:
      row.status === 'DELIVERED'
        ? {
            amount: codAmount,
            method: row.payment_method || 'CASH',
            collectedAt: podTimestamp,
            discrepancy: codAmount - orderValue
          }
        : undefined,
    podSignature: row.pod_signature || undefined,
    orderImage: row.order_image || undefined,
    routeId: row.route_id || '',
    paymentMethod: row.payment_method || 'CASH',
    isSettled: Boolean(row.is_settled),
    shiftReportId: row.shift_report_id || undefined,
    cancelReason: row.cancel_reason || undefined,
    completedAtFormatted: row.completed_at_formatted || '',
    overtimeString: row.overtime_string || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
};

export const orderService = {
  async getAllOrders(limit = 2000) {
    const res = await query(
      `
      SELECT * FROM orders 
      ORDER BY created_at DESC 
      LIMIT $1
    `,
      [limit]
    );
    return res.rows.map(mapOrderToFrontend);
  },

  async getOrdersByDriver(driverId: string) {
    // Mỗi ngày mới (00:00 giờ Việt Nam) tự động reset: chỉ trả về đơn hôm nay của tài xế + đơn mới chưa gán của hôm nay
    const res = await query(
      `
      SELECT * FROM orders 
      WHERE driver_id = $1
        AND (
          created_at >= (date_trunc('day', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh')
          OR (
            status = 'DELIVERED'
            AND pod_timestamp IS NOT NULL
            AND pod_timestamp >= EXTRACT(EPOCH FROM (date_trunc('day', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh')) * 1000
          )
        )
         OR (
           (driver_id IS NULL OR driver_id = '')
           AND status NOT IN ('DELIVERED', 'CANCELED')
           AND created_at >= (date_trunc('day', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh')
         )
      ORDER BY created_at DESC 
      LIMIT 500
    `,
      [driverId]
    );
    return res.rows.map(mapOrderToFrontend);
  },

  async getOrderBrief(id: string) {
    const res = await query('SELECT id, driver_id, driver_name, status, is_settled FROM orders WHERE id = $1', [id]);
    return res.rows[0] || null;
  },

  async createOrder(orderData: any) {
    const id = orderData.id || `DH-${Date.now()}`;
    const customerName = orderData.customerName || orderData.customer_name || '';
    const customerPhone = orderData.customerPhone || orderData.customer_phone || '';
    const address = orderData.address || '';
    const lat = orderData.location?.lat ?? orderData.lat ?? null;
    const lng = orderData.location?.lng ?? orderData.lng ?? null;
    const orderValue = Number(orderData.orderValue ?? orderData.totalAmount ?? orderData.codAmount ?? 0);
    const codAmount = Number(orderData.codAmount ?? orderData.orderValue ?? 0);
    const shippingFee = Number(orderData.shippingFee ?? orderData.shipping_fee ?? 0);
    const totalAmount = orderValue || codAmount + shippingFee;
    const itemsSummary =
      orderData.itemsString ||
      orderData.itemsSummary ||
      orderData.items_summary ||
      (Array.isArray(orderData.items) ? orderData.items.join(', ') : '');
    const itemsDetail = JSON.stringify(orderData.itemsDetail || orderData.items_detail || []);
    const note = orderData.note || '';
    const status = orderData.status || 'ASSIGNED';

    // Nếu không gán tài xế hoặc truyền chuỗi rỗng/unknown thì để NULL để vào danh sách đơn mới chờ nhận
    const rawDriverId = orderData.driverId ?? orderData.driver_id ?? null;
    const driverId =
      rawDriverId && rawDriverId !== 'unknown' && rawDriverId !== 'Chưa gán' && rawDriverId !== ''
        ? rawDriverId
        : null;
    const driverName = driverId ? orderData.driverName || orderData.driver_name || null : null;

    const rawOrderImage = orderData.orderImage || orderData.order_image || null;
    const storedOrderImage = rawOrderImage ? saveBase64ImageIfPresent(rawOrderImage, 'order') : null;

    const rawRouteId = String(orderData.routeId ?? orderData.route_id ?? '').trim();
    let routeId = '';
    if (driverId) {
      routeId = await resolveActiveDriverRouteToday(driverId, driverName, rawRouteId);
    } else if (rawRouteId && !isGenericRoute(rawRouteId) && parseRouteNum(rawRouteId) === null) {
      // Đơn chưa gán tài xế: chỉ giữ tên tuyến riêng (VD: "Tuyến Sơn Trà"), còn mặc định để trống cho tới khi tài xế nhận đơn
      routeId = rawRouteId;
    }
    const completedAtFormatted = orderData.completedAtFormatted || orderData.completed_at_formatted || '';
    const overtimeString = orderData.overtimeString || orderData.overtime_string || '';

    const res = await query(
      `
      INSERT INTO orders (
        id, customer_name, customer_phone, address, lat, lng, 
        cod_amount, shipping_fee, total_amount, items_summary, items_detail, 
        note, status, driver_id, driver_name, order_image, route_id,
        completed_at_formatted, overtime_string, sync_google_status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, 'SYNCED')
      ON CONFLICT (id) DO UPDATE SET
        customer_name = EXCLUDED.customer_name,
        customer_phone = EXCLUDED.customer_phone,
        address = EXCLUDED.address,
        lat = EXCLUDED.lat,
        lng = EXCLUDED.lng,
        cod_amount = EXCLUDED.cod_amount,
        shipping_fee = EXCLUDED.shipping_fee,
        total_amount = EXCLUDED.total_amount,
        items_summary = EXCLUDED.items_summary,
        items_detail = EXCLUDED.items_detail,
        note = EXCLUDED.note,
        status = EXCLUDED.status,
        driver_id = EXCLUDED.driver_id,
        driver_name = EXCLUDED.driver_name,
        order_image = COALESCE(EXCLUDED.order_image, orders.order_image),
        route_id = EXCLUDED.route_id,
        completed_at_formatted = EXCLUDED.completed_at_formatted,
        overtime_string = EXCLUDED.overtime_string,
        updated_at = NOW()
      RETURNING *
    `,
      [
        id,
        customerName,
        customerPhone,
        address,
        lat,
        lng,
        codAmount,
        shippingFee,
        totalAmount,
        itemsSummary,
        itemsDetail,
        note,
        status,
        driverId,
        driverName,
        storedOrderImage,
        routeId,
        completedAtFormatted,
        overtimeString
      ]
    );

    const created = mapOrderToFrontend(res.rows[0]);

    // Tự động lưu khách hàng mới vào danh bạ nếu có tên & SĐT/địa chỉ
    if (customerName && (customerPhone || address)) {
      customerService
        .upsertCustomerByPhoneOrName({
          name: customerName,
          phone: customerPhone,
          address,
          location: lat && lng ? { lat: Number(lat), lng: Number(lng) } : undefined
        })
        .catch(() => {});
    }

    // Dual-sync to Google Sheet in background
    syncToGoogleSheetAsync('saveOrder', {
      ...created,
      orderImage: rawOrderImage || storedOrderImage
    });

    return created;
  },

  async updateStatus(
    id: string,
    status: string,
    podData?: {
      podImageUrl?: string;
      podSignature?: string;
      podAddress?: string;
      podTimestamp?: number;
      podLat?: number;
      podLng?: number;
      note?: string;
      codAmount?: number;
      paymentMethod?: string;
      cancelReason?: string;
      isSettled?: boolean;
      completedAtFormatted?: string;
      overtimeString?: string;
      driverId?: string;
      driverName?: string;
      routeId?: string;
    }
  ) {
    const existingRes = await query(
      'SELECT driver_id, driver_name, route_id, COALESCE(is_settled, FALSE) AS is_settled FROM orders WHERE id = $1',
      [id]
    );
    if (existingRes.rowCount === 0) {
      throw new Error(`Order ${id} not found`);
    }
    const existingRow = existingRes.rows[0];

    const fields: string[] = ['status = $2', 'updated_at = NOW()'];
    const values: any[] = [id, status];
    let idx = 3;

    let effectiveDriverId: string | null = existingRow.driver_id || null;
    let effectiveDriverName: string | null = existingRow.driver_name || null;

    if (podData?.driverId !== undefined) {
      const cleanDriverId =
        podData.driverId && podData.driverId !== 'unknown' && podData.driverId !== 'Chưa gán'
          ? podData.driverId
          : null;
      fields.push(`driver_id = $${idx++}`);
      values.push(cleanDriverId);
      effectiveDriverId = cleanDriverId;
    }
    if (podData?.driverName !== undefined) {
      fields.push(`driver_name = $${idx++}`);
      values.push(podData.driverName || null);
      effectiveDriverName = podData.driverName || null;
    }

    // Nếu đơn chưa nộp chốt ca và đã có tài xế: tự động gắn vào Tuyến đang chạy nếu quên chọn tuyến, hoặc tự nhảy sang tuyến kế tiếp nếu tuyến cũ trên đơn đã bị chốt ca
    if (!existingRow.is_settled && effectiveDriverId) {
      const requestedOrExistingRoute =
        podData?.routeId !== undefined && String(podData.routeId).trim() !== ''
          ? String(podData.routeId).trim()
          : String(existingRow.route_id || '').trim();
      const safeRouteId = await resolveActiveDriverRouteToday(
        effectiveDriverId,
        effectiveDriverName,
        requestedOrExistingRoute
      );
      if (safeRouteId !== String(existingRow.route_id || '').trim()) {
        fields.push(`route_id = $${idx++}`);
        values.push(safeRouteId);
      }
    }
    if (podData?.podImageUrl) {
      const savedPodUrl = saveBase64ImageIfPresent(podData.podImageUrl, 'pod');
      fields.push(`pod_image_url = $${idx++}`);
      values.push(savedPodUrl);
    }
    if (podData?.podSignature) {
      fields.push(`pod_signature = $${idx++}`);
      values.push(podData.podSignature);
    }
    if (podData?.podAddress !== undefined) {
      fields.push(`pod_address = $${idx++}`);
      values.push(podData.podAddress);
    }
    if (podData?.podTimestamp !== undefined) {
      fields.push(`pod_timestamp = $${idx++}`);
      values.push(podData.podTimestamp);
    }
    if (podData?.podLat && podData?.podLng) {
      // Nếu đơn chưa có tọa độ thật, lưu luôn tọa độ thực tế nơi tài xế chụp ảnh giao hàng
      fields.push(`lat = COALESCE(lat, $${idx++})`);
      values.push(Number(podData.podLat));
      fields.push(`lng = COALESCE(lng, $${idx++})`);
      values.push(Number(podData.podLng));
    }
    if (podData?.note !== undefined) {
      fields.push(`note = $${idx++}`);
      values.push(podData.note);
    }
    if (podData?.codAmount !== undefined) {
      fields.push(`cod_amount = $${idx++}`);
      values.push(podData.codAmount);
    }
    if (podData?.paymentMethod !== undefined) {
      fields.push(`payment_method = $${idx++}`);
      values.push(podData.paymentMethod);
    }
    if (podData?.cancelReason !== undefined) {
      fields.push(`cancel_reason = $${idx++}`);
      values.push(podData.cancelReason);
    }
    // Cờ is_settled CHỈ được bật qua báo cáo nộp ca (createShiftReport) để tránh app tài xế gửi dữ liệu cũ làm mất trạng thái đã nộp tiền
    if (podData?.completedAtFormatted) {
      fields.push(`completed_at_formatted = $${idx++}`);
      values.push(podData.completedAtFormatted);
    }
    if (podData?.overtimeString !== undefined) {
      fields.push(`overtime_string = $${idx++}`);
      values.push(podData.overtimeString);
    }

    const res = await query(
      `
      UPDATE orders 
      SET ${fields.join(', ')}
      WHERE id = $1
      RETURNING *
    `,
      values
    );

    if (res.rowCount === 0) {
      throw new Error(`Order ${id} not found`);
    }

    const updated = mapOrderToFrontend(res.rows[0]);

    // Dual-sync to Google Sheet in background
    syncToGoogleSheetAsync('saveOrder', {
      ...updated,
      proofOfDelivery: updated.proofOfDelivery
        ? {
            ...updated.proofOfDelivery,
            imageUrl: podData?.podImageUrl || updated.proofOfDelivery.imageUrl
          }
        : undefined
    });

    return updated;
  },

  async updateOrderFull(id: string, data: any) {
    const fields: string[] = ['updated_at = NOW()'];
    const values: any[] = [id];
    let idx = 2;

    if (data.customerName !== undefined) {
      fields.push(`customer_name = $${idx++}`);
      values.push(data.customerName);
    }
    if (data.customerPhone !== undefined) {
      fields.push(`customer_phone = $${idx++}`);
      values.push(data.customerPhone);
    }
    if (data.address !== undefined) {
      fields.push(`address = $${idx++}`);
      values.push(data.address);
    }
    if (data.location?.lat !== undefined) {
      fields.push(`lat = $${idx++}`);
      values.push(data.location.lat);
    }
    if (data.location?.lng !== undefined) {
      fields.push(`lng = $${idx++}`);
      values.push(data.location.lng);
    }
    if (data.orderValue !== undefined) {
      const numOrderVal = Number(data.orderValue) || 0;
      fields.push(`total_amount = $${idx++}`);
      values.push(numOrderVal);
      // Nếu không truyền codAmount riêng và đơn chưa hoàn tất, đồng bộ cod_amount theo giá trị đơn mới
      if (data.codAmount === undefined && data.status !== 'DELIVERED') {
        fields.push(`cod_amount = $${idx++}`);
        values.push(numOrderVal);
      }
    }
    if (data.codAmount !== undefined) {
      fields.push(`cod_amount = $${idx++}`);
      values.push(Number(data.codAmount) || 0);
    }
    if (data.paymentMethod !== undefined) {
      fields.push(`payment_method = $${idx++}`);
      values.push(data.paymentMethod);
    }
    if (data.isSettled !== undefined) {
      fields.push(`is_settled = $${idx++}`);
      values.push(Boolean(data.isSettled));
    }
    if (data.items !== undefined || data.itemsString !== undefined) {
      const summary =
        data.itemsString !== undefined
          ? data.itemsString
          : Array.isArray(data.items)
          ? data.items.join(', ')
          : '';
      fields.push(`items_summary = $${idx++}`);
      values.push(summary);
    }
    if (data.note !== undefined) {
      fields.push(`note = $${idx++}`);
      values.push(data.note);
    }
    if (data.routeId !== undefined) {
      const curOrderRes = await query(
        'SELECT driver_id, driver_name, COALESCE(is_settled, FALSE) AS is_settled FROM orders WHERE id = $1',
        [id]
      );
      const curOrder = curOrderRes.rows[0];
      if (curOrder && curOrder.is_settled && data.isSettled !== false) {
        const settledErr: any = new Error('Đơn hàng này đã nộp chốt ca nên không thể đổi tuyến!');
        settledErr.statusCode = 409;
        throw settledErr;
      }
      const targetDriverId =
        data.driverId !== undefined
          ? data.driverId && data.driverId !== 'unknown' && data.driverId !== 'Chưa gán' && data.driverId !== ''
            ? data.driverId
            : null
          : curOrder?.driver_id || null;
      const targetDriverName = data.driverName !== undefined ? data.driverName : curOrder?.driver_name;

      let resolvedRoute = String(data.routeId || '').trim();
      if (targetDriverId && !(curOrder && curOrder.is_settled)) {
        resolvedRoute = await resolveActiveDriverRouteToday(targetDriverId, targetDriverName, resolvedRoute, {
          strictRejectLocked: Boolean(resolvedRoute && !isGenericRoute(resolvedRoute))
        });
      }
      fields.push(`route_id = $${idx++}`);
      values.push(resolvedRoute);
    }
    if (data.status !== undefined) {
      fields.push(`status = $${idx++}`);
      values.push(data.status);
    }
    if (data.driverId !== undefined) {
      const cleanDriverId =
        data.driverId && data.driverId !== 'unknown' && data.driverId !== 'Chưa gán' && data.driverId !== ''
          ? data.driverId
          : null;
      fields.push(`driver_id = $${idx++}`);
      values.push(cleanDriverId);
    }
    if (data.driverName !== undefined) {
      fields.push(`driver_name = $${idx++}`);
      values.push(data.driverName || null);
    }
    if (data.cancelReason !== undefined) {
      fields.push(`cancel_reason = $${idx++}`);
      values.push(data.cancelReason);
    }

    const res = await query(
      `
      UPDATE orders
      SET ${fields.join(', ')}
      WHERE id = $1
      RETURNING *
    `,
      values
    );

    if (res.rowCount === 0) {
      throw new Error(`Order ${id} not found`);
    }

    const updated = mapOrderToFrontend(res.rows[0]);
    syncToGoogleSheetAsync('saveOrder', updated);
    return updated;
  },

  async updateOrderRoute(
    id: string,
    requestedRouteId: string,
    actor: { id: string; fullName?: string; role: string }
  ) {
    const existingRes = await query(
      'SELECT id, driver_id, driver_name, status, route_id, COALESCE(is_settled, FALSE) AS is_settled FROM orders WHERE id = $1',
      [id]
    );
    if (existingRes.rowCount === 0) {
      const notFound: any = new Error('Không tìm thấy đơn hàng');
      notFound.statusCode = 404;
      throw notFound;
    }
    const row = existingRes.rows[0];
    if (row.is_settled) {
      const settledErr: any = new Error('Đơn hàng này đã nộp chốt ca nên đã khóa tuyến, không thể thay đổi!');
      settledErr.statusCode = 409;
      throw settledErr;
    }

    let targetDriverId: string | null = row.driver_id || null;
    let targetDriverName: string | null = row.driver_name || null;

    if (actor.role === 'DRIVER') {
      const unassigned =
        !targetDriverId || targetDriverId === '' || targetDriverId === 'unknown' || targetDriverId === 'Chưa gán';
      if (unassigned) {
        return this.claimOrder(id, actor.id, actor.fullName || 'Tài xế', requestedRouteId);
      }
      if (targetDriverId !== actor.id) {
        const forbidden: any = new Error('Đơn hàng này đang do tài xế khác phụ trách.');
        forbidden.statusCode = 403;
        throw forbidden;
      }
    }

    const cleanReq = String(requestedRouteId ?? '').trim();
    const finalRouteId = targetDriverId
      ? await resolveActiveDriverRouteToday(targetDriverId, targetDriverName, cleanReq, {
          strictRejectLocked: Boolean(cleanReq && !isGenericRoute(cleanReq))
        })
      : cleanReq;

    const res = await query(
      `UPDATE orders SET route_id = $2, updated_at = NOW() WHERE id = $1 RETURNING *`,
      [id, finalRouteId]
    );
    const updated = mapOrderToFrontend(res.rows[0]);
    syncToGoogleSheetAsync('saveOrder', updated);
    return updated;
  },

  async claimOrder(id: string, driverId: string, driverName: string, preferredRouteId?: string) {
    const existing = await query('SELECT id, driver_id, driver_name, status, route_id FROM orders WHERE id = $1', [id]);
    if (existing.rows.length === 0) {
      const notFound: any = new Error('Không tìm thấy đơn hàng');
      notFound.statusCode = 404;
      throw notFound;
    }
    const row = existing.rows[0];
    if (row.status === 'DELIVERED' || row.status === 'CANCELED') {
      const closed: any = new Error('Đơn hàng này đã hoàn tất hoặc đã hủy, không thể nhận.');
      closed.statusCode = 409;
      throw closed;
    }
    if (
      row.driver_id &&
      row.driver_id !== '' &&
      row.driver_id !== 'unknown' &&
      row.driver_id !== 'Chưa gán' &&
      row.driver_id !== driverId
    ) {
      const conflictErr: any = new Error(
        `Đơn hàng này vừa được tài xế ${row.driver_name || row.driver_id} nhận trước đó!`
      );
      conflictErr.statusCode = 409;
      throw conflictErr;
    }

    // Đơn đã là của chính tài xế này: không đổi gì (tránh đưa đơn đang giao về trạng thái "Đã gán")
    if (row.driver_id === driverId) {
      const current = await query('SELECT * FROM orders WHERE id = $1', [id]);
      return mapOrderToFrontend(current.rows[0]);
    }

    // Tự động gắn vào Tuyến đang hoạt động của tài xế hôm nay (Tuyến 1 -> khi xong Tuyến 1 tự lên Tuyến 2...)
    const existingCustomRoute =
      row.route_id && !isGenericRoute(row.route_id) && parseRouteNum(row.route_id) === null
        ? String(row.route_id).trim()
        : '';
    const targetRouteId = await resolveActiveDriverRouteToday(
      driverId,
      driverName,
      preferredRouteId || existingCustomRoute
    );

    // Cập nhật có điều kiện (nguyên tử): chỉ nhận được nếu đơn VẪN chưa có ai nhận tại thời điểm ghi
    const res = await query(
      `
      UPDATE orders 
      SET driver_id = $2, driver_name = $3, route_id = $4, status = 'ASSIGNED', updated_at = NOW()
      WHERE id = $1
        AND (driver_id IS NULL OR driver_id = '' OR driver_id = 'unknown' OR driver_id = 'Chưa gán')
        AND status NOT IN ('DELIVERED', 'CANCELED')
      RETURNING *
    `,
      [id, driverId, driverName, targetRouteId]
    );
    if (res.rowCount === 0) {
      const lost: any = new Error('Đơn hàng này vừa được tài xế khác nhận trước đó!');
      lost.statusCode = 409;
      throw lost;
    }
    const updated = mapOrderToFrontend(res.rows[0]);
    syncToGoogleSheetAsync('saveOrder', updated);
    return updated;
  },

  async assignDriver(id: string, driverId: string | null, driverName: string | null) {
    const cleanId = driverId && driverId !== 'unassigned' && driverId !== '' ? driverId : null;
    const cleanName = cleanId ? driverName : null;

    const currentRes = await query('SELECT route_id FROM orders WHERE id = $1', [id]);
    if (currentRes.rowCount === 0) {
      throw new Error(`Order ${id} not found`);
    }
    const curRoute = String(currentRes.rows[0]?.route_id || '').trim();
    let nextRoute = curRoute;
    if (cleanId) {
      const customOnly = !isGenericRoute(curRoute) && parseRouteNum(curRoute) === null ? curRoute : '';
      nextRoute = await resolveActiveDriverRouteToday(cleanId, cleanName, customOnly);
    } else if (isGenericRoute(curRoute) || parseRouteNum(curRoute) !== null) {
      nextRoute = '';
    }

    const res = await query(
      `
      UPDATE orders 
      SET driver_id = $2, driver_name = $3, route_id = $4, updated_at = NOW()
      WHERE id = $1
      RETURNING *
    `,
      [id, cleanId, cleanName, nextRoute]
    );

    if (res.rowCount === 0) {
      throw new Error(`Order ${id} not found`);
    }

    const updated = mapOrderToFrontend(res.rows[0]);
    syncToGoogleSheetAsync('saveOrder', updated);
    return updated;
  },

  async deleteOrder(id: string) {
    await query('DELETE FROM orders WHERE id = $1', [id]);
    syncToGoogleSheetAsync('deleteOrder', { id });
    return { success: true, id };
  },

  async updateDriverLocation(driverId: string, driverName: string, lat: number, lng: number) {
    await query(
      `
      INSERT INTO driver_locations (driver_id, driver_name, lat, lng, updated_at)
      VALUES ($1, $2, $3, $4, NOW())
      ON CONFLICT (driver_id) DO UPDATE SET
        driver_name = EXCLUDED.driver_name,
        lat = EXCLUDED.lat,
        lng = EXCLUDED.lng,
        updated_at = NOW()
    `,
      [driverId, driverName, lat, lng]
    );
    return { success: true, driverId, lat, lng };
  },

  async getDriverLocations() {
    const res = await query(`
      SELECT dl.*, u.phone 
      FROM driver_locations dl
      LEFT JOIN users u ON dl.driver_id = u.id
      WHERE dl.updated_at >= NOW() - INTERVAL '2 hours'
      ORDER BY dl.updated_at DESC
    `);
    return res.rows.map((r) => ({
      driverId: r.driver_id,
      driverName: r.driver_name,
      phone: r.phone,
      lat: parseFloat(r.lat),
      lng: parseFloat(r.lng),
      updatedAt: r.updated_at
    }));
  }
};

// ==========================================================
// 2. USERS SERVICE (Quản lý tài khoản & Bảo mật Scrypt + JWT)
// ==========================================================

export const userService = {
  async login(username: string, password: string) {
    const result = await query(
      'SELECT id, username, password_hash, full_name, phone, role, status FROM users WHERE LOWER(username) = LOWER($1)',
      [username.trim()]
    );

    if (result.rows.length === 0) {
      return null;
    }

    const u = result.rows[0];
    if (u.status !== 'ACTIVE') {
      throw new Error('Tài khoản đã bị khóa hoặc ngừng hoạt động.');
    }

    const { valid, needsRehash } = verifyPassword(password, u.password_hash);
    if (!valid) {
      return null;
    }

    // Tự động nâng cấp mật khẩu plaintext cũ sang mã hóa scrypt an toàn
    if (needsRehash) {
      const newHash = hashPassword(password);
      await query('UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2', [newHash, u.id]).catch(
        (err) => console.warn('Rehash password warning:', err)
      );
    }

    const token = signToken({
      id: u.id,
      username: u.username,
      role: u.role,
      fullName: u.full_name
    });

    return {
      id: u.id,
      username: u.username,
      fullName: u.full_name,
      phone: u.phone || '',
      role: u.role,
      status: u.status,
      token
    };
  },

  async getUserById(id: string) {
    const res = await query(
      'SELECT id, username, full_name, phone, role, status FROM users WHERE id = $1',
      [id]
    );
    if (res.rows.length === 0) return null;
    const u = res.rows[0];
    return {
      id: u.id,
      username: u.username,
      fullName: u.full_name,
      phone: u.phone || '',
      role: u.role,
      status: u.status
    };
  },

  async getAllUsers() {
    const res = await query(
      'SELECT id, username, full_name, phone, role, status, created_at FROM users ORDER BY role ASC, full_name ASC'
    );
    return res.rows.map((u) => ({
      id: u.id,
      username: u.username,
      fullName: u.full_name,
      phone: u.phone || '',
      role: u.role,
      status: u.status
    }));
  },

  async getDrivers(includeInactive = false) {
    const sql = includeInactive
      ? "SELECT id, username, full_name, phone, role, status FROM users WHERE role = 'DRIVER' ORDER BY full_name ASC"
      : "SELECT id, username, full_name, phone, role, status FROM users WHERE role = 'DRIVER' AND status = 'ACTIVE' ORDER BY full_name ASC";
    const res = await query(sql);
    return res.rows.map((u) => ({
      id: u.id,
      username: u.username,
      fullName: u.full_name,
      phone: u.phone || '',
      role: u.role,
      status: u.status
    }));
  },

  async createDriver(data: {
    username: string;
    password?: string;
    fullName: string;
    phone?: string;
    role?: string;
  }) {
    const cleanUsername = data.username.trim();
    const existing = await query('SELECT id FROM users WHERE LOWER(username) = LOWER($1)', [cleanUsername]);
    if (existing.rows.length > 0) {
      throw new Error(`Tên đăng nhập "${cleanUsername}" đã tồn tại, vui lòng chọn tên khác!`);
    }

    const id = `U${Date.now()}`;
    const rawPassword = (data.password || '12345').trim();
    const hashed = hashPassword(rawPassword);
    const role = data.role || 'DRIVER';

    const res = await query(
      `
      INSERT INTO users (id, username, password_hash, full_name, phone, role, status)
      VALUES ($1, $2, $3, $4, $5, $6, 'ACTIVE')
      RETURNING id, username, full_name, phone, role, status
    `,
      [id, cleanUsername, hashed, data.fullName.trim(), data.phone || '', role]
    );

    const user = {
      id: res.rows[0].id,
      username: res.rows[0].username,
      fullName: res.rows[0].full_name,
      phone: res.rows[0].phone || '',
      role: res.rows[0].role,
      status: res.rows[0].status
    };

    // Dual-sync to Google Sheet (KHÔNG gửi mật khẩu sang Google Sheet)
    syncToGoogleSheetAsync('saveUser', {
      username: data.username.trim(),
      fullName: data.fullName.trim(),
      role
    });

    return user;
  },

  async updateUser(
    id: string,
    data: { fullName?: string; phone?: string; password?: string; status?: string; role?: string }
  ) {
    const fields: string[] = ['updated_at = NOW()'];
    const values: any[] = [id];
    let idx = 2;

    if (data.fullName !== undefined) {
      fields.push(`full_name = $${idx++}`);
      values.push(data.fullName.trim());
    }
    if (data.phone !== undefined) {
      fields.push(`phone = $${idx++}`);
      values.push(data.phone.trim());
    }
    if (data.password && data.password.trim().length > 0) {
      fields.push(`password_hash = $${idx++}`);
      values.push(hashPassword(data.password.trim()));
    }
    if (data.status !== undefined) {
      fields.push(`status = $${idx++}`);
      values.push(data.status);
    }
    if (data.role !== undefined) {
      fields.push(`role = $${idx++}`);
      values.push(data.role);
    }

    const res = await query(
      `
      UPDATE users
      SET ${fields.join(', ')}
      WHERE id = $1
      RETURNING id, username, full_name, phone, role, status
    `,
      values
    );

    if (res.rowCount === 0) {
      throw new Error('Không tìm thấy tài khoản');
    }

    const u = res.rows[0];
    return {
      id: u.id,
      username: u.username,
      fullName: u.full_name,
      phone: u.phone || '',
      role: u.role,
      status: u.status
    };
  },

  async deleteUser(id: string) {
    if (id === 'admin-1') {
      throw new Error('Không thể xóa tài khoản Quản trị viên gốc');
    }
    await query('DELETE FROM users WHERE id = $1', [id]);
    return { success: true, id };
  }
};

// ==========================================================
// 3. CUSTOMERS SERVICE (Quản lý khách hàng)
// ==========================================================

export const customerService = {
  async getAllCustomers() {
    const res = await query('SELECT * FROM customers ORDER BY name ASC');
    return res.rows.map((c) => ({
      id: c.id,
      name: c.name,
      phone: c.phone || '',
      address: c.address || '',
      location: c.lat && c.lng ? { lat: parseFloat(c.lat), lng: parseFloat(c.lng) } : undefined
    }));
  },

  async createCustomer(data: {
    id?: string;
    name: string;
    phone: string;
    address: string;
    location?: { lat: number; lng: number };
  }) {
    const id = data.id || `CUST-${Date.now()}`;
    const lat = data.location?.lat || null;
    const lng = data.location?.lng || null;

    const res = await query(
      `
      INSERT INTO customers (id, name, phone, address, lat, lng)
      VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        phone = EXCLUDED.phone,
        address = EXCLUDED.address,
        lat = COALESCE(EXCLUDED.lat, customers.lat),
        lng = COALESCE(EXCLUDED.lng, customers.lng),
        updated_at = NOW()
      RETURNING *
    `,
      [id, data.name.trim(), String(data.phone || '').trim(), (data.address || '').trim(), lat, lng]
    );

    const created = {
      id: res.rows[0].id,
      name: res.rows[0].name,
      phone: res.rows[0].phone || '',
      address: res.rows[0].address || '',
      location:
        res.rows[0].lat && res.rows[0].lng
          ? { lat: parseFloat(res.rows[0].lat), lng: parseFloat(res.rows[0].lng) }
          : undefined
    };

    // Dual-sync to Google Sheet
    syncToGoogleSheetAsync('saveCustomer', created);

    return created;
  },

  async upsertCustomerByPhoneOrName(data: {
    name: string;
    phone?: string;
    address?: string;
    location?: { lat: number; lng: number };
  }) {
    const cleanPhone = String(data.phone || '').trim();
    const cleanName = data.name.trim();
    if (!cleanName) return null;

    const existing = await query(
      `SELECT * FROM customers WHERE (phone != '' AND phone = $1) OR LOWER(name) = LOWER($2) LIMIT 1`,
      [cleanPhone, cleanName]
    );

    if (existing.rows.length > 0) {
      const row = existing.rows[0];
      return this.createCustomer({
        id: row.id,
        name: cleanName,
        phone: cleanPhone || row.phone || '',
        address: data.address || row.address || '',
        location: data.location
      });
    } else {
      return this.createCustomer({
        name: cleanName,
        phone: cleanPhone,
        address: data.address || '',
        location: data.location
      });
    }
  },

  async deleteCustomer(id: string) {
    await query('DELETE FROM customers WHERE id = $1', [id]);
    return { success: true, id };
  },

  async searchCustomers(q: string) {
    const term = `%${q.toLowerCase().trim()}%`;
    const res = await query(
      `
      SELECT * FROM customers 
      WHERE LOWER(name) LIKE $1 OR phone LIKE $1 OR LOWER(address) LIKE $1
      ORDER BY name ASC 
      LIMIT 20
    `,
      [term]
    );
    return res.rows.map((c) => ({
      id: c.id,
      name: c.name,
      phone: c.phone || '',
      address: c.address || '',
      location: c.lat && c.lng ? { lat: parseFloat(c.lat), lng: parseFloat(c.lng) } : undefined
    }));
  }
};

// ==========================================================
// 4. SHIFT REPORTS SERVICE (Chốt ca / Nộp tiền)
// ==========================================================

const BANK_METHODS = new Set(['TRANSFER', 'BANK_TRANSFER', 'QR', 'VIETQR']);
export const isBankMethod = (method?: string | null) => BANK_METHODS.has(String(method || '').toUpperCase().trim());

const toNumber = (v: any) => {
  const n = parseFloat(v);
  return isNaN(n) ? 0 : n;
};

/** Tìm tập con đơn hàng (ưu tiên theo thứ tự thời gian giao) có tổng COD khớp chính xác với số tiền của Tuyến */
const findExactCodSubset = (candidates: any[], targetCod: number): any[] | null => {
  const target = Math.round(targetCod);
  if (target <= 0 || candidates.length === 0) return null;
  const getCod = (o: any) => Math.round(Number(o.codTransaction?.amount ?? o.codAmount ?? o.orderValue ?? 0));

  // 1. Ưu tiên dãy đơn liên tiếp tính từ đầu ca
  let prefixSum = 0;
  for (let i = 0; i < candidates.length; i++) {
    prefixSum += getCod(candidates[i]);
    if (Math.abs(prefixSum - target) <= 1) {
      return candidates.slice(0, i + 1);
    }
  }

  // 2. Kiểm tra trường hợp 1 tuyến chỉ có đúng 1 đơn
  const single = candidates.find((c) => Math.abs(getCod(c) - target) <= 1);
  if (single) return [single];

  // 3. Tìm kiếm nhánh-cận có giới hạn bước cho tối đa 22 đơn trong ngày (< 0.3ms)
  const pool = candidates.slice(0, 22);
  const amounts = pool.map(getCod);
  const suffix = new Array(pool.length + 1).fill(0);
  for (let i = pool.length - 1; i >= 0; i--) {
    suffix[i] = suffix[i + 1] + amounts[i];
  }

  let steps = 0;
  const chosen: number[] = [];
  const dfs = (idx: number, sum: number): boolean => {
    if (Math.abs(sum - target) <= 1 && chosen.length > 0) return true;
    if (idx >= pool.length || steps > 4000) return false;
    if (sum > target + 1 || sum + suffix[idx] < target - 1) return false;
    steps += 1;

    if (amounts[idx] > 0 && sum + amounts[idx] <= target + 1) {
      chosen.push(idx);
      if (dfs(idx + 1, sum + amounts[idx])) return true;
      chosen.pop();
    }
    return dfs(idx + 1, sum);
  };

  if (dfs(0, 0) && chosen.length > 0) {
    return chosen.map((i) => pool[i]);
  }
  return null;
};

/** Tính tổng tiền và gom nhóm đơn theo từng Tuyến chuẩn hóa (Tuyến 1 -> Tuyến 2 -> Tuyến 3...) */
export const summarizeSettledOrders = (
  rows: Array<{ id?: string; route_id?: string; cod_amount?: any; total_amount?: any; payment_method?: string }>,
  options?: { usedRouteNumbers?: Set<number>; startMaxNum?: number; clientRouteNames?: string[] }
) => {
  let totalCOD = 0;
  let totalCash = 0;
  let totalBank = 0;
  let totalOrderValue = 0;

  const rawBuckets = new Map<
    string,
    { rawName: string; cod: number; cash: number; bank: number; count: number; orderIds: string[] }
  >();

  for (const row of rows) {
    const cod = toNumber(row.cod_amount);
    const bank = isBankMethod(row.payment_method);
    totalCOD += cod;
    totalOrderValue += toNumber(row.total_amount);
    if (bank) totalBank += cod;
    else totalCash += cod;

    const rawKey = String(row.route_id || '').trim();
    const b = rawBuckets.get(rawKey) || { rawName: rawKey, cod: 0, cash: 0, bank: 0, count: 0, orderIds: [] };
    b.cod += cod;
    if (bank) b.bank += cod;
    else b.cash += cod;
    b.count += 1;
    if (row.id) b.orderIds.push(String(row.id));
    rawBuckets.set(rawKey, b);
  }

  const sortedRaw = Array.from(rawBuckets.values()).sort((a, b) => {
    const gA = isGenericRoute(a.rawName);
    const gB = isGenericRoute(b.rawName);
    if (gA !== gB) return gA ? 1 : -1;
    const nA = parseRouteNum(a.rawName);
    const nB = parseRouteNum(b.rawName);
    if (nA !== null && nB !== null) return nA - nB;
    return 0;
  });

  // Nếu các đơn chưa có tên tuyến mà tài xế gửi lên đúng 1 tên tuyến hợp lệ trên màn hình nộp ca
  const clientNames = (options?.clientRouteNames || []).map((x) => String(x || '').trim()).filter(Boolean);
  if (sortedRaw.length === 1 && isGenericRoute(sortedRaw[0].rawName) && clientNames.length === 1 && !isGenericRoute(clientNames[0])) {
    sortedRaw[0].rawName = clientNames[0];
  }

  const used = options?.usedRouteNumbers ? new Set(options.usedRouteNumbers) : new Set<number>();
  let maxNum = options?.startMaxNum ?? 0;
  used.forEach((n) => {
    if (n > maxNum) maxNum = n;
  });

  const finalMap = new Map<
    string,
    { routeName: string; cod: number; cash: number; bank: number; count: number; orderIds: string[] }
  >();

  for (const bucket of sortedRaw) {
    let finalName = bucket.rawName;
    if (isGenericRoute(finalName)) {
      const next = maxNum + 1;
      used.add(next);
      maxNum = next;
      finalName = `Tuyến ${next}`;
    } else {
      const parsed = parseRouteNum(finalName);
      if (parsed !== null) {
        if (!used.has(parsed)) {
          used.add(parsed);
          maxNum = Math.max(maxNum, parsed);
          finalName = `Tuyến ${parsed}`;
        } else {
          const next = maxNum + 1;
          used.add(next);
          maxNum = next;
          finalName = `Tuyến ${next}`;
        }
      } else {
        maxNum += 1;
      }
    }

    const existing = finalMap.get(finalName);
    if (existing) {
      existing.cod += bucket.cod;
      existing.cash += bucket.cash;
      existing.bank += bucket.bank;
      existing.count += bucket.count;
      existing.orderIds.push(...bucket.orderIds);
    } else {
      finalMap.set(finalName, {
        routeName: finalName,
        cod: bucket.cod,
        cash: bucket.cash,
        bank: bucket.bank,
        count: bucket.count,
        orderIds: [...bucket.orderIds]
      });
    }
  }

  return {
    totalDelivered: rows.length,
    totalOrderValue,
    totalCOD,
    totalCash,
    totalBank,
    routeBreakdown: Array.from(finalMap.values())
  };
};

const mapShiftReportRow = (r: any, derived?: { cash: number; bank: number }) => {
  const totalCOD = toNumber(r.total_cod);
  const hasStoredSplit = r.total_cash !== null && r.total_cash !== undefined;
  const totalCash = hasStoredSplit ? toNumber(r.total_cash) : derived ? derived.cash : totalCOD;
  const totalBank = hasStoredSplit
    ? toNumber(r.total_bank)
    : derived
    ? derived.bank
    : Math.max(0, totalCOD - totalCash);
  return {
    id: r.id,
    driverId: r.driver_id,
    driverName: r.driver_name,
    driverUsername: r.driver_username,
    shiftName: r.shift_name,
    totalDelivered: parseInt(r.total_delivered || 0, 10),
    totalOrderValue: toNumber(r.total_order_value),
    totalCOD,
    totalCash,
    totalBank,
    additionalFee: toNumber(r.additional_fee),
    feeNote: r.fee_note || '',
    feeImage: r.fee_image || '',
    shiftImages: r.shift_images || [],
    orderIds: r.order_ids || [],
    routeBreakdown: r.route_breakdown || [],
    status: r.status === 'CONFIRMED' || r.status === 'Đã xác nhận' ? 'Đã xác nhận' : 'PENDING',
    rawStatus: r.status,
    confirmedBy: r.confirmed_by,
    confirmedAt: r.confirmed_at,
    timestamp: r.created_at ? formatVNDateTime(r.created_at) : '',
    createdAt: r.created_at
  };
};

export const shiftReportService = {
  async getAllShiftReports() {
    const res = await query(`
      SELECT * FROM shift_reports 
      ORDER BY created_at DESC 
      LIMIT 300
    `);

    // Báo cáo cũ chưa lưu tách tiền mặt / CK: tính lại từ các đơn đã gắn vào báo cáo đó
    const legacyIds = res.rows
      .filter((r: any) => r.total_cash === null || r.total_cash === undefined)
      .map((r: any) => r.id);
    const derivedById = new Map<string, { cash: number; bank: number }>();
    if (legacyIds.length > 0) {
      try {
        const linked = await query(
          `SELECT shift_report_id, cod_amount, payment_method FROM orders WHERE shift_report_id = ANY($1::text[])`,
          [legacyIds]
        );
        for (const o of linked.rows) {
          const cur = derivedById.get(o.shift_report_id) || { cash: 0, bank: 0 };
          const cod = toNumber(o.cod_amount);
          if (isBankMethod(o.payment_method)) cur.bank += cod;
          else cur.cash += cod;
          derivedById.set(o.shift_report_id, cur);
        }
      } catch (err) {
        console.warn('Could not derive cash/bank split for legacy shift reports:', err);
      }
    }

    // 1. Tải các đơn hàng đã gắn trực tiếp với báo cáo (qua shift_report_id hoặc order_ids)
    const allReportIds = res.rows.map((r: any) => String(r.id)).filter(Boolean);
    const allOrderIdsFromJson = Array.from(
      new Set(
        res.rows.flatMap((r: any) => {
          const direct = Array.isArray(r.order_ids) ? r.order_ids : [];
          const fromRoutes = Array.isArray(r.route_breakdown)
            ? r.route_breakdown.flatMap((b: any) => (Array.isArray(b?.orderIds) ? b.orderIds : []))
            : [];
          return [...direct, ...fromRoutes].map((id: any) => String(id)).filter(Boolean);
        })
      )
    );
    const ordersByShiftId = new Map<string, any[]>();
    const orderById = new Map<string, any>();

    if (allReportIds.length > 0 || allOrderIdsFromJson.length > 0) {
      try {
        const linkedOrdersRes = await query(
          `SELECT * FROM orders WHERE shift_report_id = ANY($1::text[]) OR id = ANY($2::text[]) ORDER BY created_at ASC`,
          [allReportIds, allOrderIdsFromJson]
        );
        for (const row of linkedOrdersRes.rows) {
          const mapped = mapOrderToFrontend(row);
          orderById.set(mapped.id, mapped);
          if (row.shift_report_id) {
            const list = ordersByShiftId.get(row.shift_report_id) || [];
            list.push(mapped);
            ordersByShiftId.set(row.shift_report_id, list);
          }
        }
      } catch (err) {
        console.warn('Could not load linked orders for shift reports:', err);
      }
    }

    const mappedReports = res.rows.map((r: any) => {
      const base = mapShiftReportRow(r, derivedById.get(r.id));
      const mergedMap = new Map<string, any>();
      (ordersByShiftId.get(r.id) || []).forEach((o) => mergedMap.set(o.id, o));
      (Array.isArray(base.orderIds) ? base.orderIds : []).forEach((oid: string) => {
        const found = orderById.get(String(oid));
        if (found && !mergedMap.has(found.id)) mergedMap.set(found.id, found);
      });
      return {
        ...base,
        orders: Array.from(mergedMap.values())
      };
    });

    // 2. Gom nhóm theo (tài xế + ngày VN) để chuẩn hóa tên Tuyến 1 -> Tuyến 2 -> Tuyến 3... theo đúng thứ tự thời gian
    const dayGroups = new Map<string, any[]>();
    const getDriverKey = (rep: any) =>
      String(rep.driverId || rep.driverUsername || rep.driverName || 'unknown')
        .trim()
        .toLowerCase();

    for (const rep of mappedReports) {
      const dateKey = formatVNDateKey(rep.createdAt) || 'unknown-date';
      const key = `${getDriverKey(rep)}__${dateKey}`;
      const arr = dayGroups.get(key) || [];
      arr.push(rep);
      dayGroups.set(key, arr);
    }

    // Kiểm tra các báo cáo lịch sử đồng bộ từ Google Sheets chưa có order_ids để tự động khớp đơn DELIVERED cùng ngày của tài xế
    const legacyFallbackDriverIds = new Set<string>();
    const legacyFallbackDriverNames = new Set<string>();
    let minLegacyTime = Infinity;
    let maxLegacyTime = -Infinity;

    for (const rep of mappedReports) {
      if (rep.orders.length === 0 && (rep.totalDelivered > 0 || rep.totalCOD > 0) && rep.createdAt) {
        const ts = new Date(rep.createdAt).getTime();
        if (!isNaN(ts)) {
          if (rep.driverId) legacyFallbackDriverIds.add(String(rep.driverId));
          if (rep.driverName) legacyFallbackDriverNames.add(String(rep.driverName).trim().toLowerCase());
          minLegacyTime = Math.min(minLegacyTime, ts);
          maxLegacyTime = Math.max(maxLegacyTime, ts);
        }
      }
    }

    const fallbackPoolByDayKey = new Map<string, any[]>();
    const alreadyLinkedOrderIds = new Set<string>(Array.from(orderById.keys()));

    if (minLegacyTime !== Infinity && (legacyFallbackDriverIds.size > 0 || legacyFallbackDriverNames.size > 0)) {
      try {
        const fromIso = new Date(minLegacyTime - 36 * 3600 * 1000).toISOString();
        const toIso = new Date(maxLegacyTime + 24 * 3600 * 1000).toISOString();
        const candRes = await query(
          `
          SELECT * FROM orders
          WHERE status = 'DELIVERED'
            AND shift_report_id IS NULL
            AND (
              driver_id = ANY($1::text[])
              OR LOWER(TRIM(driver_name)) = ANY($2::text[])
            )
            AND created_at >= $3::timestamptz
            AND created_at <= $4::timestamptz
          ORDER BY COALESCE(pod_timestamp, (EXTRACT(EPOCH FROM created_at) * 1000)::bigint) ASC, created_at ASC
        `,
          [Array.from(legacyFallbackDriverIds), Array.from(legacyFallbackDriverNames), fromIso, toIso]
        );

        for (const row of candRes.rows) {
          if (alreadyLinkedOrderIds.has(row.id)) continue;
          const mappedOrd = mapOrderToFrontend(row);
          const ordDateKey =
            (row.pod_timestamp ? formatVNDateKey(Number(row.pod_timestamp)) : '') ||
            formatVNDateKey(row.created_at);
          if (!ordDateKey) continue;

          // Khớp cho cả khóa theo driverId và khóa theo driverName trong trường hợp báo cáo cũ thiếu driver_id
          const keysToIndex = new Set<string>();
          if (row.driver_id) keysToIndex.add(`${String(row.driver_id).trim().toLowerCase()}__${ordDateKey}`);
          if (row.driver_name) keysToIndex.add(`${String(row.driver_name).trim().toLowerCase()}__${ordDateKey}`);

          keysToIndex.forEach((k) => {
            const list = fallbackPoolByDayKey.get(k) || [];
            if (!list.some((x) => x.id === mappedOrd.id)) list.push(mappedOrd);
            fallbackPoolByDayKey.set(k, list);
          });
        }
      } catch (err) {
        console.warn('Fallback order matching warning:', err);
      }
    }

    // 3. Duyệt từng nhóm (tài xế + ngày) từ sớm đến muộn: chuẩn hóa Tuyến 1, Tuyến 2, Tuyến 3 và gắn đơn vào từng Tuyến
    dayGroups.forEach((groupReps) => {
      const chrono = [...groupReps].sort((a, b) => {
        const tA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        const tB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        return tA - tB;
      });

      const usedNums = new Set<number>();
      let maxNum = 0;

      // Chuẩn bị kho đơn dự phòng cùng ngày cho báo cáo cũ từ Google Sheets
      const sample = chrono[0];
      const dateKey = formatVNDateKey(sample.createdAt) || 'unknown-date';
      const poolById = sample.driverId
        ? fallbackPoolByDayKey.get(`${String(sample.driverId).trim().toLowerCase()}__${dateKey}`)
        : undefined;
      const poolByName = sample.driverName
        ? fallbackPoolByDayKey.get(`${String(sample.driverName).trim().toLowerCase()}__${dateKey}`)
        : undefined;
      const dayUnclaimedOrders: any[] = [];
      const seenPoolIds = new Set<string>();
      for (const item of [...(poolById || []), ...(poolByName || [])]) {
        if (!seenPoolIds.has(item.id) && !alreadyLinkedOrderIds.has(item.id)) {
          seenPoolIds.add(item.id);
          dayUnclaimedOrders.push(item);
        }
      }

      const legacyBucketsInDay: Array<{ bucket: any; report: any }> = [];

      for (const rep of chrono) {
        const rawList =
          Array.isArray(rep.routeBreakdown) && rep.routeBreakdown.length > 0
            ? rep.routeBreakdown
            : [
                {
                  routeName: String(rep.shiftName || '').replace(/^Nộp tuyến:\s*/i, '').trim(),
                  cod: rep.totalCOD,
                  cash: rep.totalCash,
                  bank: rep.totalBank,
                  count: rep.totalDelivered
                }
              ];

        const normalizedRoutes = rawList.map((b: any) => {
          const rawName = String(b?.routeName || '').trim();
          let finalName = rawName;

          if (isGenericRoute(rawName)) {
            const next = maxNum + 1;
            usedNums.add(next);
            maxNum = next;
            finalName = `Tuyến ${next}`;
          } else {
            const parsed = parseRouteNum(rawName);
            if (parsed !== null) {
              if (!usedNums.has(parsed)) {
                usedNums.add(parsed);
                maxNum = Math.max(maxNum, parsed);
                finalName = `Tuyến ${parsed}`;
              } else {
                const next = maxNum + 1;
                usedNums.add(next);
                maxNum = next;
                finalName = `Tuyến ${next}`;
              }
            } else {
              maxNum += 1;
            }
          }

          return {
            ...b,
            rawRouteName: rawName,
            routeName: finalName,
            cod: toNumber(b?.cod),
            cash: b?.cash !== undefined ? toNumber(b.cash) : undefined,
            bank: b?.bank !== undefined ? toNumber(b.bank) : undefined,
            orderIds: Array.isArray(b?.orderIds) ? b.orderIds.map(String) : [],
            orders: [] as any[]
          };
        });

        rep.routeBreakdown = normalizedRoutes;

        if (rep.orders.length > 0) {
          // Báo cáo đã có danh sách đơn trực tiếp: phân bổ chính xác từng đơn vào từng Tuyến của báo cáo đó
          const remaining = [...rep.orders];
          const takeFromRemaining = (predicate: (o: any) => boolean) => {
            const picked: any[] = [];
            for (let i = remaining.length - 1; i >= 0; i--) {
              if (predicate(remaining[i])) {
                picked.unshift(remaining[i]);
                remaining.splice(i, 1);
              }
            }
            return picked;
          };

          if (normalizedRoutes.length === 1) {
            normalizedRoutes[0].orders = [...remaining];
            remaining.length = 0;
          } else {
            // Ưu tiên 1: khớp theo orderIds lưu sẵn trong từng tuyến
            for (const b of normalizedRoutes) {
              if (b.orderIds.length > 0) {
                const idSet = new Set(b.orderIds);
                b.orders.push(...takeFromRemaining((o) => idSet.has(String(o.id))));
              }
            }
            // Ưu tiên 2: khớp theo tên tuyến chuẩn hóa hoặc tên tuyến gốc trên đơn
            for (const b of normalizedRoutes) {
              if (remaining.length === 0) break;
              const targetNorm = b.routeName.toLowerCase();
              const targetRaw = String(b.rawRouteName || '').toLowerCase();
              b.orders.push(
                ...takeFromRemaining((o) => {
                  const rLow = String(o.routeId || '').trim().toLowerCase();
                  if (!rLow) return false;
                  return rLow === targetNorm || Boolean(targetRaw && !isGenericRoute(targetRaw) && rLow === targetRaw);
                })
              );
            }
            // Ưu tiên 3: khớp tập con theo tổng tiền COD cho các đơn chưa gán tên tuyến
            for (let i = 0; i < normalizedRoutes.length; i++) {
              const b = normalizedRoutes[i];
              if (remaining.length === 0) break;
              const currentCod = b.orders.reduce(
                (s: number, o: any) => s + Number(o.codTransaction?.amount ?? o.codAmount ?? o.orderValue ?? 0),
                0
              );
              const needed = Math.round(b.cod - currentCod);
              if (needed > 0) {
                if (i === normalizedRoutes.length - 1) {
                  b.orders.push(...remaining.splice(0, remaining.length));
                } else {
                  const matched = findExactCodSubset(remaining, needed);
                  if (matched) {
                    const mSet = new Set(matched.map((x) => x.id));
                    b.orders.push(...takeFromRemaining((o) => mSet.has(o.id)));
                  }
                }
              }
            }
            if (remaining.length > 0) {
              normalizedRoutes[normalizedRoutes.length - 1].orders.push(...remaining);
            }
          }
        } else {
          // Đưa vào danh sách chờ khớp từ kho đơn DELIVERED cùng ngày (dành cho báo cáo cũ đồng bộ từ Sheet)
          for (const b of normalizedRoutes) {
            legacyBucketsInDay.push({ bucket: b, report: rep });
          }
        }
      }

      // Khớp đơn DELIVERED cùng ngày cho các tuyến lịch sử chưa có order_ids
      if (legacyBucketsInDay.length > 0 && dayUnclaimedOrders.length > 0) {
        if (legacyBucketsInDay.length === 1) {
          const singleBucket = legacyBucketsInDay[0].bucket;
          const exact = findExactCodSubset(dayUnclaimedOrders, singleBucket.cod);
          singleBucket.orders = exact || [...dayUnclaimedOrders];
        } else {
          const pool = [...dayUnclaimedOrders];
          const removePicked = (picked: any[]) => {
            const pSet = new Set(picked.map((x) => x.id));
            for (let i = pool.length - 1; i >= 0; i--) {
              if (pSet.has(pool[i].id)) pool.splice(i, 1);
            }
          };

          for (let i = 0; i < legacyBucketsInDay.length; i++) {
            const { bucket } = legacyBucketsInDay[i];
            if (pool.length === 0) break;

            // Thử khớp theo tên tuyến trên đơn nếu tổng COD khớp
            const routeMatched = pool.filter(
              (o) => String(o.routeId || '').trim().toLowerCase() === bucket.routeName.toLowerCase()
            );
            const routeSum = routeMatched.reduce(
              (s, o) => s + Number(o.codTransaction?.amount ?? o.codAmount ?? o.orderValue ?? 0),
              0
            );
            if (routeMatched.length > 0 && Math.abs(routeSum - bucket.cod) <= 1) {
              bucket.orders = routeMatched;
              removePicked(routeMatched);
              continue;
            }

            const exact = findExactCodSubset(pool, bucket.cod);
            if (exact && exact.length > 0) {
              bucket.orders = exact;
              removePicked(exact);
              continue;
            }

            // Dự phòng theo thứ tự thời gian tới ngưỡng COD của tuyến
            const approx: any[] = [];
            let accCod = 0;
            for (const cand of pool) {
              const cVal = Number(cand.codTransaction?.amount ?? cand.codAmount ?? cand.orderValue ?? 0);
              if (approx.length === 0 || accCod + cVal <= bucket.cod * 1.05) {
                approx.push(cand);
                accCod += cVal;
              } else {
                break;
              }
            }
            if (approx.length > 0) {
              bucket.orders = approx;
              removePicked(approx);
            }
          }
        }
      }

      // Cập nhật lại count, orderIds cho từng Tuyến và tổng hợp rep.orders
      for (const rep of chrono) {
        const allRepOrders: any[] = [];
        const seenIds = new Set<string>();
        for (const b of rep.routeBreakdown) {
          b.count = Array.isArray(b.orders) && b.orders.length > 0 ? b.orders.length : Number(b.count) || 0;
          if (Array.isArray(b.orders) && b.orders.length > 0) {
            b.orderIds = b.orders.map((o: any) => o.id);
            for (const ord of b.orders) {
              if (!seenIds.has(ord.id)) {
                seenIds.add(ord.id);
                allRepOrders.push({ ...ord, routeId: ord.routeId && !isGenericRoute(ord.routeId) ? ord.routeId : b.routeName });
              }
            }
          }
        }
        if (allRepOrders.length > 0) {
          rep.orders = allRepOrders;
        }
      }
    });

    return mappedReports;
  },

  async getShiftReportsForDriver(driverId: string, username: string) {
    const res = await query(
      `SELECT * FROM shift_reports WHERE driver_id = $1 OR LOWER(driver_username) = LOWER($2) ORDER BY created_at DESC LIMIT 100`,
      [driverId, username || '']
    );
    const mapped = res.rows.map((r: any) => mapShiftReportRow(r));
    const byDay = new Map<string, any[]>();
    for (const rep of mapped) {
      const dk = formatVNDateKey(rep.createdAt) || 'unknown';
      const list = byDay.get(dk) || [];
      list.push(rep);
      byDay.set(dk, list);
    }
    byDay.forEach((group) => {
      const chrono = [...group].sort(
        (a, b) => (a.createdAt ? new Date(a.createdAt).getTime() : 0) - (b.createdAt ? new Date(b.createdAt).getTime() : 0)
      );
      const used = new Set<number>();
      let maxNum = 0;
      for (const rep of chrono) {
        const rawList =
          Array.isArray(rep.routeBreakdown) && rep.routeBreakdown.length > 0
            ? rep.routeBreakdown
            : [{ routeName: String(rep.shiftName || '').replace(/^Nộp tuyến:\s*/i, '').trim(), cod: rep.totalCOD }];
        rep.routeBreakdown = rawList.map((b: any) => {
          const raw = String(b?.routeName || '').trim();
          const p = parseRouteNum(raw);
          let finalName = raw;
          if (isGenericRoute(raw) || (p !== null && used.has(p))) {
            maxNum += 1;
            used.add(maxNum);
            finalName = `Tuyến ${maxNum}`;
          } else if (p !== null) {
            used.add(p);
            maxNum = Math.max(maxNum, p);
            finalName = `Tuyến ${p}`;
          } else {
            maxNum += 1;
          }
          return { ...b, routeName: finalName };
        });
        rep.shiftName = `Nộp tuyến: ${rep.routeBreakdown.map((b: any) => b.routeName).join(', ')}`;
      }
    });
    return mapped;
  },

  async createShiftReport(data: {
    driverId?: string;
    driverName: string;
    driverUsername: string;
    shiftName: string;
    totalDelivered: number;
    totalOrderValue: number;
    totalCOD: number;
    totalCash?: number;
    totalBank?: number;
    additionalFee?: number;
    feeNote?: string;
    feeImage?: string;
    shiftImages?: string[];
    orderIds?: string[];
    routeBreakdown?: Array<{ routeName: string; cod: number; count?: number; orderIds?: string[] }>;
  }) {
    const id = `SHIFT-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const requestedIds = Array.isArray(data.orderIds)
      ? Array.from(new Set(data.orderIds.map((x) => String(x)).filter(Boolean)))
      : [];
    const additionalFee = Math.max(0, Math.round(toNumber(data.additionalFee)));

    // Kiểm tra các tuyến tài xế này ĐÃ NỘP trong ngày hôm nay để tự động nối tiếp số Tuyến (Tuyến 1 -> Tuyến 2 -> Tuyến 3...)
    const usedRouteNumbers = new Set<number>();
    let startMaxNum = 0;
    try {
      const todayShiftsRes = await query(
        `
        SELECT shift_name, route_breakdown
        FROM shift_reports
        WHERE (
          ($1::text != '' AND driver_id = $1::text)
          OR ($2::text != '' AND LOWER(driver_username) = LOWER($2::text))
          OR ($3::text != '' AND LOWER(TRIM(driver_name)) = LOWER(TRIM($3::text)))
        )
        AND created_at >= (date_trunc('day', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh')
      `,
        [data.driverId || '', data.driverUsername || '', data.driverName || '']
      );
      let existingCount = 0;
      for (const sr of todayShiftsRes.rows) {
        const bList =
          Array.isArray(sr.route_breakdown) && sr.route_breakdown.length > 0
            ? sr.route_breakdown
            : [{ routeName: String(sr.shift_name || '').replace(/^Nộp tuyến:\s*/i, '').trim() }];
        existingCount += bList.length;
        for (const b of bList) {
          const n = parseRouteNum(b?.routeName);
          if (n !== null) {
            usedRouteNumbers.add(n);
            startMaxNum = Math.max(startMaxNum, n);
          }
        }
      }
      startMaxNum = Math.max(startMaxNum, existingCount);
      for (let k = 1; k <= existingCount; k++) usedRouteNumbers.add(k);
    } catch (e) {
      console.warn('Could not query today shift reports for route numbering:', e);
    }

    const clientRouteNames = Array.isArray(data.routeBreakdown)
      ? data.routeBreakdown.map((b) => String(b?.routeName || '').trim()).filter(Boolean)
      : [];

    // Mặc định (client cũ không gửi danh sách đơn): dùng số liệu client gửi nhưng vẫn chuẩn hóa tên Tuyến
    let totals = {
      totalDelivered: Number(data.totalDelivered) || 0,
      totalOrderValue: toNumber(data.totalOrderValue),
      totalCOD: toNumber(data.totalCOD),
      totalCash: data.totalCash !== undefined ? toNumber(data.totalCash) : toNumber(data.totalCOD),
      totalBank: data.totalBank !== undefined ? toNumber(data.totalBank) : 0,
      routeBreakdown: Array.isArray(data.routeBreakdown)
        ? data.routeBreakdown.map((b) => {
            const raw = String(b?.routeName || '').trim();
            const p = parseRouteNum(raw);
            let finalName = raw;
            if (isGenericRoute(raw) || (p !== null && usedRouteNumbers.has(p))) {
              startMaxNum += 1;
              usedRouteNumbers.add(startMaxNum);
              finalName = `Tuyến ${startMaxNum}`;
            } else if (p !== null) {
              usedRouteNumbers.add(p);
              startMaxNum = Math.max(startMaxNum, p);
              finalName = `Tuyến ${p}`;
            }
            return { ...b, routeName: finalName };
          })
        : []
    };
    let settledIds: string[] = [];
    let skippedIds: string[] = [];

    if (requestedIds.length > 0) {
      // Khóa nguyên tử: chỉ nhận các đơn ĐÃ GIAO, CHƯA NỘP, đúng tài xế => chống nộp trùng 2 lần / nộp hộ đơn người khác
      const claimed = await query(
        `UPDATE orders SET is_settled = TRUE, shift_report_id = $1, updated_at = NOW()
         WHERE id = ANY($2::text[])
           AND status = 'DELIVERED'
           AND COALESCE(is_settled, FALSE) = FALSE
           AND ($3::text IS NULL OR driver_id = $3::text)
         RETURNING id, route_id, cod_amount, total_amount, payment_method, created_at`,
        [id, requestedIds, data.driverId || null]
      );

      if (claimed.rows.length === 0) {
        const conflict: any = new Error(
          'Các đơn trong báo cáo này đã được nộp ở một báo cáo khác (hoặc chưa hoàn tất). Vui lòng tải lại trang.'
        );
        conflict.statusCode = 409;
        throw conflict;
      }

      const orderedClaimedRows = [...claimed.rows].sort((a: any, b: any) => {
        const tA = a.created_at ? new Date(a.created_at).getTime() : 0;
        const tB = b.created_at ? new Date(b.created_at).getTime() : 0;
        return tA - tB;
      });

      settledIds = orderedClaimedRows.map((r: any) => r.id);
      skippedIds = requestedIds.filter((x) => !settledIds.includes(x));
      totals = summarizeSettledOrders(orderedClaimedRows, {
        usedRouteNumbers,
        startMaxNum,
        clientRouteNames
      });

      // Đồng bộ tên Tuyến chuẩn hóa ngược lại vào bảng orders để Bảng Tổng quan & Chốt ca khớp 100%
      for (const b of totals.routeBreakdown) {
        if (Array.isArray(b.orderIds) && b.orderIds.length > 0 && b.routeName) {
          await query(`UPDATE orders SET route_id = $1 WHERE id = ANY($2::text[])`, [b.routeName, b.orderIds]).catch(
            () => {}
          );
        }
      }
    }

    const finalShiftName =
      totals.routeBreakdown.length > 0
        ? `Nộp tuyến: ${totals.routeBreakdown.map((b: any) => b.routeName).join(', ')}`
        : data.shiftName;

    const storedFeeImage = data.feeImage ? saveBase64ImageIfPresent(data.feeImage, 'fee') : '';
    const storedShiftImages = Array.isArray(data.shiftImages)
      ? data.shiftImages.map((img) => saveBase64ImageIfPresent(img, 'shift')).filter(Boolean)
      : [];

    let res;
    try {
      res = await query(
        `
        INSERT INTO shift_reports (
          id, driver_id, driver_name, driver_username, shift_name,
          total_delivered, total_order_value, total_cod,
          additional_fee, fee_note, fee_image, shift_images,
          order_ids, route_breakdown, total_cash, total_bank, status
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 'PENDING')
        RETURNING *
      `,
        [
          id,
          data.driverId || null,
          data.driverName,
          data.driverUsername,
          finalShiftName,
          totals.totalDelivered,
          totals.totalOrderValue,
          totals.totalCOD,
          additionalFee,
          data.feeNote || '',
          storedFeeImage,
          JSON.stringify(storedShiftImages),
          JSON.stringify(settledIds.length > 0 ? settledIds : requestedIds),
          JSON.stringify(totals.routeBreakdown),
          totals.totalCash,
          totals.totalBank
        ]
      );
    } catch (err) {
      // Hoàn tác khóa đơn nếu không ghi được báo cáo
      if (settledIds.length > 0) {
        await query(
          `UPDATE orders SET is_settled = FALSE, shift_report_id = NULL, updated_at = NOW() WHERE shift_report_id = $1`,
          [id]
        ).catch((e) => console.warn('Rollback settled orders failed:', e));
      }
      throw err;
    }

    const report = mapShiftReportRow(res.rows[0]);

    // Ngay sau khi chốt ca các tuyến này: mọi đơn CHƯA CHỐT CA còn lại trong hôm nay của tài xế đang mang tên tuyến vừa chốt (hoặc trống tuyến) sẽ tự động đẩy sang Tuyến đang chạy mới (không bao giờ còn đơn sau nằm ở tuyến đã chốt)
    if (data.driverId && totals.routeBreakdown.length > 0) {
      try {
        const justLockedLower = totals.routeBreakdown
          .map((b: any) => String(b?.routeName || '').trim().toLowerCase())
          .filter(Boolean);
        const nextRunningRoute = await resolveActiveDriverRouteToday(data.driverId, data.driverName);
        if (justLockedLower.length > 0 && nextRunningRoute) {
          await query(
            `
            UPDATE orders
            SET route_id = $2, updated_at = NOW()
            WHERE driver_id = $1
              AND COALESCE(is_settled, FALSE) = FALSE
              AND status != 'CANCELED'
              AND created_at >= (date_trunc('day', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh')
              AND (
                route_id IS NULL
                OR TRIM(route_id) = ''
                OR LOWER(TRIM(route_id)) = ANY($3::text[])
              )
          `,
            [data.driverId, nextRunningRoute, justLockedLower]
          );
        }
      } catch (rollErr) {
        console.warn('Auto roll-forward unsettled orders after shift report warning:', rollErr);
      }
    }

    // Dual-sync to Google Sheet (số liệu đã tính lại trên máy chủ)
    syncToGoogleSheetAsync('saveShiftReport', {
      ...data,
      ...totals,
      shiftName: finalShiftName,
      additionalFee,
      orderIds: report.orderIds,
      feeImage: data.feeImage,
      shiftImages: data.shiftImages,
      id,
      timestamp: formatVNDateTime()
    });

    return { ...report, skippedOrderIds: skippedIds };
  },

  async confirmShiftReport(reportId: string, confirmedBy: string) {
    // Giữ nguyên thời điểm xác nhận đầu tiên (thời điểm Kế toán thực nhận tiền) khi bấm duyệt lại
    const res = await query(
      `
      UPDATE shift_reports 
      SET status = 'CONFIRMED',
          confirmed_by = COALESCE(confirmed_by, $2),
          confirmed_at = COALESCE(confirmed_at, NOW())
      WHERE id = $1
      RETURNING *
    `,
      [reportId, confirmedBy]
    );

    if (res.rowCount === 0) {
      const notFound: any = new Error('Không tìm thấy báo cáo nộp ca');
      notFound.statusCode = 404;
      throw notFound;
    }

    // Dual-sync to Google Sheet
    syncToGoogleSheetAsync('confirmShiftReport', { reportId });

    // Giữ tương thích phản hồi cũ: status = 'CONFIRMED'
    return { ...mapShiftReportRow(res.rows[0]), status: res.rows[0].status };
  }
};

// ==========================================================
// 5. EXPENSES & DAILY SUMMARIES SERVICE (Kế toán)
// ==========================================================

export const expenseService = {
  async getAllExpenses() {
    const res = await query('SELECT * FROM expenses ORDER BY created_at DESC LIMIT 400');
    return res.rows.map((e) => ({
      id: e.id,
      note: e.note,
      amount: parseFloat(e.amount || 0),
      image: e.image_url || '',
      accountantName: e.accountant_name || '',
      createdBy: e.accountant_name || 'Kế toán',
      timestamp: e.created_at ? formatVNDateTime(e.created_at) : '',
      createdAt: e.created_at
    }));
  },

  async saveExpenses(
    expenses: Array<{ id?: string; note: string; amount: number | string; image?: string }>,
    accountantName: string
  ) {
    const results = [];
    for (const exp of expenses) {
      // Số tiền: số thì làm tròn, chuỗi ("150,000" / "150.000") thì chỉ giữ chữ số
      const amount =
        typeof exp.amount === 'number'
          ? Math.round(exp.amount)
          : parseInt(String(exp.amount ?? '').replace(/\D/g, ''), 10) || 0;
      if (!exp.note || !String(exp.note).trim() || amount <= 0) continue;
      if (!exp.image || !String(exp.image).trim()) {
        const missingImgErr: any = new Error('Bắt buộc phải chụp hoặc đính kèm ảnh chứng từ trước khi lên phiếu chi');
        missingImgErr.statusCode = 400;
        throw missingImgErr;
      }
      const id = exp.id || `EXP-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
      const storedImg = saveBase64ImageIfPresent(exp.image, 'exp');

      const res = await query(
        `
        INSERT INTO expenses (id, note, amount, image_url, accountant_name)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (id) DO UPDATE SET
          note = EXCLUDED.note,
          amount = EXCLUDED.amount,
          image_url = COALESCE(NULLIF(EXCLUDED.image_url, ''), expenses.image_url),
          accountant_name = EXCLUDED.accountant_name
        RETURNING *
      `,
        [id, exp.note.trim(), amount, storedImg, accountantName]
      );
      results.push(res.rows[0]);
    }

    // Dual-sync to Google Sheet
    syncToGoogleSheetAsync('saveExpenses', { expenses, accountantName });

    return { status: 'success', count: results.length };
  },

  async deleteExpense(id: string) {
    await query('DELETE FROM expenses WHERE id = $1', [id]);
    return { success: true, id };
  },

  async getDailySummaries() {
    const res = await query('SELECT * FROM daily_summaries ORDER BY created_at DESC LIMIT 90');
    return res.rows.map((s) => ({
      id: s.id,
      date: s.report_date,
      reportDate: s.report_date,
      previousBalance: parseFloat(s.previous_balance || 0),
      totalThu: parseFloat(s.total_thu || 0),
      totalChi: parseFloat(s.total_chi || 0),
      currentBalance: parseFloat(s.current_balance || 0),
      calcVersion: s.calc_version !== null && s.calc_version !== undefined ? Number(s.calc_version) : 1,
      accountantName: s.accountant_name || '',
      createdAt: s.created_at,
      updatedAt: s.updated_at
    }));
  },

  async saveDailySummary(data: {
    reportDate?: string;
    date?: string;
    previousBalance: number;
    totalThu: number;
    totalChi: number;
    currentBalance: number;
    accountantName: string;
    calcVersion?: number;
  }) {
    const rawDate = (data.reportDate || data.date || formatVNDateOnly()).trim();
    const parts = rawDate.split('/');
    const reportDate =
      parts.length === 3
        ? `${parts[0].padStart(2, '0')}/${parts[1].padStart(2, '0')}/${parts[2]}`
        : rawDate;
    const id = `SUM-${reportDate.replace(/\D/g, '') || Date.now()}`;
    const previousBalance = Number(data.previousBalance) || 0;
    const totalThu = Number(data.totalThu) || 0;
    const totalChi = Number(data.totalChi) || 0;
    // Luôn tính lại tồn cuối kỳ trên máy chủ để không lệch công thức: Tồn đầu + Thu - Chi
    const currentBalance = previousBalance + totalThu - totalChi;
    const calcVersion = Number(data.calcVersion) || 1;

    const res = await query(
      `
      INSERT INTO daily_summaries (
        id, report_date, previous_balance, total_thu, total_chi, current_balance, accountant_name, calc_version
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      ON CONFLICT (report_date) DO UPDATE SET
        previous_balance = EXCLUDED.previous_balance,
        total_thu = EXCLUDED.total_thu,
        total_chi = EXCLUDED.total_chi,
        current_balance = EXCLUDED.current_balance,
        accountant_name = EXCLUDED.accountant_name,
        calc_version = EXCLUDED.calc_version,
        updated_at = NOW()
      RETURNING *
    `,
      [
        id,
        reportDate,
        previousBalance,
        totalThu,
        totalChi,
        currentBalance,
        data.accountantName || 'Kế toán',
        calcVersion
      ]
    );

    syncToGoogleSheetAsync('saveDailySummary', {
      date: formatVNDateTime(),
      previousBalance,
      totalThu,
      totalChi,
      currentBalance,
      accountantName: data.accountantName || 'Kế toán'
    });

    return { status: 'success', summary: res.rows[0] };
  }
};

// ==========================================================
// 6. GEO CACHE SERVICE (Proxy & Cache Nominatim tránh bị khóa IP)
// ==========================================================

export const geoProxyService = {
  async reverseGeocode(lat: number, lng: number): Promise<string> {
    // Làm tròn đến ~11m (4 chữ số thập phân) để tối ưu tỷ lệ trúng cache
    const key = `rev:${lat.toFixed(4)},${lng.toFixed(4)}`;
    try {
      const cached = await query('SELECT display_name FROM geo_cache WHERE cache_key = $1', [key]);
      if (cached.rows.length > 0 && cached.rows[0].display_name) {
        return cached.rows[0].display_name;
      }
    } catch {}

    const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1`;
    const response = await fetch(url, {
      headers: {
        'Accept-Language': 'vi-VN',
        'User-Agent': 'TikoviaSmartLogistics/2.0 (delivery.tikovia.vn)'
      }
    });

    if (!response.ok) {
      throw new Error(`Nominatim returned ${response.status}`);
    }
    const data: any = await response.json();
    const displayName = data?.display_name || `Tọa độ: ${lat.toFixed(6)}, ${lng.toFixed(6)}`;

    if (data?.display_name) {
      await query(
        `INSERT INTO geo_cache (cache_key, lat, lng, display_name) VALUES ($1, $2, $3, $4) ON CONFLICT (cache_key) DO NOTHING`,
        [key, lat, lng, displayName]
      ).catch(() => {});
    }
    return displayName;
  },

  async searchAddress(q: string): Promise<any[]> {
    const cleanQ = q.trim().toLowerCase();
    const key = `search:${cleanQ}`;
    try {
      const cached = await query('SELECT display_name FROM geo_cache WHERE cache_key = $1', [key]);
      if (cached.rows.length > 0 && cached.rows[0].display_name) {
        return JSON.parse(cached.rows[0].display_name);
      }
    } catch {}

    const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(
      q
    )}&countrycodes=vn&limit=5&addressdetails=1`;
    const response = await fetch(url, {
      headers: {
        'Accept-Language': 'vi-VN',
        'User-Agent': 'TikoviaSmartLogistics/2.0 (delivery.tikovia.vn)'
      }
    });

    if (!response.ok) {
      throw new Error(`Nominatim search returned ${response.status}`);
    }
    const data: any = await response.json();
    if (Array.isArray(data) && data.length > 0) {
      await query(
        `INSERT INTO geo_cache (cache_key, lat, lng, display_name) VALUES ($1, $2, $3, $4) ON CONFLICT (cache_key) DO NOTHING`,
        [key, parseFloat(data[0].lat || 0), parseFloat(data[0].lon || 0), JSON.stringify(data)]
      ).catch(() => {});
    }
    return Array.isArray(data) ? data : [];
  }
};
