import React, { useState, useEffect, useRef, useMemo } from 'react';
import * as L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  Order,
  OrderStatus,
  User,
  UserRole,
  Customer,
  isTodayDate,
  parseFlexibleDate,
  getOrderActualCOD
} from '../types';
import { createDriver, getAllDrivers, updateUser, deleteUser, getCurrentUser } from '../services/authService';
import {
  getOrders,
  getCustomers,
  addCustomer,
  deleteCustomer,
  deleteOrder,
  createOrder,
  assignOrderToDriver,
  updateOrderDetails
} from '../services/mockDb';
import { subscribeToDrivers } from '../services/trackingService';
import { searchAddressSuggestions } from '../services/geoService';
import MapPicker from './MapPicker';
import CreateOrderForm from './CreateOrderForm';
import KiotVietSyncModal from './KiotVietSyncModal';

interface ManagerDashboardProps {
  orders: Order[];
  onBack: () => void;
}

interface SearchResult {
  place_id: number;
  lat: string;
  lon: string;
  display_name: string;
}

const statusLabels: Record<OrderStatus, string> = {
  [OrderStatus.ASSIGNED]: 'Đã gán',
  [OrderStatus.DELIVERING]: 'Đang giao',
  [OrderStatus.ARRIVED]: 'Đã đến',
  [OrderStatus.DELIVERED]: 'Hoàn tất',
  [OrderStatus.CANCELED]: 'Đã hủy'
};

const getDirectDriveUrl = (url: string | undefined | null) => {
  if (!url) return '';
  if (url.includes('drive.google.com')) {
    try {
      let id = '';
      if (url.includes('/file/d/')) {
        id = url.split('/file/d/')[1].split('/')[0];
      } else if (url.includes('id=')) {
        id = url.split('id=')[1].split('&')[0];
      }
      if (id) {
        return `https://drive.google.com/thumbnail?id=${id}&sz=w1000`;
      }
    } catch {
      return url;
    }
  }
  return url;
};

type DateFilterMode = 'TODAY' | 'YESTERDAY' | 'WEEK' | 'ALL';

const ManagerDashboard: React.FC<ManagerDashboardProps> = ({ orders: initialOrders, onBack }) => {
  const currentUser = getCurrentUser();
  const [orders, setOrders] = useState<Order[]>(initialOrders);
  const [activeTab, setActiveTab] = useState<'OVERVIEW' | 'MAP' | 'DRIVERS' | 'CUSTOMERS'>('OVERVIEW');
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  // Modals
  const [showCreateOrder, setShowCreateOrder] = useState(false);
  const [showKiotVietModal, setShowKiotVietModal] = useState(false);

  // Filters on Overview
  const [dateFilter, setDateFilter] = useState<DateFilterMode>('TODAY');
  const [searchQuery, setSearchQuery] = useState('');
  const [driverFilter, setDriverFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');

  // Edit Order in Detail Modal
  const [isEditingOrder, setIsEditingOrder] = useState(false);
  const [editCustomerName, setEditCustomerName] = useState('');
  const [editCustomerPhone, setEditCustomerPhone] = useState('');
  const [editAddress, setEditAddress] = useState('');
  const [editOrderValue, setEditOrderValue] = useState('');
  const [editRouteId, setEditRouteId] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editStatus, setEditStatus] = useState<OrderStatus>(OrderStatus.ASSIGNED);
  const [isSavingOrderEdit, setIsSavingOrderEdit] = useState(false);

  // Live Drivers (Firebase + PG fallback)
  const [liveDrivers, setLiveDrivers] = useState<any[]>([]);

  // Driver Management State
  const [drivers, setDrivers] = useState<User[]>([]);
  const [newDriverName, setNewDriverName] = useState('');
  const [newDriverUsername, setNewDriverUsername] = useState('');
  const [newDriverPassword, setNewDriverPassword] = useState('');
  const [newDriverPhone, setNewDriverPhone] = useState('');
  const [newDriverRole, setNewDriverRole] = useState<UserRole>(UserRole.DRIVER);
  const [createDriverError, setCreateDriverError] = useState('');
  const [createDriverSuccess, setCreateDriverSuccess] = useState('');
  const [editingDriver, setEditingDriver] = useState<User | null>(null);
  const [resetPassValue, setResetPassValue] = useState('');

  // Customer Management State
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [custSearchQuery, setCustSearchQuery] = useState('');
  const [newCustName, setNewCustName] = useState('');
  const [newCustPhone, setNewCustPhone] = useState('');
  const [newCustAddress, setNewCustAddress] = useState('');
  const [addCustSuccess, setAddCustSuccess] = useState('');
  const [newCustLocation, setNewCustLocation] = useState<{ lat: number; lng: number } | undefined>(undefined);

  // Address Suggestions State
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const searchTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [showMapPicker, setShowMapPicker] = useState(false);

  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<any>(null);

  useEffect(() => {
    if (activeTab === 'MAP') {
      const unsubscribe = subscribeToDrivers((data) => {
        setLiveDrivers(data);
      });
      return () => unsubscribe();
    }
    return undefined;
  }, [activeTab]);

  const fetchLatestData = async () => {
    setIsRefreshing(true);
    try {
      const [latestOrders, latestDrivers, latestCustomers] = await Promise.all([
        getOrders(),
        getAllDrivers(true),
        getCustomers()
      ]);
      setOrders(latestOrders);
      setDrivers(latestDrivers);
      setCustomers(latestCustomers);
    } catch (e) {
      console.error('Refresh error:', e);
    } finally {
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    const interval = setInterval(fetchLatestData, 8000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    setOrders(initialOrders);
  }, [initialOrders]);

  useEffect(() => {
    getAllDrivers(true).then(setDrivers).catch(console.error);
    getCustomers().then(setCustomers).catch(console.error);
  }, []);

  // --- BỘ LỌC ĐƠN HÀNG THÔNG MINH ---
  const filteredOrders = useMemo(() => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startOfYesterday = startOfToday - 86400 * 1000;
    const startOfWeek = startOfToday - 7 * 86400 * 1000;

    return orders.filter((o) => {
      const d = parseFlexibleDate(o.createdAt, o.id);
      const ts = d ? d.getTime() : startOfToday;
      const isUnfinished =
        o.status === OrderStatus.ASSIGNED ||
        o.status === OrderStatus.DELIVERING ||
        o.status === OrderStatus.ARRIVED;

      // 1. Lọc theo ngày
      if (dateFilter === 'TODAY') {
        if (!isTodayDate(o.createdAt, o.id) && !isUnfinished) return false;
      } else if (dateFilter === 'YESTERDAY') {
        if (ts < startOfYesterday || ts >= startOfToday) return false;
      } else if (dateFilter === 'WEEK') {
        if (ts < startOfWeek) return false;
      }

      // 2. Lọc theo Tài xế
      if (driverFilter === 'UNASSIGNED') {
        if (o.driverId && o.driverId !== 'unknown' && o.driverId !== '') return false;
      } else if (driverFilter !== 'ALL') {
        if (o.driverId !== driverFilter && o.driverName !== driverFilter) return false;
      }

      // 3. Lọc theo Trạng thái
      if (statusFilter !== 'ALL' && o.status !== statusFilter) return false;

      // 4. Tìm kiếm từ khóa
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const matchId = (o.id || '').toLowerCase().includes(q);
        const matchCust = (o.customerName || '').toLowerCase().includes(q);
        const matchPhone = (o.customerPhone || '').toLowerCase().includes(q);
        const matchAddr = (o.address || '').toLowerCase().includes(q);
        const matchRoute = (o.routeId || '').toLowerCase().includes(q);
        if (!matchId && !matchCust && !matchPhone && !matchAddr && !matchRoute) return false;
      }

      return true;
    });
  }, [orders, dateFilter, driverFilter, statusFilter, searchQuery]);

  // --- CHỈ SỐ KPI ---
  const totalRevenue = useMemo(() => {
    return filteredOrders.reduce((sum, o) => {
      if (o.status !== OrderStatus.DELIVERED) return sum;
      const actual = getOrderActualCOD(o);
      return sum + (actual !== null ? actual : Number(o.orderValue) || 0);
    }, 0);
  }, [filteredOrders]);

  const pendingRevenue = useMemo(() => {
    return filteredOrders
      .filter(
        (o) =>
          o.status === OrderStatus.ASSIGNED ||
          o.status === OrderStatus.DELIVERING ||
          o.status === OrderStatus.ARRIVED
      )
      .reduce((sum, o) => sum + (Number(o.orderValue) || 0), 0);
  }, [filteredOrders]);

  const statusCounts = useMemo(() => {
    return filteredOrders.reduce((acc, o) => {
      acc[o.status] = (acc[o.status] || 0) + 1;
      return acc;
    }, {} as Record<string, number>);
  }, [filteredOrders]);

  const activeDriversCount = useMemo(() => {
    return new Set(
      filteredOrders
        .filter((o) => o.status === OrderStatus.DELIVERING || o.status === OrderStatus.ASSIGNED)
        .map((o) => o.driverName)
        .filter(Boolean)
    ).size;
  }, [filteredOrders]);

  // --- XUẤT EXCEL (.CSV UTF-8 BOM) ---
  const handleExportCSV = () => {
    if (filteredOrders.length === 0) {
      alert('Không có đơn hàng nào trong danh sách lọc để xuất!');
      return;
    }

    const headers = [
      'Mã đơn',
      'Ngày tạo',
      'Tuyến',
      'Tài xế',
      'Khách hàng',
      'Số điện thoại',
      'Địa chỉ',
      'Hàng hóa',
      'Giá trị đơn (VND)',
      'Thực thu COD (VND)',
      'Trạng thái',
      'Đối soát ca',
      'Giờ hoàn thành',
      'Tăng ca',
      'Ghi chú'
    ];

    const escapeCsv = (val: any) => {
      const str = String(val ?? '').replace(/"/g, '""');
      return `"${str}"`;
    };

    const rows = filteredOrders.map((o) => {
      const actualCOD = getOrderActualCOD(o);
      const createdDate = parseFlexibleDate(o.createdAt, o.id);
      return [
        o.id,
        createdDate ? createdDate.toLocaleString('vi-VN') : o.createdAt || '',
        o.routeId || '',
        o.driverName || 'Chưa gán',
        o.customerName || '',
        o.customerPhone || '',
        o.address || '',
        (o.items || []).join(', '),
        o.orderValue || 0,
        actualCOD !== null ? actualCOD : '',
        statusLabels[o.status] || o.status,
        o.isSettled ? 'Đã nộp' : 'Chưa nộp',
        o.completedAtFormatted || '',
        o.overtimeString || '',
        o.note || ''
      ]
        .map(escapeCsv)
        .join(',');
    });

    const csvContent = '\uFEFF' + [headers.map(escapeCsv).join(','), ...rows].join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `Tikovia_DonHang_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // --- QUẢN LÝ NHÂN VIÊN ---
  const handleCreateDriver = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateDriverError('');
    setCreateDriverSuccess('');

    try {
      const newDriver = await createDriver({
        fullName: newDriverName,
        username: newDriverUsername,
        password: newDriverPassword,
        phone: newDriverPhone,
        role: newDriverRole
      });
      setDrivers((prev) => [...prev.filter((d) => d.id !== newDriver.id), newDriver]);
      setCreateDriverSuccess('Tạo tài khoản thành công!');
      setNewDriverName('');
      setNewDriverUsername('');
      setNewDriverPassword('');
      setNewDriverPhone('');
    } catch (err: any) {
      setCreateDriverError(err.message || 'Lỗi khi tạo tài khoản');
    }
  };

  const handleToggleDriverStatus = async (driver: User) => {
    const nextStatus = driver.status === 'INACTIVE' ? 'ACTIVE' : 'INACTIVE';
    try {
      const updated = await updateUser(driver.id, { status: nextStatus });
      setDrivers((prev) => prev.map((d) => (d.id === driver.id ? { ...d, ...updated } : d)));
    } catch (err: any) {
      alert(err.message || 'Lỗi cập nhật trạng thái');
    }
  };

  const handleSaveDriverPassword = async () => {
    if (!editingDriver || !resetPassValue.trim()) return;
    try {
      await updateUser(editingDriver.id, { password: resetPassValue.trim() });
      alert(`Đã đổi mật khẩu mới cho ${editingDriver.fullName}!`);
      setEditingDriver(null);
      setResetPassValue('');
    } catch (err: any) {
      alert(err.message || 'Không thể đổi mật khẩu');
    }
  };

  const handleDeleteDriver = async (driver: User) => {
    if (!window.confirm(`Xóa tài khoản nhân viên ${driver.fullName} (@${driver.username})?`)) return;
    try {
      await deleteUser(driver.id);
      setDrivers((prev) => prev.filter((d) => d.id !== driver.id));
    } catch (err: any) {
      alert(err.message || 'Không thể xóa tài khoản');
    }
  };

  // --- ĐỊA CHỈ & KHÁCH HÀNG ---
  const handleAddressChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    setNewCustAddress(value);

    if (searchTimeoutRef.current) clearTimeout(searchTimeoutRef.current);

    if (value.length > 2) {
      setIsSearching(true);
      setShowSuggestions(true);
      searchTimeoutRef.current = setTimeout(async () => {
        try {
          const data = await searchAddressSuggestions(value);
          setSearchResults(data);
        } catch (err) {
          console.error('Address search failed', err);
        } finally {
          setIsSearching(false);
        }
      }, 400);
    } else {
      setSearchResults([]);
      setShowSuggestions(false);
      setIsSearching(false);
    }
  };

  const selectAddress = (result: SearchResult) => {
    const houseNumberRegex = /^(\d+[\w/]*)\s/;
    const match = newCustAddress.match(houseNumberRegex);
    let finalAddress = result.display_name;

    if (match) {
      const prefix = match[1];
      if (!finalAddress.toLowerCase().startsWith(prefix.toLowerCase())) {
        finalAddress = `${prefix} ${finalAddress}`;
      }
    }

    setNewCustAddress(finalAddress);
    setNewCustLocation({
      lat: parseFloat(result.lat),
      lng: parseFloat(result.lon)
    });

    setShowSuggestions(false);
    setSearchResults([]);
  };

  const handleAddCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCustName || !newCustAddress) return;

    const tempId = `KH${Date.now().toString().slice(-5)}`;
    const newCust: Customer = {
      id: tempId,
      name: newCustName,
      phone: newCustPhone,
      address: newCustAddress,
      location: newCustLocation
    };

    setCustomers((prev) => [newCust, ...prev]);
    setNewCustName('');
    setNewCustPhone('');
    setNewCustAddress('');
    setNewCustLocation(undefined);
    setSearchResults([]);
    setAddCustSuccess('Đang lưu...');

    try {
      await addCustomer(newCust);
      setAddCustSuccess('Đã lưu thành công!');
      setTimeout(() => {
        fetchLatestData();
      }, 1500);
    } catch {
      setAddCustSuccess('Lỗi kết nối!');
      setCustomers((prev) => prev.filter((c) => c.id !== tempId));
    }

    setTimeout(() => setAddCustSuccess(''), 3000);
  };

  const handleDeleteCustomer = async (cust: Customer) => {
    if (!window.confirm(`Xóa khách hàng "${cust.name}" khỏi danh bạ?`)) return;
    try {
      await deleteCustomer(cust.id);
      setCustomers((prev) => prev.filter((c) => c.id !== cust.id));
    } catch {
      alert('Không thể xóa khách hàng');
    }
  };

  // --- THAO TÁC TRÊN ĐƠN HÀNG (GÁN TÀI XẾ, SỬA, XÓA) ---
  const openOrderDetail = (order: Order) => {
    setSelectedOrder(order);
    setIsEditingOrder(false);
    setEditCustomerName(order.customerName || '');
    setEditCustomerPhone(order.customerPhone || '');
    setEditAddress(order.address || '');
    setEditOrderValue(String(order.orderValue || 0));
    setEditRouteId(order.routeId || '');
    setEditNote(order.note || '');
    setEditStatus(order.status);
  };

  const handleAssignDriverChange = async (newDriverId: string) => {
    if (!selectedOrder) return;
    const targetDriver = drivers.find((d) => d.id === newDriverId);
    const driverIdVal = targetDriver ? targetDriver.id : null;
    const driverNameVal = targetDriver ? targetDriver.fullName : null;

    try {
      const updated = await assignOrderToDriver(selectedOrder.id, driverIdVal, driverNameVal);
      setSelectedOrder(updated);
      setOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)));
    } catch {
      alert('Không thể gán tài xế. Vui lòng thử lại.');
    }
  };

  const handleSaveOrderEdit = async () => {
    if (!selectedOrder) return;
    setIsSavingOrderEdit(true);
    try {
      const parsedVal = parseInt(String(editOrderValue).replace(/\D/g, ''), 10) || 0;
      const updated = await updateOrderDetails(selectedOrder.id, {
        customerName: editCustomerName,
        customerPhone: editCustomerPhone,
        address: editAddress,
        orderValue: parsedVal,
        routeId: editRouteId,
        note: editNote,
        status: editStatus
      });
      setSelectedOrder(updated);
      setOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)));
      setIsEditingOrder(false);
    } catch {
      alert('Lỗi khi lưu chỉnh sửa đơn hàng');
    } finally {
      setIsSavingOrderEdit(false);
    }
  };

  const handleDeleteOrder = async () => {
    if (!selectedOrder) return;
    if (window.confirm(`Bạn có chắc muốn xóa vĩnh viễn đơn hàng ${selectedOrder.id}?`)) {
      await deleteOrder(selectedOrder.id);
      setOrders((prev) => prev.filter((o) => o.id !== selectedOrder.id));
      setSelectedOrder(null);
      setTimeout(fetchLatestData, 1000);
    }
  };

  const handleManagerCreateOrder = async (data: any) => {
    const created = await createOrder(
      data,
      undefined,
      data.driverId ? { id: data.driverId, fullName: data.driverName || '' } : undefined
    );
    setOrders((prev) => [created, ...prev.filter((o) => o.id !== created.id)]);
  };

  // --- MAP EFFECT ---
  useEffect(() => {
    if (activeTab === 'MAP' && mapContainerRef.current && !mapInstanceRef.current) {
      const centerLat = filteredOrders.length > 0 ? filteredOrders[0].location.lat : 16.047079;
      const centerLng = filteredOrders.length > 0 ? filteredOrders[0].location.lng : 108.20623;

      const map = L.map(mapContainerRef.current).setView([centerLat, centerLng], 13);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '© OpenStreetMap'
      }).addTo(map);

      setTimeout(() => {
        try {
          map.invalidateSize(true);
          if (filteredOrders.length > 0) {
            const bounds = L.latLngBounds(filteredOrders.map((o) => [o.location.lat, o.location.lng]));
            map.fitBounds(bounds, { padding: [50, 50] });
          }
        } catch {}
      }, 300);

      mapInstanceRef.current = map;
    }

    if (activeTab === 'MAP' && mapInstanceRef.current) {
      const map = mapInstanceRef.current;

      map.eachLayer((layer: any) => {
        if (layer instanceof L.Marker) map.removeLayer(layer);
      });

      const markers = L.featureGroup();
      filteredOrders.forEach((order: Order) => {
        if (!order.location || !order.location.lat || !order.location.lng) return;
        let color = '#3b82f6';
        if (order.status === OrderStatus.DELIVERED) color = '#22c55e';
        if (order.status === OrderStatus.ASSIGNED) color = '#9ca3af';
        if (order.status === OrderStatus.ARRIVED) color = '#a855f7';
        if (order.status === OrderStatus.CANCELED) color = '#ef4444';

        const markerHtml = `<div style="background-color: ${color}; width: 24px; height: 24px; border-radius: 50%; border: 2px solid white; display: flex; align-items: center; justify-content: center; box-shadow: 0 2px 4px rgba(0,0,0,0.3); color: white; font-weight: bold; font-size: 10px;">${
          order.status === OrderStatus.DELIVERED ? '✓' : ''
        }</div>`;
        const icon = L.divIcon({
          className: 'custom-pin',
          html: markerHtml,
          iconSize: [24, 24],
          iconAnchor: [12, 12]
        });

        const codValue = (order.orderValue || 0).toLocaleString();
        const marker = L.marker([order.location.lat, order.location.lng], { icon }).bindPopup(
          `<b>${order.id}</b><br/>KH: ${order.customerName}<br/>Tài xế: ${
            order.driverName || 'Chưa gán'
          }<br/>COD: ${codValue}đ<br/>Trạng thái: ${statusLabels[order.status]}`
        );
        markers.addLayer(marker);
      });
      if (filteredOrders.length > 0) markers.addTo(map);

      liveDrivers.forEach((driver) => {
        if (driver.lat && driver.lng) {
          const driverIcon = L.divIcon({
            className: 'driver-live-icon',
            html: `<div style="background-color: #ef4444; width: 32px; height: 32px; border-radius: 50%; border: 3px solid white; box-shadow: 0 0 15px rgba(239, 68, 68, 0.6); display: flex; align-items: center; justify-content: center; position: relative;">
                    <svg style="width: 18px; height: 18px; color: white;" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 10V3L4 14h7v7l9-11h-7z"></path></svg>
                   </div>`,
            iconSize: [32, 32],
            iconAnchor: [16, 16]
          });

          L.marker([driver.lat, driver.lng], { icon: driverIcon, zIndexOffset: 1000 })
            .bindPopup(
              `<div style="text-align: center; min-width: 120px;">
                <b style="color: #dc2626; font-size: 14px;">${driver.name}</b>
                <div style="font-size: 11px; color: #666; margin-top: 4px;">
                  Đang giao: <b>${driver.orderId || 'Trống'}</b>
                </div>
                <div style="font-size: 10px; color: #999; margin-top: 2px;">
                  Cập nhật: ${new Date(driver.lastUpdated).toLocaleTimeString('vi-VN')}
                </div>
              </div>`
            )
            .addTo(map);
        }
      });
    }

    return () => {
      if (activeTab !== 'MAP' && mapInstanceRef.current) {
        mapInstanceRef.current.remove();
        mapInstanceRef.current = null;
      }
    };
  }, [activeTab, filteredOrders, liveDrivers]);

  if (showCreateOrder) {
    return (
      <CreateOrderForm
        onSubmit={handleManagerCreateOrder}
        onCancel={() => {
          setShowCreateOrder(false);
          fetchLatestData();
        }}
        currentUser={currentUser}
      />
    );
  }

  const filteredCustomers = customers.filter((c) => {
    if (!custSearchQuery.trim()) return true;
    const q = custSearchQuery.toLowerCase().trim();
    return (
      (c.name || '').toLowerCase().includes(q) ||
      (c.phone || '').toLowerCase().includes(q) ||
      (c.address || '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="flex flex-col h-full bg-gray-50 relative">
      {showKiotVietModal && (
        <KiotVietSyncModal
          onClose={() => setShowKiotVietModal(false)}
          onSyncComplete={() => fetchLatestData()}
        />
      )}

      {/* Header */}
      <div className="bg-white pt-9 p-4 shadow-sm flex flex-wrap items-center justify-between gap-2 sticky top-0 z-10 border-b border-gray-100">
        <div>
          <h1 className="font-bold text-gray-800 text-lg leading-tight">Quản trị Điều phối</h1>
          <span className="text-[11px] text-gray-400 font-medium">
            {isRefreshing ? 'Đang đồng bộ...' : `Tổng: ${orders.length} đơn trong hệ thống`}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setShowCreateOrder(true)}
            className="bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs px-3 py-2 rounded-full shadow-sm transition-all active:scale-95"
          >
            + Tạo đơn
          </button>
          <button
            onClick={() => setShowKiotVietModal(true)}
            className="bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 font-bold text-xs px-2.5 py-2 rounded-full transition-all"
            title="Đồng bộ KiotViet"
          >
            KiotViet
          </button>
          <button
            onClick={onBack}
            className="text-red-500 font-bold text-xs flex items-center gap-1 bg-red-50 px-3 py-2 rounded-full transition-colors border border-red-100"
          >
            Thoát
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex bg-white border-b border-gray-200 overflow-x-auto no-scrollbar flex-none">
        <button
          onClick={() => setActiveTab('OVERVIEW')}
          className={`flex-1 min-w-[90px] py-3 text-xs sm:text-sm font-bold border-b-2 whitespace-nowrap ${
            activeTab === 'OVERVIEW' ? 'border-blue-600 text-blue-600' : 'border-transparent text-gray-500'
          }`}
        >
          Điều phối ({filteredOrders.length})
        </button>
        <button
          onClick={() => setActiveTab('MAP')}
          className={`flex-1 min-w-[90px] py-3 text-xs sm:text-sm font-bold border-b-2 whitespace-nowrap ${
            activeTab === 'MAP' ? 'border-blue-600 text-blue-600' : 'border-transparent text-gray-500'
          }`}
        >
          Bản đồ Live
        </button>
        <button
          onClick={() => setActiveTab('DRIVERS')}
          className={`flex-1 min-w-[90px] py-3 text-xs sm:text-sm font-bold border-b-2 whitespace-nowrap ${
            activeTab === 'DRIVERS' ? 'border-blue-600 text-blue-600' : 'border-transparent text-gray-500'
          }`}
        >
          Nhân sự ({drivers.length})
        </button>
        <button
          onClick={() => setActiveTab('CUSTOMERS')}
          className={`flex-1 min-w-[90px] py-3 text-xs sm:text-sm font-bold border-b-2 whitespace-nowrap ${
            activeTab === 'CUSTOMERS' ? 'border-blue-600 text-blue-600' : 'border-transparent text-gray-500'
          }`}
        >
          Khách hàng ({customers.length})
        </button>
      </div>

      <div className="flex-1 overflow-y-auto bg-gray-50 relative">
        {activeTab === 'OVERVIEW' && (
          <div className="p-4 space-y-4 pb-16">
            {/* Bộ lọc thời gian & Tìm kiếm */}
            <div className="bg-white p-3.5 rounded-xl border border-gray-100 shadow-sm space-y-3">
              <div className="flex items-center justify-between gap-1.5 overflow-x-auto no-scrollbar">
                {(
                  [
                    ['TODAY', 'Hôm nay & Đơn tồn'],
                    ['YESTERDAY', 'Hôm qua'],
                    ['WEEK', '7 ngày'],
                    ['ALL', 'Tất cả']
                  ] as [DateFilterMode, string][]
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    onClick={() => setDateFilter(mode)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-all ${
                      dateFilter === mode
                        ? 'bg-blue-600 text-white shadow-sm'
                        : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
                <button
                  onClick={handleExportCSV}
                  className="ml-auto px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 whitespace-nowrap hover:bg-emerald-100"
                >
                  ⬇ Xuất Excel
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Tìm tên KH, SĐT, mã đơn, tuyến..."
                  className="w-full px-3 py-2 text-xs border border-gray-200 rounded-lg outline-none focus:ring-2 focus:ring-blue-500"
                />
                <select
                  value={driverFilter}
                  onChange={(e) => setDriverFilter(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-gray-200 rounded-lg outline-none bg-white font-medium text-gray-700"
                >
                  <option value="ALL">Tất cả Tài xế</option>
                  <option value="UNASSIGNED">Chưa gán tài xế</option>
                  {drivers.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.fullName}
                    </option>
                  ))}
                </select>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-gray-200 rounded-lg outline-none bg-white font-medium text-gray-700"
                >
                  <option value="ALL">Tất cả Trạng thái</option>
                  {Object.entries(statusLabels).map(([st, label]) => (
                    <option key={st} value={st}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* KPI Cards */}
            <div className="grid grid-cols-2 gap-3">
              <div className="bg-white p-4 rounded-xl border border-gray-100 shadow-sm">
                <div className="text-gray-400 text-[11px] uppercase font-bold mb-1">
                  Doanh thu đã thu (COD)
                </div>
                <div className="text-xl font-bold text-green-600">{totalRevenue.toLocaleString()} đ</div>
              </div>
              <div className="bg-white p-4 rounded-xl border border-gray-100 shadow-sm">
                <div className="text-gray-400 text-[11px] uppercase font-bold mb-1">
                  COD đang giao / chờ thu
                </div>
                <div className="text-xl font-bold text-blue-600">{pendingRevenue.toLocaleString()} đ</div>
              </div>
              <div className="bg-white p-4 rounded-xl border border-gray-100 shadow-sm">
                <div className="text-gray-400 text-[11px] uppercase font-bold mb-1">
                  Tài xế đang chạy
                </div>
                <div className="text-xl font-bold text-gray-800">{activeDriversCount}</div>
              </div>
              <div className="bg-white p-4 rounded-xl border border-gray-100 shadow-sm">
                <div className="text-gray-400 text-[11px] uppercase font-bold mb-1">Tiến độ đơn</div>
                <div className="text-xl font-bold text-gray-800">
                  {statusCounts[OrderStatus.DELIVERED] || 0}{' '}
                  <span className="text-xs font-normal text-gray-400">/ {filteredOrders.length} đơn</span>
                </div>
              </div>
            </div>

            {/* Bảng danh sách đơn hàng */}
            <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
              <div className="px-4 py-3 border-b border-gray-100 font-bold text-gray-800 bg-gray-50 flex justify-between items-center">
                <span className="text-xs sm:text-sm">Danh sách đơn hàng ({filteredOrders.length})</span>
                <button
                  onClick={fetchLatestData}
                  className="text-xs font-bold text-blue-600 hover:underline"
                >
                  Làm mới
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="text-xs text-gray-500 uppercase bg-gray-50">
                    <tr>
                      <th className="px-3 py-3">Tuyến</th>
                      <th className="px-3 py-3">Tài xế</th>
                      <th className="px-3 py-3">Khách hàng</th>
                      <th className="px-3 py-3">Tiền hàng</th>
                      <th className="px-3 py-3">Thực thu</th>
                      <th className="px-3 py-3 text-right">Trạng thái</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredOrders.map((order) => {
                      const actualCOD = getOrderActualCOD(order);
                      const isOldBacklog = !isTodayDate(order.createdAt, order.id) &&
                        order.status !== OrderStatus.DELIVERED &&
                        order.status !== OrderStatus.CANCELED;

                      return (
                        <tr
                          key={order.id}
                          onClick={() => openOrderDetail(order)}
                          className="border-b border-gray-100 last:border-0 hover:bg-blue-50 cursor-pointer transition-colors"
                        >
                          <td className="px-3 py-3 font-bold text-blue-600 whitespace-nowrap text-xs">
                            <div>{order.routeId || '---'}</div>
                            {isOldBacklog && (
                              <span className="inline-block mt-0.5 text-[9px] bg-amber-100 text-amber-800 px-1.5 py-0.2 rounded font-bold">
                                Tồn ngày cũ
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-3 text-gray-600 text-xs">
                            <div
                              className={`font-semibold whitespace-nowrap ${
                                !order.driverId || order.driverName === 'Chưa gán'
                                  ? 'text-amber-600 italic'
                                  : 'text-gray-800'
                              }`}
                            >
                              {order.driverName || 'Chưa gán'}
                            </div>
                          </td>
                          <td className="px-3 py-3 font-medium text-gray-800 text-xs">
                            <div className="line-clamp-1 min-w-[110px] font-bold">{order.customerName}</div>
                            {order.customerPhone && (
                              <div className="text-[10px] text-gray-400 font-mono">{order.customerPhone}</div>
                            )}
                          </td>
                          <td className="px-3 py-3 font-mono text-gray-600 whitespace-nowrap text-xs">
                            {(order.orderValue || 0).toLocaleString()}
                          </td>
                          <td className="px-3 py-3 font-mono font-bold text-green-600 whitespace-nowrap text-xs">
                            {actualCOD !== null ? actualCOD.toLocaleString() : '-'}
                          </td>
                          <td className="px-3 py-3 text-right whitespace-nowrap">
                            <span
                              className={`px-2 py-1 rounded-full text-[10px] font-bold border whitespace-nowrap ${
                                order.status === OrderStatus.DELIVERED
                                  ? 'bg-green-100 text-green-700 border-green-200'
                                  : order.status === OrderStatus.DELIVERING
                                  ? 'bg-blue-100 text-blue-700 border-blue-200'
                                  : order.status === OrderStatus.CANCELED
                                  ? 'bg-red-100 text-red-700 border-red-200'
                                  : 'bg-gray-100 text-gray-600 border-gray-200'
                              }`}
                            >
                              {statusLabels[order.status]}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                    {filteredOrders.length === 0 && (
                      <tr>
                        <td colSpan={6} className="py-10 text-center text-gray-400 text-xs">
                          Không có đơn hàng nào khớp bộ lọc hiện tại
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'DRIVERS' && (
          <div className="p-4 space-y-6 pb-16">
            <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-sm">
              <h3 className="font-bold text-gray-800 mb-3 flex items-center gap-2">
                Tạo tài khoản nhân sự mới
              </h3>
              <form onSubmit={handleCreateDriver} className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs font-bold text-gray-500 uppercase">Họ và tên</label>
                    <input
                      required
                      type="text"
                      value={newDriverName}
                      onChange={(e) => setNewDriverName(e.target.value)}
                      className="w-full p-2.5 border border-gray-300 rounded-lg mt-1 focus:ring-2 focus:ring-blue-500 outline-none text-sm"
                      placeholder="Nguyễn Văn A"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-bold text-gray-500 uppercase">Số điện thoại</label>
                    <input
                      type="tel"
                      value={newDriverPhone}
                      onChange={(e) => setNewDriverPhone(e.target.value)}
                      className="w-full p-2.5 border border-gray-300 rounded-lg mt-1 focus:ring-2 focus:ring-blue-500 outline-none text-sm"
                      placeholder="090..."
                    />
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="text-xs font-bold text-gray-500 uppercase">Username</label>
                    <input
                      required
                      type="text"
                      value={newDriverUsername}
                      onChange={(e) => setNewDriverUsername(e.target.value)}
                      className="w-full p-2.5 border border-gray-300 rounded-lg mt-1 focus:ring-2 focus:ring-blue-500 outline-none text-sm"
                      placeholder="tx1"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-bold text-gray-500 uppercase">Mật khẩu</label>
                    <input
                      required
                      type="text"
                      value={newDriverPassword}
                      onChange={(e) => setNewDriverPassword(e.target.value)}
                      className="w-full p-2.5 border border-gray-300 rounded-lg mt-1 focus:ring-2 focus:ring-blue-500 outline-none text-sm"
                      placeholder="123456"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-bold text-gray-500 uppercase">Vai trò</label>
                    <select
                      value={newDriverRole}
                      onChange={(e) => setNewDriverRole(e.target.value as UserRole)}
                      className="w-full p-2.5 border border-gray-300 rounded-lg mt-1 focus:ring-2 focus:ring-blue-500 outline-none text-sm bg-white"
                    >
                      <option value={UserRole.DRIVER}>Tài xế</option>
                      <option value={UserRole.ACCOUNTANT}>Kế toán</option>
                      <option value={UserRole.MANAGER}>Quản lý</option>
                    </select>
                  </div>
                </div>
                {createDriverError && <p className="text-red-500 text-xs font-bold">{createDriverError}</p>}
                {createDriverSuccess && (
                  <p className="text-green-600 text-xs font-bold">{createDriverSuccess}</p>
                )}
                <button
                  type="submit"
                  className="w-full bg-blue-600 hover:bg-blue-700 text-white font-bold py-2.5 rounded-lg shadow-md active:scale-95 transition-all mt-2"
                >
                  Lưu tài khoản
                </button>
              </form>
            </div>

            <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
              <div className="px-4 py-3 border-b border-gray-100 font-bold text-gray-800 bg-gray-50">
                Danh sách tài xế ({drivers.length})
              </div>
              <ul className="divide-y divide-gray-100">
                {drivers.map((driver) => {
                  const driverTodayOrders = orders.filter(
                    (o) => o.driverId === driver.id && isTodayDate(o.createdAt, o.id)
                  );
                  const deliveredCount = driverTodayOrders.filter(
                    (o) => o.status === OrderStatus.DELIVERED
                  ).length;
                  const activeCount = driverTodayOrders.filter(
                    (o) => o.status === OrderStatus.DELIVERING || o.status === OrderStatus.ASSIGNED
                  ).length;

                  return (
                    <li key={driver.id} className="p-4 flex flex-col gap-2 hover:bg-gray-50">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded-full bg-blue-100 flex items-center justify-center text-blue-700 font-bold">
                            {driver.fullName.charAt(0)}
                          </div>
                          <div>
                            <div className="font-bold text-gray-800 flex items-center gap-2">
                              {driver.fullName}
                              <span
                                className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                                  driver.status === 'INACTIVE'
                                    ? 'bg-red-50 text-red-600 border-red-200'
                                    : 'bg-green-50 text-green-700 border-green-200'
                                }`}
                              >
                                {driver.status === 'INACTIVE' ? 'Đã khóa' : 'Hoạt động'}
                              </span>
                            </div>
                            <div className="text-xs text-gray-500">
                              @{driver.username} {driver.phone ? `• ${driver.phone}` : ''}
                            </div>
                            <div className="text-[11px] text-blue-600 font-semibold mt-0.5">
                              Hôm nay: {deliveredCount} hoàn tất • {activeCount} đang giao
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <button
                            onClick={() => {
                              setEditingDriver(driver);
                              setResetPassValue('');
                            }}
                            className="px-2.5 py-1 text-xs font-bold bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg"
                          >
                            Đổi MK
                          </button>
                          <button
                            onClick={() => handleToggleDriverStatus(driver)}
                            className="px-2.5 py-1 text-xs font-bold bg-amber-50 hover:bg-amber-100 text-amber-700 rounded-lg border border-amber-200"
                          >
                            {driver.status === 'INACTIVE' ? 'Mở khóa' : 'Khóa'}
                          </button>
                          <button
                            onClick={() => handleDeleteDriver(driver)}
                            className="p-1.5 text-red-500 hover:bg-red-50 rounded-lg"
                            title="Xóa tài khoản"
                          >
                            ✕
                          </button>
                        </div>
                      </div>

                      {editingDriver?.id === driver.id && (
                        <div className="mt-2 pt-2 border-t border-gray-100 flex items-center gap-2">
                          <input
                            type="text"
                            value={resetPassValue}
                            onChange={(e) => setResetPassValue(e.target.value)}
                            placeholder="Nhập mật khẩu mới..."
                            className="flex-1 p-2 border border-gray-300 rounded-lg text-xs outline-none focus:ring-2 focus:ring-blue-500"
                          />
                          <button
                            onClick={handleSaveDriverPassword}
                            className="px-3 py-2 bg-blue-600 text-white text-xs font-bold rounded-lg"
                          >
                            Lưu MK
                          </button>
                          <button
                            onClick={() => setEditingDriver(null)}
                            className="px-2 py-2 bg-gray-100 text-gray-500 text-xs font-bold rounded-lg"
                          >
                            Hủy
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        )}

        {activeTab === 'CUSTOMERS' && (
          <div className="p-4 space-y-6 pb-16">
            {showMapPicker && (
              <MapPicker
                onLocationSelected={(location, addr) => {
                  setNewCustAddress(addr);
                  setNewCustLocation(location);
                  setShowMapPicker(false);
                }}
                onCancel={() => setShowMapPicker(false)}
              />
            )}
            <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-sm relative">
              <h3 className="font-bold text-gray-800 mb-3 flex items-center gap-2">
                Thêm khách hàng mới
              </h3>

              <form onSubmit={handleAddCustomer} className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs font-bold text-gray-500 uppercase">Tên khách hàng</label>
                    <input
                      required
                      type="text"
                      value={newCustName}
                      onChange={(e) => setNewCustName(e.target.value)}
                      className="w-full p-2.5 border border-gray-300 rounded-lg mt-1 focus:ring-2 focus:ring-purple-500 outline-none text-sm"
                      placeholder="Công ty ABC..."
                    />
                  </div>
                  <div>
                    <label className="text-xs font-bold text-gray-500 uppercase">Số điện thoại</label>
                    <input
                      type="tel"
                      value={newCustPhone}
                      onChange={(e) => setNewCustPhone(e.target.value)}
                      className="w-full p-2.5 border border-gray-300 rounded-lg mt-1 focus:ring-2 focus:ring-purple-500 outline-none text-sm"
                      placeholder="090..."
                    />
                  </div>
                </div>

                <div className="relative">
                  <label className="text-xs font-bold text-gray-500 uppercase">Địa chỉ</label>
                  <div className="relative mt-1">
                    <input
                      required
                      type="text"
                      value={newCustAddress}
                      onChange={handleAddressChange}
                      onFocus={() => {
                        if (newCustAddress.length > 2) setShowSuggestions(true);
                      }}
                      className="w-full p-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 outline-none text-sm"
                      placeholder="Số nhà, tên đường..."
                      autoComplete="off"
                    />
                    {isSearching && (
                      <div className="absolute right-3 top-3">
                        <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-purple-600"></div>
                      </div>
                    )}
                  </div>

                  {showSuggestions && searchResults.length > 0 && (
                    <ul className="absolute z-[60] w-full bg-white border border-gray-200 rounded-b-xl shadow-2xl max-h-60 overflow-y-auto">
                      {searchResults.map((result) => (
                        <li
                          key={result.place_id}
                          onClick={() => selectAddress(result)}
                          className="p-3 hover:bg-purple-50 cursor-pointer border-b border-gray-50 last:border-0 text-xs text-gray-700"
                        >
                          {result.display_name}
                        </li>
                      ))}
                    </ul>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowMapPicker(true)}
                    className="mt-2 w-full bg-green-50 hover:bg-green-100 text-green-700 font-bold py-2.5 rounded-xl border border-green-200 flex items-center justify-center gap-2 transition-all text-xs"
                  >
                    Chọn vị trí trên bản đồ (chính xác hơn)
                  </button>
                </div>

                {addCustSuccess && <p className="text-green-600 text-xs font-bold">{addCustSuccess}</p>}
                <button
                  type="submit"
                  className="w-full bg-purple-600 hover:bg-purple-700 text-white font-bold py-3 rounded-xl shadow-lg active:scale-95 transition-all"
                >
                  Lưu khách hàng
                </button>
              </form>
            </div>

            <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
              <div className="px-4 py-3 border-b border-gray-100 font-bold text-gray-800 bg-gray-50 flex items-center justify-between gap-2">
                <span className="text-sm">Danh bạ ({filteredCustomers.length})</span>
                <input
                  type="text"
                  value={custSearchQuery}
                  onChange={(e) => setCustSearchQuery(e.target.value)}
                  placeholder="Tìm khách hàng..."
                  className="px-3 py-1.5 text-xs border border-gray-200 rounded-lg font-normal outline-none focus:ring-2 focus:ring-purple-500"
                />
              </div>
              <ul className="divide-y divide-gray-100 max-h-[500px] overflow-y-auto">
                {filteredCustomers.map((cust) => (
                  <li key={cust.id} className="p-4 hover:bg-gray-50 transition-colors">
                    <div className="flex justify-between items-start">
                      <div className="flex gap-3">
                        <div className="w-10 h-10 bg-gray-100 rounded-full flex items-center justify-center text-gray-500 font-bold shrink-0">
                          {cust.name.charAt(0)}
                        </div>
                        <div>
                          <div className="font-bold text-gray-800 text-sm">{cust.name}</div>
                          <div className="text-xs text-gray-500 mt-0.5 leading-snug">{cust.address}</div>
                          {cust.phone && (
                            <div className="text-xs text-blue-600 mt-1 font-mono font-bold">{cust.phone}</div>
                          )}
                        </div>
                      </div>
                      <button
                        onClick={() => handleDeleteCustomer(cust)}
                        className="text-gray-300 hover:text-red-500 p-1 text-xs"
                        title="Xóa khách hàng"
                      >
                        ✕
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}

        {activeTab === 'MAP' && (
          <div
            className="p-4"
            style={{ height: 'calc(100vh - 120px)', paddingBottom: '16px', boxSizing: 'border-box' }}
          >
            <div
              id="manager-map"
              ref={mapContainerRef}
              className="w-full h-full rounded-xl overflow-hidden border border-gray-200 shadow-inner"
              style={{ minHeight: '60vh', padding: 0, marginBottom: '16px' }}
            />
          </div>
        )}
      </div>

      {/* Modal Chi tiết & Điều phối đơn hàng */}
      {selectedOrder && (
        <div className="absolute inset-0 z-50 flex items-end sm:items-center justify-center pointer-events-none">
          <div
            className="fixed inset-0 bg-black/50 pointer-events-auto transition-opacity"
            onClick={() => setSelectedOrder(null)}
          ></div>
          <div className="relative w-full max-w-lg bg-white rounded-t-2xl sm:rounded-xl shadow-2xl max-h-[90vh] overflow-y-auto pointer-events-auto animate-slide-up sm:animate-none">
            <div className="sticky top-0 bg-white border-b border-gray-100 p-4 flex items-center justify-between z-10 rounded-t-2xl">
              <div className="flex flex-col">
                <h2 className="text-lg font-bold text-gray-800">Chi tiết & Điều phối đơn</h2>
                <span className="text-xs text-gray-400 font-mono">{selectedOrder.id}</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setIsEditingOrder(!isEditingOrder)}
                  className="px-3 py-1.5 text-xs font-bold bg-blue-50 text-blue-600 rounded-full hover:bg-blue-100"
                >
                  {isEditingOrder ? 'Đóng sửa' : 'Sửa đơn'}
                </button>
                <button
                  onClick={handleDeleteOrder}
                  className="p-2 text-red-500 hover:bg-red-50 rounded-full transition-colors"
                  title="Xóa đơn hàng"
                >
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                    />
                  </svg>
                </button>
                <button
                  onClick={() => setSelectedOrder(null)}
                  className="bg-gray-100 p-2 rounded-full hover:bg-gray-200"
                >
                  ✕
                </button>
              </div>
            </div>

            <div className="p-5 space-y-5">
              {/* Khu vực Phân công / Chuyển Tài xế nhanh */}
              <div className="bg-blue-50 p-3.5 rounded-xl border border-blue-100 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-[10px] text-blue-700 uppercase font-bold">Trạng thái</div>
                    <div className="text-blue-900 font-bold text-base">
                      {statusLabels[selectedOrder.status]}
                    </div>
                  </div>
                  {selectedOrder.completedAtFormatted && (
                    <div className="text-right">
                      <div className="text-[10px] text-blue-700 uppercase font-bold">Hoàn thành lúc</div>
                      <div className="text-xs font-semibold text-blue-900">
                        {selectedOrder.completedAtFormatted}
                      </div>
                    </div>
                  )}
                </div>

                <div className="pt-2 border-t border-blue-200/60">
                  <label className="block text-[10px] text-blue-800 uppercase font-bold mb-1">
                    Điều phối Tài xế phụ trách
                  </label>
                  <select
                    value={selectedOrder.driverId || ''}
                    onChange={(e) => handleAssignDriverChange(e.target.value)}
                    className="w-full p-2 bg-white border border-blue-200 rounded-lg text-sm font-bold text-gray-800 outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <option value="">-- Chưa gán (Để trên kho đơn mới) --</option>
                    {drivers
                      .filter((d) => d.status !== 'INACTIVE')
                      .map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.fullName} (@{d.username})
                        </option>
                      ))}
                  </select>
                </div>
              </div>

              {/* Form sửa đơn hoặc hiển thị thông tin */}
              {isEditingOrder ? (
                <div className="bg-gray-50 p-4 rounded-xl border border-gray-200 space-y-3">
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-[10px] font-bold text-gray-500 uppercase">Khách hàng</label>
                      <input
                        type="text"
                        value={editCustomerName}
                        onChange={(e) => setEditCustomerName(e.target.value)}
                        className="w-full p-2 border border-gray-300 rounded-lg text-sm font-bold"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-bold text-gray-500 uppercase">SĐT</label>
                      <input
                        type="text"
                        value={editCustomerPhone}
                        onChange={(e) => setEditCustomerPhone(e.target.value)}
                        className="w-full p-2 border border-gray-300 rounded-lg text-sm"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="text-[10px] font-bold text-gray-500 uppercase">Địa chỉ</label>
                    <input
                      type="text"
                      value={editAddress}
                      onChange={(e) => setEditAddress(e.target.value)}
                      className="w-full p-2 border border-gray-300 rounded-lg text-sm"
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="text-[10px] font-bold text-gray-500 uppercase">Giá trị COD</label>
                      <input
                        type="text"
                        value={editOrderValue}
                        onChange={(e) => setEditOrderValue(e.target.value)}
                        className="w-full p-2 border border-gray-300 rounded-lg text-sm font-mono font-bold"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-bold text-gray-500 uppercase">Tuyến</label>
                      <input
                        type="text"
                        value={editRouteId}
                        onChange={(e) => setEditRouteId(e.target.value)}
                        className="w-full p-2 border border-gray-300 rounded-lg text-sm"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-bold text-gray-500 uppercase">Trạng thái</label>
                      <select
                        value={editStatus}
                        onChange={(e) => setEditStatus(e.target.value as OrderStatus)}
                        className="w-full p-2 border border-gray-300 rounded-lg text-sm bg-white"
                      >
                        {Object.entries(statusLabels).map(([k, v]) => (
                          <option key={k} value={k}>
                            {v}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className="text-[10px] font-bold text-gray-500 uppercase">Ghi chú</label>
                    <input
                      type="text"
                      value={editNote}
                      onChange={(e) => setEditNote(e.target.value)}
                      className="w-full p-2 border border-gray-300 rounded-lg text-sm"
                    />
                  </div>
                  <button
                    onClick={handleSaveOrderEdit}
                    disabled={isSavingOrderEdit}
                    className="w-full py-2.5 bg-blue-600 text-white font-bold rounded-lg text-sm shadow"
                  >
                    {isSavingOrderEdit ? 'Đang lưu...' : 'Lưu cập nhật đơn hàng'}
                  </button>
                </div>
              ) : (
                <div className="space-y-4">
                  <div>
                    <label className="text-xs font-bold text-gray-400 uppercase">Khách hàng</label>
                    <div className="font-bold text-gray-800 text-lg">{selectedOrder.customerName}</div>
                    {selectedOrder.customerPhone && (
                      <a
                        href={`tel:${selectedOrder.customerPhone}`}
                        className="text-blue-600 font-bold font-mono text-sm underline"
                      >
                        {selectedOrder.customerPhone}
                      </a>
                    )}
                    <div className="text-gray-600 text-sm mt-0.5">{selectedOrder.address}</div>
                  </div>

                  <div className="grid grid-cols-3 border-t border-b border-gray-100 py-3 gap-2">
                    <div>
                      <label className="text-[10px] font-bold text-gray-400 uppercase">Tiền hàng</label>
                      <div className="font-mono font-bold text-gray-800 text-base">
                        {(selectedOrder.orderValue || 0).toLocaleString()} đ
                      </div>
                    </div>
                    <div>
                      <label className="text-[10px] font-bold text-gray-400 uppercase">Thực thu COD</label>
                      <div className="font-mono font-bold text-green-600 text-base">
                        {getOrderActualCOD(selectedOrder) !== null
                          ? `${getOrderActualCOD(selectedOrder)!.toLocaleString()} đ`
                          : '---'}
                      </div>
                    </div>
                    <div className="text-right">
                      <label className="text-[10px] font-bold text-gray-400 uppercase">Tuyến</label>
                      <div className="text-blue-600 font-bold text-sm">{selectedOrder.routeId || '---'}</div>
                    </div>
                  </div>

                  {selectedOrder.note && (
                    <div className="bg-yellow-50 p-3 rounded-lg border border-yellow-200 text-xs text-gray-800 font-medium">
                      <b>Ghi chú:</b> {selectedOrder.note}
                    </div>
                  )}
                </div>
              )}

              {/* Ảnh khi tạo đơn */}
              <div>
                <label className="text-xs font-bold text-gray-400 uppercase mb-2 block">
                  Ảnh khi tạo đơn
                </label>
                {selectedOrder.orderImage ? (
                  <div className="rounded-xl overflow-hidden border border-gray-200 bg-gray-900">
                    <img
                      src={getDirectDriveUrl(selectedOrder.orderImage)}
                      alt="Order Creation"
                      className="w-full h-auto max-h-[400px] object-contain mx-auto"
                    />
                  </div>
                ) : (
                  <div className="bg-gray-100 rounded-xl p-4 text-center text-xs text-gray-400 border border-dashed border-gray-300">
                    Không có ảnh tạo đơn
                  </div>
                )}
              </div>

              {/* Ảnh xác thực POD */}
              <div>
                <label className="text-xs font-bold text-gray-400 uppercase mb-2 block">
                  Hình ảnh xác thực giao hàng (POD)
                </label>
                {selectedOrder.proofOfDelivery && selectedOrder.proofOfDelivery.imageUrl ? (
                  <div className="relative rounded-xl overflow-hidden border border-gray-200 bg-gray-900">
                    <img
                      src={getDirectDriveUrl(selectedOrder.proofOfDelivery.imageUrl)}
                      alt="Proof of Delivery"
                      className="w-full h-auto max-h-[450px] object-contain mx-auto"
                    />
                    <div className="bg-black/80 p-3 text-white text-xs space-y-1">
                      <div>
                        Thời gian:{' '}
                        {new Date(selectedOrder.proofOfDelivery.timestamp || Date.now()).toLocaleString(
                          'vi-VN'
                        )}
                      </div>
                      {selectedOrder.proofOfDelivery.address && (
                        <div className="text-gray-300">{selectedOrder.proofOfDelivery.address}</div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="bg-gray-100 rounded-xl p-6 text-center text-xs text-gray-400 border border-dashed border-gray-300">
                    Chưa có ảnh xác thực giao hàng
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default ManagerDashboard;
