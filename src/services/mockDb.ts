import { Order, OrderStatus, Customer, PaymentMethod } from '../types';
import { getAllDrivers, getAuthHeaders } from './authService';
import { APP_CONFIG, isServerMode, isGoogleMode } from '../../config';
import { geocodeAddress } from '../services/geoService';

const ORDERS_STORAGE_KEY = 'smartlogistics_orders_db';
const CUSTOMERS_STORAGE_KEY = 'smartlogistics_customers_db';

let localOrders: Order[] = [];
let localCustomers: Customer[] = [];

try {
  const o = localStorage.getItem(ORDERS_STORAGE_KEY);
  if (o) localOrders = JSON.parse(o);

  const c = localStorage.getItem(CUSTOMERS_STORAGE_KEY);
  if (c) localCustomers = JSON.parse(c);
} catch (e) {
  console.error('Init DB Error:', e);
}

const saveLocalOrders = () => {
  // Chỉ lưu bộ nhớ đệm tối đa 150 đơn gần nhất trên trình duyệt để nhanh và không tràn bộ nhớ khi Admin tra cứu 10.000+ đơn lịch sử
  const recentSlice = localOrders.slice(0, 150);
  try {
    localStorage.setItem(ORDERS_STORAGE_KEY, JSON.stringify(recentSlice));
  } catch (err) {
    try {
      const compact = recentSlice.slice(0, 80).map((o) => ({
        ...o,
        orderImage: o.orderImage?.startsWith('data:image/') ? undefined : o.orderImage,
        proofOfDelivery: o.proofOfDelivery
          ? {
              ...o.proofOfDelivery,
              imageUrl: o.proofOfDelivery.imageUrl?.startsWith('data:image/')
                ? ''
                : o.proofOfDelivery.imageUrl
            }
          : undefined
      }));
      localStorage.setItem(ORDERS_STORAGE_KEY, JSON.stringify(compact));
    } catch {
      localStorage.removeItem(ORDERS_STORAGE_KEY);
    }
  }
};

const saveLocalCustomers = () => {
  try {
    localStorage.setItem(CUSTOMERS_STORAGE_KEY, JSON.stringify(localCustomers));
  } catch {}
};

/** Xóa dữ liệu lưu tạm trên máy (gọi khi đăng xuất / hết phiên) */
export const clearLocalCache = () => {
  localOrders = [];
  localCustomers = [];
  syncingOrders.clear();
  try {
    localStorage.removeItem(ORDERS_STORAGE_KEY);
    localStorage.removeItem(CUSTOMERS_STORAGE_KEY);
  } catch {}
};

// --- HELPER: CALL GOOGLE SCRIPT (FALLBACK) ---
const callGoogleScript = async (action: string, data?: any) => {
  if (!APP_CONFIG.GOOGLE_SCRIPT_URL) throw new Error('No Google Script URL');
  if (data && typeof data === 'object') {
    const payload = { action, ...data };
    const res = await fetch(APP_CONFIG.GOOGLE_SCRIPT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error(`Google API returned ${res.status}`);
    return await res.json();
  } else {
    let url = `${APP_CONFIG.GOOGLE_SCRIPT_URL}?action=${action}`;
    if (data && typeof data === 'string') {
      url += `&id=${encodeURIComponent(data)}`;
    }
    const res = await fetch(url, { method: 'GET', mode: 'cors' });
    if (!res.ok) throw new Error(`Google API returned ${res.status}`);
    return await res.json();
  }
};

const syncingOrders = new Set<string>();

/** Yêu cầu máy chủ kéo ngay các hóa đơn KiotViet mới nhất từ Google Sheets về PostgreSQL */
export const triggerSheetSync = async (full = false): Promise<void> => {
  if (!isServerMode()) return;
  try {
    await fetch(`${APP_CONFIG.API_BASE_URL}/api/orders/sync-sheet`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ full })
    });
  } catch {}
};

export const getOrders = async (options?: { fullHistory?: boolean }): Promise<Order[]> => {
  if (isServerMode()) {
    try {
      const url = options?.fullHistory
        ? `${APP_CONFIG.API_BASE_URL}/api/orders?scope=all`
        : `${APP_CONFIG.API_BASE_URL}/api/orders`;
      const res = await fetch(url, {
        headers: getAuthHeaders()
      });
      if (res.ok) {
        const serverOrders = await res.json();
        if (Array.isArray(serverOrders)) {
          const merged = serverOrders.map((so: Order) => {
            if (syncingOrders.has(so.id)) {
              return localOrders.find((o) => o.id === so.id) || so;
            }
            return so;
          });
          localOrders = merged;
          saveLocalOrders();
          return merged;
        }
      }
    } catch (err) {
      console.warn('Backend PostgreSQL API fetch error, falling back to Google Sheets:', err);
    }
  }

  if (isGoogleMode()) {
    try {
      const remote = await callGoogleScript('getOrders');
      if (Array.isArray(remote)) {
        remote.forEach((order) => {
          if (order.itemsString !== undefined && order.itemsString !== null) {
            order.items = String(order.itemsString)
              .split(/[|,]/)
              .map((s: string) => s.trim())
              .filter(Boolean);
          } else if (!order.items) {
            order.items = [];
          }
          delete order.itemsString;
          if (!order.note) order.note = '';
        });

        const mergedOrders = remote.map((remoteOrder: Order) => {
          if (syncingOrders.has(remoteOrder.id)) {
            const existingLocal = localOrders.find((o) => o.id === remoteOrder.id);
            return existingLocal || remoteOrder;
          }
          return remoteOrder;
        });

        localOrders.forEach((local) => {
          if (syncingOrders.has(local.id) && !mergedOrders.find((o: Order) => o.id === local.id)) {
            mergedOrders.push(local);
          }
        });

        localOrders = mergedOrders;
        saveLocalOrders();
        return mergedOrders;
      }
    } catch (e) {
      console.warn('Google Sync Error - Using Local Data:', e);
    }
  }
  return [...localOrders];
};

export const updateOrder = async (updatedOrder: Order): Promise<Order> => {
  // 1. Update Local Optimistically and mark as syncing
  syncingOrders.add(updatedOrder.id);
  localOrders = localOrders.map((o) => (o.id === updatedOrder.id ? updatedOrder : o));
  saveLocalOrders();

  let syncedOnServer = false;

  // 2. Sync to Backend API Server (PostgreSQL + Background Dual-Sync to Google Sheet)
  if (isServerMode()) {
    try {
      const res = await fetch(`${APP_CONFIG.API_BASE_URL}/api/orders/${encodeURIComponent(updatedOrder.id)}/status`, {
        method: 'PUT',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          status: updatedOrder.status,
          driverId: updatedOrder.driverId ?? '',
          driverName: updatedOrder.driverName ?? '',
          podImageUrl: updatedOrder.proofOfDelivery?.imageUrl,
          podSignature: (updatedOrder.proofOfDelivery as any)?.signature,
          podAddress: updatedOrder.proofOfDelivery?.address,
          podTimestamp: updatedOrder.proofOfDelivery?.timestamp,
          podLat: updatedOrder.proofOfDelivery?.location?.lat,
          podLng: updatedOrder.proofOfDelivery?.location?.lng,
          note: updatedOrder.note,
          codAmount: updatedOrder.codTransaction?.amount ?? updatedOrder.codAmount,
          paymentMethod: updatedOrder.codTransaction?.method || updatedOrder.paymentMethod || PaymentMethod.CASH,
          cancelReason: updatedOrder.cancelReason,
          isSettled: updatedOrder.isSettled,
          completedAtFormatted: updatedOrder.completedAtFormatted,
          overtimeString: updatedOrder.overtimeString
        })
      });
      if (res.ok) {
        const serverSaved = await res.json();
        updatedOrder = {
          ...updatedOrder,
          ...serverSaved
        };
        localOrders = localOrders.map((o) => (o.id === updatedOrder.id ? updatedOrder : o));
        saveLocalOrders();
        syncedOnServer = true;
      }
    } catch (err) {
      console.warn('Backend API status sync error:', err);
    }
  }

  // 3. Chỉ gọi Google Sheets trực tiếp từ trình duyệt nếu Backend không phản hồi (tránh xung đột ghi đè 2 lần)
  if (!syncedOnServer && isGoogleMode()) {
    try {
      const res = await callGoogleScript('saveOrder', updatedOrder);
      if (res && res.imageUrl && updatedOrder.proofOfDelivery) {
        updatedOrder.proofOfDelivery.imageUrl = res.imageUrl;
      }
      if (res && res.orderImageUrl) {
        updatedOrder.orderImage = res.orderImageUrl;
      }
      localOrders = localOrders.map((o) => (o.id === updatedOrder.id ? updatedOrder : o));
      saveLocalOrders();
    } catch (err) {
      console.error('Lỗi đồng bộ Google Sheets:', err);
    }
  }

  syncingOrders.delete(updatedOrder.id);
  return updatedOrder;
};

export const claimOrderByDriver = async (
  orderId: string,
  driverId: string,
  driverName: string
): Promise<Order> => {
  if (isServerMode()) {
    const res = await fetch(`${APP_CONFIG.API_BASE_URL}/api/orders/${encodeURIComponent(orderId)}/claim`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ driverId, driverName })
    });
    if (res.status === 409 || res.status === 403) {
      const errBody = await res.json().catch(() => ({}));
      const conflictErr: any = new Error(errBody.error || 'Đơn hàng này đã được tài xế khác nhận!');
      conflictErr.status = res.status;
      throw conflictErr;
    }
    if (res.ok) {
      const updated = await res.json();
      localOrders = localOrders.map((o) => (o.id === orderId ? updated : o));
      saveLocalOrders();
      return updated;
    }
  }
  const existing = localOrders.find((o) => o.id === orderId);
  if (!existing) throw new Error('Không tìm thấy đơn hàng');
  const fallbackUpdated: Order = { ...existing, driverId, driverName, status: OrderStatus.ASSIGNED };
  return updateOrder(fallbackUpdated);
};

export const assignOrderToDriver = async (
  orderId: string,
  driverId: string | null,
  driverName: string | null
): Promise<Order> => {
  const res = await fetch(`${APP_CONFIG.API_BASE_URL}/api/orders/${encodeURIComponent(orderId)}/assign`, {
    method: 'PUT',
    headers: getAuthHeaders(),
    body: JSON.stringify({ driverId, driverName })
  });
  if (!res.ok) {
    throw new Error('Không thể gán tài xế');
  }
  const updated = await res.json();
  localOrders = localOrders.map((o) => (o.id === orderId ? updated : o));
  saveLocalOrders();
  return updated;
};

export const updateOrderDetails = async (
  orderId: string,
  data: Partial<Order> & { itemsString?: string }
): Promise<Order> => {
  const res = await fetch(`${APP_CONFIG.API_BASE_URL}/api/orders/${encodeURIComponent(orderId)}`, {
    method: 'PUT',
    headers: getAuthHeaders(),
    body: JSON.stringify(data)
  });
  if (!res.ok) {
    throw new Error('Không thể cập nhật thông tin đơn hàng');
  }
  const updated = await res.json();
  localOrders = localOrders.map((o) => (o.id === orderId ? updated : o));
  saveLocalOrders();
  return updated;
};

export const deleteOrder = async (orderId: string): Promise<void> => {
  localOrders = localOrders.filter((o) => o.id !== orderId);
  saveLocalOrders();

  let deletedOnServer = false;
  if (isServerMode()) {
    try {
      const res = await fetch(`${APP_CONFIG.API_BASE_URL}/api/orders/${encodeURIComponent(orderId)}`, {
        method: 'DELETE',
        headers: getAuthHeaders()
      });
      if (res.ok) deletedOnServer = true;
      else if (res.status === 403) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Bạn không có quyền xóa đơn hàng');
      }
    } catch (e: any) {
      if (e.message && e.message.includes('quyền')) throw e;
      console.error('Server delete failed:', e);
    }
  }

  if (!deletedOnServer && isGoogleMode()) {
    try {
      await callGoogleScript('deleteOrder', orderId);
    } catch (e) {
      console.error('Remote delete failed', e);
    }
  }
};

export const createOrder = async (
  data: Pick<Order, 'customerName' | 'customerPhone' | 'address' | 'orderValue'> & {
    id?: string;
    itemsString: string;
    location?: { lat: number; lng: number };
    orderImage?: string;
    note?: string;
    routeId?: string;
    driverId?: string;
    driverName?: string;
  },
  userLocation?: { lat: number; lng: number },
  assignedDriver?: { id: string; fullName: string }
): Promise<Order> => {
  let targetLocation = { lat: 16.047079, lng: 108.20623 };

  if (data.location && data.location.lat !== 0 && data.location.lng !== 0) {
    targetLocation = data.location;
  } else if (data.address && data.address.trim().length > 4) {
    try {
      targetLocation = await geocodeAddress(data.address);
    } catch {
      if (userLocation && userLocation.lat !== 0) {
        targetLocation = userLocation;
      }
    }
  } else if (userLocation && userLocation.lat !== 0) {
    targetLocation = userLocation;
  }

  const finalDriverId = data.driverId !== undefined ? data.driverId : assignedDriver?.id;
  const finalDriverName = data.driverName !== undefined ? data.driverName : assignedDriver?.fullName;

  let newOrder: Order = {
    id: data.id || `DH-${Date.now()}-${Math.floor(Math.random() * 900) + 100}`,
    customerName: data.customerName,
    customerPhone: data.customerPhone,
    address: data.address,
    location: targetLocation,
    orderValue: Number(data.orderValue) || 0,
    status: OrderStatus.ASSIGNED,
    items: (data.itemsString || '')
      .toString()
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    driverId: finalDriverId || undefined,
    driverName: finalDriverName || undefined,
    orderImage: data.orderImage,
    note: data.note || '',
    routeId: data.routeId || '',
    createdAt: new Date().toISOString()
  };

  let createdOnServer = false;
  if (isServerMode()) {
    try {
      const res = await fetch(`${APP_CONFIG.API_BASE_URL}/api/orders`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          ...newOrder,
          itemsString: data.itemsString
        })
      });
      if (res.ok) {
        const savedOrder = await res.json();
        newOrder = { ...newOrder, ...savedOrder };
        createdOnServer = true;
      }
    } catch (e) {
      console.error('PostgreSQL create order error:', e);
    }
  }

  if (!createdOnServer && isGoogleMode()) {
    try {
      await callGoogleScript('saveOrder', newOrder);
    } catch (e) {
      console.error(e);
    }
  }

  localOrders.unshift(newOrder);
  saveLocalOrders();
  return newOrder;
};

export const hydrateOrdersWithLocation = async (baseLat: number, baseLng: number): Promise<Order[]> => {
  const orders = await getOrders();
  return orders;
};

// ==========================================================
// CUSTOMER SERVICES
// ==========================================================

export const getCustomers = async (): Promise<Customer[]> => {
  if (isServerMode()) {
    try {
      const res = await fetch(`${APP_CONFIG.API_BASE_URL}/api/customers`, {
        headers: getAuthHeaders()
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data)) {
          localCustomers = data;
          saveLocalCustomers();
          return data;
        }
      }
    } catch (err) {
      console.warn('Backend getCustomers error, falling back:', err);
    }
  }

  if (isGoogleMode()) {
    try {
      const data = await callGoogleScript('getCustomers');
      if (Array.isArray(data)) {
        const uniqueCustomers = Array.from(
          new Map(
            data.map((item) => [
              item.id,
              {
                ...item,
                phone: String(item.phone || '')
              }
            ])
          ).values()
        );

        localCustomers = uniqueCustomers;
        saveLocalCustomers();
        return uniqueCustomers;
      }
    } catch (e) {
      console.error('Lỗi tải khách hàng từ Google Sheets:', e);
    }
  }
  return [...localCustomers];
};

export const addCustomer = async (customerData: Customer): Promise<Customer> => {
  if (isServerMode()) {
    try {
      const res = await fetch(`${APP_CONFIG.API_BASE_URL}/api/customers`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify(customerData)
      });
      if (res.ok) {
        const created = await res.json();
        localCustomers = [created, ...localCustomers.filter((c) => c.id !== created.id)];
        saveLocalCustomers();
        return created;
      }
    } catch (err) {
      console.warn('Backend addCustomer error, falling back:', err);
    }
  }

  if (isGoogleMode()) {
    await callGoogleScript('saveCustomer', {
      action: 'saveCustomer',
      id: customerData.id,
      name: customerData.name,
      phone: String(customerData.phone),
      address: customerData.address,
      location: customerData.location
    });
  }

  localCustomers = [customerData, ...localCustomers.filter((c) => c.id !== customerData.id)];
  saveLocalCustomers();
  return customerData;
};

export const deleteCustomer = async (customerId: string): Promise<void> => {
  localCustomers = localCustomers.filter((c) => c.id !== customerId);
  saveLocalCustomers();

  if (isServerMode()) {
    await fetch(`${APP_CONFIG.API_BASE_URL}/api/customers/${encodeURIComponent(customerId)}`, {
      method: 'DELETE',
      headers: getAuthHeaders()
    });
  }
};

export const searchCustomers = async (query: string): Promise<Customer[]> => {
  const lowerQuery = query.toLowerCase().trim();
  if (!lowerQuery) return [];

  if (isServerMode()) {
    try {
      const res = await fetch(
        `${APP_CONFIG.API_BASE_URL}/api/customers/search?q=${encodeURIComponent(lowerQuery)}`,
        { headers: getAuthHeaders() }
      );
      if (res.ok) {
        const results = await res.json();
        if (Array.isArray(results)) return results;
      }
    } catch (err) {
      console.warn('Backend searchCustomers error, falling back to local:', err);
    }
  }

  return localCustomers.filter((c) => {
    const name = (c.name || '').toLowerCase();
    const phone = String(c.phone || '');
    return name.includes(lowerQuery) || phone.includes(lowerQuery);
  });
};

// ==========================================================
// ĐỒNG BỘ DỮ LIỆU TỪ KIOTVIET POS
// ==========================================================

export const syncCustomersFromKiotViet = async (kiotCustomers: any[]): Promise<number> => {
  let count = 0;
  for (const kc of kiotCustomers) {
    if (!kc.name) continue;
    const addressParts = [kc.address, kc.wardName, kc.locationName].filter(Boolean);
    const fullAddress = addressParts.join(', ');
    await addCustomer({
      id: kc.code || `KV-KH-${kc.id || Date.now()}`,
      name: kc.name,
      phone: kc.contactNumber || '',
      address: fullAddress
    });
    count++;
  }
  return count;
};

export const syncInvoicesFromKiotViet = async (
  kiotInvoices: any[],
  routeId = 'Tuyến KiotViet'
): Promise<number> => {
  let count = 0;
  for (const inv of kiotInvoices) {
    const orderId = inv.code ? `KV-${inv.code}` : `KV-${inv.id}`;
    if (localOrders.some((o) => o.id === orderId)) continue;

    const delivery = inv.invoiceDelivery || inv.deliveryDetail || {};
    const customerName = delivery.receiver || inv.customerName || 'Khách lẻ KiotViet';
    const customerPhone = delivery.contactNumber || inv.contactNumber || '';
    const addressParts = [delivery.address, delivery.wardName, delivery.locationName].filter(Boolean);
    const address = addressParts.join(', ') || 'Chưa rõ địa chỉ';

    const details = Array.isArray(inv.invoiceDetails) ? inv.invoiceDetails : [];
    const itemsString =
      details.map((d: any) => `${d.productName || d.productCode} (x${d.quantity || 1})`).join(', ') ||
      'Hóa đơn KiotViet';

    const orderValue = Number(inv.totalPayment ?? inv.total ?? 0);

    await createOrder({
      id: orderId,
      customerName,
      customerPhone,
      address,
      orderValue,
      itemsString,
      note: inv.description || `Đồng bộ từ KiotViet (${inv.code || inv.id})`,
      routeId
    });
    count++;
  }
  return count;
};
