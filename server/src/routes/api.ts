import { Router } from 'express';
import {
  orderService,
  userService,
  customerService,
  shiftReportService,
  expenseService,
  geoProxyService
} from '../services/orderService';
import { syncFromGoogleSheetToPostgres } from '../services/googleSyncService';
import {
  loginRateLimiter,
  recordLoginFailure,
  clearLoginFailures,
  extractAuthUser,
  requireAuth,
  requireRoles,
  registerUserLookup
} from '../utils/security';

export const router = Router();

// Tra cứu tài khoản trong DB cho mỗi request (khóa / xóa / đổi vai trò có hiệu lực ngay)
registerUserLookup((id: string) => userService.getUserById(id));

const MANAGER = 'MANAGER';
const ACCOUNTANT = 'ACCOUNTANT';
const DRIVER = 'DRIVER';
const currentUser = (req: any) => req.user as { id: string; username: string; fullName?: string; role: string };

// ==========================================================
// 1. HEALTH CHECK
// ==========================================================
router.get('/health', (req, res) => {
  res.json({ status: 'ok', version: '2.0.0', time: new Date().toISOString() });
});

// ==========================================================
// 2. AUTHENTICATION & USERS
// ==========================================================
router.post('/auth/login', loginRateLimiter, async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: 'Vui lòng nhập tên đăng nhập và mật khẩu' });
  }

  try {
    const user = await userService.login(username, password);
    if (!user) {
      recordLoginFailure(req);
      return res.status(401).json({ error: 'Sai tên đăng nhập hoặc mật khẩu' });
    }
    clearLoginFailures(req);
    res.json(user);
  } catch (error: any) {
    console.error('Login error:', error);
    if (error.message && error.message.includes('khóa')) {
      return res.status(403).json({ error: error.message });
    }
    res.status(500).json({ error: 'Lỗi kết nối cơ sở dữ liệu khi đăng nhập' });
  }
});

// ==========================================================
// TỪ ĐÂY TRỞ XUỐNG: BẮT BUỘC ĐĂNG NHẬP (JWT hợp lệ + tài khoản còn hoạt động)
// ==========================================================
router.use(requireAuth);

router.get('/auth/me', async (req, res) => {
  const authUser = currentUser(req);
  try {
    const dbUser = await userService.getUserById(authUser.id);
    if (!dbUser) {
      return res.status(401).json({ error: 'Tài khoản không còn tồn tại trên hệ thống' });
    }
    res.json(dbUser);
  } catch (error) {
    res.status(500).json({ error: 'Lỗi kiểm tra phiên đăng nhập' });
  }
});

router.get('/users', requireRoles(MANAGER), async (req, res) => {
  try {
    const users = await userService.getAllUsers();
    res.json(users);
  } catch (error) {
    console.error('Get users error:', error);
    res.status(500).json({ error: 'Failed to fetch users' });
  }
});

router.get('/users/drivers', requireRoles(MANAGER, ACCOUNTANT), async (req, res) => {
  const includeInactive = req.query.all === 'true';
  try {
    const drivers = await userService.getDrivers(includeInactive);
    res.json(drivers);
  } catch (error) {
    console.error('Get drivers error:', error);
    res.status(500).json({ error: 'Failed to fetch drivers' });
  }
});

router.post('/users/drivers', requireRoles(MANAGER), async (req, res) => {
  const { username, password, fullName, phone, role } = req.body;
  if (!username || !fullName) {
    return res.status(400).json({ error: 'Username and fullName are required' });
  }

  try {
    const driver = await userService.createDriver({ username, password, fullName, phone, role });
    res.status(201).json(driver);
  } catch (error: any) {
    console.error('Create driver error:', error);
    const status = error.message && error.message.includes('đã tồn tại') ? 400 : 500;
    res.status(status).json({ error: error.message || 'Failed to create driver' });
  }
});

router.put('/users/:id', requireRoles(MANAGER), async (req, res) => {
  const { id } = req.params;
  const { fullName, phone, password, status, role } = req.body;
  // Không cho quản lý tự khóa / tự hạ quyền chính mình (tránh mất quyền quản trị)
  const me = currentUser(req);
  if (id === me.id && ((status !== undefined && status !== 'ACTIVE') || (role !== undefined && role !== MANAGER))) {
    return res.status(400).json({ error: 'Không thể tự khóa hoặc tự hạ quyền tài khoản đang đăng nhập.' });
  }
  if (id === 'admin-1' && ((status !== undefined && status !== 'ACTIVE') || (role !== undefined && role !== MANAGER))) {
    return res.status(400).json({ error: 'Không thể khóa hoặc hạ quyền tài khoản Quản trị viên gốc.' });
  }
  try {
    const updated = await userService.updateUser(id, { fullName, phone, password, status, role });
    res.json(updated);
  } catch (error: any) {
    console.error('Update user error:', error);
    res.status(500).json({ error: error.message || 'Failed to update user' });
  }
});

router.delete('/users/:id', requireRoles(MANAGER), async (req, res) => {
  const { id } = req.params;
  if (id === currentUser(req).id) {
    return res.status(400).json({ error: 'Không thể tự xóa tài khoản đang đăng nhập.' });
  }
  try {
    const result = await userService.deleteUser(id);
    res.json(result);
  } catch (error: any) {
    console.error('Delete user error:', error);
    res.status(400).json({ error: error.message || 'Failed to delete user' });
  }
});

// ==========================================================
// 3. CUSTOMERS
// ==========================================================
router.get('/customers', async (req, res) => {
  try {
    const customers = await customerService.getAllCustomers();
    res.json(customers);
  } catch (error) {
    console.error('Get customers error:', error);
    res.status(500).json({ error: 'Failed to fetch customers' });
  }
});

router.post('/customers', async (req, res) => {
  const { name, phone, address, location, id } = req.body;
  if (!name) {
    return res.status(400).json({ error: 'Customer name is required' });
  }

  try {
    const created = await customerService.createCustomer({ id, name, phone, address, location });
    res.status(201).json(created);
  } catch (error) {
    console.error('Create customer error:', error);
    res.status(500).json({ error: 'Failed to create customer' });
  }
});

router.delete('/customers/:id', requireRoles(MANAGER), async (req, res) => {
  const { id } = req.params;
  try {
    const result = await customerService.deleteCustomer(id);
    res.json(result);
  } catch (error) {
    console.error('Delete customer error:', error);
    res.status(500).json({ error: 'Failed to delete customer' });
  }
});

router.get('/customers/search', async (req, res) => {
  const q = req.query.q as string;
  if (!q) {
    return res.json([]);
  }

  try {
    const results = await customerService.searchCustomers(q);
    res.json(results);
  } catch (error) {
    console.error('Search customers error:', error);
    res.status(500).json({ error: 'Failed to search customers' });
  }
});

// ==========================================================
// 4. ORDERS
// ==========================================================
router.post('/orders/sync-sheet', requireRoles(MANAGER, ACCOUNTANT), async (req, res) => {
  try {
    const mode = req.body?.full === true ? 'FULL' : 'RECENT';
    const stats = await syncFromGoogleSheetToPostgres(mode);
    res.json({ status: 'ok', ...stats });
  } catch (error) {
    console.error('Manual sheet sync error:', error);
    res.status(500).json({ error: 'Failed to sync from Google Sheet' });
  }
});

router.get('/orders', async (req, res) => {
  const me = currentUser(req);
  try {
    // Tài xế chỉ nhận về đơn hôm nay của chính mình + đơn chưa ai nhận hôm nay (reset tự động mỗi ngày)
    if (me.role === DRIVER) {
      const orders = await orderService.getOrdersByDriver(me.id);
      return res.json(orders);
    }
    // Quản lý & Kế toán: mặc định tải nhanh 1.500 đơn gần nhất; khi tra cứu lịch sử (?scope=all) trả về toàn bộ kho lưu trữ
    const limit = req.query.scope === 'all' ? 50000 : 1500;
    const orders = await orderService.getAllOrders(limit);
    res.json(orders);
  } catch (error) {
    console.error('Get orders error:', error);
    res.status(500).json({ error: 'Failed to fetch orders' });
  }
});

router.post('/orders', requireRoles(MANAGER, DRIVER), async (req, res) => {
  const me = currentUser(req);
  try {
    const payload = { ...req.body };
    if (me.role === DRIVER) {
      // Tài xế tạo đơn thì đơn thuộc về chính tài xế đó
      payload.driverId = me.id;
      payload.driverName = me.fullName || payload.driverName;
      // Không cho ghi đè đơn đã tồn tại của người khác / đơn đã giao xong qua cơ chế upsert theo mã đơn
      if (payload.id) {
        const existing = await orderService.getOrderBrief(String(payload.id));
        if (
          existing &&
          (existing.driver_id !== me.id || existing.status === 'DELIVERED' || existing.status === 'CANCELED' || existing.is_settled)
        ) {
          return res.status(403).json({ error: 'Không thể ghi đè đơn hàng này.' });
        }
      }
    }
    const created = await orderService.createOrder(payload);
    res.status(201).json(created);
  } catch (error) {
    console.error('Create order error:', error);
    res.status(500).json({ error: 'Failed to create order' });
  }
});

router.put('/orders/:id', requireRoles(MANAGER), async (req, res) => {
  const { id } = req.params;
  try {
    const updated = await orderService.updateOrderFull(id, req.body);
    res.json(updated);
  } catch (error: any) {
    console.error('Update order full error:', error);
    res.status(500).json({ error: error.message || 'Failed to update order' });
  }
});

const DRIVER_ALLOWED_STATUSES = new Set(['ASSIGNED', 'DELIVERING', 'ARRIVED', 'DELIVERED', 'CANCELED']);

router.put('/orders/:id/status', requireRoles(MANAGER, DRIVER), async (req, res) => {
  const { id } = req.params;
  const me = currentUser(req);
  const {
    status,
    podImageUrl,
    podSignature,
    podAddress,
    podTimestamp,
    podLat,
    podLng,
    note,
    codAmount,
    paymentMethod,
    cancelReason,
    completedAtFormatted,
    overtimeString
  } = req.body;
  let { driverId, driverName } = req.body;
  try {
    if (me.role === DRIVER) {
      if (!DRIVER_ALLOWED_STATUSES.has(String(status))) {
        return res.status(400).json({ error: 'Trạng thái không hợp lệ' });
      }
      const existing = await orderService.getOrderBrief(id);
      if (!existing) {
        return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
      }
      if (existing.is_settled) {
        return res.status(409).json({ error: 'Đơn này đã nộp tiền chốt ca, không thể thay đổi. Liên hệ Quản lý nếu cần sửa.' });
      }
      const unassigned = !existing.driver_id || existing.driver_id === '' || existing.driver_id === 'unknown';
      if (unassigned) {
        // Đơn chưa ai nhận: nhận đơn trước (có kiểm tra tranh chấp) rồi mới cập nhật
        await orderService.claimOrder(id, me.id, me.fullName || 'Tài xế');
      } else if (existing.driver_id !== me.id) {
        return res.status(403).json({ error: 'Đơn hàng này đang do tài xế khác phụ trách.' });
      }
      // Tài xế không được tự chuyển đơn sang người khác
      driverId = undefined;
      driverName = undefined;
    }

    const updated = await orderService.updateStatus(id, status, {
      podImageUrl,
      podSignature,
      podAddress,
      podTimestamp,
      podLat,
      podLng,
      note,
      codAmount,
      paymentMethod,
      cancelReason,
      completedAtFormatted,
      overtimeString,
      driverId,
      driverName
    });
    res.json(updated);
  } catch (error: any) {
    console.error('Update status error:', error);
    const code = error.statusCode || 500;
    res.status(code).json({ error: error.message || 'Failed to update order status' });
  }
});

router.post('/orders/:id/claim', requireRoles(DRIVER), async (req, res) => {
  const { id } = req.params;
  const me = currentUser(req);
  try {
    // Nhận đơn luôn dưới tên tài khoản đang đăng nhập (không tin driverId do điện thoại gửi lên)
    const updated = await orderService.claimOrder(id, me.id, me.fullName || 'Tài xế');
    res.json(updated);
  } catch (error: any) {
    const status = error.statusCode || 500;
    res.status(status).json({ error: error.message || 'Không thể nhận đơn hàng' });
  }
});

router.put('/orders/:id/assign', requireRoles(MANAGER), async (req, res) => {
  const { id } = req.params;
  const { driverId, driverName } = req.body;
  try {
    const updated = await orderService.assignDriver(id, driverId, driverName);
    res.json(updated);
  } catch (error: any) {
    console.error('Assign driver error:', error);
    res.status(500).json({ error: error.message || 'Failed to assign driver' });
  }
});

router.delete('/orders/:id', async (req, res) => {
  const { id } = req.params;
  if (currentUser(req).role !== MANAGER) {
    return res.status(403).json({
      error: 'Chỉ Quản lý được xóa vĩnh viễn đơn hàng. Tài xế vui lòng chọn Báo sự cố / Hủy đơn.'
    });
  }
  try {
    const result = await orderService.deleteOrder(id);
    res.json(result);
  } catch (error) {
    console.error('Delete order error:', error);
    res.status(500).json({ error: 'Failed to delete order' });
  }
});

// ==========================================================
// 5. GPS TRACKING
// ==========================================================
router.post('/tracking/location', requireRoles(DRIVER), async (req, res) => {
  const me = currentUser(req);
  const { lat, lng } = req.body;
  if (lat === undefined || lng === undefined) {
    return res.status(400).json({ error: 'lat and lng are required' });
  }
  const driverId = me.id;
  const driverName = me.fullName || '';

  try {
    const result = await orderService.updateDriverLocation(driverId, driverName || '', lat, lng);
    res.json(result);
  } catch (error) {
    console.error('Update location error:', error);
    res.status(500).json({ error: 'Failed to update location' });
  }
});

router.get('/tracking/drivers', requireRoles(MANAGER, ACCOUNTANT), async (req, res) => {
  try {
    const locations = await orderService.getDriverLocations();
    res.json(locations);
  } catch (error) {
    console.error('Get locations error:', error);
    res.status(500).json({ error: 'Failed to fetch driver locations' });
  }
});

// ==========================================================
// 6. SHIFT REPORTS (Chốt ca / Nộp tiền)
// ==========================================================
router.get('/shifts', async (req, res) => {
  const me = currentUser(req);
  try {
    // Tài xế chỉ xem lịch sử nộp ca của chính mình
    const reports =
      me.role === DRIVER
        ? await shiftReportService.getShiftReportsForDriver(me.id, me.username)
        : await shiftReportService.getAllShiftReports();
    res.json(reports);
  } catch (error) {
    console.error('Get shift reports error:', error);
    res.status(500).json({ error: 'Failed to fetch shift reports' });
  }
});

router.post('/shifts', requireRoles(DRIVER), async (req, res) => {
  try {
    const payload = { ...req.body };
    // Tài xế chỉ được nộp đơn của chính mình (lấy định danh từ token, không tin dữ liệu client gửi)
    const me = currentUser(req);
    payload.driverId = me.id;
    payload.driverUsername = me.username;
    payload.driverName = me.fullName || payload.driverName;
    const report = await shiftReportService.createShiftReport(payload);
    res.status(201).json(report);
  } catch (error: any) {
    console.error('Create shift report error:', error);
    const status = error.statusCode || 500;
    res.status(status).json({ error: status === 500 ? 'Failed to create shift report' : error.message });
  }
});

router.post('/shifts/confirm', requireRoles(ACCOUNTANT, MANAGER), async (req, res) => {
  const { reportId } = req.body;
  if (!reportId) {
    return res.status(400).json({ error: 'reportId is required' });
  }

  try {
    const confirmed = await shiftReportService.confirmShiftReport(reportId, currentUser(req).fullName || 'Kế Toán');
    res.json(confirmed);
  } catch (error: any) {
    console.error('Confirm shift report error:', error);
    const status = error.statusCode || 500;
    res.status(status).json({ error: status === 500 ? 'Failed to confirm shift report' : error.message });
  }
});

// ==========================================================
// 7. EXPENSES & DAILY SUMMARIES (Quản lý chi phí & Chốt sổ kế toán) — chỉ Kế toán & Quản lý
// ==========================================================
router.use(['/expenses', '/summaries'], requireRoles(ACCOUNTANT, MANAGER));

router.get('/expenses', async (req, res) => {
  try {
    const expenses = await expenseService.getAllExpenses();
    res.json(expenses);
  } catch (error) {
    console.error('Get expenses error:', error);
    res.status(500).json({ error: 'Failed to fetch expenses' });
  }
});

router.post('/expenses', async (req, res) => {
  const { expenses } = req.body;
  if (!Array.isArray(expenses)) {
    return res.status(400).json({ error: 'expenses must be an array' });
  }

  try {
    const result = await expenseService.saveExpenses(expenses, currentUser(req).fullName || 'Kế Toán');
    res.json(result);
  } catch (error) {
    console.error('Save expenses error:', error);
    res.status(500).json({ error: 'Failed to save expenses' });
  }
});

router.delete('/expenses/:id', async (req, res) => {
  const { id } = req.params;
  try {
    const result = await expenseService.deleteExpense(id);
    res.json(result);
  } catch (error) {
    console.error('Delete expense error:', error);
    res.status(500).json({ error: 'Failed to delete expense' });
  }
});

router.get('/summaries', async (req, res) => {
  try {
    const summaries = await expenseService.getDailySummaries();
    res.json(summaries);
  } catch (error) {
    console.error('Get daily summaries error:', error);
    res.status(500).json({ error: 'Failed to fetch daily summaries' });
  }
});

router.post('/summaries', async (req, res) => {
  try {
    const result = await expenseService.saveDailySummary({
      ...req.body,
      accountantName: currentUser(req).fullName || req.body?.accountantName
    });
    res.json(result);
  } catch (error) {
    console.error('Save daily summary error:', error);
    res.status(500).json({ error: 'Failed to save daily summary' });
  }
});

// ==========================================================
// 8. GEOCODING PROXY (Có Cache PostgreSQL chống giới hạn Nominatim)
// ==========================================================
router.get('/geo/reverse', async (req, res) => {
  const lat = parseFloat(req.query.lat as string);
  const lng = parseFloat(req.query.lng as string);
  if (isNaN(lat) || isNaN(lng)) {
    return res.status(400).json({ error: 'Invalid lat/lng' });
  }
  try {
    const displayName = await geoProxyService.reverseGeocode(lat, lng);
    res.json({ display_name: displayName });
  } catch (error) {
    res.json({ display_name: `Tọa độ: ${lat.toFixed(6)}, ${lng.toFixed(6)}` });
  }
});

router.get('/geo/search', async (req, res) => {
  const q = req.query.q as string;
  if (!q || q.trim().length < 2) {
    return res.json([]);
  }
  try {
    const results = await geoProxyService.searchAddress(q);
    res.json(results);
  } catch (error) {
    res.json([]);
  }
});

// ==========================================================
// 9. KIOTVIET POS INTEGRATION PROXY — chỉ Quản lý
// ==========================================================
router.use('/kiotviet', requireRoles(MANAGER));

router.post('/kiotviet/token', async (req, res) => {
  const { client_id, client_secret } = req.body;
  if (!client_id || !client_secret) {
    return res.status(400).json({ error: 'Thiếu client_id hoặc client_secret' });
  }

  try {
    const params = new URLSearchParams();
    params.append('scopes', 'PublicApi.Access');
    params.append('grant_type', 'client_credentials');
    params.append('client_id', client_id);
    params.append('client_secret', client_secret);

    const response = await fetch('https://id.kiotviet.vn/connect/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString()
    });

    if (!response.ok) {
      const errText = await response.text();
      return res.status(response.status).json({ error: 'Xác thực KiotViet thất bại', details: errText });
    }

    const data = await response.json();
    res.json(data);
  } catch (error: any) {
    console.error('KiotViet token proxy error:', error);
    res.status(500).json({ error: error.message || 'Lỗi kết nối KiotViet ID' });
  }
});

router.get('/kiotviet/proxy', async (req, res) => {
  const targetUrl = req.query.url as string;
  const token = req.query.token as string;
  const retailer = req.query.retailer as string;

  if (!targetUrl || !token || !retailer) {
    return res.status(400).json({ error: 'Thiếu tham số url, token hoặc retailer' });
  }

  // Chỉ cho phép proxy tới domain chính thức của KiotViet để chống SSRF
  if (!targetUrl.startsWith('https://public.kiotapi.com/')) {
    return res.status(403).json({ error: 'URL đích không hợp lệ (Chỉ cho phép public.kiotapi.com)' });
  }

  try {
    const response = await fetch(targetUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Retailer: retailer
      }
    });

    if (!response.ok) {
      return res.status(response.status).json({ error: `KiotViet API returned ${response.status}` });
    }

    const data = await response.json();
    res.json(data);
  } catch (error: any) {
    console.error('KiotViet proxy error:', error);
    res.status(500).json({ error: error.message || 'Lỗi truy vấn KiotViet API' });
  }
});
