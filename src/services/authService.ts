import { User, UserRole } from '../types';
import { APP_CONFIG, isServerMode, isGoogleMode } from '../../config';

const CURRENT_USER_KEY = 'smartlogistics_current_user';
const SCRIPT_URL = APP_CONFIG.GOOGLE_SCRIPT_URL;

export const getCurrentUser = (): User | null => {
  try {
    const stored = localStorage.getItem(CURRENT_USER_KEY) || sessionStorage.getItem(CURRENT_USER_KEY);
    return stored ? JSON.parse(stored) : null;
  } catch {
    return null;
  }
};

export const getAuthHeaders = (): Record<string, string> => {
  const user = getCurrentUser();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  // Chỉ gửi token đăng nhập thật của người dùng; không còn khóa dùng chung
  if (user?.token) headers.Authorization = `Bearer ${user.token}`;
  return headers;
};

// ==========================================================
// TỰ ĐĂNG XUẤT KHI PHIÊN HẾT HẠN / TÀI KHOẢN BỊ KHÓA
// ==========================================================
let sessionExpiredHandler: ((message: string) => void) | null = null;
let sessionExpiredNotified = false;

export const setSessionExpiredHandler = (handler: ((message: string) => void) | null) => {
  sessionExpiredHandler = handler;
  sessionExpiredNotified = false;
};

const notifySessionExpired = (message: string) => {
  if (sessionExpiredNotified) return;
  sessionExpiredNotified = true;
  localStorage.removeItem(CURRENT_USER_KEY);
  sessionStorage.removeItem(CURRENT_USER_KEY);
  if (sessionExpiredHandler) sessionExpiredHandler(message);
};

if (typeof window !== 'undefined' && !(window as any).__tikoviaFetchGuard) {
  (window as any).__tikoviaFetchGuard = true;
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await originalFetch(input, init);
    try {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
      const isApi = url.includes('/api/') && !url.includes('/api/auth/login');
      if (isApi && getCurrentUser()) {
        const authState = res.headers.get('X-Auth-State');
        if (res.status === 401) {
          notifySessionExpired('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
        } else if (res.status === 403 && authState === 'locked') {
          notifySessionExpired('Tài khoản của bạn đã bị khóa bởi Quản trị viên.');
        }
      }
    } catch {}
    return res;
  };
}

const fetchAuthAPI = async (method: string, action: string, data?: any) => {
  if (!SCRIPT_URL) throw new Error('Chưa cấu hình GOOGLE_SCRIPT_URL');

  try {
    if (method === 'GET') {
      const response = await fetch(`${SCRIPT_URL}?action=${action}`);
      return await response.json();
    } else {
      const response = await fetch(SCRIPT_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action, ...data })
      });
      return await response.json();
    }
  } catch (error) {
    console.error('Lỗi khi kết nối Google Sheet API:', error);
    throw new Error('Lỗi kết nối máy chủ');
  }
};

// 1. ĐĂNG NHẬP
export const login = async (username: string, password: string, remember: boolean = true): Promise<User> => {
  if (isServerMode()) {
    try {
      const res = await fetch(`${APP_CONFIG.API_BASE_URL}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });
      if (res.ok) {
        const user = await res.json();
        const safeUser: User = {
          id: user.id,
          username: user.username,
          fullName: user.fullName,
          phone: user.phone || '',
          status: user.status || 'ACTIVE',
          role: user.role || UserRole.DRIVER,
          token: user.token
        };
        if (remember) {
          localStorage.setItem(CURRENT_USER_KEY, JSON.stringify(safeUser));
        } else {
          sessionStorage.setItem(CURRENT_USER_KEY, JSON.stringify(safeUser));
        }
        return safeUser;
      } else if (res.status === 401 || res.status === 403 || res.status === 429) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.error || 'Sai tên đăng nhập hoặc mật khẩu');
      }
    } catch (err: any) {
      if (
        err.message &&
        (err.message.includes('Sai tên đăng nhập') ||
          err.message.includes('khóa') ||
          err.message.includes('Quá nhiều lần'))
      ) {
        throw err;
      }
      console.warn('Backend login unreachable, falling back to Google Sheets:', err);
    }
  }

  // Fallback chỉ khi máy chủ PostgreSQL mất kết nối hoàn toàn
  if (isGoogleMode()) {
    const users = await fetchAuthAPI('GET', 'getUsers');
    if (!Array.isArray(users)) {
      throw new Error('Lỗi kết nối máy chủ hoặc API chưa cập nhật');
    }

    const user = users.find(
      (u: any) =>
        String(u.username).trim().toLowerCase() === String(username).trim().toLowerCase() &&
        String(u.password).trim() === String(password).trim()
    );

    if (user) {
      const safeUser: User = {
        id: user.id,
        username: user.username,
        fullName: user.fullName,
        phone: user.phone || '',
        role: user.role || UserRole.DRIVER
      };
      if (remember) {
        localStorage.setItem(CURRENT_USER_KEY, JSON.stringify(safeUser));
      } else {
        sessionStorage.setItem(CURRENT_USER_KEY, JSON.stringify(safeUser));
      }
      return safeUser;
    }
  }

  throw new Error('Sai tên đăng nhập hoặc mật khẩu');
};

export const logout = (): Promise<void> => {
  return new Promise((resolve) => {
    localStorage.removeItem(CURRENT_USER_KEY);
    sessionStorage.removeItem(CURRENT_USER_KEY);
    // Xóa dữ liệu đơn / khách hàng lưu tạm trên máy để người dùng sau không thấy dữ liệu của người trước
    localStorage.removeItem('smartlogistics_orders_db');
    localStorage.removeItem('smartlogistics_customers_db');
    localStorage.removeItem('tikovia_submitted_orders');
    resolve();
  });
};

export const verifyActiveSession = async (): Promise<{ active: boolean; reason?: string }> => {
  const user = getCurrentUser();
  if (!user || !isServerMode()) return { active: true };
  if (!user.token) {
    // Phiên cũ không có token (bản app trước khi nâng cấp bảo mật) => bắt đăng nhập lại
    return { active: false, reason: 'Hệ thống vừa nâng cấp bảo mật. Vui lòng đăng nhập lại.' };
  }
  try {
    const res = await fetch(`${APP_CONFIG.API_BASE_URL}/api/auth/me`, {
      headers: getAuthHeaders()
    });
    if (res.status === 403 || res.status === 401) {
      const data = await res.json().catch(() => ({}));
      return { active: false, reason: data.error || 'Phiên đăng nhập đã hết hiệu lực hoặc tài khoản bị khóa.' };
    }
    return { active: true };
  } catch {
    // Mất mạng tạm thời thì không tự đăng xuất tài xế đang đi đường
    return { active: true };
  }
};

// 2. QUẢN LÝ TÀI XẾ & NHÂN VIÊN
export const getAllDrivers = async (includeInactive = false): Promise<User[]> => {
  if (isServerMode()) {
    try {
      const queryParam = includeInactive ? '?all=true' : '';
      const res = await fetch(`${APP_CONFIG.API_BASE_URL}/api/users/drivers${queryParam}`, {
        headers: getAuthHeaders()
      });
      if (res.ok) {
        const drivers = await res.json();
        if (Array.isArray(drivers)) return drivers;
      }
    } catch (e) {
      console.warn('Backend getAllDrivers error, falling back:', e);
    }
  }

  if (isGoogleMode()) {
    const users = await fetchAuthAPI('GET', 'getUsers');
    if (Array.isArray(users)) {
      return users.filter((u: any) => u.role === UserRole.DRIVER);
    }
  }
  return [];
};

export const getAllUsers = async (): Promise<User[]> => {
  if (isServerMode()) {
    try {
      const res = await fetch(`${APP_CONFIG.API_BASE_URL}/api/users`, {
        headers: getAuthHeaders()
      });
      if (res.ok) {
        const users = await res.json();
        if (Array.isArray(users)) return users;
      }
    } catch (e) {
      console.warn('Backend getAllUsers error:', e);
    }
  }
  return getAllDrivers(true);
};

// 3. TẠO & CẬP NHẬT TÀI KHOẢN
export const createDriver = async (
  data: Pick<User, 'username' | 'password' | 'fullName'> & { phone?: string; role?: UserRole }
): Promise<User> => {
  if (isServerMode()) {
    try {
      const res = await fetch(`${APP_CONFIG.API_BASE_URL}/api/users/drivers`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify(data)
      });
      if (res.ok) {
        return await res.json();
      } else if (res.status === 400 || res.status === 409) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.error || 'Tên đăng nhập đã tồn tại hoặc không hợp lệ');
      }
    } catch (e: any) {
      if (e.message && e.message.includes('tồn tại')) {
        throw e;
      }
      console.warn('Backend createDriver error, falling back:', e);
    }
  }

  const payload = {
    username: data.username,
    password: data.password || '12345',
    fullName: data.fullName,
    phone: data.phone || '',
    role: data.role || UserRole.DRIVER
  };
  const result = await fetchAuthAPI('POST', 'saveUser', payload);
  if (result.status === 'error') throw new Error(result.message || 'Lỗi khi tạo tài khoản');
  return result.user as User;
};

export const updateUser = async (
  id: string,
  data: { fullName?: string; phone?: string; password?: string; status?: string; role?: string }
): Promise<User> => {
  const res = await fetch(`${APP_CONFIG.API_BASE_URL}/api/users/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: getAuthHeaders(),
    body: JSON.stringify(data)
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Không thể cập nhật thông tin tài khoản');
  }
  return await res.json();
};

export const deleteUser = async (id: string): Promise<void> => {
  const res = await fetch(`${APP_CONFIG.API_BASE_URL}/api/users/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: getAuthHeaders()
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Không thể xóa tài khoản');
  }
};

// 4. BÁO CÁO CHỐT CA / NỘP TUYẾN

/**
 * Ghi dữ liệu tiền (nộp ca, xác nhận, khoản chi, chốt sổ) lên máy chủ.
 * Máy chủ là nguồn dữ liệu gốc: lỗi thì báo cho người dùng gửi lại, không âm thầm ghi sang Google Sheets.
 */
const serverMoneyWrite = async (path: string, method: 'POST' | 'PUT', body: any, defaultError: string) => {
  let res: Response;
  try {
    res = await fetch(`${APP_CONFIG.API_BASE_URL}${path}`, {
      method,
      headers: getAuthHeaders(),
      body: JSON.stringify(body)
    });
  } catch {
    throw new Error('Mất kết nối tới máy chủ. Vui lòng kiểm tra mạng rồi thử lại.');
  }
  if (res.ok) return await res.json();
  const errBody = await res.json().catch(() => ({}));
  throw new Error(errBody.error || defaultError);
};
export const getShiftReports = async () => {
  if (isServerMode()) {
    try {
      const res = await fetch(`${APP_CONFIG.API_BASE_URL}/api/shifts`, {
        headers: getAuthHeaders()
      });
      if (res.ok) {
        const reports = await res.json();
        if (Array.isArray(reports)) return reports;
      }
    } catch (e) {
      console.warn('Backend getShiftReports error, falling back:', e);
    }
  }
  return await fetchAuthAPI('GET', 'getShiftReports');
};

export const submitShiftReport = async (payload: any) => {
  if (isServerMode()) {
    return serverMoneyWrite('/api/shifts', 'POST', payload, 'Máy chủ chưa ghi nhận báo cáo. Vui lòng thử lại.');
  }

  if (isGoogleMode()) {
    await fetch(APP_CONFIG.GOOGLE_SCRIPT_URL, {
      method: 'POST',
      mode: 'no-cors',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload)
    });
    return { status: 'success' };
  }

  throw new Error('Không thể gửi báo cáo chốt ca');
};

export const confirmShiftReport = async (reportId: string, confirmedBy?: string) => {
  const currentUser = getCurrentUser();
  const confirmer = confirmedBy || currentUser?.fullName || 'Kế Toán';

  if (isServerMode()) {
    return serverMoneyWrite(
      '/api/shifts/confirm',
      'POST',
      { reportId, confirmedBy: confirmer },
      'Máy chủ chưa ghi nhận xác nhận nộp ca.'
    );
  }
  const result = await fetchAuthAPI('POST', 'confirmShiftReport', { reportId, confirmedBy: confirmer });
  if (result.status === 'error') throw new Error(result.message || 'Lỗi khi xác nhận');
  return result;
};

// 5. KHOẢN CHI PHÍ & CHỐT SỔ KẾ TOÁN
export const getExpenses = async () => {
  if (isServerMode()) {
    try {
      const res = await fetch(`${APP_CONFIG.API_BASE_URL}/api/expenses`, {
        headers: getAuthHeaders()
      });
      if (res.ok) {
        const exps = await res.json();
        if (Array.isArray(exps)) return exps;
      }
    } catch (e) {
      console.warn('Backend getExpenses error, falling back:', e);
    }
  }
  return await fetchAuthAPI('GET', 'getExpenses');
};

export const saveExpenses = async (expenses: any[], accountantName: string) => {
  if (isServerMode()) {
    return serverMoneyWrite('/api/expenses', 'POST', { expenses, accountantName }, 'Máy chủ chưa lưu được khoản chi.');
  }
  const payload = { expenses, accountantName };
  const result = await fetchAuthAPI('POST', 'saveExpenses', payload);
  if (result.status === 'error') throw new Error(result.message || 'Lỗi khi lưu khoản chi');
  return result;
};

export const deleteExpense = async (id: string) => {
  const res = await fetch(`${APP_CONFIG.API_BASE_URL}/api/expenses/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: getAuthHeaders()
  });
  if (!res.ok) throw new Error('Không thể xóa khoản chi');
  return await res.json();
};

export const getDailySummaries = async () => {
  if (isServerMode()) {
    try {
      const res = await fetch(`${APP_CONFIG.API_BASE_URL}/api/summaries`, {
        headers: getAuthHeaders()
      });
      if (res.ok) {
        const list = await res.json();
        if (Array.isArray(list)) return list;
      }
    } catch (e) {
      console.warn('Backend getDailySummaries error:', e);
    }
  }
  return [];
};

export const saveDailySummary = async (data: {
  reportDate?: string;
  date?: string;
  previousBalance: number;
  totalThu: number;
  totalChi: number;
  currentBalance: number;
  accountantName: string;
  calcVersion?: number;
}) => {
  const normalizedData = {
    ...data,
    reportDate: data.reportDate || data.date
  };
  if (isServerMode()) {
    return serverMoneyWrite('/api/summaries', 'POST', normalizedData, 'Máy chủ chưa lưu được chốt sổ.');
  }

  if (isGoogleMode()) {
    const response = await fetch(APP_CONFIG.GOOGLE_SCRIPT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'saveDailySummary',
        date: new Date().toLocaleString('vi-VN'),
        ...data
      })
    });
    return await response.json();
  }
  throw new Error('Không thể lưu chốt sổ');
};
