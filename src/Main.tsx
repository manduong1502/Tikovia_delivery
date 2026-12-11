import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { getOrders, createOrder, deleteOrder, clearLocalCache } from './services/mockDb';
import { getCurrentUser, logout, verifyActiveSession, setSessionExpiredHandler, getShiftReports } from './services/authService';
import {
  Order,
  OrderStatus,
  User,
  UserRole,
  isOrderActiveOrToday,
  isTodayDate,
  getOrderActualCOD,
  computeDriverActiveRouteToday,
  setDriverPreferredRouteNumToday,
  compareRouteNames
} from './types';
import { isGoogleMode, isServerMode } from '../config';
import DeliveryFlow from './components/DeliveryFlow';
import CODReport from './components/CODReport';
import CreateOrderForm from './components/CreateOrderForm';
import LoginScreen from './components/LoginScreen';

const ManagerDashboard = React.lazy(() => import('./components/ManagerDashboard'));
const AccountantDashboard = React.lazy(() => import('./components/AccountantDashboard'));

type View = 'LIST' | 'DELIVERY' | 'WALLET' | 'CREATE' | 'MANAGER';

const statusLabels: Record<OrderStatus, string> = {
  [OrderStatus.ASSIGNED]: 'Đã gán',
  [OrderStatus.DELIVERING]: 'Đang giao',
  [OrderStatus.ARRIVED]: 'Đã đến',
  [OrderStatus.DELIVERED]: 'Hoàn tất',
  [OrderStatus.CANCELED]: 'Đã hủy'
};

const App: React.FC = () => {
  const [user, setUser] = useState<User | null>(null);
  const [view, setView] = useState<View>('LIST');
  const [orders, setOrders] = useState<Order[]>([]);
  const [activeOrder, setActiveOrder] = useState<Order | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [userLocation] = useState<{ lat: number; lng: number } | undefined>(undefined);
  const [locallyDeletedIds, setLocallyDeletedIds] = useState<Set<string>>(new Set());

  // --- STATE CHO PHÂN TRANG & TÌM KIẾM ---
  const [currentPage, setCurrentPage] = useState(1);
  const [driverSubTab, setDriverSubTab] = useState<'MY_TASKS' | 'AVAILABLE'>('MY_TASKS');
  const [driverSearch, setDriverSearch] = useState('');
  const [dayKey, setDayKey] = useState(() => new Date().toDateString());
  const [driverShifts, setDriverShifts] = useState<any[]>([]);
  const [routeOverrideTick, setRouteOverrideTick] = useState(0);
  const [collapsedRoutes, setCollapsedRoutes] = useState<Record<string, boolean>>({});
  const ORDERS_PER_PAGE = 20;

  // Ref for Wake Lock instance
  const wakeLockRef = useRef<any>(null);
  const isTabActive = useRef(true);

  // --- BACKGROUND & SLEEP PREVENTION LOGIC (Web Wake Lock API) ---
  const requestWakeLock = async () => {
    try {
      if ('wakeLock' in navigator) {
        wakeLockRef.current = await (navigator as any).wakeLock.request('screen');
      }
    } catch (e) {
      console.warn('Wake Lock không khả dụng:', e);
    }
  };

  const releaseWakeLock = async () => {
    try {
      if (wakeLockRef.current) {
        await wakeLockRef.current.release();
        wakeLockRef.current = null;
      }
    } catch (e) {
      console.warn('Lỗi release Wake Lock:', e);
    }
  };

  useEffect(() => {
    const handleVisibilityChange = () => {
      isTabActive.current = document.visibilityState === 'visible';
      if (isTabActive.current && user && (view === 'DELIVERY' || view === 'LIST')) {
        requestWakeLock();
        refreshData(true);
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [user, view]);

  useEffect(() => {
    if (user?.role === UserRole.DRIVER && (view === 'DELIVERY' || view === 'LIST')) {
      requestWakeLock();
    } else {
      releaseWakeLock();
    }
    return () => {
      releaseWakeLock();
    };
  }, [view, user]);

  useEffect(() => {
    const currentUser = getCurrentUser();
    if (currentUser) {
      setUser(currentUser);
    } else {
      setIsLoading(false);
    }
  }, []);

  // Máy chủ báo phiên hết hạn / tài khoản bị khóa ở bất kỳ thao tác nào => đưa về màn đăng nhập
  useEffect(() => {
    setSessionExpiredHandler((message) => {
      clearLocalCache();
      setUser(null);
      setView('LIST');
      setOrders([]);
      setActiveOrder(null);
      setIsLoading(false);
      setTimeout(() => alert(message), 50);
    });
    return () => setSessionExpiredHandler(null);
  }, []);

  const refreshData = useCallback(async (silent = false) => {
    if (!silent) setIsLoading(true);
    try {
      const sessionCheck = await verifyActiveSession();
      if (!sessionCheck.active) {
        alert(sessionCheck.reason || 'Tài khoản của bạn đã bị khóa hoặc đăng xuất.');
        await logout();
        setUser(null);
        setView('LIST');
        setOrders([]);
        return;
      }

      let finalOrders: Order[] = [];
      if (isGoogleMode() || isServerMode()) {
        finalOrders = await getOrders();
      }
      setOrders(finalOrders);

      const cur = getCurrentUser();
      if (cur && cur.role === UserRole.DRIVER) {
        getShiftReports()
          .then((list) => {
            if (Array.isArray(list)) setDriverShifts(list);
          })
          .catch(() => {});
      }
    } catch (e) {
      console.error('Data refresh failed', e);
    } finally {
      if (!silent) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (user) {
      refreshData();
    }
  }, [user, refreshData]);

  useEffect(() => {
    if (user && user.role === UserRole.DRIVER && view !== 'CREATE') {
      const interval = setInterval(() => {
        refreshData(true);
      }, 20000);
      return () => clearInterval(interval);
    } else {
      return undefined;
    }
  }, [user, view, refreshData]);

  useEffect(() => {
    const dayTimer = setInterval(() => {
      const nextDay = new Date().toDateString();
      setDayKey(prev => {
        if (prev !== nextDay) {
          refreshData(true);
          return nextDay;
        }
        return prev;
      });
    }, 30000);
    return () => clearInterval(dayTimer);
  }, [refreshData]);

  const filteredOrders = useMemo(() => {
    void dayKey;
    return orders.filter(o => !locallyDeletedIds.has(o.id));
  }, [orders, locallyDeletedIds, dayKey]);

  const handleLoginSuccess = (loggedInUser: User) => {
    setUser(loggedInUser);
  };

  const handleLogout = async () => {
    await logout();
    clearLocalCache();
    setUser(null);
    setView('LIST');
    setOrders([]);
    setLocallyDeletedIds(new Set());
    setCurrentPage(1);
    releaseWakeLock();
  };

  const handleOrderUpdate = (updatedOrder: Order) => {
    setOrders(prev => prev.map(o => (o.id === updatedOrder.id ? updatedOrder : o)));
    if (activeOrder?.id === updatedOrder.id) {
      setActiveOrder(updatedOrder);
    }
  };

  const handleCreateOrder = async (data: {
    customerName: string;
    customerPhone?: string;
    address: string;
    orderValue: number;
    itemsString: string;
    location?: { lat: number; lng: number };
    routeId?: string;
    orderImage?: string;
    driverId?: string;
    driverName?: string;
  }) => {
    const driverInfo =
      user && user.role === UserRole.DRIVER
        ? { id: user.id, fullName: user.fullName }
        : data.driverId
          ? { id: data.driverId, fullName: data.driverName || '' }
          : undefined;

    const newOrder = await createOrder(data, userLocation, driverInfo);
    setOrders(prev => {
      if (prev.some(o => o.id === newOrder.id)) {
        return prev.map(o => (o.id === newOrder.id ? newOrder : o));
      }
      return [...prev, newOrder];
    });
    setDriverSubTab('MY_TASKS');
    setCurrentPage(1);
  };

  const handleSelectOrder = (order: Order) => {
    setActiveOrder(order);
    setView('DELIVERY');
  };

  const handleDeleteOrder = async (orderId: string) => {
    setLocallyDeletedIds(prev => {
      const next = new Set(prev);
      next.add(orderId);
      return next;
    });
    if (activeOrder?.id === orderId) {
      setActiveOrder(null);
      setView('LIST');
    }
    try {
      await deleteOrder(orderId);
    } catch (error) {
      console.error('Delete failed on server', error);
      alert('Có lỗi xảy ra khi xóa trên máy chủ. Đơn hàng có thể xuất hiện lại sau khi tải lại trang.');
    }
  };

  if (!user) {
    return <LoginScreen onLoginSuccess={handleLoginSuccess} />;
  }

  if (user.role === UserRole.ACCOUNTANT) {
    return (
      <React.Suspense fallback={<div className="flex items-center justify-center h-full bg-gray-50"><div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin"></div></div>}>
        <AccountantDashboard orders={filteredOrders} onBack={handleLogout} />
      </React.Suspense>
    );
  }

  if (user.role === UserRole.MANAGER) {
    return (
      <React.Suspense fallback={<div className="flex items-center justify-center h-full bg-gray-50"><div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin"></div></div>}>
        <ManagerDashboard orders={filteredOrders} onBack={handleLogout} />
      </React.Suspense>
    );
  }

  // Danh sách đơn trong ngày hôm nay của tài xế (mỗi ngày mới 00:00 tự động reset)
  const myOrders = [...filteredOrders]
    .filter(o => o.driverId === user.id && isOrderActiveOrToday(o))
    .reverse();

  // Đơn mới chưa có tài xế nhận được tạo trong ngày hôm nay (không giữ đơn cũ qua ngày)
  const availableOrders = [...filteredOrders]
    .filter(
      o =>
        (!o.driverId || o.driverId === '' || o.driverId === 'unknown' || o.driverId === 'Chưa gán') &&
        o.status !== OrderStatus.DELIVERED &&
        o.status !== OrderStatus.CANCELED &&
        isTodayDate(o.createdAt, o.id)
    )
    .reverse();

  const rawActiveOrdersList = driverSubTab === 'MY_TASKS' ? myOrders : availableOrders;

  const activeOrdersList = rawActiveOrdersList.filter(o => {
    if (!driverSearch.trim()) return true;
    const q = driverSearch.toLowerCase().trim();
    return (
      (o.id || '').toLowerCase().includes(q) ||
      (o.customerName || '').toLowerCase().includes(q) ||
      (o.customerPhone || '').toLowerCase().includes(q) ||
      (o.address || '').toLowerCase().includes(q) ||
      (o.routeId || '').toLowerCase().includes(q)
    );
  });

  // TÍNH TOÁN PHÂN TRANG & TUYẾN ĐANG CHẠY HÔM NAY CỦA TÀI XẾ
  void routeOverrideTick;
  const driverRouteState = computeDriverActiveRouteToday({
    driverId: user.id,
    driverName: user.fullName,
    driverUsername: user.username,
    orders: filteredOrders,
    shiftReports: driverShifts
  });
  const currentRouteOrderCount = myOrders.filter(
    (o) => (o.routeId || '').trim().toLowerCase() === driverRouteState.currentRouteName.toLowerCase()
  ).length;

  const totalPages = Math.ceil(activeOrdersList.length / ORDERS_PER_PAGE);
  const startIndex = (currentPage - 1) * ORDERS_PER_PAGE;
  const currentOrders = activeOrdersList.slice(startIndex, startIndex + ORDERS_PER_PAGE);

  const renderDriverContent = () => {
    if (view === 'CREATE') {
      return (
        <CreateOrderForm
          onSubmit={handleCreateOrder}
          onCancel={() => setView('LIST')}
          currentUser={user}
        />
      );
    }

    if (view === 'DELIVERY' && activeOrder) {
      return (
        <DeliveryFlow
          order={activeOrder}
          allOrders={filteredOrders}
          shiftReports={driverShifts}
          onOrderUpdate={handleOrderUpdate}
          onDelete={handleDeleteOrder}
          onBack={() => {
            setActiveOrder(null);
            setView('LIST');
            // Làm mới ngay để đơn vừa bị tài xế khác nhận / vừa cập nhật hiển thị đúng
            refreshData(true);
          }}
        />
      );
    }

    return (
      <>
        {/* Header */}
        <div className="bg-white safe-top-header px-4 pb-3.5 z-10 flex-none border-b border-slate-200/80">
          <div className="flex items-center justify-between">
            <div>
              <h1 className="text-lg font-bold text-blue-600 tracking-tight">Giao Hàng Tikovia</h1>
              <div className="text-xs text-slate-500 font-medium">Xin chào, {user.fullName}</div>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setView('CREATE')}
                className="text-xs font-semibold bg-blue-600 text-white px-3.5 py-2 rounded-full hover:bg-blue-700 shadow-sm transition-colors active:scale-95 flex items-center gap-1.5"
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" /></svg>
                Tạo đơn
              </button>
              <button
                onClick={handleLogout}
                className="p-2 bg-slate-50 text-red-600 rounded-full hover:bg-red-50 transition-colors border border-slate-200"
                title="Đăng xuất"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" /></svg>
              </button>
            </div>
          </div>
        </div>

        {/* Driver 2-Tab Segmented Control Bar */}
        {view === 'LIST' && (
          <div className="px-4 py-2.5 bg-white border-b border-slate-200/80 space-y-2.5 flex-none">
            <div className="flex gap-2 bg-slate-100 p-1 rounded-xl">
              <button
                onClick={() => { setDriverSubTab('MY_TASKS'); setCurrentPage(1); }}
                className={`flex-1 py-2 rounded-lg text-xs font-semibold transition-all tabular-nums ${
                  driverSubTab === 'MY_TASKS' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Nhiệm vụ của tôi ({myOrders.length})
              </button>
              <button
                onClick={() => { setDriverSubTab('AVAILABLE'); setCurrentPage(1); }}
                className={`flex-1 py-2 rounded-lg text-xs font-semibold transition-all relative tabular-nums ${
                  driverSubTab === 'AVAILABLE' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Đơn chưa gán ({availableOrders.length})
                {availableOrders.length > 0 && (
                  <span className="ml-1.5 inline-flex items-center justify-center bg-red-600 text-white text-[11px] font-bold px-1.5 py-0.5 rounded-full leading-none">
                    {availableOrders.length}
                  </span>
                )}
              </button>
            </div>
            <div className="relative">
              <input
                type="text"
                value={driverSearch}
                onChange={e => { setDriverSearch(e.target.value); setCurrentPage(1); }}
                placeholder="Tìm tên khách, SĐT, địa chỉ, tuyến..."
                className="w-full text-sm pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl outline-none focus:bg-white focus:border-blue-500 transition-colors"
              />
              <svg className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
            </div>
          </div>
        )}

        {/* List View */}
        <div className="flex-1 overflow-y-auto no-scrollbar relative bg-slate-50">
          {view === 'LIST' && (
            <div className="p-4 space-y-4 pb-24">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <h2 className="font-semibold text-slate-700 text-sm">
                    {driverSubTab === 'MY_TASKS' ? 'Nhiệm vụ của tôi' : 'Đơn mới chờ nhận'}
                  </h2>
                  {wakeLockRef.current && (
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                      <span className="w-1.5 h-1.5 bg-emerald-500 rounded-full"></span>
                      Giữ sáng màn hình
                    </span>
                  )}
                </div>
                <button onClick={() => refreshData(false)} className="text-blue-600 hover:text-blue-700 text-xs font-semibold">Làm mới</button>
              </div>

              {driverSubTab === 'AVAILABLE' && (
                <div className="bg-blue-50/80 border border-blue-200/80 rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2">
                  <div className="text-xs text-slate-700">
                    Đơn nhận mới sẽ vào:{' '}
                    <span className="font-bold text-blue-700">{driverRouteState.currentRouteName}</span>
                    {currentRouteOrderCount > 0 && (
                      <span className="text-slate-500"> ({currentRouteOrderCount} đơn)</span>
                    )}
                  </div>
                  {currentRouteOrderCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setDriverPreferredRouteNumToday(user.id, driverRouteState.nextStepRouteNum);
                        setRouteOverrideTick((t) => t + 1);
                      }}
                      className="text-[11px] font-bold bg-white hover:bg-blue-100 text-blue-700 border border-blue-200 px-2.5 py-1 rounded-full shrink-0 transition-colors"
                    >
                      + Sang {driverRouteState.nextStepRouteName}
                    </button>
                  )}
                </div>
              )}

              {currentOrders.length > 0 ? (
                <>
                  {driverSubTab === 'AVAILABLE' ? (
                    <div className="space-y-3">
                      {currentOrders.map((order) => {
                        const actualCOD = getOrderActualCOD(order);
                        return (
                          <div
                            key={order.id}
                            onClick={() => handleSelectOrder(order)}
                            className="bg-white p-4 rounded-2xl border border-slate-200/80 hover:border-blue-300 transition-colors cursor-pointer relative overflow-hidden active:bg-slate-50"
                          >
                            <div className="flex justify-between items-start gap-2 mb-2">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="w-2 h-2 rounded-full bg-slate-400"></span>
                                <span className="font-mono text-[11px] text-slate-500 bg-slate-100 px-2 py-0.5 rounded-md">{order.id}</span>
                              </div>
                              <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full border shrink-0 text-blue-700 bg-blue-50 border-blue-200">
                                Chờ nhận
                              </span>
                            </div>
                            <h3 className="font-bold text-slate-900 text-base leading-snug mb-1">{order.customerName}</h3>
                            {order.customerPhone && (
                              <div className="text-xs font-semibold text-blue-600 tabular-nums mb-1">{order.customerPhone}</div>
                            )}
                            <div className="flex items-start gap-1.5 text-slate-600 text-sm mb-3.5">
                              <svg className="w-4 h-4 flex-none mt-0.5 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
                              <p className="line-clamp-2 leading-snug">{order.address}</p>
                            </div>
                            <div className="flex justify-between items-center pt-3 border-t border-slate-100 tabular-nums">
                              <div className="flex flex-col">
                                <span className="text-[11px] text-slate-500 font-medium">Giá trị đơn</span>
                                <span className="font-bold text-slate-900 text-base">{(order.orderValue || 0).toLocaleString()} <span className="text-xs font-normal text-slate-500">đ</span></span>
                              </div>
                              <div className="flex flex-col items-end">
                                <span className="text-[11px] text-slate-500 font-medium">Thực nhận</span>
                                <span className={`font-bold text-base ${actualCOD !== null ? 'text-emerald-600' : 'text-slate-400'}`}>
                                  {actualCOD !== null ? actualCOD.toLocaleString() : '-'} <span className="text-xs font-normal">đ</span>
                                </span>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                  Object.entries(
                    currentOrders.reduce((acc, order) => {
                      const rawR = (order.routeId || '').trim();
                      const rId = rawR || driverRouteState.currentRouteName || 'Tuyến 1';
                      if (!acc[rId]) acc[rId] = [];
                      acc[rId].push(order);
                      return acc;
                    }, {} as Record<string, Order[]>)
                  )
                    .sort(([a], [b]) => compareRouteNames(a, b))
                    .map(([routeId, routeOrders]) => {
                      const isCollapsed = Boolean(collapsedRoutes[routeId]);
                      return (
                    <div key={routeId} className="mb-5">
                      <button
                        type="button"
                        onClick={() =>
                          setCollapsedRoutes((prev) => ({ ...prev, [routeId]: !prev[routeId] }))
                        }
                        className="w-full flex items-center justify-between mb-3 bg-white hover:bg-slate-50 px-3.5 py-2.5 rounded-xl border border-slate-200/80 transition-colors"
                      >
                        <div className="flex items-center gap-2">
                          <div className="w-2 h-2 bg-blue-600 rounded-full"></div>
                          <h3 className="font-bold text-slate-800 text-sm">{routeId}</h3>
                        </div>
                        <div className="flex items-center gap-2 tabular-nums">
                          <span className="text-xs font-semibold bg-emerald-50 text-emerald-700 px-2.5 py-1 rounded-lg border border-emerald-200/80">
                            {routeOrders.reduce((sum, o) => {
                              // Đơn hủy không tính tiền; đơn đã giao tính số thực thu; đơn chưa giao tính số cần thu
                              if (o.status === OrderStatus.CANCELED) return sum;
                              if (o.status === OrderStatus.DELIVERED) return sum + (getOrderActualCOD(o) ?? o.orderValue ?? 0);
                              return sum + (o.orderValue ?? 0);
                            }, 0).toLocaleString()}đ
                          </span>
                          <span className="text-xs font-semibold bg-blue-50 text-blue-700 px-2.5 py-1 rounded-lg border border-blue-200/80">{routeOrders.length} đơn</span>
                          <svg
                            className={`w-4 h-4 text-slate-400 transition-transform ${isCollapsed ? '' : 'rotate-180'}`}
                            fill="none"
                            stroke="currentColor"
                            viewBox="0 0 24 24"
                          >
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                          </svg>
                        </div>
                      </button>
                      {!isCollapsed && (
                      <div className="space-y-3">
                        {routeOrders.map((order) => {
                          const actualCOD = getOrderActualCOD(order);
                          const isCarryOver = !isTodayDate(order.createdAt);

                          return (
                            <div
                              key={order.id}
                              onClick={() => handleSelectOrder(order)}
                              className={`bg-white p-4 rounded-2xl border border-slate-200/80 hover:border-blue-300 transition-colors cursor-pointer relative overflow-hidden active:bg-slate-50
                                ${order.status === OrderStatus.DELIVERED ? 'opacity-65' : ''}
                              `}
                            >
                              <div>
                                <div className="flex justify-between items-start gap-2 mb-2">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span className={`w-2 h-2 rounded-full ${
                                      order.status === OrderStatus.DELIVERED ? 'bg-emerald-500' :
                                      order.status === OrderStatus.DELIVERING ? 'bg-blue-500' :
                                      order.status === OrderStatus.ARRIVED ? 'bg-purple-500' :
                                      order.status === OrderStatus.CANCELED ? 'bg-red-500' : 'bg-slate-400'
                                    }`}></span>
                                    <span className="font-mono text-[11px] text-slate-500 bg-slate-100 px-2 py-0.5 rounded-md">{order.id}</span>
                                    {isCarryOver && order.status !== OrderStatus.DELIVERED && order.status !== OrderStatus.CANCELED && (
                                      <span className="text-[11px] font-semibold bg-amber-50 text-amber-800 px-2 py-0.5 rounded-full border border-amber-200">
                                        Tồn ngày cũ
                                      </span>
                                    )}
                                    {order.cancelReason && order.status === OrderStatus.ASSIGNED && (
                                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold bg-orange-50 text-orange-700 px-2 py-0.5 rounded-full border border-orange-200">
                                        <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" /></svg>
                                        Hẹn giao lại
                                      </span>
                                    )}
                                    {order.isSettled && (
                                      <span className="text-[11px] font-semibold bg-emerald-50 text-emerald-700 px-2 py-0.5 rounded-full border border-emerald-200">
                                        Đã nộp ca
                                      </span>
                                    )}
                                  </div>
                                  <span className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border shrink-0 ${
                                    order.status === OrderStatus.DELIVERED ? 'text-emerald-700 bg-emerald-50 border-emerald-200' :
                                    order.status === OrderStatus.DELIVERING ? 'text-blue-700 bg-blue-50 border-blue-200' :
                                    order.status === OrderStatus.CANCELED ? 'text-red-700 bg-red-50 border-red-200' :
                                    'text-slate-600 bg-slate-100 border-slate-200'
                                  }`}>
                                    {statusLabels[order.status]}
                                  </span>
                                </div>
                                <h3 className="font-bold text-slate-900 text-base leading-snug mb-1">{order.customerName}</h3>
                                {order.customerPhone && (
                                  <div className="text-xs font-semibold text-blue-600 tabular-nums mb-1">{order.customerPhone}</div>
                                )}
                                <div className="flex items-start gap-1.5 text-slate-600 text-sm mb-3.5">
                                  <svg className="w-4 h-4 flex-none mt-0.5 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
                                  <p className="line-clamp-2 leading-snug">{order.address}</p>
                                </div>

                                <div className="flex justify-between items-center pt-3 border-t border-slate-100 tabular-nums">
                                  <div className="flex flex-col">
                                    <span className="text-[11px] text-slate-500 font-medium">Giá trị đơn</span>
                                    <span className="font-bold text-slate-900 text-base">{(order.orderValue || 0).toLocaleString()} <span className="text-xs font-normal text-slate-500">đ</span></span>
                                  </div>
                                  <div className="flex flex-col items-end">
                                    <span className="text-[11px] text-slate-500 font-medium">Thực nhận</span>
                                    <span className={`font-bold text-base ${actualCOD !== null ? 'text-emerald-600' : 'text-slate-400'}`}>
                                      {actualCOD !== null ? actualCOD.toLocaleString() : '-'} <span className="text-xs font-normal">đ</span>
                                    </span>
                                  </div>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                      )}
                    </div>
                      );
                    })
                  )}

                  {/* THANH ĐIỀU HƯỚNG PHÂN TRANG */}
                  {totalPages > 1 && (
                    <div className="flex justify-center items-center gap-4 mt-6">
                      <button
                        onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                        disabled={currentPage === 1}
                        className={`p-2 rounded-full transition-colors ${currentPage === 1 ? 'text-gray-300 bg-gray-100' : 'text-blue-600 bg-blue-50 hover:bg-blue-100 active:scale-95'}`}
                      >
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M15 19l-7-7 7-7" /></svg>
                      </button>

                      <span className="text-xs font-bold text-gray-500 bg-white px-3 py-1.5 rounded-lg border border-gray-200">
                        Trang {currentPage} / {totalPages}
                      </span>

                      <button
                        onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                        disabled={currentPage === totalPages}
                        className={`p-2 rounded-full transition-colors ${currentPage === totalPages ? 'text-gray-300 bg-gray-100' : 'text-blue-600 bg-blue-50 hover:bg-blue-100 active:scale-95'}`}
                      >
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 5l7 7-7 7" /></svg>
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <div className="flex flex-col items-center justify-center py-20 px-6 text-center">
                  <div className="w-20 h-20 bg-white rounded-3xl flex items-center justify-center mb-6 shadow-sm border border-gray-100">
                    <svg className="w-10 h-10 text-gray-200" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" /></svg>
                  </div>
                  <p className="text-gray-400 font-medium">
                    {driverSubTab === 'MY_TASKS' ? 'Chưa có đơn hàng nào trong nhiệm vụ của bạn' : 'Không có đơn hàng mới nào chờ nhận'}
                  </p>
                </div>
              )}
            </div>
          )}

          {view === 'WALLET' && <CODReport orders={myOrders} onSubmitted={() => refreshData(true)} />}
        </div>

        {/* Bottom Bar */}
        <div className="bg-white border-t border-slate-200/80 flex justify-around items-center px-3 pt-2.5 pb-safe z-20 flex-none">
          <button onClick={() => setView('LIST')} className={`flex-1 flex flex-col items-center gap-1 transition-colors ${view === 'LIST' ? 'text-blue-600' : 'text-slate-400 hover:text-slate-600'}`}>
            <div className={`p-1.5 rounded-xl ${view === 'LIST' ? 'bg-blue-50' : ''}`}>
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" /></svg>
            </div>
            <span className="text-xs font-semibold">Nhiệm vụ</span>
          </button>
          <div className="flex-1 flex justify-center">
            <button
              className="w-13 h-13 p-3.5 -mt-8 bg-blue-600 hover:bg-blue-700 rounded-2xl text-white shadow-md flex items-center justify-center active:scale-95 transition-all border-4 border-white"
              onClick={() => {
                const active = myOrders.find(o => o.status === OrderStatus.DELIVERING || o.status === OrderStatus.ARRIVED);
                if (active) handleSelectOrder(active);
                else setView('LIST');
              }}
              aria-label="Mở đơn đang giao"
            >
              <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.25} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" /></svg>
            </button>
          </div>
          <button onClick={() => setView('WALLET')} className={`flex-1 flex flex-col items-center gap-1 transition-colors ${view === 'WALLET' ? 'text-blue-600' : 'text-slate-400 hover:text-slate-600'}`}>
            <div className={`p-1.5 rounded-xl ${view === 'WALLET' ? 'bg-blue-50' : ''}`}>
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2m2 4h10a2 2 0 002-2v-6a2 2 0 00-2-2H9a2 2 0 00-2 2v6a2 2 0 002 2zm7-5a2 2 0 11-4 0 2 2 0 014 0z" /></svg>
            </div>
            <span className="text-xs font-semibold">Ví tiền</span>
          </button>
        </div>
      </>
    );
  };

  return (
    <div className="min-h-screen bg-slate-100">
      <div className="flex flex-col h-screen bg-white max-w-md mx-auto sm:border-x sm:border-slate-200/90 overflow-hidden relative">
        {isLoading ? (
          <div className="flex flex-col items-center justify-center h-full">
            <div className="w-12 h-12 border-4 border-blue-600 border-t-transparent rounded-full animate-spin"></div>
          </div>
        ) : (
          renderDriverContent()
        )}
      </div>
    </div>
  );
};

export default App;
