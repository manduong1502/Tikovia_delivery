import React, { useState, useEffect, useRef, useMemo } from 'react';
import * as L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  Order,
  OrderStatus,
  PaymentMethod,
  User,
  UserRole,
  Customer,
  isTodayDate,
  parseFlexibleDate,
  getOrderActualCOD,
  formatPaymentMethod,
  matchesOrderDateFilter,
  formatOrderShortDate,
  hasAssignedDriver,
  sortOverviewOrders,
  isPlaceholderCoord
} from '../types';
import { createDriver, getAllUsers, updateUser, deleteUser, getCurrentUser } from '../services/authService';
import {
  getOrders,
  triggerSheetSync,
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

type DateFilterMode = 'TODAY' | 'YESTERDAY' | 'WEEK' | 'CUSTOM' | 'ALL';

const getTodayYMD = () => {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const mergeOrdersArchive = (prev: Order[], incoming: Order[]): Order[] => {
  if (prev.length === 0 || incoming.length >= prev.length) return incoming;
  const map = new Map<string, Order>();
  for (const o of incoming) map.set(o.id, o);
  for (const o of prev) {
    if (!map.has(o.id)) map.set(o.id, o);
  }
  return Array.from(map.values());
};

const ADMIN_PAGE_SIZE = 100;

const ManagerDashboard: React.FC<ManagerDashboardProps> = ({ orders: initialOrders, onBack }) => {
  const currentUser = getCurrentUser();
  const [orders, setOrders] = useState<Order[]>(initialOrders);
  const [activeTab, setActiveTab] = useState<'OVERVIEW' | 'MAP' | 'DRIVERS' | 'CUSTOMERS'>('OVERVIEW');
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const hasLoadedFullHistoryRef = useRef(false);

  // Modals
  const [showCreateOrder, setShowCreateOrder] = useState(false);

  // Filters on Overview
  const [dateFilter, setDateFilter] = useState<DateFilterMode>('TODAY');
  const [customFromDate, setCustomFromDate] = useState<string>(() => getTodayYMD());
  const [customToDate, setCustomToDate] = useState<string>(() => getTodayYMD());
  const [searchQuery, setSearchQuery] = useState('');
  const [driverFilter, setDriverFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [tablePage, setTablePage] = useState(1);

  // Edit Order in Detail Modal
  const [isEditingOrder, setIsEditingOrder] = useState(false);
  const [editCustomerName, setEditCustomerName] = useState('');
  const [editCustomerPhone, setEditCustomerPhone] = useState('');
  const [editAddress, setEditAddress] = useState('');
  const [editOrderValue, setEditOrderValue] = useState('');
  const [editCodAmount, setEditCodAmount] = useState('');
  const [editPaymentMethod, setEditPaymentMethod] = useState<string>(PaymentMethod.CASH);
  const [editItems, setEditItems] = useState('');
  const [editRouteId, setEditRouteId] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editStatus, setEditStatus] = useState<OrderStatus>(OrderStatus.ASSIGNED);
  const [isSavingOrderEdit, setIsSavingOrderEdit] = useState(false);

  // Live Drivers (Firebase + PG fallback)
  const [liveDrivers, setLiveDrivers] = useState<any[]>([]);

  // Staff & Driver Management State
  const [staffList, setStaffList] = useState<User[]>([]);
  const drivers = useMemo(() => staffList.filter((u) => u.role === UserRole.DRIVER), [staffList]);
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
      const [latestOrders, latestStaff, latestCustomers] = await Promise.all([
        getOrders(),
        getAllUsers(),
        getCustomers()
      ]);
      setOrders((prev) => mergeOrdersArchive(prev, latestOrders));
      setStaffList(latestStaff);
      setCustomers(latestCustomers);
    } catch (e) {
      console.error('Refresh error:', e);
    } finally {
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    if ((dateFilter === 'CUSTOM' || dateFilter === 'ALL') && !hasLoadedFullHistoryRef.current) {
      hasLoadedFullHistoryRef.current = true;
      (async () => {
        setIsRefreshing(true);
        try {
          const all = await getOrders({ fullHistory: true });
          setOrders((prev) => mergeOrdersArchive(prev, all));
        } catch (err) {
          console.error(err);
        } finally {
          setIsRefreshing(false);
        }
      })();
    }
  }, [dateFilter]);

  useEffect(() => {
    setTablePage(1);
  }, [dateFilter, customFromDate, customToDate, searchQuery, driverFilter, statusFilter]);

  useEffect(() => {
    const interval = setInterval(fetchLatestData, 8000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    setOrders((prev) => mergeOrdersArchive(prev, initialOrders));
  }, [initialOrders]);

  useEffect(() => {
    getAllUsers().then(setStaffList).catch(console.error);
    getCustomers().then(setCustomers).catch(console.error);
  }, []);

  // --- BỘ LỌC ĐƠN HÀNG THÔNG MINH ---
  const filteredOrders = useMemo(() => {
    const now = new Date();
    const customRange = { from: customFromDate, to: customToDate };

    const matched = orders.filter((o) => {
      // 1. Lọc theo ngày (mặc định "Hôm nay" reset sạch theo ngày mới; có thể chọn ngày cũ hoặc xem tất cả lịch sử)
      if (!matchesOrderDateFilter(o, dateFilter, now, customRange)) return false;

      // 2. Lọc theo Tài xế
      if (driverFilter === 'UNASSIGNED') {
        if (hasAssignedDriver(o)) return false;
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

    // Đưa các đơn đã có tài xế nhận lên trên cùng để dễ theo dõi ở trang tổng quan
    return sortOverviewOrders(matched);
  }, [orders, dateFilter, customFromDate, customToDate, driverFilter, statusFilter, searchQuery]);

  const totalTablePages = Math.max(1, Math.ceil(filteredOrders.length / ADMIN_PAGE_SIZE));
  const pagedOrders = useMemo(
    () => filteredOrders.slice((tablePage - 1) * ADMIN_PAGE_SIZE, tablePage * ADMIN_PAGE_SIZE),
    [filteredOrders, tablePage]
  );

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
      'Hình thức TT',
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
        formatPaymentMethod(o.paymentMethod || o.codTransaction?.method),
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
      setStaffList((prev) => [...prev.filter((d) => d.id !== newDriver.id), newDriver]);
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
    if (driver.id === 'admin-1' || driver.id === currentUser?.id) {
      alert('Không thể tự khóa tài khoản Quản trị đang đăng nhập!');
      return;
    }
    const nextStatus = driver.status === 'INACTIVE' ? 'ACTIVE' : 'INACTIVE';
    try {
      const updated = await updateUser(driver.id, { status: nextStatus });
      setStaffList((prev) => prev.map((d) => (d.id === driver.id ? { ...d, ...updated } : d)));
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
    if (driver.id === 'admin-1' || driver.id === currentUser?.id) {
      alert('Không thể xóa tài khoản Quản trị đang đăng nhập!');
      return;
    }
    if (!window.confirm(`Xóa tài khoản nhân viên ${driver.fullName} (@${driver.username})?`)) return;
    try {
      await deleteUser(driver.id);
      setStaffList((prev) => prev.filter((d) => d.id !== driver.id));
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
    const currentActualCod = getOrderActualCOD(order);
    setEditCodAmount(String(currentActualCod !== null ? currentActualCod : order.orderValue || 0));
    setEditPaymentMethod(String(order.paymentMethod || order.codTransaction?.method || PaymentMethod.CASH));
    setEditItems((order.items || []).join(', '));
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
    const parsedVal = parseInt(String(editOrderValue).replace(/\D/g, ''), 10) || 0;
    const parsedCod =
      editStatus === OrderStatus.DELIVERED
        ? parseInt(String(editCodAmount).replace(/\D/g, ''), 10) || 0
        : parsedVal;

    // Đơn đã nằm trong báo cáo nộp ca: sửa tiền / hình thức / trạng thái sẽ làm lệch với số tiền tài xế đã nộp
    if (selectedOrder.isSettled) {
      const oldCod = getOrderActualCOD(selectedOrder);
      const oldMethod = String(selectedOrder.paymentMethod || selectedOrder.codTransaction?.method || PaymentMethod.CASH);
      const moneyChanged =
        editStatus !== selectedOrder.status ||
        (editStatus === OrderStatus.DELIVERED && oldCod !== null && parsedCod !== oldCod) ||
        editPaymentMethod !== oldMethod;
      if (
        moneyChanged &&
        !window.confirm(
          'Đơn này đã được tài xế nộp tiền trong báo cáo chốt ca.\nSửa số tiền / hình thức thanh toán / trạng thái sẽ làm lệch với số tiền đã nộp và Kế toán cần đối chiếu lại thủ công.\n\nBạn vẫn muốn lưu?'
        )
      ) {
        return;
      }
    }

    setIsSavingOrderEdit(true);
    try {
      const updated = await updateOrderDetails(selectedOrder.id, {
        customerName: editCustomerName,
        customerPhone: editCustomerPhone,
        address: editAddress,
        orderValue: parsedVal,
        codAmount: parsedCod,
        paymentMethod: editPaymentMethod,
        itemsString: editItems,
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

  // --- MAP LIFECYCLE & MARKERS ---
  const hasAutoFittedMapRef = useRef(false);

  const fitManagerMapBounds = () => {
    const map = mapInstanceRef.current;
    if (!map) return;
    try {
      map.invalidateSize(true);
      const pts: [number, number][] = [];
      filteredOrders.forEach((o) => {
        if (o.location && !isPlaceholderCoord(o.location.lat, o.location.lng)) {
          pts.push([o.location.lat, o.location.lng]);
        }
      });
      liveDrivers.forEach((d) => {
        if (d.lat && d.lng) pts.push([d.lat, d.lng]);
      });
      if (pts.length > 0) {
        map.fitBounds(L.latLngBounds(pts), { padding: [50, 50], maxZoom: 16 });
      } else {
        map.setView([16.0544, 108.2022], 13);
      }
    } catch {}
  };

  useEffect(() => {
    if (activeTab !== 'MAP' || !mapContainerRef.current) return;
    hasAutoFittedMapRef.current = false;

    const map = L.map(mapContainerRef.current, { zoomControl: true }).setView([16.0544, 108.2022], 13);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '© OpenStreetMap'
    }).addTo(map);
    mapInstanceRef.current = map;

    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            try {
              map.invalidateSize(false);
            } catch {}
          })
        : null;
    ro?.observe(mapContainerRef.current);

    const t1 = setTimeout(() => {
      try {
        map.invalidateSize(true);
      } catch {}
    }, 100);
    const t2 = setTimeout(() => {
      try {
        map.invalidateSize(true);
      } catch {}
    }, 450);

    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      ro?.disconnect();
      map.remove();
      mapInstanceRef.current = null;
    };
  }, [activeTab]);

  useEffect(() => {
    if (activeTab !== 'MAP' || !mapInstanceRef.current) return;
    const map = mapInstanceRef.current;

    map.eachLayer((layer: any) => {
      if (layer instanceof L.Marker) map.removeLayer(layer);
    });

    const markers = L.featureGroup();
    const pinnedOrders = filteredOrders.filter(
      (o) => o.location && !isPlaceholderCoord(o.location.lat, o.location.lng)
    );
    pinnedOrders.forEach((order: Order) => {
      if (!order.location || !order.location.lat || !order.location.lng) return;
      let color = '#3b82f6';
      let symbol = '';
      if (order.status === OrderStatus.DELIVERED) {
        color = '#22c55e';
        symbol = '✓';
      } else if (order.status === OrderStatus.ASSIGNED) {
        color = '#9ca3af';
      } else if (order.status === OrderStatus.ARRIVED) {
        color = '#a855f7';
      } else if (order.status === OrderStatus.CANCELED) {
        color = '#dc2626';
        symbol = '✕';
      }

      const markerHtml = `<div style="background-color: ${color}; width: 24px; height: 24px; border-radius: 50%; border: 2px solid white; display: flex; align-items: center; justify-content: center; box-shadow: 0 2px 5px rgba(0,0,0,0.35); color: white; font-weight: bold; font-size: 11px;">${symbol}</div>`;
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
    if (pinnedOrders.length > 0) markers.addTo(map);

    liveDrivers.forEach((driver) => {
      if (driver.lat && driver.lng) {
        const driverIcon = L.divIcon({
          className: 'driver-live-icon',
          html: `<div style="background-color: #ef4444; width: 34px; height: 34px; border-radius: 50%; border: 3px solid white; box-shadow: 0 0 14px rgba(239, 68, 68, 0.65); display: flex; align-items: center; justify-content: center; position: relative;">
                  <svg style="width: 18px; height: 18px; color: white;" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 10V3L4 14h7v7l9-11h-7z"></path></svg>
                 </div>`,
          iconSize: [34, 34],
          iconAnchor: [17, 17]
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

    if (!hasAutoFittedMapRef.current && (pinnedOrders.length > 0 || liveDrivers.length > 0)) {
      hasAutoFittedMapRef.current = true;
      setTimeout(fitManagerMapBounds, 150);
    }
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
    <div className="flex flex-col h-full bg-slate-50 relative">
      {/* Header */}
      <div className="bg-white safe-top-header px-4 pb-3.5 sticky top-0 z-10 border-b border-slate-200/80 flex-none">
        <div className="max-w-6xl mx-auto w-full flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="font-bold text-slate-900 text-lg leading-tight">Quản trị Điều phối</h1>
            <span className="text-xs text-slate-500 font-medium tabular-nums">
              {isRefreshing ? 'Đang đồng bộ...' : `Tổng: ${orders.length} đơn trong hệ thống`}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setShowCreateOrder(true)}
              className="bg-blue-600 hover:bg-blue-700 text-white font-semibold text-xs px-3.5 py-2 rounded-full shadow-sm transition-colors active:scale-95"
            >
              + Tạo đơn
            </button>
            <button
              onClick={onBack}
              className="text-red-600 font-semibold text-xs flex items-center gap-1 bg-red-50 hover:bg-red-100 px-3.5 py-2 rounded-full transition-colors border border-red-200/60"
            >
              Thoát
            </button>
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="bg-white border-b border-slate-200/80 flex-none">
        <div className="max-w-6xl mx-auto w-full flex overflow-x-auto no-scrollbar px-2">
          <button
            onClick={() => setActiveTab('OVERVIEW')}
            className={`px-3 sm:px-4 py-3 text-xs sm:text-sm font-semibold border-b-2 whitespace-nowrap transition-colors tabular-nums ${
              activeTab === 'OVERVIEW' ? 'border-blue-600 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            Điều phối ({filteredOrders.length})
          </button>
          <button
            onClick={() => setActiveTab('MAP')}
            className={`px-3 sm:px-4 py-3 text-xs sm:text-sm font-semibold border-b-2 whitespace-nowrap transition-colors ${
              activeTab === 'MAP' ? 'border-blue-600 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            Bản đồ Live
          </button>
          <button
            onClick={() => setActiveTab('DRIVERS')}
            className={`px-3 sm:px-4 py-3 text-xs sm:text-sm font-semibold border-b-2 whitespace-nowrap transition-colors tabular-nums ${
              activeTab === 'DRIVERS' ? 'border-blue-600 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            Nhân sự ({staffList.length})
          </button>
          <button
            onClick={() => setActiveTab('CUSTOMERS')}
            className={`px-3 sm:px-4 py-3 text-xs sm:text-sm font-semibold border-b-2 whitespace-nowrap transition-colors tabular-nums ${
              activeTab === 'CUSTOMERS' ? 'border-blue-600 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            Khách hàng ({customers.length})
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto bg-slate-50 relative">
        {activeTab === 'OVERVIEW' && (
          <div className="max-w-6xl mx-auto w-full p-4 space-y-4 pb-16">
            {/* Bộ lọc thời gian & Tìm kiếm */}
            <div className="bg-white p-3.5 rounded-xl border border-slate-200/80 space-y-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    ['TODAY', 'Hôm nay'],
                    ['YESTERDAY', 'Hôm qua'],
                    ['WEEK', '7 ngày'],
                    ['CUSTOM', 'Chọn ngày'],
                    ['ALL', 'Tất cả lịch sử']
                  ] as [DateFilterMode, string][]
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    onClick={() => setDateFilter(mode)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                      dateFilter === mode
                        ? 'bg-blue-600 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
                <button
                  onClick={handleExportCSV}
                  className="ml-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 whitespace-nowrap hover:bg-emerald-100 transition-colors"
                >
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                  Xuất Excel
                </button>
              </div>

              {dateFilter === 'CUSTOM' && (
                <div className="flex flex-wrap items-center gap-2 bg-blue-50/60 border border-blue-100 px-3 py-2 rounded-lg text-xs">
                  <span className="font-semibold text-slate-600">Từ ngày:</span>
                  <input
                    type="date"
                    value={customFromDate}
                    onChange={(e) => setCustomFromDate(e.target.value)}
                    className="px-2.5 py-1.5 rounded-md border border-slate-200 bg-white font-medium text-slate-800 outline-none focus:border-blue-600"
                  />
                  <span className="font-semibold text-slate-600">Đến ngày:</span>
                  <input
                    type="date"
                    value={customToDate}
                    onChange={(e) => setCustomToDate(e.target.value)}
                    className="px-2.5 py-1.5 rounded-md border border-slate-200 bg-white font-medium text-slate-800 outline-none focus:border-blue-600"
                  />
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Tìm tên KH, SĐT, mã đơn, tuyến..."
                  className="w-full px-3 py-2 text-xs sm:text-sm border border-slate-200 rounded-lg outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600 bg-slate-50 focus:bg-white transition-colors"
                />
                <select
                  value={driverFilter}
                  onChange={(e) => setDriverFilter(e.target.value)}
                  className="w-full px-3 py-2 text-xs sm:text-sm border border-slate-200 rounded-lg outline-none bg-white font-medium text-slate-700 focus:border-blue-600"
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
                  className="w-full px-3 py-2 text-xs sm:text-sm border border-slate-200 rounded-lg outline-none bg-white font-medium text-slate-700 focus:border-blue-600"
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
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
              <div className="bg-white p-4 rounded-xl border border-slate-200/80">
                <div className="text-slate-500 text-xs font-medium mb-1">
                  Doanh thu đã thu (COD)
                </div>
                <div className="text-xl font-bold text-emerald-600">{totalRevenue.toLocaleString()} đ</div>
              </div>
              <div className="bg-white p-4 rounded-xl border border-slate-200/80">
                <div className="text-slate-500 text-xs font-medium mb-1">
                  COD đang giao / chờ thu
                </div>
                <div className="text-xl font-bold text-blue-600">{pendingRevenue.toLocaleString()} đ</div>
              </div>
              <div className="bg-white p-4 rounded-xl border border-slate-200/80">
                <div className="text-slate-500 text-xs font-medium mb-1">
                  Tài xế đang chạy
                </div>
                <div className="text-xl font-bold text-slate-900">{activeDriversCount}</div>
              </div>
              <div className="bg-white p-4 rounded-xl border border-slate-200/80">
                <div className="text-slate-500 text-xs font-medium mb-1">Tiến độ đơn</div>
                <div className="text-xl font-bold text-slate-900">
                  {statusCounts[OrderStatus.DELIVERED] || 0}{' '}
                  <span className="text-xs font-normal text-slate-500">/ {filteredOrders.length} đơn</span>
                </div>
              </div>
            </div>

            {/* Bảng danh sách đơn hàng */}
            <div className="bg-white rounded-xl border border-slate-200/80 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200/80 font-semibold text-slate-800 bg-slate-50/70 flex flex-wrap justify-between items-center gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm tabular-nums">Danh sách đơn hàng ({filteredOrders.length})</span>
                  {(() => {
                    const claimedCnt = filteredOrders.filter((o) => hasAssignedDriver(o)).length;
                    const unassignedCnt = filteredOrders.length - claimedCnt;
                    return (
                      <span className="text-[11px] font-semibold bg-blue-50 text-blue-700 border border-blue-200 px-2.5 py-0.5 rounded-full tabular-nums">
                        Đã nhận: {claimedCnt} • Chưa gán: {unassignedCnt}
                      </span>
                    );
                  })()}
                </div>
                <button
                  onClick={async () => {
                    setIsRefreshing(true);
                    await triggerSheetSync(false);
                    await fetchLatestData();
                  }}
                  className="text-xs font-semibold text-blue-600 hover:text-blue-700"
                >
                  Làm mới
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="text-xs font-semibold text-slate-500 bg-slate-50 border-b border-slate-200/70">
                    <tr>
                      <th className="px-4 py-3">Tuyến</th>
                      <th className="px-4 py-3">Tài xế</th>
                      <th className="px-4 py-3">Khách hàng</th>
                      <th className="px-4 py-3 text-right">Tiền hàng</th>
                      <th className="px-4 py-3 text-right">Thực thu</th>
                      <th className="px-4 py-3 text-right">Trạng thái</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {pagedOrders.map((order) => {
                      const actualCOD = getOrderActualCOD(order);
                      const shortDate = formatOrderShortDate(order);
                      const isClaimed = hasAssignedDriver(order);

                      return (
                        <tr
                          key={order.id}
                          onClick={() => openOrderDetail(order)}
                          className={`hover:bg-blue-50/60 cursor-pointer transition-colors ${
                            isClaimed ? 'bg-blue-50/25' : ''
                          }`}
                        >
                          <td className="px-4 py-3 font-semibold text-blue-600 whitespace-nowrap text-xs sm:text-sm">
                            <div>{order.routeId || order.id}</div>
                            {shortDate && (
                              <div className="text-[11px] font-normal text-slate-400 tabular-nums mt-0.5">{shortDate}</div>
                            )}
                            {order.cancelReason && order.status === OrderStatus.ASSIGNED && (
                              <span className="inline-flex items-center gap-1 mt-1 text-[11px] bg-orange-50 text-orange-700 border border-orange-200 px-2 py-0.5 rounded-md font-medium">
                                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" /></svg>
                                Hẹn giao lại
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-slate-700 text-xs sm:text-sm">
                            {isClaimed ? (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-blue-50 text-blue-800 border border-blue-200 font-semibold whitespace-nowrap text-xs">
                                <span className="w-1.5 h-1.5 rounded-full bg-blue-600"></span>
                                {order.driverName || order.driverId}
                              </span>
                            ) : (
                              <span className="text-amber-600 italic font-medium whitespace-nowrap text-xs">
                                Chưa gán
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-slate-800 text-xs sm:text-sm">
                            <div className="line-clamp-1 min-w-[130px] font-semibold">{order.customerName}</div>
                            {order.customerPhone && (
                              <div className="text-xs text-slate-500 tabular-nums mt-0.5">{order.customerPhone}</div>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right tabular-nums text-slate-600 whitespace-nowrap text-xs sm:text-sm">
                            {(order.orderValue || 0).toLocaleString()}
                          </td>
                          <td className="px-4 py-3 text-right tabular-nums font-semibold text-emerald-600 whitespace-nowrap text-xs sm:text-sm">
                            <div>{actualCOD !== null ? actualCOD.toLocaleString() : '-'}</div>
                            {order.status === OrderStatus.DELIVERED &&
                              actualCOD !== null &&
                              actualCOD < (order.orderValue || 0) && (
                                <span className="inline-block mt-1 text-[11px] bg-red-50 text-red-600 border border-red-200 px-2 py-0.5 rounded-md font-semibold">
                                  Thiếu {((order.orderValue || 0) - actualCOD).toLocaleString()}đ
                                </span>
                              )}
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            <span
                              className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border whitespace-nowrap ${
                                order.status === OrderStatus.DELIVERED
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  : order.status === OrderStatus.DELIVERING
                                  ? 'bg-blue-50 text-blue-700 border-blue-200'
                                  : order.status === OrderStatus.CANCELED
                                  ? 'bg-red-50 text-red-700 border-red-200'
                                  : 'bg-slate-100 text-slate-600 border-slate-200'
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
                        <td colSpan={6} className="py-12 text-center text-slate-400 text-sm">
                          Không có đơn hàng nào khớp bộ lọc hiện tại
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              {totalTablePages > 1 && (
                <div className="px-4 py-3 border-t border-slate-200/80 bg-slate-50/60 flex items-center justify-between text-xs tabular-nums">
                  <span className="text-slate-500 font-medium">
                    Trang {tablePage} / {totalTablePages} (Tổng {filteredOrders.length.toLocaleString()} đơn)
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      disabled={tablePage <= 1}
                      onClick={() => setTablePage((p) => Math.max(1, p - 1))}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white font-semibold text-slate-700 disabled:opacity-40 hover:bg-slate-100"
                    >
                      Trước
                    </button>
                    <button
                      disabled={tablePage >= totalTablePages}
                      onClick={() => setTablePage((p) => Math.min(totalTablePages, p + 1))}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white font-semibold text-slate-700 disabled:opacity-40 hover:bg-slate-100"
                    >
                      Sau
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === 'DRIVERS' && (
          <div className="max-w-3xl mx-auto w-full p-4 space-y-6 pb-16">
            <div className="bg-white p-5 rounded-xl border border-slate-200/80 shadow-sm">
              <h3 className="font-bold text-slate-800 mb-3.5 flex items-center gap-2 text-base">
                Tạo tài khoản nhân sự mới
              </h3>
              <form onSubmit={handleCreateDriver} className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs font-semibold text-slate-600">Họ và tên</label>
                    <input
                      required
                      type="text"
                      value={newDriverName}
                      onChange={(e) => setNewDriverName(e.target.value)}
                      className="w-full p-2.5 border border-slate-300 rounded-lg mt-1 focus:ring-2 focus:ring-blue-500 outline-none text-sm"
                      placeholder="Nguyễn Văn A"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-slate-600">Số điện thoại</label>
                    <input
                      type="tel"
                      value={newDriverPhone}
                      onChange={(e) => setNewDriverPhone(e.target.value)}
                      className="w-full p-2.5 border border-slate-300 rounded-lg mt-1 focus:ring-2 focus:ring-blue-500 outline-none text-sm tabular-nums"
                      placeholder="090..."
                    />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="text-xs font-semibold text-slate-600">Tên đăng nhập</label>
                    <input
                      required
                      type="text"
                      value={newDriverUsername}
                      onChange={(e) => setNewDriverUsername(e.target.value)}
                      className="w-full p-2.5 border border-slate-300 rounded-lg mt-1 focus:ring-2 focus:ring-blue-500 outline-none text-sm"
                      placeholder="tx1"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-slate-600">Mật khẩu</label>
                    <input
                      required
                      type="text"
                      value={newDriverPassword}
                      onChange={(e) => setNewDriverPassword(e.target.value)}
                      className="w-full p-2.5 border border-slate-300 rounded-lg mt-1 focus:ring-2 focus:ring-blue-500 outline-none text-sm"
                      placeholder="123456"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-slate-600">Vai trò</label>
                    <select
                      value={newDriverRole}
                      onChange={(e) => setNewDriverRole(e.target.value as UserRole)}
                      className="w-full p-2.5 border border-slate-300 rounded-lg mt-1 focus:ring-2 focus:ring-blue-500 outline-none text-sm bg-white"
                    >
                      <option value={UserRole.DRIVER}>Tài xế</option>
                      <option value={UserRole.ACCOUNTANT}>Kế toán</option>
                      <option value={UserRole.MANAGER}>Quản lý</option>
                    </select>
                  </div>
                </div>
                {createDriverError && <p className="text-red-600 text-xs font-semibold">{createDriverError}</p>}
                {createDriverSuccess && (
                  <p className="text-emerald-600 text-xs font-semibold">{createDriverSuccess}</p>
                )}
                <button
                  type="submit"
                  className="w-full bg-blue-600 hover:bg-blue-700 text-white font-bold py-2.5 rounded-lg shadow-sm active:scale-[0.99] transition-all mt-2 text-sm"
                >
                  Lưu tài khoản
                </button>
              </form>
            </div>

            <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
              <div className="px-4 py-3 border-b border-gray-100 font-bold text-gray-800 bg-gray-50">
                Danh sách nhân sự ({staffList.length})
              </div>
              <ul className="divide-y divide-gray-100">
                {staffList.map((driver) => {
                  const driverTodayOrders = orders.filter(
                    (o) => o.driverId === driver.id && matchesOrderDateFilter(o, 'TODAY')
                  );
                  const deliveredCount = driverTodayOrders.filter(
                    (o) => o.status === OrderStatus.DELIVERED
                  ).length;
                  const activeCount = driverTodayOrders.filter(
                    (o) => o.status === OrderStatus.DELIVERING || o.status === OrderStatus.ASSIGNED
                  ).length;
                  const isProtectedAdmin = driver.id === 'admin-1' || driver.id === currentUser?.id;
                  const roleBadge =
                    driver.role === UserRole.MANAGER
                      ? { text: 'Quản lý', cls: 'bg-purple-50 text-purple-700 border-purple-200' }
                      : driver.role === UserRole.ACCOUNTANT
                      ? { text: 'Kế toán', cls: 'bg-indigo-50 text-indigo-700 border-indigo-200' }
                      : { text: 'Tài xế', cls: 'bg-blue-50 text-blue-700 border-blue-200' };

                  return (
                    <li key={driver.id} className="p-4 flex flex-col gap-2 hover:bg-gray-50">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded-full bg-blue-100 flex items-center justify-center text-blue-700 font-bold shrink-0">
                            {(driver.fullName || '?').charAt(0)}
                          </div>
                          <div>
                            <div className="font-bold text-gray-800 flex flex-wrap items-center gap-1.5">
                              {driver.fullName}
                              <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${roleBadge.cls}`}>
                                {roleBadge.text}
                              </span>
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
                            {driver.role === UserRole.DRIVER && (
                              <div className="text-[11px] text-blue-600 font-semibold mt-0.5">
                                Hôm nay: {deliveredCount} hoàn tất • {activeCount} đang giao
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            onClick={() => {
                              setEditingDriver(driver);
                              setResetPassValue('');
                            }}
                            className="px-2.5 py-1 text-xs font-bold bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg"
                          >
                            Đổi MK
                          </button>
                          {!isProtectedAdmin && (
                            <>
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
                                aria-label="Xóa tài khoản"
                              >
                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                              </button>
                            </>
                          )}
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
          <div className="max-w-3xl mx-auto w-full p-4 space-y-6 pb-16">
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
            <div className="bg-white p-5 rounded-xl border border-slate-200/80 shadow-sm relative">
              <h3 className="font-bold text-slate-800 mb-3.5 flex items-center gap-2 text-base">
                Thêm khách hàng mới
              </h3>

              <form onSubmit={handleAddCustomer} className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs font-semibold text-slate-600">Tên khách hàng</label>
                    <input
                      required
                      type="text"
                      value={newCustName}
                      onChange={(e) => setNewCustName(e.target.value)}
                      className="w-full p-2.5 border border-slate-300 rounded-lg mt-1 focus:ring-2 focus:ring-blue-500 outline-none text-sm"
                      placeholder="Công ty ABC..."
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-slate-600">Số điện thoại</label>
                    <input
                      type="tel"
                      value={newCustPhone}
                      onChange={(e) => setNewCustPhone(e.target.value)}
                      className="w-full p-2.5 border border-slate-300 rounded-lg mt-1 focus:ring-2 focus:ring-blue-500 outline-none text-sm tabular-nums"
                      placeholder="090..."
                    />
                  </div>
                </div>

                <div className="relative">
                  <label className="text-xs font-semibold text-slate-600">Địa chỉ</label>
                  <div className="relative mt-1">
                    <input
                      required
                      type="text"
                      value={newCustAddress}
                      onChange={handleAddressChange}
                      onFocus={() => {
                        if (newCustAddress.length > 2) setShowSuggestions(true);
                      }}
                      className="w-full p-2.5 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm"
                      placeholder="Số nhà, tên đường..."
                      autoComplete="off"
                    />
                    {isSearching && (
                      <div className="absolute right-3 top-3">
                        <div className="animate-spin rounded-full h-4 w-4 border-2 border-slate-200 border-t-blue-600"></div>
                      </div>
                    )}
                  </div>

                  {showSuggestions && searchResults.length > 0 && (
                    <ul className="absolute z-[60] w-full bg-white border border-slate-200 rounded-b-xl shadow-2xl max-h-60 overflow-y-auto">
                      {searchResults.map((result) => (
                        <li
                          key={result.place_id}
                          onClick={() => selectAddress(result)}
                          className="p-3 hover:bg-blue-50 cursor-pointer border-b border-slate-50 last:border-0 text-xs text-slate-700"
                        >
                          {result.display_name}
                        </li>
                      ))}
                    </ul>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowMapPicker(true)}
                    className="mt-2.5 w-full bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-semibold py-2.5 rounded-xl border border-emerald-200 flex items-center justify-center gap-2 transition-all text-xs"
                  >
                    Chọn vị trí trên bản đồ (chính xác hơn)
                  </button>
                </div>

                {addCustSuccess && <p className="text-emerald-600 text-xs font-semibold">{addCustSuccess}</p>}
                <button
                  type="submit"
                  className="w-full bg-blue-600 hover:bg-blue-700 text-white font-bold py-2.5 rounded-lg shadow-sm active:scale-[0.99] transition-all text-sm"
                >
                  Lưu khách hàng
                </button>
              </form>
            </div>

            <div className="bg-white rounded-xl shadow-sm border border-slate-200/80 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-100 font-bold text-slate-800 bg-slate-50 flex items-center justify-between gap-2">
                <span className="text-sm">Danh bạ ({filteredCustomers.length})</span>
                <input
                  type="text"
                  value={custSearchQuery}
                  onChange={(e) => setCustSearchQuery(e.target.value)}
                  placeholder="Tìm khách hàng..."
                  className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg font-normal outline-none focus:ring-2 focus:ring-blue-500 bg-white"
                />
              </div>
              <ul className="divide-y divide-slate-100 max-h-[500px] overflow-y-auto">
                {filteredCustomers.map((cust) => (
                  <li key={cust.id} className="p-4 hover:bg-slate-50 transition-colors">
                    <div className="flex justify-between items-start">
                      <div className="flex gap-3">
                        <div className="w-10 h-10 bg-slate-100 rounded-full flex items-center justify-center text-slate-600 font-bold shrink-0">
                          {cust.name.charAt(0)}
                        </div>
                        <div>
                          <div className="font-bold text-slate-800 text-sm">{cust.name}</div>
                          <div className="text-xs text-slate-500 mt-0.5 leading-snug">{cust.address}</div>
                          {cust.phone && (
                            <div className="text-xs text-blue-600 mt-1 tabular-nums font-semibold">{cust.phone}</div>
                          )}
                        </div>
                      </div>
                      <button
                        onClick={() => handleDeleteCustomer(cust)}
                        className="text-slate-400 hover:text-red-600 p-1.5 rounded-lg hover:bg-red-50 transition-colors"
                        title="Xóa khách hàng"
                        aria-label="Xóa khách hàng"
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}

        {activeTab === 'MAP' && (() => {
          const pinnedMapOrders = filteredOrders.filter(
            (o) => o.location && !isPlaceholderCoord(o.location.lat, o.location.lng)
          );
          const countByStatus = (st: OrderStatus) => pinnedMapOrders.filter((o) => o.status === st).length;
          const liveDriverCount = liveDrivers.filter((d) => d.lat && d.lng).length;

          return (
            <div
              className="max-w-6xl mx-auto w-full p-4 flex flex-col gap-3"
              style={{ height: 'calc(100vh - 126px)', minHeight: '540px', boxSizing: 'border-box' }}
            >
              {/* Ghi chú ký hiệu bản đồ */}
              <div className="bg-white px-4 py-2.5 rounded-xl border border-slate-200/80 shadow-sm flex flex-wrap items-center justify-between gap-2.5 text-xs flex-none">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <span className="font-bold text-slate-700">Ghi chú ký hiệu:</span>
                  <span className="inline-flex items-center gap-1.5 text-slate-700 font-medium">
                    <span className="w-5 h-5 rounded-full bg-red-500 border-2 border-white shadow flex items-center justify-center text-white">
                      <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
                    </span>
                    Tài xế đang chạy ({liveDriverCount})
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-slate-700 font-medium">
                    <span className="w-3.5 h-3.5 rounded-full bg-blue-500 border-2 border-white shadow inline-block"></span>
                    Đang giao ({countByStatus(OrderStatus.DELIVERING)})
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-slate-700 font-medium">
                    <span className="w-3.5 h-3.5 rounded-full bg-purple-500 border-2 border-white shadow inline-block"></span>
                    Đã đến nơi ({countByStatus(OrderStatus.ARRIVED)})
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-slate-700 font-medium">
                    <span className="w-4 h-4 rounded-full bg-emerald-500 border-2 border-white shadow inline-flex items-center justify-center text-white text-[9px] font-bold">✓</span>
                    Hoàn tất ({countByStatus(OrderStatus.DELIVERED)})
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-slate-700 font-medium">
                    <span className="w-3.5 h-3.5 rounded-full bg-gray-400 border-2 border-white shadow inline-block"></span>
                    Đã gán / Chờ giao ({countByStatus(OrderStatus.ASSIGNED)})
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-slate-700 font-medium">
                    <span className="w-4 h-4 rounded-full bg-red-600 border-2 border-white shadow inline-flex items-center justify-center text-white text-[9px] font-bold">✕</span>
                    Đã hủy ({countByStatus(OrderStatus.CANCELED)})
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <span
                    className="text-[11px] font-medium text-slate-500 bg-slate-100 px-2.5 py-1 rounded-lg tabular-nums"
                    title="Các đơn chưa ghim sẵn tọa độ sẽ tự cập nhật vị trí GPS thực tế khi tài xế giao tới nơi"
                  >
                    Đã ghim tọa độ: {pinnedMapOrders.length}/{filteredOrders.length} đơn
                  </span>
                  <button
                    type="button"
                    onClick={fitManagerMapBounds}
                    className="px-3 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 font-semibold transition-colors whitespace-nowrap"
                  >
                    Căn giữa bản đồ
                  </button>
                </div>
              </div>

              <div className="flex-1 w-full rounded-xl overflow-hidden border border-slate-200 shadow-sm relative bg-slate-100">
                <div
                  id="manager-map"
                  ref={mapContainerRef}
                  style={{ width: '100%', height: '100%', minHeight: '440px' }}
                />
              </div>
            </div>
          );
        })()}
      </div>

      {/* Modal Chi tiết & Điều phối đơn hàng */}
      {selectedOrder && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center pointer-events-none">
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
                  className="bg-slate-100 p-2 rounded-full hover:bg-slate-200 text-slate-600 transition-colors"
                  aria-label="Đóng chi tiết"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                </button>
              </div>
            </div>

            <div className="p-5 space-y-5 tabular-nums">
              {/* Khu vực Phân công / Chuyển Tài xế nhanh */}
              <div className="bg-blue-50 p-3.5 rounded-xl border border-blue-100 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-xs text-blue-700 font-semibold">Trạng thái</div>
                    <div className="text-blue-900 font-bold text-base">
                      {statusLabels[selectedOrder.status]}
                    </div>
                  </div>
                  {selectedOrder.completedAtFormatted && (
                    <div className="text-right">
                      <div className="text-xs text-blue-700 font-semibold">Hoàn thành lúc</div>
                      <div className="text-xs font-semibold text-blue-900">
                        {selectedOrder.completedAtFormatted}
                      </div>
                    </div>
                  )}
                </div>

                <div className="pt-2 border-t border-blue-200/60">
                  <label className="block text-xs text-blue-800 font-semibold mb-1">
                    Điều phối tài xế phụ trách
                  </label>
                  <select
                    value={selectedOrder.driverId || ''}
                    onChange={(e) => handleAssignDriverChange(e.target.value)}
                    className="w-full p-2 bg-white border border-blue-200 rounded-lg text-sm font-semibold text-slate-800 outline-none focus:ring-2 focus:ring-blue-500"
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
                <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-3">
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="text-xs font-semibold text-slate-600">Khách hàng</label>
                      <input
                        type="text"
                        value={editCustomerName}
                        onChange={(e) => setEditCustomerName(e.target.value)}
                        className="w-full p-2 border border-slate-300 rounded-lg text-sm font-semibold mt-1"
                      />
                    </div>
                    <div>
                      <label className="text-xs font-semibold text-slate-600">Số điện thoại</label>
                      <input
                        type="text"
                        value={editCustomerPhone}
                        onChange={(e) => setEditCustomerPhone(e.target.value)}
                        className="w-full p-2 border border-slate-300 rounded-lg text-sm tabular-nums mt-1"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-slate-600">Địa chỉ</label>
                    <input
                      type="text"
                      value={editAddress}
                      onChange={(e) => setEditAddress(e.target.value)}
                      className="w-full p-2 border border-slate-300 rounded-lg text-sm mt-1"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-slate-600">Hàng hóa</label>
                    <input
                      type="text"
                      value={editItems}
                      onChange={(e) => setEditItems(e.target.value)}
                      placeholder="Tên hàng hóa, số lượng..."
                      className="w-full p-2 border border-slate-300 rounded-lg text-sm mt-1"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="text-xs font-semibold text-slate-600">Tiền hàng (đ)</label>
                      <input
                        type="text"
                        value={editOrderValue}
                        onChange={(e) => setEditOrderValue(e.target.value)}
                        className="w-full p-2 border border-slate-300 rounded-lg text-sm tabular-nums font-bold mt-1"
                      />
                    </div>
                    <div>
                      <label className="text-xs font-semibold text-slate-600">Thực thu COD (đ)</label>
                      <input
                        type="text"
                        value={editCodAmount}
                        onChange={(e) => setEditCodAmount(e.target.value)}
                        className="w-full p-2 border border-slate-300 rounded-lg text-sm tabular-nums font-bold text-emerald-700 mt-1"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="text-xs font-semibold text-slate-600">Tuyến</label>
                      <input
                        type="text"
                        value={editRouteId}
                        onChange={(e) => setEditRouteId(e.target.value)}
                        className="w-full p-2 border border-slate-300 rounded-lg text-sm mt-1"
                      />
                    </div>
                    <div>
                      <label className="text-xs font-semibold text-slate-600">Hình thức TT</label>
                      <select
                        value={editPaymentMethod}
                        onChange={(e) => setEditPaymentMethod(e.target.value)}
                        className="w-full p-2 border border-slate-300 rounded-lg text-sm bg-white mt-1"
                      >
                        <option value={PaymentMethod.CASH}>Tiền mặt</option>
                        <option value={PaymentMethod.TRANSFER}>Chuyển khoản</option>
                        <option value={PaymentMethod.QR}>Mã QR</option>
                      </select>
                    </div>
                    <div>
                      <label className="text-xs font-semibold text-slate-600">Trạng thái</label>
                      <select
                        value={editStatus}
                        onChange={(e) => setEditStatus(e.target.value as OrderStatus)}
                        className="w-full p-2 border border-slate-300 rounded-lg text-sm bg-white mt-1"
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
                    <label className="text-xs font-semibold text-slate-600">Ghi chú</label>
                    <input
                      type="text"
                      value={editNote}
                      onChange={(e) => setEditNote(e.target.value)}
                      className="w-full p-2 border border-slate-300 rounded-lg text-sm mt-1"
                    />
                  </div>
                  <button
                    onClick={handleSaveOrderEdit}
                    disabled={isSavingOrderEdit}
                    className="w-full py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-lg text-sm shadow-sm transition-colors"
                  >
                    {isSavingOrderEdit ? 'Đang lưu...' : 'Lưu cập nhật đơn hàng'}
                  </button>
                </div>
              ) : (
                <div className="space-y-4">
                  <div>
                    <label className="text-xs font-semibold text-slate-500">Khách hàng</label>
                    <div className="font-bold text-slate-800 text-base">{selectedOrder.customerName}</div>
                    {selectedOrder.customerPhone && (
                      <a
                        href={`tel:${selectedOrder.customerPhone}`}
                        className="text-blue-600 font-semibold tabular-nums text-sm underline"
                      >
                        {selectedOrder.customerPhone}
                      </a>
                    )}
                    <div className="text-slate-600 text-sm mt-0.5">{selectedOrder.address}</div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 border-t border-b border-slate-100 py-3 gap-3">
                    <div>
                      <label className="text-xs font-semibold text-slate-500">Tiền hàng</label>
                      <div className="tabular-nums font-bold text-slate-800 text-sm">
                        {(selectedOrder.orderValue || 0).toLocaleString()} đ
                      </div>
                    </div>
                    <div>
                      <label className="text-xs font-semibold text-slate-500">Thực thu COD</label>
                      <div className="tabular-nums font-bold text-emerald-600 text-sm">
                        {getOrderActualCOD(selectedOrder) !== null
                          ? `${getOrderActualCOD(selectedOrder)!.toLocaleString()} đ`
                          : '---'}
                      </div>
                    </div>
                    <div>
                      <label className="text-xs font-semibold text-slate-500">Hình thức TT</label>
                      <div className="font-semibold text-slate-700 text-xs mt-0.5">
                        {formatPaymentMethod(selectedOrder.paymentMethod || selectedOrder.codTransaction?.method)}
                        {selectedOrder.isSettled && (
                          <span className="ml-1 text-[11px] bg-emerald-50 text-emerald-700 px-1.5 py-0.5 rounded border border-emerald-200">
                            Đã nộp ca
                          </span>
                        )}
                      </div>
                    </div>
                    <div>
                      <label className="text-xs font-semibold text-slate-500">Tuyến</label>
                      <div className="text-blue-600 font-semibold text-xs mt-0.5">{selectedOrder.routeId || '---'}</div>
                    </div>
                  </div>

                  {selectedOrder.items && selectedOrder.items.length > 0 && (
                    <div className="text-xs text-slate-700 bg-slate-50 p-2.5 rounded-lg border border-slate-100">
                      <b className="text-slate-500 font-semibold block mb-0.5">Hàng hóa:</b>
                      {selectedOrder.items.join(', ')}
                    </div>
                  )}

                  {selectedOrder.cancelReason && (
                    <div className="bg-red-50 p-3 rounded-lg border border-red-200 text-xs text-red-700 font-medium">
                      <b>Lý do sự cố / hủy:</b> {selectedOrder.cancelReason}
                    </div>
                  )}

                  {selectedOrder.note && (
                    <div className="bg-amber-50 p-3 rounded-lg border border-amber-200 text-xs text-slate-800 font-medium">
                      <b>Ghi chú:</b> {selectedOrder.note}
                    </div>
                  )}
                </div>
              )}

              {/* Ảnh khi tạo đơn */}
              <div>
                <label className="text-xs font-semibold text-slate-500 mb-2 block">
                  Ảnh khi tạo đơn
                </label>
                {selectedOrder.orderImage ? (
                  <div className="rounded-xl overflow-hidden border border-slate-200 bg-slate-900">
                    <img
                      src={getDirectDriveUrl(selectedOrder.orderImage)}
                      alt="Order Creation"
                      className="w-full h-auto max-h-[400px] object-contain mx-auto"
                    />
                  </div>
                ) : (
                  <div className="bg-slate-50 rounded-xl p-4 text-center text-xs text-slate-400 border border-dashed border-slate-300">
                    Không có ảnh tạo đơn
                  </div>
                )}
              </div>

              {/* Ảnh xác thực POD */}
              <div>
                <label className="text-xs font-semibold text-slate-500 mb-2 block">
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
