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

    const routeId = orderData.routeId || orderData.route_id || '';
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
    }
  ) {
    const fields: string[] = ['status = $2', 'updated_at = NOW()'];
    const values: any[] = [id, status];
    let idx = 3;

    if (podData?.driverId !== undefined) {
      const cleanDriverId =
        podData.driverId && podData.driverId !== 'unknown' && podData.driverId !== 'Chưa gán'
          ? podData.driverId
          : null;
      fields.push(`driver_id = $${idx++}`);
      values.push(cleanDriverId);
    }
    if (podData?.driverName !== undefined) {
      fields.push(`driver_name = $${idx++}`);
      values.push(podData.driverName || null);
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
      fields.push(`route_id = $${idx++}`);
      values.push(data.routeId);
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

  async claimOrder(id: string, driverId: string, driverName: string) {
    const existing = await query('SELECT id, driver_id, driver_name, status FROM orders WHERE id = $1', [id]);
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

    // Cập nhật có điều kiện (nguyên tử): chỉ nhận được nếu đơn VẪN chưa có ai nhận tại thời điểm ghi
    const res = await query(
      `
      UPDATE orders 
      SET driver_id = $2, driver_name = $3, status = 'ASSIGNED', updated_at = NOW()
      WHERE id = $1
        AND (driver_id IS NULL OR driver_id = '' OR driver_id = 'unknown' OR driver_id = 'Chưa gán')
        AND status NOT IN ('DELIVERED', 'CANCELED')
      RETURNING *
    `,
      [id, driverId, driverName]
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
    const res = await query(
      `
      UPDATE orders 
      SET driver_id = $2, driver_name = $3, updated_at = NOW()
      WHERE id = $1
      RETURNING *
    `,
      [id, cleanId, cleanName]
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

/** Tính tổng tiền từ danh sách đơn đã giao (dữ liệu gốc trên PostgreSQL) */
export const summarizeSettledOrders = (
  rows: Array<{ route_id?: string; cod_amount?: any; total_amount?: any; payment_method?: string }>
) => {
  let totalCOD = 0;
  let totalCash = 0;
  let totalBank = 0;
  let totalOrderValue = 0;
  const routes = new Map<string, { routeName: string; cod: number; cash: number; bank: number; count: number }>();
  for (const row of rows) {
    const cod = toNumber(row.cod_amount);
    const bank = isBankMethod(row.payment_method);
    totalCOD += cod;
    totalOrderValue += toNumber(row.total_amount);
    if (bank) totalBank += cod;
    else totalCash += cod;
    const routeName = String(row.route_id || '').trim() || 'Đơn lẻ / Chưa phân tuyến';
    const r = routes.get(routeName) || { routeName, cod: 0, cash: 0, bank: 0, count: 0 };
    r.cod += cod;
    if (bank) r.bank += cod;
    else r.cash += cod;
    r.count += 1;
    routes.set(routeName, r);
  }
  return {
    totalDelivered: rows.length,
    totalOrderValue,
    totalCOD,
    totalCash,
    totalBank,
    routeBreakdown: Array.from(routes.values())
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

    // Tải chi tiết các đơn hàng thuộc từng báo cáo chốt ca để Kế toán đối chiếu & bấm xem popup ngay khi duyệt
    const allReportIds = res.rows.map((r: any) => String(r.id)).filter(Boolean);
    const allOrderIdsFromJson = Array.from(
      new Set(
        res.rows.flatMap((r: any) =>
          Array.isArray(r.order_ids) ? r.order_ids.map((id: any) => String(id)).filter(Boolean) : []
        )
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

    return res.rows.map((r: any) => {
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
  },

  async getShiftReportsForDriver(driverId: string, username: string) {
    const res = await query(
      `SELECT * FROM shift_reports WHERE driver_id = $1 OR LOWER(driver_username) = LOWER($2) ORDER BY created_at DESC LIMIT 100`,
      [driverId, username || '']
    );
    return res.rows.map((r: any) => mapShiftReportRow(r));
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
    routeBreakdown?: Array<{ routeName: string; cod: number; count?: number }>;
  }) {
    const id = `SHIFT-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const requestedIds = Array.isArray(data.orderIds)
      ? Array.from(new Set(data.orderIds.map((x) => String(x)).filter(Boolean)))
      : [];
    const additionalFee = Math.max(0, Math.round(toNumber(data.additionalFee)));

    // Mặc định (client cũ không gửi danh sách đơn): dùng số liệu client gửi
    let totals = {
      totalDelivered: Number(data.totalDelivered) || 0,
      totalOrderValue: toNumber(data.totalOrderValue),
      totalCOD: toNumber(data.totalCOD),
      totalCash: data.totalCash !== undefined ? toNumber(data.totalCash) : toNumber(data.totalCOD),
      totalBank: data.totalBank !== undefined ? toNumber(data.totalBank) : 0,
      routeBreakdown: Array.isArray(data.routeBreakdown) ? (data.routeBreakdown as any[]) : []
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
         RETURNING id, route_id, cod_amount, total_amount, payment_method`,
        [id, requestedIds, data.driverId || null]
      );

      if (claimed.rows.length === 0) {
        const conflict: any = new Error(
          'Các đơn trong báo cáo này đã được nộp ở một báo cáo khác (hoặc chưa hoàn tất). Vui lòng tải lại trang.'
        );
        conflict.statusCode = 409;
        throw conflict;
      }

      settledIds = claimed.rows.map((r: any) => r.id);
      skippedIds = requestedIds.filter((x) => !settledIds.includes(x));
      totals = summarizeSettledOrders(claimed.rows);
    }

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
          data.shiftName,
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

    // Dual-sync to Google Sheet (số liệu đã tính lại trên máy chủ)
    syncToGoogleSheetAsync('saveShiftReport', {
      ...data,
      ...totals,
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
