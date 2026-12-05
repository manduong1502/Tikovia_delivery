import React, { useState, useEffect } from 'react';
import { Order, OrderStatus, isTodayDate, getOrderBusinessDate, getOrderActualCOD, summarizeCollections, getShiftReportNetCash, isShiftReportConfirmed } from '../types';
import { getCurrentUser, submitShiftReport, getShiftReports } from '../services/authService';
import CameraCapture from './CameraCapture';

interface CODReportProps {
  orders: Order[];
  onSubmitted?: () => void;
}

const CODReport: React.FC<CODReportProps> = ({ orders, onSubmitted }) => {
  const currentUser = getCurrentUser();

  const [additionalFee, setAdditionalFee] = useState<string>('');
  const [feeNote, setFeeNote] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitMessage, setSubmitMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [showCamera, setShowCamera] = useState(false);

  const routeStorageKey = `handover_routes_${currentUser?.id}`;
  const [routeHandovers, setRouteHandovers] = useState<Array<{ id: string; name: string; image: string }>>(() => {
    try {
      const saved = localStorage.getItem(routeStorageKey);
      if (!saved) return [{ id: '1', name: 'Tuyến 1', image: '' }];
      const parsed = JSON.parse(saved);
      const todayKey = new Date().toDateString();
      if (parsed && !Array.isArray(parsed) && parsed.date === todayKey && Array.isArray(parsed.routes)) {
        return parsed.routes;
      }
      return [{ id: '1', name: 'Tuyến 1', image: '' }];
    } catch {
      return [{ id: '1', name: 'Tuyến 1', image: '' }];
    }
  });
  const [activeRouteId, setActiveRouteId] = useState<string | null>(null);

  const [showFeeCamera, setShowFeeCamera] = useState(false);
  const [feeImage, setFeeImage] = useState<string>('');
  const [myTodayReports, setMyTodayReports] = useState<any[]>([]);

  useEffect(() => {
    try {
      localStorage.setItem(
        routeStorageKey,
        JSON.stringify({ date: new Date().toDateString(), routes: routeHandovers })
      );
    } catch {}
  }, [routeHandovers, routeStorageKey]);

  const loadMyReports = async () => {
    try {
      const all = await getShiftReports();
      if (Array.isArray(all) && currentUser) {
        const mine = all.filter(
          (r: any) =>
            (r.driverUsername === currentUser.username || r.driverName === currentUser.fullName) &&
            isTodayDate(r.createdAt || r.timestamp)
        );
        setMyTodayReports(mine);
      }
    } catch {}
  };

  useEffect(() => {
    loadMyReports();
  }, []);

  // Chỉ lấy đơn hoàn tất trong ngày hôm nay (tự động reset mỗi ngày mới, không cộng dồn đơn lịch sử cũ)
  const currentOrders = orders.filter((o) => {
    if (o.status !== OrderStatus.DELIVERED) return false;
    return isTodayDate(getOrderBusinessDate(o), o.id);
  });

  const todayStr = new Date().toDateString();
  const submittedDataStr = localStorage.getItem('tikovia_submitted_orders');
  let submittedOrderIds: string[] = [];
  if (submittedDataStr) {
    try {
      const parsed = JSON.parse(submittedDataStr);
      if (parsed.date === todayStr && Array.isArray(parsed.ids)) {
        submittedOrderIds = parsed.ids;
      } else {
        localStorage.removeItem('tikovia_submitted_orders');
      }
    } catch {}
  }

  // Lọc ra các đơn chưa nộp (kết hợp cả cờ isSettled trên PostgreSQL và localStorage)
  const unsubmittedOrders = currentOrders.filter(
    (o) => !o.isSettled && !submittedOrderIds.includes(o.id)
  );

  const totalDelivered = unsubmittedOrders.length;
  const totalOrderValue = currentOrders.reduce((sum, o) => sum + (Number(o.orderValue) || 0), 0);
  const unsubmittedSummary = summarizeCollections(unsubmittedOrders);
  const unsubmittedOrderValue = unsubmittedSummary.orderValue;
  // Thu hộ = tổng tiền khách trả; Tiền mặt = phần tài xế đang cầm phải nộp; CK/QR = đã vào tài khoản công ty
  const totalCOD = unsubmittedSummary.total;
  const totalCashCOD = unsubmittedSummary.cash;
  const totalBankCOD = unsubmittedSummary.bank;

  useEffect(() => {
    const activeRoutes = Array.from(
      new Set(unsubmittedOrders.map((o) => (o.routeId || '').trim()).filter(Boolean))
    );
    if (activeRoutes.length > 0) {
      setRouteHandovers((prev) => {
        if (
          prev.length === 1 &&
          !prev[0].image &&
          (prev[0].name === 'Tuyến 1' || prev[0].name === 'Tuyến mới' || prev[0].name === '')
        ) {
          return activeRoutes.map((rName, idx) => ({
            id: `${Date.now()}-${idx}`,
            name: rName,
            image: ''
          }));
        }
        return prev;
      });
    }
  }, [unsubmittedOrders.length]);

  const getRouteCOD = (routeName: string) => {
    const nameLower = routeName.trim().toLowerCase();
    if (!nameLower) return 0;
    return unsubmittedOrders
      .filter((o) => (o.routeId || '').trim().toLowerCase() === nameLower)
      .reduce((sum, o) => {
        const cod = getOrderActualCOD(o);
        return sum + (cod !== null ? cod : Number(o.orderValue) || 0);
      }, 0);
  };

  const compressImage = (base64Str: string): Promise<string> => {
    return new Promise((resolve) => {
      const img = new Image();
      img.src = base64Str;
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const MAX_WIDTH = 600;
        let width = img.width;
        let height = img.height;
        if (width > MAX_WIDTH) {
          height *= MAX_WIDTH / width;
          width = MAX_WIDTH;
        }
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx?.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.6));
      };
    });
  };

  const handleCaptureImage = async (imageData: string) => {
    setShowCamera(false);
    if (activeRouteId) {
      setRouteHandovers((prev) =>
        prev.map((r) => (r.id === activeRouteId ? { ...r, image: imageData } : r))
      );
      setActiveRouteId(null);
    }
  };

  const handleCaptureFeeImage = async (imageData: string) => {
    setShowFeeCamera(false);
    setFeeImage(imageData);
  };

  const handleFileUpload = async (
    e: React.ChangeEvent<HTMLInputElement>,
    isFeeImage: boolean,
    targetRouteId?: string
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (event) => {
      const base64Str = event.target?.result as string;
      try {
        const compressed = await compressImage(base64Str);
        if (isFeeImage) {
          setFeeImage(compressed);
        } else if (targetRouteId) {
          setRouteHandovers((prev) =>
            prev.map((r) => (r.id === targetRouteId ? { ...r, image: compressed } : r))
          );
        }
      } catch (error) {
        console.error('Lỗi nén ảnh file:', error);
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleSubmitReport = async () => {
    if (!currentUser) {
      setSubmitMessage({
        type: 'error',
        text: 'Không tìm thấy thông tin tài xế. Vui lòng đăng nhập lại.'
      });
      return;
    }

    const missingRouteImage = routeHandovers.some((r) => !r.image);
    if (missingRouteImage) {
      setSubmitMessage({
        type: 'error',
        text: 'Bắt buộc: Vui lòng chụp hoặc tải ảnh xác nhận nộp tiền cho tuyến!'
      });
      return;
    }

    const parsedFee = parseInt(String(additionalFee).replace(/\D/g, ''), 10) || 0;

    if (parsedFee > 0 && !feeImage) {
      setSubmitMessage({
        type: 'error',
        text: 'Bắt buộc: Kê khai phí phát sinh phải đi kèm hình ảnh biên lai/xác nhận!'
      });
      return;
    }

    const netCashToHand = totalCashCOD - parsedFee;
    const confirmText =
      netCashToHand >= 0
        ? `Xác nhận gửi báo cáo ${totalDelivered} đơn:\n- Tiền mặt nộp Kế toán: ${netCashToHand.toLocaleString()}đ\n- CK/QR (đã vào tài khoản): ${totalBankCOD.toLocaleString()}đ`
        : `Xác nhận gửi báo cáo ${totalDelivered} đơn:\n- Phí phát sinh lớn hơn tiền mặt đang giữ, công ty cần hoàn cho bạn ${Math.abs(netCashToHand).toLocaleString()}đ\n- CK/QR (đã vào tài khoản): ${totalBankCOD.toLocaleString()}đ`;
    if (!window.confirm(confirmText)) return;

    setIsSubmitting(true);
    setSubmitMessage(null);

    const validImages = routeHandovers.filter((r) => r.image).map((r) => r.image);
    const routeNamesSubmitted = routeHandovers.map((r) => r.name).join(', ');
    const orderIdsToSettle = unsubmittedOrders.map((o) => o.id);

    const routeBreakdown =
      routeHandovers.length === 1
        ? [
            {
              routeName: routeHandovers[0].name || 'Tuyến 1',
              cod: totalCOD
            }
          ]
        : (() => {
            const rawList = routeHandovers.map((r) => ({
              routeName: r.name,
              cod: getRouteCOD(r.name)
            }));
            const matchedSum = rawList.reduce((s, item) => s + item.cod, 0);
            const remainder = Math.max(0, totalCOD - matchedSum);
            const zeroItems = rawList.filter((item) => item.cod === 0);
            if (remainder > 0 && zeroItems.length > 0) {
              // Chia phần còn lại cho các tuyến chưa khớp, tuyến cuối nhận phần lẻ để tổng luôn khớp tuyệt đối
              const baseShare = Math.floor(remainder / zeroItems.length);
              let zeroIndex = 0;
              return rawList.map((item) => {
                if (item.cod > 0) return item;
                zeroIndex += 1;
                const share =
                  zeroIndex === zeroItems.length ? remainder - baseShare * (zeroItems.length - 1) : baseShare;
                return { ...item, cod: share };
              });
            }
            return rawList;
          })();

    const payload = {
      action: 'saveShiftReport',
      driverId: currentUser.id,
      driverName: currentUser.fullName,
      driverUsername: currentUser.username,
      shiftName: `Nộp tuyến: ${routeNamesSubmitted || 'Chưa đặt tên tuyến'}`,
      totalDelivered,
      totalOrderValue: unsubmittedOrderValue,
      totalCOD,
      totalCash: totalCashCOD,
      totalBank: totalBankCOD,
      additionalFee: parsedFee,
      feeNote,
      feeImage,
      shiftImages: validImages,
      orderIds: orderIdsToSettle,
      routeBreakdown,
      timestamp: new Date().toLocaleString('vi-VN')
    };

    try {
      const saved: any = await submitShiftReport(payload);
      const actuallySettled: string[] =
        saved && Array.isArray(saved.orderIds) && saved.orderIds.length > 0 ? saved.orderIds : orderIdsToSettle;

      const todayStrToSave = new Date().toDateString();
      const newSubmittedIds = Array.from(new Set([...submittedOrderIds, ...actuallySettled]));
      localStorage.setItem(
        'tikovia_submitted_orders',
        JSON.stringify({
          date: todayStrToSave,
          ids: newSubmittedIds
        })
      );

      const skipped = saved && Array.isArray(saved.skippedOrderIds) ? saved.skippedOrderIds.length : 0;
      setSubmitMessage({
        type: 'success',
        text:
          skipped > 0
            ? `Đã gửi báo cáo ${actuallySettled.length} đơn. ${skipped} đơn đã được nộp trước đó nên không tính lại.`
            : 'Đã gửi báo cáo chốt tuyến thành công!'
      });
      setAdditionalFee('');
      setFeeNote('');
      setFeeImage('');
      setRouteHandovers([{ id: Date.now().toString(), name: 'Tuyến mới', image: '' }]);
      localStorage.removeItem(routeStorageKey);

      loadMyReports();
      if (onSubmitted) onSubmitted();
    } catch (err: any) {
      setSubmitMessage({
        type: 'error',
        text: err?.message || 'Không thể gửi báo cáo. Vui lòng kiểm tra kết nối mạng.'
      });
      if (onSubmitted) onSubmitted();
    } finally {
      setIsSubmitting(false);
    }
  };

  if (showCamera && activeRouteId) {
    return <CameraCapture onCapture={handleCaptureImage} onCancel={() => setShowCamera(false)} />;
  }
  if (showFeeCamera) {
    return (
      <CameraCapture onCapture={handleCaptureFeeImage} onCancel={() => setShowFeeCamera(false)} />
    );
  }

  const parsedFeePreview = parseInt(String(additionalFee).replace(/\D/g, ''), 10) || 0;
  // Tài xế chỉ cầm tiền mặt; phí phát sinh đã ứng được trừ vào tiền mặt. Âm = công ty phải hoàn lại cho tài xế
  const netCashHandover = totalCashCOD - parsedFeePreview;

  return (
    <div className="p-4 space-y-5 pb-24">
      <div className="flex items-center justify-between">
        <h2 className="text-2xl font-bold text-gray-800">Kết thúc tuyến</h2>
        <span className="bg-blue-100 text-blue-800 text-[11px] font-bold px-2.5 py-1 rounded-full whitespace-nowrap">
          Đối soát COD
        </span>
      </div>

      {/* Thẻ Tổng quan */}
      <div className="bg-blue-600 rounded-2xl p-5 text-white shadow-sm relative overflow-hidden tabular-nums">
        <p className="text-blue-100 text-xs font-medium mb-1">
          {netCashHandover >= 0 ? 'Tiền mặt cần nộp Kế toán' : 'Công ty cần hoàn cho bạn'}
        </p>
        <div className="text-3xl font-bold tracking-tight mb-2">
          {Math.abs(netCashHandover).toLocaleString()} <span className="text-base font-normal text-blue-200">đ</span>
        </div>
        {totalCOD > 0 && (
          <div className="flex flex-wrap gap-2 text-xs font-semibold text-blue-100 mb-2">
            <span className="bg-white/15 px-2.5 py-1 rounded-lg">
              Tổng thu hộ: <b>{totalCOD.toLocaleString()}đ</b>
            </span>
            <span className="bg-white/15 px-2.5 py-1 rounded-lg">
              Tiền mặt: <b>{totalCashCOD.toLocaleString()}đ</b>
            </span>
            <span className="bg-white/15 px-2.5 py-1 rounded-lg">
              CK / QR: <b>{totalBankCOD.toLocaleString()}đ</b>
            </span>
          </div>
        )}
        {totalBankCOD > 0 && (
          <div className="text-xs text-blue-100 mb-2">
            CK / QR đã vào tài khoản công ty nên không cần nộp tiền mặt phần này.
          </div>
        )}
        {parsedFeePreview > 0 && (
          <div className="text-xs text-emerald-200 font-bold mb-3">
            Đã trừ phí phát sinh: {parsedFeePreview.toLocaleString()}đ
          </div>
        )}

        <div className="grid grid-cols-2 gap-4 border-t border-white/20 pt-4 mt-2">
          <div>
            <p className="text-blue-200 text-xs uppercase font-bold tracking-wider mb-1">
              Đơn chờ nộp
            </p>
            <p className="font-bold text-lg">
              {totalDelivered} <span className="text-sm font-normal">đơn</span>
            </p>
          </div>
          <div>
            <p className="text-blue-200 text-xs uppercase font-bold tracking-wider mb-1">
              Tổng giá trị ngày
            </p>
            <p className="font-bold text-lg">
              {totalOrderValue.toLocaleString()} <span className="text-sm font-normal">đ</span>
            </p>
          </div>
        </div>
      </div>

      {/* Form nhập phí phát sinh */}
      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-5 space-y-4">
        <h3 className="font-bold text-gray-800 border-b border-gray-100 pb-2">
          Kê khai phí phát sinh (nếu có)
        </h3>

        <div>
          <label className="block text-xs font-bold text-gray-500 uppercase mb-1">
            Số tiền (VND)
          </label>
          <div className="relative">
            <input
              type="text"
              inputMode="numeric"
              value={additionalFee}
              onChange={(e) => {
                const raw = e.target.value.replace(/\D/g, '');
                setAdditionalFee(raw ? parseInt(raw, 10).toLocaleString('en-US') : '');
              }}
              placeholder="VD: 50,000"
              className="w-full pl-4 pr-10 py-3 rounded-xl border border-slate-300 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600 outline-none transition-colors tabular-nums font-semibold text-base"
            />
            <span className="absolute right-4 top-1/2 -translate-y-1/2 text-gray-400 font-bold">
              đ
            </span>
          </div>
        </div>

        <div>
          <label className="block text-xs font-bold text-gray-500 uppercase mb-1">
            Lý do / Ghi chú
          </label>
          <input
            type="text"
            value={feeNote}
            onChange={(e) => setFeeNote(e.target.value)}
            placeholder="Tiền gửi xe, đổ xăng, ứng khách..."
            className="w-full px-4 py-3 rounded-xl border border-gray-300 focus:ring-2 focus:ring-blue-500 outline-none transition-all text-sm mb-3"
          />
        </div>

        <div className="flex items-center justify-between mt-2 py-2 border-t border-gray-100">
          <div>
            <p className="text-xs font-bold text-gray-700">Hình ảnh biên lai phí</p>
          </div>
          <div className="flex gap-2">
            <label className="cursor-pointer text-xs font-bold px-3 py-1.5 rounded-lg flex items-center gap-1.5 border transition-all text-gray-700 bg-gray-50 border-gray-200 hover:bg-gray-100">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"
                />
              </svg>
              Tải lên
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => handleFileUpload(e, true)}
              />
            </label>
            <button
              type="button"
              onClick={() => setShowFeeCamera(true)}
              className={`text-xs font-bold px-3 py-1.5 rounded-lg flex items-center gap-1.5 border transition-all ${
                feeImage
                  ? 'text-green-600 bg-green-50 border-green-200'
                  : 'text-blue-600 bg-blue-50 border-blue-100 hover:bg-blue-100'
              }`}
            >
              {feeImage ? 'Đã chụp' : 'Chụp'}
            </button>
          </div>
        </div>

        {feeImage && (
          <div className="relative inline-block mt-2">
            <img
              src={feeImage}
              alt="Fee preview"
              className="w-24 h-24 object-cover rounded-lg border border-gray-200 shadow-sm"
            />
            <button
              type="button"
              onClick={() => setFeeImage('')}
              className="absolute -top-2 -right-2 bg-red-600 text-white rounded-full p-1 shadow-sm hover:bg-red-700"
              aria-label="Xóa ảnh biên lai phí"
            >
              <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
          </div>
        )}
      </div>

      {/* Khu vực chụp ảnh nộp tiền theo tuyến */}
      <div className="bg-gradient-to-br from-[#f8fafc] to-[#f1f5f9] rounded-3xl shadow-sm border border-slate-200/60 p-5 space-y-4">
        <div className="flex items-start justify-between">
          <div>
            <h3 className="font-extrabold text-gray-800 text-base">Nộp Kế Toán</h3>
            <p className="text-[11px] font-medium text-gray-500 mt-0.5 uppercase tracking-wider">
              Chứng từ bàn giao theo tuyến
            </p>
          </div>
          <button
            onClick={() =>
              setRouteHandovers([
                ...routeHandovers,
                { id: Date.now().toString(), name: `Tuyến ${routeHandovers.length + 1}`, image: '' }
              ])
            }
            className="bg-blue-600 text-white px-3 py-2 rounded-xl text-xs font-bold hover:bg-blue-700 shadow active:scale-95 transition-all flex items-center gap-1.5"
          >
            + Thêm tuyến
          </button>
        </div>

        <div className="space-y-4 mt-4 relative">
          {routeHandovers.map((route, index) => (
            <div
              key={route.id}
              className="bg-white rounded-2xl p-4 border border-blue-50 shadow-sm relative flex flex-col gap-3"
            >
              {routeHandovers.length > 1 && (
                <button
                  onClick={() => setRouteHandovers((prev) => prev.filter((r) => r.id !== route.id))}
                  className="absolute -top-2 -right-2 bg-red-50 text-red-600 hover:bg-red-600 hover:text-white rounded-full p-1.5 shadow-sm transition-colors border border-red-200 z-10"
                  aria-label="Xóa tuyến"
                >
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M6 18L18 6M6 6l12 12" /></svg>
                </button>
              )}

              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-full bg-blue-50 text-blue-600 flex items-center justify-center font-bold text-sm border border-blue-100 flex-none">
                  {index + 1}
                </div>
                <div className="flex flex-col w-full">
                  <input
                    type="text"
                    value={route.name}
                    onChange={(e) =>
                      setRouteHandovers((prev) =>
                        prev.map((r) => (r.id === route.id ? { ...r, name: e.target.value } : r))
                      )
                    }
                    className="font-extrabold text-gray-800 text-base bg-transparent border border-transparent hover:border-gray-200 focus:border-blue-500 rounded-lg outline-none w-full px-2 py-1 transition-colors"
                    placeholder="VD: Tuyến 1..."
                  />
                  {route.name.trim() && getRouteCOD(route.name) > 0 && (
                    <div className="text-xs font-bold text-green-600 mt-1 bg-green-50 self-start px-2 py-0.5 rounded border border-green-100">
                      Thu hộ tuyến này: {getRouteCOD(route.name).toLocaleString()} đ
                    </div>
                  )}
                </div>
              </div>

              <div className="flex gap-2 w-full mt-1">
                <button
                  type="button"
                  onClick={() => {
                    setActiveRouteId(route.id);
                    setShowCamera(true);
                  }}
                  className={`flex-1 flex font-bold py-3 px-4 rounded-xl items-center justify-center gap-2 transition-all shadow-sm active:scale-95 text-sm ${
                    route.image
                      ? 'text-white bg-gradient-to-r from-emerald-500 to-green-600'
                      : 'text-white bg-gradient-to-r from-blue-500 to-indigo-600'
                  }`}
                >
                  <span>{route.image ? 'Chụp lại ảnh' : 'Chụp ảnh nộp tiền'}</span>
                </button>

                <label className="cursor-pointer font-bold px-4 py-3 rounded-xl flex items-center justify-center transition-all text-gray-600 bg-white border border-gray-200 hover:bg-gray-50 shadow-sm active:scale-95 flex-none">
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"
                    />
                  </svg>
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => handleFileUpload(e, false, route.id)}
                  />
                </label>
              </div>

              {route.image && (
                <div className="relative mt-2 rounded-xl overflow-hidden border border-gray-100">
                  <img src={route.image} alt="Route preview" className="w-full h-[120px] object-cover" />
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Nút Submit */}
      <div className="pt-2">
        {submitMessage && (
          <div
            className={`p-3 rounded-xl text-sm font-bold mb-4 flex items-center gap-2 ${
              submitMessage.type === 'success'
                ? 'bg-green-50 text-green-700 border border-green-200'
                : 'bg-red-50 text-red-600 border border-red-200'
            }`}
          >
            {submitMessage.text}
          </div>
        )}

        <button
          onClick={handleSubmitReport}
          disabled={isSubmitting || totalDelivered === 0}
          className={`w-full py-4 rounded-xl text-white font-bold text-base shadow-lg active:scale-95 transition-all flex items-center justify-center gap-2 ${
            isSubmitting
              ? 'bg-gray-400 cursor-not-allowed'
              : totalDelivered === 0
              ? 'bg-blue-300 cursor-not-allowed'
              : 'bg-green-600 hover:bg-green-700'
          }`}
        >
          {isSubmitting
            ? 'Đang xử lý...'
            : totalDelivered === 0
            ? 'Đã nộp hết đơn hoàn thành hôm nay'
            : netCashHandover >= 0
            ? `Gửi báo cáo • Nộp ${netCashHandover.toLocaleString()}đ tiền mặt`
            : `Gửi báo cáo • Công ty hoàn ${Math.abs(netCashHandover).toLocaleString()}đ`}
        </button>
      </div>

      {/* Lịch sử nộp ca hôm nay của tài xế */}
      {myTodayReports.length > 0 && (
        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4 space-y-3">
          <h3 className="font-bold text-gray-800 text-sm">Lịch sử nộp tiền hôm nay ({myTodayReports.length})</h3>
          <div className="space-y-2">
            {myTodayReports.map((rep: any) => {
              const isConfirmed = isShiftReportConfirmed(rep);
              const net = getShiftReportNetCash(rep);
              return (
                <div
                  key={rep.id}
                  className="p-3 bg-gray-50 rounded-xl border border-gray-100 flex items-center justify-between"
                >
                  <div>
                    <div className="font-bold text-gray-800 text-xs">{rep.shiftName}</div>
                    <div className="text-xs text-gray-500 mt-0.5 tabular-nums">
                      {net >= 0 ? 'Tiền mặt nộp' : 'Công ty hoàn'}: <b className="text-blue-600">{Math.abs(net).toLocaleString()}đ</b> ({rep.totalDelivered} đơn)
                    </div>
                  </div>
                  <span
                    className={`px-2.5 py-1 rounded-full text-[10px] font-bold border ${
                      isConfirmed
                        ? 'bg-green-50 text-green-700 border-green-200'
                        : 'bg-amber-50 text-amber-700 border-amber-200'
                    }`}
                  >
                    {isConfirmed ? '✓ Đã duyệt' : 'Chờ Kế toán'}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

export default CODReport;
