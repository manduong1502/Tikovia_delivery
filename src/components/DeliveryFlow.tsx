import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  Order,
  OrderStatus,
  GeoLocation,
  PaymentMethod,
  ProofOfDelivery,
  UserRole,
  parseFlexibleDate,
  isPlaceholderCoord,
  normalizeVNPhone,
  getSmartMapSearchQuery,
  hasAssignedDriver,
  computeDriverActiveRouteToday,
  setDriverPreferredRouteNumToday,
  parseRouteNumber,
  isGenericRoutePlaceholder
} from '../types';
import { calculateDistance, getCurrentLocation } from '../services/geoService';
import { sendDriverLocation, removeDriverLocation } from '../services/trackingService';
import { updateOrder, claimOrderByDriver, updateOrderRoute } from '../services/mockDb';
import { getCurrentUser, getShiftReports } from '../services/authService';
import CameraCapture from './CameraCapture';
import MapTracker from './MapTracker';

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

interface DeliveryFlowProps {
  order: Order;
  allOrders?: Order[];
  shiftReports?: any[];
  onOrderUpdate: (order: Order) => void;
  onBack: () => void;
  onDelete: (orderId: string) => void;
}

const CHECKIN_RADIUS_METERS = 100;

const statusLabels: Record<OrderStatus, string> = {
  [OrderStatus.ASSIGNED]: 'Đã gán',
  [OrderStatus.DELIVERING]: 'Đang giao',
  [OrderStatus.ARRIVED]: 'Đã đến',
  [OrderStatus.DELIVERED]: 'Hoàn tất',
  [OrderStatus.CANCELED]: 'Đã hủy'
};

const paymentMethodLabels: Record<PaymentMethod, string> = {
  [PaymentMethod.CASH]: 'Tiền mặt',
  [PaymentMethod.TRANSFER]: 'Chuyển khoản',
  [PaymentMethod.QR]: 'Mã QR'
};

const ISSUE_PRESETS = [
  'Khách không nghe máy / Thuê bao',
  'Khách hẹn giao lại ca sau / ngày mai',
  'Sai địa chỉ / Không tìm thấy số nhà',
  'Khách từ chối nhận hàng'
];

const DeliveryFlow: React.FC<DeliveryFlowProps> = ({
  order,
  allOrders,
  shiftReports: propShiftReports,
  onOrderUpdate,
  onBack,
  onDelete
}) => {
  const currentUser = getCurrentUser();
  const isManager = currentUser?.role === UserRole.MANAGER;

  const [currentLocation, setCurrentLocation] = useState<GeoLocation | null>(null);
  const [distanceToTarget, setDistanceToTarget] = useState<number | null>(null);
  const [roadDistance, setRoadDistance] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showCamera, setShowCamera] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [hasLocationPermission, setHasLocationPermission] = useState<boolean | null>(null);

  // State chọn Tuyến giao hàng trực tiếp trong đơn
  const [localShiftReports, setLocalShiftReports] = useState<any[]>(propShiftReports || []);
  const [extraRouteMaxNum, setExtraRouteMaxNum] = useState<number>(0);
  const [selectedRoute, setSelectedRoute] = useState<string>('');
  const [isSavingRoute, setIsSavingRoute] = useState<boolean>(false);
  const [routeNotice, setRouteNotice] = useState<string>('');
  const routeSelectorRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (Array.isArray(propShiftReports) && propShiftReports.length > 0) {
      setLocalShiftReports(propShiftReports);
    } else {
      getShiftReports()
        .then((list) => {
          if (Array.isArray(list)) setLocalShiftReports(list);
        })
        .catch(() => {});
    }
  }, [propShiftReports]);

  const orderIsAssigned = hasAssignedDriver(order);
  const routeDriverId = orderIsAssigned ? order.driverId || currentUser?.id : currentUser?.id;
  const routeDriverName = orderIsAssigned ? order.driverName || currentUser?.fullName : currentUser?.fullName;
  const routeDriverUsername = !orderIsAssigned || order.driverId === currentUser?.id ? currentUser?.username : undefined;

  const routeState = useMemo(() => {
    return computeDriverActiveRouteToday({
      driverId: routeDriverId,
      driverName: routeDriverName,
      driverUsername: routeDriverUsername,
      orders: allOrders && allOrders.length > 0 ? allOrders : [order],
      shiftReports: localShiftReports,
      ignoreLocalOverride: Boolean(isManager && orderIsAssigned && order.driverId !== currentUser?.id)
    });
  }, [routeDriverId, routeDriverName, routeDriverUsername, allOrders, order, localShiftReports, isManager, orderIsAssigned, currentUser?.id]);

  // Tuyến hiệu lực của đơn: nếu chưa chọn hoặc tuyến cũ trên đơn đã bị chốt ca ( trong khi đơn này chưa chốt ) -> tự động lấy Tuyến đang chạy
  const effectiveOrderRoute = useMemo(() => {
    const raw = String(order.routeId || '').trim();
    if (order.isSettled) {
      return raw || 'Đã chốt ca';
    }
    if (raw && !isGenericRoutePlaceholder(raw) && !routeState.isRouteLocked(raw)) {
      const n = parseRouteNumber(raw);
      return n !== null ? `Tuyến ${n}` : raw;
    }
    return routeState.currentRouteName;
  }, [order.routeId, order.isSettled, routeState]);

  useEffect(() => {
    setSelectedRoute(effectiveOrderRoute);
  }, [order.id, effectiveOrderRoute]);

  // Nếu đơn ĐÃ thuộc về tài xế này nhưng trước đó quên chọn tuyến (hoặc tuyến cũ vừa bị chốt ca) -> tự động gắn vào Tuyến đang chạy ngay lập tức
  useEffect(() => {
    if (order.isSettled || order.status === OrderStatus.CANCELED) return;
    if (!orderIsAssigned) return;
    if (!isManager && currentUser?.id && order.driverId !== currentUser.id) return;

    const raw = String(order.routeId || '').trim();
    const needsAutoAttach =
      !raw || isGenericRoutePlaceholder(raw) || routeState.isRouteLocked(raw);

    if (needsAutoAttach && effectiveOrderRoute && raw !== effectiveOrderRoute) {
      updateOrderRoute(order.id, effectiveOrderRoute)
        .then((saved) => {
          onOrderUpdate(saved);
        })
        .catch(() => {});
    }
  }, [
    order.id,
    order.routeId,
    order.isSettled,
    order.status,
    order.driverId,
    orderIsAssigned,
    isManager,
    currentUser?.id,
    effectiveOrderRoute,
    routeState
  ]);

  const selectableRouteOptions = useMemo(() => {
    const base = [...routeState.selectableRouteNames];
    let maxShown = 0;
    base.forEach((r) => {
      const n = parseRouteNumber(r);
      if (n !== null && n > maxShown) maxShown = n;
    });
    const selNum = parseRouteNumber(selectedRoute);
    const targetUpper = Math.max(maxShown, extraRouteMaxNum, selNum || 0);
    for (let n = 1; n <= targetUpper; n++) {
      const label = `Tuyến ${n}`;
      if (!routeState.isRouteLocked(label) && !base.includes(label)) {
        base.push(label);
      }
    }
    if (
      selectedRoute &&
      !isGenericRoutePlaceholder(selectedRoute) &&
      !routeState.isRouteLocked(selectedRoute) &&
      !base.includes(selectedRoute)
    ) {
      base.push(selectedRoute);
    }
    return base;
  }, [routeState, extraRouteMaxNum, selectedRoute]);

  const nextPlusRouteNum = useMemo(() => {
    let m = routeState.closedFloor;
    selectableRouteOptions.forEach((r) => {
      const n = parseRouteNumber(r);
      if (n !== null && n > m) m = n;
    });
    let candidate = m + 1;
    while (routeState.isRouteLocked(`Tuyến ${candidate}`)) {
      candidate += 1;
    }
    return candidate;
  }, [routeState, selectableRouteOptions]);

  const handleChooseRoute = async (targetRoute: string) => {
    if (order.isSettled) return;
    if (routeState.isRouteLocked(targetRoute)) {
      setRouteNotice(`${targetRoute} đã nộp chốt ca nên đã khóa, không thể gắn đơn vào tuyến này.`);
      return;
    }

    setSelectedRoute(targetRoute);
    const chosenNum = parseRouteNumber(targetRoute);
    if (chosenNum !== null && currentUser?.role === UserRole.DRIVER && routeDriverId) {
      setDriverPreferredRouteNumToday(routeDriverId, chosenNum);
    }

    // Nếu đơn đã được nhận rồi thì lưu đổi Tuyến ngay lên máy chủ; nếu đơn chưa nhận thì sẽ gắn ngay khi bấm "Nhận đơn hàng này"
    if (orderIsAssigned) {
      setIsSavingRoute(true);
      setRouteNotice('');
      try {
        const saved = await updateOrderRoute(order.id, targetRoute);
        onOrderUpdate(saved);
        setRouteNotice(`Đã gắn đơn vào ${saved.routeId || targetRoute}`);
        setTimeout(() => setRouteNotice(''), 2500);
      } catch (err: any) {
        setRouteNotice(err?.message || 'Không thể đổi tuyến cho đơn hàng.');
      } finally {
        setIsSavingRoute(false);
      }
    } else {
      setRouteNotice(`Khi bấm Nhận đơn sẽ gắn vào ${targetRoute}`);
    }
  };

  // Modal báo sự cố / giao thất bại
  const [showIssueModal, setShowIssueModal] = useState(false);
  const [issueReason, setIssueReason] = useState(ISSUE_PRESETS[0]);
  const [customIssueNote, setCustomIssueNote] = useState('');

  // Wake Lock Ref
  const wakeLockRef = useRef<any>(null);

  // COD State
  const [collectedAmount, setCollectedAmount] = useState<string>(
    (order.orderValue || 0).toLocaleString('en-US')
  );
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(
    (order.paymentMethod as PaymentMethod) || PaymentMethod.CASH
  );

  // --- LOGIC 1: GIỮ MÀN HÌNH LUÔN SÁNG (WAKE LOCK) ---
  useEffect(() => {
    const requestWakeLock = async () => {
      if ('wakeLock' in navigator && order.status === OrderStatus.DELIVERING) {
        try {
          wakeLockRef.current = await (navigator as any).wakeLock.request('screen');
        } catch {}
      }
    };

    const releaseWakeLock = async () => {
      if (wakeLockRef.current) {
        try {
          await wakeLockRef.current.release();
          wakeLockRef.current = null;
        } catch {}
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && order.status === OrderStatus.DELIVERING) {
        requestWakeLock();
      }
    };

    if (order.status === OrderStatus.DELIVERING) {
      requestWakeLock();
      document.addEventListener('visibilitychange', handleVisibilityChange);
    } else {
      releaseWakeLock();
    }

    return () => {
      releaseWakeLock();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [order.status]);

  // --- LOGIC 2: REALTIME GPS TRACKING ---
  useEffect(() => {
    let watchId: number;

    const handlePositionUpdate = (lat: number, lng: number, accuracy: number) => {
      const newLoc = {
        lat,
        lng,
        timestamp: Date.now(),
        accuracy
      };
      setCurrentLocation(newLoc);
      setHasLocationPermission(true);

      if (order.status === OrderStatus.DELIVERING) {
        sendDriverLocation(order.driverId || currentUser?.id || 'unknown', {
          name: order.driverName || currentUser?.fullName || 'Tài xế',
          lat,
          lng,
          orderId: order.id
        });
      }

      if (
        !order.location ||
        !order.location.lat ||
        !order.location.lng ||
        isPlaceholderCoord(order.location.lat, order.location.lng)
      ) {
        setDistanceToTarget(null);
        return;
      }

      const dist = calculateDistance(newLoc.lat, newLoc.lng, order.location.lat, order.location.lng);
      setDistanceToTarget(dist);
    };

    const initLocationTracking = async () => {
      if (order.status !== OrderStatus.DELIVERING) {
        setHasLocationPermission(true);
        return;
      }

      try {
        if (!currentLocation) {
          const loc = await getCurrentLocation();
          handlePositionUpdate(loc.lat, loc.lng, loc.accuracy || 10);
        }

        if (navigator.geolocation && order.status === OrderStatus.DELIVERING) {
          watchId = navigator.geolocation.watchPosition(
            (position) =>
              handlePositionUpdate(
                position.coords.latitude,
                position.coords.longitude,
                position.coords.accuracy
              ),
            (err) => {
              console.error('Watch position error:', err);
              setErrorMsg('Mất tín hiệu GPS, đang thử kết nối lại...');
            },
            { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 }
          );
        }
      } catch (error) {
        console.warn('Location Init failed', error);
        setHasLocationPermission(false);
      }
    };

    initLocationTracking();

    return () => {
      if (watchId) navigator.geolocation.clearWatch(watchId);
    };
  }, [order.status, order.location, order.driverId, order.driverName, order.id]);

  const handleClaimOrder = async () => {
    setIsProcessing(true);
    try {
      const targetRoute = selectedRoute || effectiveOrderRoute;
      const claimed = await claimOrderByDriver(
        order.id,
        currentUser?.id || 'driver-1',
        currentUser?.fullName || 'Tài xế',
        targetRoute
      );
      onOrderUpdate(claimed);
    } catch (error: any) {
      console.error('Lỗi khi nhận đơn:', error);
      alert(error.message || 'Không thể nhận đơn hàng này. Vui lòng thử lại!');
      if (error.status === 409) {
        onBack();
      }
    } finally {
      setIsProcessing(false);
    }
  };

  const handleStartDelivery = async () => {
    try {
      setIsProcessing(true);
      const loc = await getCurrentLocation();
      setHasLocationPermission(true);
      setCurrentLocation({
        lat: loc.lat,
        lng: loc.lng,
        timestamp: Date.now(),
        accuracy: loc.accuracy || 10
      });

      const updatedOrder: Order = {
        ...order,
        driverId: order.driverId || currentUser?.id,
        driverName: order.driverName || currentUser?.fullName,
        routeId: order.isSettled ? order.routeId : selectedRoute || effectiveOrderRoute,
        status: OrderStatus.DELIVERING,
        driverLocation: loc
      };

      onOrderUpdate(updatedOrder);
      updateOrder(updatedOrder).catch(console.error);
    } catch (e) {
      console.error('Lỗi cấp quyền vị trí khi bắt đầu giao:', e);
      setHasLocationPermission(false);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleCheckIn = async () => {
    setIsProcessing(true);
    setErrorMsg(null);
    try {
      const loc =
        currentLocation ||
        (await getCurrentLocation().catch(() => ({ lat: 0, lng: 0, timestamp: Date.now() })));

      if (
        order.location &&
        !isPlaceholderCoord(order.location.lat, order.location.lng) &&
        loc.lat !== 0
      ) {
        const dist = calculateDistance(loc.lat, loc.lng, order.location.lat, order.location.lng);
        if (dist > CHECKIN_RADIUS_METERS * 1.5) {
          const confirmFar = window.confirm(
            `Vị trí GPS hiện tại của bạn đang cách điểm giao khoảng ${Math.round(
              dist
            )}m.\n\nBạn vẫn muốn xác nhận "Đã đến" tại vị trí này?`
          );
          if (!confirmFar) {
            setIsProcessing(false);
            return;
          }
        }
      }

      const updatedOrder = {
        ...order,
        routeId: order.isSettled ? order.routeId : selectedRoute || effectiveOrderRoute,
        status: OrderStatus.ARRIVED
      };
      onOrderUpdate(updatedOrder);
      updateOrder(updatedOrder).catch((err) => console.error('Lỗi đồng bộ đã đến:', err));
    } catch {
      setErrorMsg('Lỗi hệ thống khi check-in.');
    } finally {
      setIsProcessing(false);
    }
  };

  const handlePhotoCaptured = async (
    imageData: string,
    addressStr: string,
    cachedLocation: GeoLocation | null
  ) => {
    setShowCamera(false);
    try {
      const loc =
        cachedLocation ||
        (currentLocation
          ? {
              lat: currentLocation.lat,
              lng: currentLocation.lng,
              timestamp: Date.now()
            }
          : { lat: 0, lng: 0, timestamp: Date.now() });

      const proof: ProofOfDelivery = {
        imageUrl: imageData,
        timestamp: Date.now(),
        location: loc,
        address: addressStr
      };

      const updatedOrder = { ...order, proofOfDelivery: proof };
      onOrderUpdate(updatedOrder);
    } catch {
      setErrorMsg('Lỗi quá trình xử lý ảnh.');
    }
  };

  const handleSubmitCOD = async () => {
    if (!order.proofOfDelivery) {
      setErrorMsg('Vui lòng chụp ảnh xác thực (POD) trước khi hoàn tất.');
      return;
    }

    const collected = parseInt(String(collectedAmount).replace(/\D/g, ''), 10);
    if (isNaN(collected)) {
      setErrorMsg('Số tiền thực thu không hợp lệ.');
      return;
    }

    // Thu lệch so với giá trị đơn (thu thiếu / khách trả thêm / gõ nhầm số 0) thì bắt xác nhận lại trước khi chốt tiền
    const expected = Number(order.orderValue) || 0;
    if (collected !== expected) {
      const diff = collected - expected;
      const msg =
        diff < 0
          ? `Số tiền thu (${collected.toLocaleString()}đ) THIẾU ${Math.abs(diff).toLocaleString()}đ so với giá trị đơn (${expected.toLocaleString()}đ).\nKhách còn nợ lại phần thiếu. Xác nhận hoàn tất?`
          : `Số tiền thu (${collected.toLocaleString()}đ) NHIỀU HƠN ${diff.toLocaleString()}đ so với giá trị đơn (${expected.toLocaleString()}đ).\nKiểm tra lại có gõ nhầm không. Xác nhận hoàn tất?`;
      if (!window.confirm(msg)) return;
    }

    if (order.driverId) removeDriverLocation(order.driverId);

    const deliveryTime = new Date(order.proofOfDelivery?.timestamp || Date.now());
    const formattedTime = deliveryTime.toLocaleString('vi-VN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric'
    });

    const currentHour = deliveryTime.getHours();
    const currentMinute = deliveryTime.getMinutes();
    const totalMinutes = currentHour * 60 + currentMinute;

    const SHIFT1_END = 12 * 60;
    const SHIFT2_END = 18 * 60;

    let overtimeMinutes = 0;
    if (totalMinutes > SHIFT2_END) {
      overtimeMinutes = totalMinutes - SHIFT2_END;
    } else if (totalMinutes > SHIFT1_END && totalMinutes < 14 * 60) {
      overtimeMinutes = totalMinutes - SHIFT1_END;
    }

    const overtimeStr = overtimeMinutes > 0 ? `${overtimeMinutes} phút` : '';

    const updatedOrder: Order = {
      ...order,
      routeId: order.isSettled ? order.routeId : selectedRoute || effectiveOrderRoute,
      status: OrderStatus.DELIVERED,
      codAmount: collected,
      paymentMethod,
      cancelReason: '',
      codTransaction: {
        amount: collected,
        method: paymentMethod,
        collectedAt: Date.now(),
        discrepancy: collected - (order.orderValue || 0)
      },
      completedAtFormatted: formattedTime,
      overtimeString: overtimeStr
    };

    onOrderUpdate(updatedOrder);
    updateOrder(updatedOrder).catch((e) => {
      console.error('Lỗi đồng bộ ngầm khi hoàn tất đơn:', e);
    });

    setTimeout(() => {
      onBack();
    }, 500);
  };

  const handleReportIssue = async (actionType: 'RESCHEDULE' | 'CANCEL') => {
    const finalReason = customIssueNote.trim()
      ? `${issueReason} (${customIssueNote.trim()})`
      : issueReason;
    const timeStr = new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
    const appendedNote = order.note
      ? `${order.note} | [${actionType === 'CANCEL' ? 'Hủy' : 'Hẹn lại'} ${timeStr}: ${finalReason}]`
      : `[${actionType === 'CANCEL' ? 'Hủy' : 'Hẹn lại'} ${timeStr}: ${finalReason}]`;

    if (order.driverId) removeDriverLocation(order.driverId);

    const updatedOrder: Order = {
      ...order,
      status: actionType === 'CANCEL' ? OrderStatus.CANCELED : OrderStatus.ASSIGNED,
      note: appendedNote,
      cancelReason: finalReason
    };

    setShowIssueModal(false);
    onOrderUpdate(updatedOrder);
    updateOrder(updatedOrder).catch(console.error);
    onBack();
  };

  const handleDelete = () => {
    if (window.confirm('Bạn có chắc chắn muốn xóa vĩnh viễn đơn hàng này?')) {
      setIsDeleting(true);
      onDelete(order.id);
    }
  };

  const openGoogleMaps = async () => {
    const hasPinnedCoords =
      order.location && !isPlaceholderCoord(order.location.lat, order.location.lng);
    const destinationParam = hasPinnedCoords
      ? `${order.location.lat},${order.location.lng}`
      : encodeURIComponent(getSmartMapSearchQuery(order));

    let currentLat = 0;
    let currentLng = 0;

    if (currentLocation) {
      currentLat = currentLocation.lat;
      currentLng = currentLocation.lng;
    } else {
      try {
        const loc = await getCurrentLocation();
        currentLat = loc.lat;
        currentLng = loc.lng;
      } catch {}
    }

    let mapUrl = `https://www.google.com/maps/dir/?api=1&destination=${destinationParam}&travelmode=driving`;
    if (currentLat && currentLng) {
      mapUrl += `&origin=${currentLat},${currentLng}`;
    }

    window.open(mapUrl, '_blank');
  };

  const handleShareLocation = async () => {
    if (!currentLocation) {
      alert('Chưa có vị trí GPS.');
      return;
    }

    const mapsLink = `https://www.google.com/maps/search/?api=1&query=${currentLocation.lat},${currentLocation.lng}`;
    const message = `[Tikovia] Tài xế đang giao đơn ${order.id}. Vị trí lúc ${new Date().toLocaleTimeString(
      'vi-VN'
    )}: ${mapsLink}`;

    if (navigator.share) {
      try {
        await navigator.share({
          title: `Vị trí giao hàng ${order.id}`,
          text: message,
          url: mapsLink
        });
        return;
      } catch {}
    }

    try {
      await navigator.clipboard.writeText(message);
      alert('Đã sao chép liên kết vị trí vào bộ nhớ tạm!');
    } catch {
      alert('Không thể sao chép. Vui lòng thử lại.');
    }
  };

  if (showCamera) {
    return <CameraCapture onCapture={handlePhotoCaptured} onCancel={() => setShowCamera(false)} />;
  }

  if (hasLocationPermission === null) {
    return (
      <div className="flex flex-col h-full bg-gray-50 items-center justify-center">
        <div className="w-10 h-10 border-4 border-blue-600 border-t-transparent rounded-full animate-spin mb-4"></div>
        <p className="text-gray-500 font-medium">Đang kiểm tra quyền định vị...</p>
      </div>
    );
  }

  if (hasLocationPermission === false) {
    return (
      <div className="flex flex-col h-full bg-white relative">
        <div className="bg-white safe-top-header px-4 pb-3.5 flex items-center justify-between sticky top-0 z-10 border-b border-slate-200/80 flex-none">
          <button onClick={onBack} className="text-slate-700 text-sm font-semibold px-4 py-1.5 bg-slate-100 rounded-full">
            Đóng
          </button>
          <h1 className="font-mono font-semibold text-sm text-slate-800">{order.id}</h1>
          <div className="w-8"></div>
        </div>
        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center">
          <div className="w-24 h-24 bg-red-50 rounded-full flex items-center justify-center mb-6">
            <svg className="w-12 h-12 text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z"
              />
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M15 11a3 3 0 11-6 0 3 3 0 016 0z"
              />
            </svg>
          </div>
          <h2 className="text-xl font-bold text-gray-900 mb-2">Truy cập vị trí bị từ chối</h2>
          <p className="text-gray-500 mb-8 text-sm">
            Để tiếp tục quá trình giao hàng, ứng dụng cần quyền truy cập vị trí (GPS) để chỉ đường và xác thực điểm giao. Vui lòng bật GPS và cấp quyền cho trình duyệt.
          </p>
          <div className="space-y-3 w-full max-w-xs">
            <button
              onClick={() => {
                setHasLocationPermission(null);
                getCurrentLocation()
                  .then((loc) => {
                    setCurrentLocation({
                      lat: loc.lat,
                      lng: loc.lng,
                      timestamp: Date.now(),
                      accuracy: loc.accuracy || 10
                    });
                    setHasLocationPermission(true);
                  })
                  .catch(() => {
                    setHasLocationPermission(false);
                  });
              }}
              className="w-full bg-blue-600 hover:bg-blue-700 text-white font-bold py-3.5 rounded-xl shadow-lg transition-all active:scale-95 flex items-center justify-center gap-2"
            >
              Kiểm tra lại quyền GPS
            </button>
            <button
              onClick={onBack}
              className="w-full bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold py-3.5 rounded-xl transition-all active:scale-95"
            >
              Quay lại danh sách
            </button>
          </div>
        </div>
      </div>
    );
  }

  const createdDateObj = parseFlexibleDate(order.createdAt, order.id);

  return (
    <div className="flex flex-col h-full bg-gray-50 relative">
      {/* Header */}
      <div className="bg-white safe-top-header px-4 pb-3.5 flex items-center justify-between sticky top-0 z-10 border-b border-slate-200/80">
        <button
          onClick={onBack}
          className="px-3.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-sm rounded-full transition-colors"
        >
          Quay lại
        </button>
        <h1 className="font-semibold text-slate-800 text-xs font-mono">{order.id}</h1>
        <div className="flex items-center gap-1.5">
          {order.status !== OrderStatus.DELIVERED && order.status !== OrderStatus.CANCELED && (
            <button
              onClick={() => setShowIssueModal(true)}
              className="px-3 py-1.5 text-xs font-bold text-amber-700 bg-amber-50 border border-amber-200 rounded-full hover:bg-amber-100 transition-colors"
            >
              Báo sự cố
            </button>
          )}
          {isManager && (
            <button
              onClick={handleDelete}
              disabled={isDeleting}
              className="p-2 text-red-500 bg-red-50 rounded-full transition-colors disabled:opacity-50"
              title="Xóa đơn hàng"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                />
              </svg>
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-5 pb-12">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span
              className={`px-2.5 py-1 rounded-full text-xs font-bold ${
                order.status === OrderStatus.DELIVERED
                  ? 'bg-green-100 text-green-700'
                  : order.status === OrderStatus.ARRIVED
                  ? 'bg-purple-100 text-purple-700'
                  : order.status === OrderStatus.CANCELED
                  ? 'bg-red-100 text-red-700'
                  : 'bg-blue-100 text-blue-700'
              }`}
            >
              {statusLabels[order.status]}
            </span>
            {order.isSettled ? (
              <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 inline-flex items-center gap-1">
                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                </svg>
                {effectiveOrderRoute} • Đã chốt
              </span>
            ) : order.status !== OrderStatus.CANCELED ? (
              <button
                type="button"
                onClick={() => routeSelectorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
                className="px-2.5 py-1 rounded-full text-xs font-bold bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 inline-flex items-center gap-1 transition-colors"
              >
                {selectedRoute || effectiveOrderRoute}
                <span className="text-[10px] font-semibold text-indigo-500">• Đổi tuyến</span>
              </button>
            ) : (
              order.routeId && (
                <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-indigo-50 text-indigo-700 border border-indigo-100">
                  {order.routeId}
                </span>
              )
            )}
          </div>
          <span className="text-gray-400 text-xs">
            {createdDateObj ? createdDateObj.toLocaleString('vi-VN') : ''}
          </span>
        </div>

        {/* Customer Info */}
        {(() => {
          const effectivePhone = normalizeVNPhone(
            order.customerPhone,
            `${order.customerName || ''} ${order.address || ''}`
          );
          return (
            <div className="bg-white p-4 rounded-xl shadow-sm border border-slate-200/80">
              <h3 className="text-slate-400 text-xs font-semibold mb-1.5">Khách hàng</h3>
              <p className="text-lg font-bold text-slate-900">{order.customerName}</p>
              {effectivePhone && (
                <p className="text-blue-600 font-bold tabular-nums text-base my-1">{effectivePhone}</p>
              )}
              <p className="text-slate-600 text-sm leading-relaxed">{order.address}</p>

              <div className="grid grid-cols-2 gap-2.5 mt-4">
                {effectivePhone ? (
                  <a
                    href={`tel:${effectivePhone}`}
                    className="bg-emerald-600 hover:bg-emerald-700 text-white py-2.5 rounded-xl font-bold text-sm shadow-sm transition-all flex items-center justify-center gap-1.5 active:scale-95"
                  >
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z"
                      />
                    </svg>
                    Gọi khách
                  </a>
                ) : (
                  <button
                    disabled
                    className="bg-slate-100 text-slate-400 py-2.5 rounded-xl font-bold text-sm cursor-not-allowed"
                  >
                    Chưa có SĐT
                  </button>
                )}
                <button
                  onClick={() => {
                    if (effectivePhone) {
                      navigator.clipboard.writeText(effectivePhone);
                      alert('Đã chép số điện thoại!');
                    } else {
                      alert('Không có số điện thoại để chép.');
                    }
                  }}
                  className="bg-blue-50 hover:bg-blue-100 py-2.5 rounded-xl text-blue-700 font-bold text-sm border border-blue-200 transition-colors flex items-center justify-center gap-1.5 active:scale-95"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
                    />
                  </svg>
                  Copy SĐT
                </button>
              </div>
            </div>
          );
        })()}

        {/* Order Value, Items & Note */}
        <div className="bg-white p-4 rounded-xl shadow-sm border border-gray-100 space-y-3">
          <div className="flex justify-between items-center pb-3 border-b border-gray-100">
            <span className="text-gray-600 font-semibold text-sm">Tổng tiền thu (COD)</span>
            <span className="text-xl font-extrabold text-blue-600">
              {(order.orderValue || 0).toLocaleString()} đ
            </span>
          </div>

          <div>
            <span className="text-gray-400 text-xs uppercase font-bold block mb-1">
              Hàng hóa ({order.items?.length || 0})
            </span>
            {order.items && order.items.length > 0 ? (
              <ul className="list-disc pl-5 text-sm text-gray-700 font-medium space-y-0.5">
                {order.items.map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ul>
            ) : (
              <p className="text-gray-400 text-xs italic">Không có mô tả chi tiết mặt hàng</p>
            )}
          </div>

          <div className="pt-2 border-t border-gray-100">
            <span className="text-gray-400 text-xs uppercase font-bold mb-1 block">Ghi chú</span>
            <div
              className={`p-3 rounded-lg text-sm border ${
                order.note
                  ? 'bg-yellow-50 text-gray-800 border-yellow-200 font-medium'
                  : 'bg-gray-50 text-gray-400 italic border-gray-100'
              }`}
            >
              {order.note || 'Không có ghi chú'}
            </div>
          </div>

          {order.orderImage && (
            <div className="pt-2 border-t border-gray-100">
              <span className="text-gray-400 text-xs uppercase font-bold mb-1.5 block">Ảnh hóa đơn / kiện hàng</span>
              <a href={getDirectDriveUrl(order.orderImage)} target="_blank" rel="noopener noreferrer">
                <img
                  src={getDirectDriveUrl(order.orderImage)}
                  alt="Order Bill"
                  className="w-full max-h-44 object-contain rounded-lg border border-gray-200 bg-gray-900"
                />
              </a>
            </div>
          )}
        </div>

        {/* Map Visualization */}
        {(order.status === OrderStatus.DELIVERING || order.status === OrderStatus.ASSIGNED) && (() => {
          const hasRealTargetCoords = Boolean(
            order.location && !isPlaceholderCoord(order.location.lat, order.location.lng)
          );
          return (
            <div className="space-y-2">
              <h3 className="text-gray-500 text-xs uppercase font-bold">Bản đồ di chuyển</h3>

              {!hasRealTargetCoords ? (
                <div className="bg-slate-50 rounded-xl p-4 border border-slate-200 text-center space-y-1">
                  <p className="text-xs font-semibold text-slate-700">
                    Đơn chưa ghim sẵn tọa độ trên bản đồ
                  </p>
                  <p className="text-xs text-slate-500">
                    Bấm nút <b>Chỉ đường Google Maps</b> bên dưới để tự tìm đúng địa chỉ tại Đà Nẵng.
                  </p>
                </div>
              ) : currentLocation ? (
                <MapTracker
                  currentLocation={currentLocation}
                  targetLocation={order.location}
                  checkInRadius={CHECKIN_RADIUS_METERS}
                  onDistanceChange={(meters) => setRoadDistance(meters)}
                />
              ) : order.status === OrderStatus.ASSIGNED ? (
                <div className="h-44 bg-gray-50 rounded-xl flex items-center justify-center border border-gray-200 shadow-inner">
                  <div className="flex flex-col items-center gap-2 text-gray-500 px-4 text-center">
                    <svg className="w-8 h-8 opacity-50" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z"
                      />
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M15 11a3 3 0 11-6 0 3 3 0 016 0z"
                      />
                    </svg>
                    <span className="text-xs font-medium">
                      Bản đồ GPS sẽ kích hoạt khi bạn nhấn "Bắt đầu giao"
                    </span>
                  </div>
                </div>
              ) : (
                <div className="h-44 bg-gray-50 rounded-xl flex items-center justify-center border border-gray-200 shadow-inner">
                  <div className="flex flex-col items-center gap-3 text-blue-500">
                    <div className="w-8 h-8 border-4 border-blue-500 border-t-transparent rounded-full animate-spin"></div>
                    <span className="text-sm font-medium animate-pulse">Đang định vị GPS...</span>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2 mt-2">
                <button
                  onClick={openGoogleMaps}
                  className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-3 rounded-xl text-sm font-bold flex items-center justify-center gap-1.5 shadow active:scale-95 transition-all"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z"
                    />
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M15 11a3 3 0 11-6 0 3 3 0 016 0z"
                    />
                  </svg>
                  Chỉ đường Google Maps
                </button>
                <button
                  onClick={handleShareLocation}
                  className="bg-indigo-50 hover:bg-indigo-100 text-indigo-700 px-4 py-3 rounded-xl text-sm font-bold flex items-center justify-center gap-1.5 shadow-sm active:scale-95 transition-all border border-indigo-200"
                >
                  Gửi vị trí hiện tại
                </button>
              </div>

              {hasRealTargetCoords && (
                <div className="flex items-center justify-between bg-blue-50 px-3 py-2 rounded-lg border border-blue-100 mt-2">
                  <span className="text-blue-800 font-medium text-xs uppercase">Khoảng cách dự kiến</span>
                  <span className="text-blue-900 font-bold text-sm tabular-nums">
                    {roadDistance !== null
                      ? `${(roadDistance / 1000).toFixed(1)} km`
                      : distanceToTarget
                      ? `${(distanceToTarget / 1000).toFixed(1)} km`
                      : '...'}
                  </span>
                </div>
              )}
            </div>
          );
        })()}

        {/* Status Actions */}
        <div ref={routeSelectorRef} className="bg-white p-4 rounded-xl shadow-sm border border-gray-100 space-y-4">
          <h3 className="text-gray-400 text-xs uppercase font-bold">Quy trình giao hàng</h3>

          {/* Mục Chọn Tuyến giao hàng (tự gắn vào Tuyến đang chạy nếu quên; khóa cứng các Tuyến đã chốt ca) */}
          {order.isSettled ? (
            <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-emerald-800">
                <svg className="w-4 h-4 text-emerald-600 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                </svg>
                <span>
                  Đã nộp chốt ca ở <b>{effectiveOrderRoute}</b> (đã khóa tuyến)
                </span>
              </div>
            </div>
          ) : order.status !== OrderStatus.CANCELED ? (
            <div className="bg-slate-50 border border-slate-200/90 rounded-xl p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-700">Chọn tuyến giao hàng</span>
                <span className="text-[11px] font-semibold text-blue-600">
                  Đang chạy: {routeState.currentRouteName}
                </span>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {routeState.lockedRouteNames.map((lockedName) => (
                  <span
                    key={lockedName}
                    title="Tuyến này đã nộp chốt ca nên đã khóa, không thể gắn thêm đơn"
                    className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-slate-100 text-slate-400 border border-slate-200 inline-flex items-center gap-1 cursor-not-allowed select-none"
                  >
                    <svg className="w-3 h-3 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                    </svg>
                    {lockedName} (Đã chốt)
                  </span>
                ))}

                {selectableRouteOptions.map((rName) => {
                  const activeSelection = (selectedRoute || effectiveOrderRoute).toLowerCase() === rName.toLowerCase();
                  const isRunningDefault = rName.toLowerCase() === routeState.currentRouteName.toLowerCase();
                  return (
                    <button
                      key={rName}
                      type="button"
                      disabled={isSavingRoute || isProcessing}
                      onClick={() => handleChooseRoute(rName)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-all active:scale-95 ${
                        activeSelection
                          ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                          : 'bg-white text-slate-700 border-slate-200 hover:border-blue-300 hover:bg-blue-50/50'
                      }`}
                    >
                      {rName}
                      {isRunningDefault ? ' • Đang chạy' : ''}
                    </button>
                  );
                })}

                <button
                  type="button"
                  disabled={isSavingRoute || isProcessing}
                  onClick={() => {
                    const nextNum = nextPlusRouteNum;
                    setExtraRouteMaxNum(nextNum);
                    handleChooseRoute(`Tuyến ${nextNum}`);
                  }}
                  className="px-2.5 py-1.5 rounded-lg text-xs font-bold bg-blue-50 text-blue-700 border border-blue-200 hover:bg-blue-100 transition-colors active:scale-95"
                >
                  + Tuyến {nextPlusRouteNum}
                </button>
              </div>

              <p className={`text-[11px] leading-snug ${routeNotice ? 'text-emerald-700 font-semibold' : 'text-slate-500'}`}>
                {isSavingRoute
                  ? 'Đang lưu tuyến...'
                  : routeNotice ||
                    `Nếu quên chọn, đơn tự động gắn vào ${routeState.currentRouteName} cho đến khi nộp chốt ca tuyến đó.`}
              </p>
            </div>
          ) : null}

          {!order.driverId ||
          order.driverId === 'unknown' ||
          order.driverId === 'Chưa gán' ||
          order.driverId === '' ||
          order.driverId === '0' ? (
            <button
              onClick={handleClaimOrder}
              disabled={isProcessing}
              className={`w-full text-white font-bold py-4 rounded-xl shadow-lg transition-all active:scale-95 flex items-center justify-center gap-2 ${
                isProcessing ? 'bg-gray-400 cursor-not-allowed' : 'bg-green-600 hover:bg-green-700'
              }`}
            >
              Nhận đơn hàng này
            </button>
          ) : (
            <>
              {order.status === OrderStatus.ASSIGNED && (
                <button
                  onClick={handleStartDelivery}
                  disabled={isProcessing}
                  className={`w-full text-white font-bold py-4 rounded-xl shadow-lg transition-all active:scale-95 flex items-center justify-center gap-2 ${
                    isProcessing ? 'bg-gray-400 cursor-not-allowed' : 'bg-blue-600 hover:bg-blue-700'
                  }`}
                >
                  {isProcessing ? 'Đang kiểm tra định vị...' : 'Bắt đầu giao'}
                </button>
              )}

              {order.status === OrderStatus.DELIVERING && (
                <div className="space-y-3">
                  {errorMsg && (
                    <div className="bg-red-50 text-red-600 p-3 rounded-lg text-sm border border-red-100">
                      {errorMsg}
                    </div>
                  )}
                  <button
                    onClick={handleCheckIn}
                    disabled={isProcessing}
                    className={`w-full font-bold py-4 rounded-xl shadow-lg transition-all flex items-center justify-center gap-2 ${
                      isProcessing
                        ? 'bg-gray-300 text-gray-500'
                        : 'bg-indigo-600 hover:bg-indigo-700 text-white active:scale-95'
                    }`}
                  >
                    {isProcessing ? 'Đang xác thực...' : 'Xác nhận Đã đến điểm giao'}
                  </button>
                </div>
              )}

              {(order.status === OrderStatus.ARRIVED || order.status === OrderStatus.DELIVERED) && (
                <div className="space-y-3">
                  {order.proofOfDelivery ? (
                    <div className="relative rounded-xl overflow-hidden border border-gray-200">
                      <img
                        src={getDirectDriveUrl(order.proofOfDelivery.imageUrl)}
                        alt="POD"
                        className="w-full h-52 object-cover"
                      />
                      {order.status === OrderStatus.ARRIVED && (
                        <button
                          onClick={() => setShowCamera(true)}
                          className="absolute top-2 right-2 bg-black/70 hover:bg-black text-white text-xs font-bold px-3 py-1.5 rounded-full backdrop-blur-sm"
                        >
                          Chụp lại ảnh
                        </button>
                      )}
                      <div className="absolute bottom-0 left-0 right-0 bg-black/65 p-2.5 text-white text-xs">
                        {order.proofOfDelivery.address ? (
                          <div className="font-semibold leading-snug">{order.proofOfDelivery.address}</div>
                        ) : (
                          <div>
                            GPS: {order.proofOfDelivery.location?.lat?.toFixed(6)},{' '}
                            {order.proofOfDelivery.location?.lng?.toFixed(6)}
                          </div>
                        )}
                        <div className="mt-1 text-gray-300 text-[10px]">
                          {new Date(order.proofOfDelivery.timestamp || Date.now()).toLocaleString('vi-VN')}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <button
                      onClick={() => setShowCamera(true)}
                      className="w-full bg-gray-900 hover:bg-black text-white font-bold py-4 rounded-xl shadow-lg flex items-center justify-center gap-2 active:scale-95 transition-transform"
                    >
                      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth={2}
                          d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z"
                        />
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth={2}
                          d="M15 13a3 3 0 11-6 0 3 3 0 016 0z"
                        />
                      </svg>
                      Chụp ảnh xác nhận giao hàng (POD)
                    </button>
                  )}
                </div>
              )}

              {order.status === OrderStatus.ARRIVED && order.proofOfDelivery && (
                <div className="pt-4 border-t border-gray-100">
                  <h3 className="text-gray-900 font-bold mb-3">Thu tiền (COD)</h3>

                  <div className="mb-3 flex justify-between items-center bg-gray-50 p-3 rounded-lg">
                    <span className="text-xs font-bold text-gray-500 uppercase">Giá trị đơn</span>
                    <span className="text-base font-bold text-gray-900">
                      {(order.orderValue || 0).toLocaleString()} đ
                    </span>
                  </div>

                  <div className="mb-4">
                    <label className="block text-xs font-bold text-gray-600 uppercase mb-1">
                      Số tiền thực thu (VND)
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={collectedAmount}
                      onChange={(e) => {
                        const raw = e.target.value.replace(/\D/g, '');
                        setCollectedAmount(raw ? parseInt(raw, 10).toLocaleString('en-US') : '');
                      }}
                      className="w-full p-3 border border-gray-300 rounded-xl tabular-nums text-lg focus:ring-2 focus:ring-green-500 outline-none bg-white text-black font-bold"
                    />
                    <div className="flex gap-2 mt-2">
                      <button
                        type="button"
                        onClick={() => setCollectedAmount((order.orderValue || 0).toLocaleString('en-US'))}
                        className="flex-1 py-1.5 px-2.5 rounded-lg text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 active:scale-95 transition-transform tabular-nums"
                      >
                        Thu đủ ({(order.orderValue || 0).toLocaleString()}đ)
                      </button>
                      <button
                        type="button"
                        onClick={() => setCollectedAmount('0')}
                        className="flex-1 py-1.5 px-2.5 rounded-lg text-xs font-semibold bg-slate-100 text-slate-700 border border-slate-200 active:scale-95 transition-transform"
                      >
                        0đ (Công nợ / Đã TT)
                      </button>
                    </div>
                    {(() => {
                      const typed = parseInt(String(collectedAmount).replace(/\D/g, ''), 10);
                      if (isNaN(typed)) return null;
                      const diff = typed - (Number(order.orderValue) || 0);
                      if (diff === 0) return null;
                      return (
                        <p className={`mt-1.5 text-xs font-semibold tabular-nums ${diff < 0 ? 'text-red-600' : 'text-amber-700'}`}>
                          {diff < 0
                            ? `Thu thiếu ${Math.abs(diff).toLocaleString()}đ so với giá trị đơn`
                            : `Thu nhiều hơn ${diff.toLocaleString()}đ so với giá trị đơn`}
                        </p>
                      );
                    })()}
                  </div>

                  <div className="mb-5">
                    <label className="block text-xs font-bold text-gray-600 uppercase mb-2">
                      Hình thức thanh toán
                    </label>
                    <div className="grid grid-cols-3 gap-2">
                      {Object.values(PaymentMethod).map((method) => (
                        <button
                          key={method}
                          type="button"
                          onClick={() => setPaymentMethod(method)}
                          className={`py-2.5 px-1 rounded-xl text-xs font-bold border transition-all ${
                            paymentMethod === method
                              ? 'bg-green-50 border-green-500 text-green-700 shadow-sm'
                              : 'bg-white border-gray-200 text-gray-600'
                          }`}
                        >
                          {paymentMethodLabels[method]}
                        </button>
                      ))}
                    </div>
                  </div>

                  {errorMsg && <p className="text-red-500 text-sm mb-3 font-medium">{errorMsg}</p>}

                  <button
                    onClick={handleSubmitCOD}
                    disabled={isProcessing}
                    className={`w-full text-white font-bold py-4 rounded-xl shadow-lg flex items-center justify-center gap-2 transition-all ${
                      isProcessing
                        ? 'bg-gray-400 cursor-not-allowed text-gray-200 shadow-none'
                        : 'bg-green-600 hover:bg-green-700 active:scale-95'
                    }`}
                  >
                    {isProcessing ? 'Đang tải lên máy chủ...' : 'Xác nhận & Hoàn tất đơn'}
                  </button>
                </div>
              )}

              {order.status === OrderStatus.DELIVERED && (
                <div className="bg-green-50 p-4 rounded-xl text-center border border-green-100">
                  <h3 className="text-green-800 font-bold">Giao hàng thành công</h3>
                  <p className="text-green-600 text-xs mt-1">
                    Thực thu: {(order.codTransaction?.amount ?? order.codAmount ?? order.orderValue ?? 0).toLocaleString()} đ (
                    {paymentMethodLabels[(order.codTransaction?.method || order.paymentMethod || PaymentMethod.CASH) as PaymentMethod] || 'Tiền mặt'})
                  </p>
                  {order.completedAtFormatted && (
                    <p className="text-gray-400 text-[11px] mt-1">Hoàn thành: {order.completedAtFormatted}</p>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Modal Báo sự cố / Giao thất bại */}
      {showIssueModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm p-5 space-y-4">
            <div className="flex justify-between items-center border-b border-slate-100 pb-3">
              <h3 className="font-bold text-slate-900 text-base">Báo sự cố giao hàng</h3>
              <button onClick={() => setShowIssueModal(false)} className="p-1 text-slate-400 hover:text-slate-700 rounded-lg" aria-label="Đóng">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
              </button>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-bold text-gray-500 uppercase">Chọn lý do sự cố</label>
              {ISSUE_PRESETS.map((preset) => (
                <label
                  key={preset}
                  className={`flex items-center gap-2.5 p-2.5 rounded-xl border text-xs font-semibold cursor-pointer ${
                    issueReason === preset
                      ? 'border-amber-500 bg-amber-50 text-amber-900'
                      : 'border-gray-200 text-gray-700'
                  }`}
                >
                  <input
                    type="radio"
                    name="issuePreset"
                    checked={issueReason === preset}
                    onChange={() => setIssueReason(preset)}
                  />
                  {preset}
                </label>
              ))}
            </div>

            <div>
              <label className="block text-xs font-bold text-gray-500 uppercase mb-1">
                Ghi chú chi tiết (Tùy chọn)
              </label>
              <input
                type="text"
                value={customIssueNote}
                onChange={(e) => setCustomIssueNote(e.target.value)}
                placeholder="VD: Khách hẹn 15h chiều giao lại..."
                className="w-full p-2.5 border border-gray-300 rounded-xl text-sm outline-none focus:ring-2 focus:ring-amber-500"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5 pt-2">
              <button
                onClick={() => handleReportIssue('RESCHEDULE')}
                className="py-3 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl text-xs shadow"
              >
                Hẹn giao lại
              </button>
              <button
                onClick={() => handleReportIssue('CANCEL')}
                className="py-3 bg-red-600 hover:bg-red-700 text-white font-bold rounded-xl text-xs shadow"
              >
                Báo hủy đơn
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default DeliveryFlow;
