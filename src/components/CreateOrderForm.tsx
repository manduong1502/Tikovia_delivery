import React, { useState, useEffect, useRef } from 'react';
import {
  User,
  UserRole,
  Customer,
  computeDriverActiveRouteToday,
  setDriverPreferredRouteNumToday,
  parseRouteNumber
} from '../types';
import { searchCustomers, getCustomers, getOrders } from '../services/mockDb';
import { getAllDrivers, getShiftReports } from '../services/authService';
import { searchAddressSuggestions } from '../services/geoService';
import CameraCapture from './CameraCapture';
import MapPicker from './MapPicker';

interface CreateOrderFormProps {
  onSubmit: (data: {
    customerName: string;
    customerPhone?: string;
    address: string;
    orderValue: number;
    itemsString: string;
    location?: { lat: number; lng: number };
    orderImage?: string;
    note?: string;
    routeId?: string;
    driverId?: string;
    driverName?: string;
  }) => Promise<void>;
  onCancel: () => void;
  currentUser?: User | null;
}

interface SearchResult {
  place_id: number;
  lat: string;
  lon: string;
  display_name: string;
}

interface QueuedOrder {
  tempId: number;
  customerName: string;
  customerPhone?: string;
  address: string;
  itemsString: string;
  orderValue: number;
  orderValueDisplay: string;
  location?: { lat: number; lng: number };
  orderImage?: string;
  note?: string;
}

const CreateOrderForm: React.FC<CreateOrderFormProps> = ({ onSubmit, onCancel, currentUser }) => {
  const isManager = currentUser?.role === UserRole.MANAGER;

  // Form Inputs
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [address, setAddress] = useState('');
  const [itemsString, setItemsString] = useState('');
  const [orderValue, setOrderValue] = useState('');
  const [orderImage, setOrderImage] = useState<string>('');
  const [routeName, setRouteName] = useState<string>('');
  const [selectedDriverId, setSelectedDriverId] = useState<string>(
    currentUser?.role === UserRole.DRIVER ? currentUser.id : ''
  );
  const [driversList, setDriversList] = useState<User[]>([]);

  // States
  const [orderQueue, setOrderQueue] = useState<QueuedOrder[]>([]);
  const [selectedLocation, setSelectedLocation] = useState<{ lat: number; lng: number } | undefined>(undefined);
  const [isLoading, setIsLoading] = useState(false);
  const [successMsg, setSuccessMsg] = useState('');
  const [note, setNote] = useState('');

  // Camera States
  const [showCamera, setShowCamera] = useState(false);
  const isSubmittingRef = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);

  // Address Search State
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const searchTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Customer Autocomplete State
  const [customerSuggestions, setCustomerSuggestions] = useState<Customer[]>([]);
  const [showCustSuggestions, setShowCustSuggestions] = useState(false);
  const [showMapPicker, setShowMapPicker] = useState(false);
  const [nextRouteStepNum, setNextRouteStepNum] = useState<number>(2);
  const [currentRouteHasOpenOrders, setCurrentRouteHasOpenOrders] = useState<boolean>(false);

  useEffect(() => {
    getCustomers().catch(() => {});
    if (isManager) {
      getAllDrivers().then(setDriversList).catch(() => {});
    }
  }, [isManager]);

  useEffect(() => {
    let cancelled = false;
    const fetchDefaultRoute = async () => {
      if (isManager && !selectedDriverId) {
        // Đơn tạo mới chưa gán tài xế: để trống để khi tài xế nào nhận đơn sẽ tự gán đúng Tuyến hiện tại của tài xế đó
        setRouteName((prev) => (prev && parseRouteNumber(prev) === null ? prev : ''));
        setCurrentRouteHasOpenOrders(false);
        return;
      }

      const targetDriver = isManager
        ? driversList.find((d) => d.id === selectedDriverId)
        : currentUser;
      if (!targetDriver) return;

      try {
        const [orders, shifts] = await Promise.all([
          getOrders().catch(() => []),
          getShiftReports().catch(() => [])
        ]);
        if (cancelled) return;
        const routeState = computeDriverActiveRouteToday({
          driverId: targetDriver.id,
          driverName: targetDriver.fullName,
          driverUsername: targetDriver.username,
          orders,
          shiftReports: shifts,
          ignoreLocalOverride: isManager
        });
        setRouteName(routeState.currentRouteName);
        setNextRouteStepNum(routeState.nextStepRouteNum);
        setCurrentRouteHasOpenOrders(routeState.activeOpenRouteNum !== null);
      } catch {
        if (!cancelled) setRouteName('Tuyến 1');
      }
    };
    fetchDefaultRoute();
    return () => {
      cancelled = true;
    };
  }, [currentUser, isManager, selectedDriverId, driversList]);

  useEffect(() => {
    if (successMsg) {
      const timer = setTimeout(() => setSuccessMsg(''), 3000);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [successMsg]);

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
        resolve(canvas.toDataURL('image/jpeg', 0.65));
      };
    });
  };

  const handleCaptureOrderImage = async (imageData: string) => {
    setShowCamera(false);
    try {
      const compressed = await compressImage(imageData);
      setOrderImage(compressed);
    } catch (e) {
      console.error('Lỗi nén ảnh:', e);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (ev) => {
      const raw = ev.target?.result as string;
      if (raw) {
        const compressed = await compressImage(raw);
        setOrderImage(compressed);
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleNameChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    setCustomerName(value);

    if (value.length > 0) {
      const results = await searchCustomers(value);
      setCustomerSuggestions(results);
      setShowCustSuggestions(results.length > 0);
    } else {
      setShowCustSuggestions(false);
    }
  };

  const selectCustomer = (cust: Customer) => {
    setCustomerName(cust.name);
    setCustomerPhone(cust.phone || '');
    if (cust.address) setAddress(cust.address);
    if (cust.location) {
      setSelectedLocation(cust.location);
    } else {
      setSelectedLocation(undefined);
    }
    setShowCustSuggestions(false);
    setSearchResults([]);
  };

  const handleNameBlur = () => {
    setTimeout(() => setShowCustSuggestions(false), 200);
  };

  const handleAddressChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const value = e.target.value;
    setAddress(value);
    setSelectedLocation(undefined);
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
      }, 450);
    } else {
      setSearchResults([]);
      setShowSuggestions(false);
      setIsSearching(false);
    }
  };

  const selectAddress = (result: SearchResult) => {
    const houseNumberRegex = /^(\d+[\w/]*)\s/;
    const match = address.match(houseNumberRegex);
    let finalAddress = result.display_name;
    if (match) {
      const prefix = match[1];
      if (!finalAddress.toLowerCase().startsWith(prefix.toLowerCase())) {
        finalAddress = `${prefix} ${finalAddress}`;
      }
    }
    setAddress(finalAddress);
    setSelectedLocation({
      lat: parseFloat(result.lat),
      lng: parseFloat(result.lon)
    });
    setShowSuggestions(false);
  };

  const resetFormInput = () => {
    setCustomerName('');
    setCustomerPhone('');
    setAddress('');
    setItemsString('');
    setOrderValue('');
    setOrderImage('');
    setNote('');
    setSelectedLocation(undefined);
    setSearchResults([]);
    setShowCustSuggestions(false);
  };

  const handleAddToQueue = () => {
    if (formRef.current && !formRef.current.checkValidity()) {
      formRef.current.reportValidity();
      return;
    }
    if (!customerName || !address || !orderValue) return;
    if (!orderImage && !isManager) {
      alert('Bắt buộc: Vui lòng chụp/tải ảnh đơn hàng trước khi xếp vào hàng chờ!');
      return;
    }
    const newQueueItem: QueuedOrder = {
      tempId: Date.now(),
      customerName,
      customerPhone,
      address,
      itemsString,
      orderValue: parseInt(orderValue.toString().replace(/\D/g, ''), 10) || 0,
      orderValueDisplay: orderValue.toString(),
      location: selectedLocation,
      orderImage,
      note
    };
    setOrderQueue((prev) => [newQueueItem, ...prev]);
    resetFormInput();
    setSuccessMsg('Đã thêm vào danh sách chờ!');
  };

  const removeFromQueue = (tempId: number) => {
    setOrderQueue((prev) => prev.filter((item) => item.tempId !== tempId));
  };

  const incrementRouteTitle = (current: string) => {
    const match = current.match(/^(.*tuyến\s*)(\d+)(.*)$/i);
    if (match) {
      return `${match[1]}${parseInt(match[2], 10) + 1}${match[3]}`;
    }
    return current;
  };

  const handleSubmitAll = async () => {
    if (isSubmittingRef.current || isLoading) return;

    const hasDraftInForm = Boolean(customerName.trim() || address.trim() || orderValue.trim());

    if (orderQueue.length === 0) {
      if (formRef.current && !formRef.current.checkValidity()) {
        formRef.current.reportValidity();
        return;
      }
      if (!customerName || !address) return;
      if (!orderImage && !isManager) {
        alert('Bắt buộc: Vui lòng chụp/tải ảnh đơn hàng trước khi lưu!');
        return;
      }
    } else if (hasDraftInForm) {
      // Người dùng đã xếp hàng chờ các đơn trước, và đang nhập dở đơn cuối trên form rồi bấm thẳng "Lưu Tuyến"
      if (!customerName.trim() || !address.trim() || !orderValue.trim()) {
        alert('Bạn đang nhập dở một đơn hàng trên biểu mẫu. Vui lòng điền đủ Tên KH, Địa chỉ, COD (hoặc xóa trắng ô nhập) trước khi Lưu Tuyến!');
        return;
      }
      if (!orderImage && !isManager) {
        alert('Bắt buộc: Đơn hàng đang nhập trên biểu mẫu chưa có ảnh hóa đơn!');
        return;
      }
    }

    const assignedDriverObj = isManager
      ? driversList.find((d) => d.id === selectedDriverId)
      : currentUser?.role === UserRole.DRIVER
      ? currentUser
      : undefined;
    const finalRouteId = routeName.trim() || (assignedDriverObj ? 'Tuyến 1' : '');
    if (currentUser?.role === UserRole.DRIVER) {
      const chosenNum = parseRouteNumber(finalRouteId);
      if (chosenNum && chosenNum > 1) {
        setDriverPreferredRouteNumToday(currentUser.id, chosenNum);
      }
    }

    const itemsToSubmit: QueuedOrder[] = [...orderQueue].reverse();
    if (hasDraftInForm && customerName.trim() && address.trim()) {
      itemsToSubmit.push({
        tempId: Date.now(),
        customerName: customerName.trim(),
        customerPhone: customerPhone.trim(),
        address: address.trim(),
        itemsString,
        orderValue: parseInt(orderValue.toString().replace(/\D/g, ''), 10) || 0,
        orderValueDisplay: orderValue.toString(),
        location: selectedLocation,
        orderImage,
        note
      });
    }

    if (itemsToSubmit.length === 0) return;

    const confirmMsg = `Bạn đang chuẩn bị lưu ${finalRouteId} gồm ${itemsToSubmit.length} đơn hàng.\n\nBấm [OK] để Lưu Tuyến.\nBấm [Hủy] nếu bạn muốn Xếp thêm đơn vào hàng chờ trước khi lưu.`;
    if (!window.confirm(confirmMsg)) {
      return;
    }

    isSubmittingRef.current = true;
    setIsLoading(true);
    try {
      for (const item of itemsToSubmit) {
        await onSubmit({
          customerName: item.customerName,
          customerPhone: item.customerPhone,
          address: item.address,
          orderValue: item.orderValue,
          itemsString: item.itemsString,
          location: item.location,
          orderImage: item.orderImage,
          note: item.note,
          routeId: finalRouteId,
          driverId: assignedDriverObj?.id || '',
          driverName: assignedDriverObj?.fullName || ''
        });
      }
      setOrderQueue([]);
      resetFormInput();
      setRouteName((prev) => incrementRouteTitle(prev));
      setSuccessMsg(
        itemsToSubmit.length > 1
          ? `Đã tạo ${finalRouteId} gồm ${itemsToSubmit.length} đơn!`
          : 'Đã lưu đơn hàng tuyến mới!'
      );
    } catch (e) {
      console.error('Batch submit failed', e);
    } finally {
      setIsLoading(false);
      isSubmittingRef.current = false;
    }
  };

  if (showMapPicker) {
    return (
      <MapPicker
        onLocationSelected={(location, addr) => {
          setAddress(addr);
          setSelectedLocation(location);
          setShowMapPicker(false);
        }}
        onCancel={() => setShowMapPicker(false)}
        initialLocation={selectedLocation}
      />
    );
  }

  if (showCamera) {
    return <CameraCapture onCapture={handleCaptureOrderImage} onCancel={() => setShowCamera(false)} />;
  }

  return (
    <div className="flex flex-col h-full bg-gray-50 relative">
      {successMsg && (
        <div className="fixed top-4 left-4 right-4 bg-blue-600 text-white px-4 py-3 rounded-xl shadow-2xl z-[60] flex items-center gap-3 animate-slide-down max-w-md mx-auto">
          <div className="bg-white/20 p-1.5 rounded-full">
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
            </svg>
          </div>
          <span className="font-bold text-sm">{successMsg}</span>
        </div>
      )}

      <div className="bg-white safe-top-header px-4 pb-3.5 z-10 border-b border-slate-200/80 flex-none">
        <div className="max-w-2xl mx-auto w-full flex items-center justify-between">
          <button onClick={onCancel} className="text-slate-700 text-sm font-semibold px-4 py-1.5 bg-slate-100 hover:bg-slate-200 rounded-full transition-colors">
            Đóng
          </button>
          <h1 className="font-bold text-base text-slate-900">
            {orderQueue.length > 0 ? `Tuyến chờ (${orderQueue.length} đơn)` : 'Tạo tuyến / Đơn mới'}
          </h1>
          <div className="w-14"></div>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto no-scrollbar bg-slate-50">
        <div className="max-w-2xl mx-auto w-full p-4 space-y-5">
          <form
            ref={formRef}
            className="bg-white p-5 rounded-2xl border border-slate-200/80 space-y-4"
            onSubmit={(e) => e.preventDefault()}
          >
            <div className="flex items-center justify-between mb-1">
              <h3 className="text-xs font-semibold text-slate-500">
                Hình ảnh & Thông tin đơn
              </h3>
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
                  Tải ảnh
                  <input type="file" accept="image/*" className="hidden" onChange={handleFileUpload} />
                </label>
                <button
                  type="button"
                  onClick={() => setShowCamera(true)}
                  className={`text-xs font-bold px-3 py-1.5 rounded-lg flex items-center gap-1.5 border transition-all ${
                    orderImage
                      ? 'text-green-600 bg-green-50 border-green-200'
                      : 'text-blue-600 bg-blue-50 border-blue-100 hover:bg-blue-100'
                  }`}
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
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
                  {orderImage ? 'Đã có ảnh' : 'Chụp ảnh'}
                </button>
              </div>
            </div>

            {orderImage && (
              <div className="relative inline-block mb-2">
                <img
                  src={orderImage}
                  alt="Order Preview"
                  className="w-20 h-20 object-cover rounded-lg border border-gray-200 shadow-sm"
                />
                <button
                  type="button"
                  onClick={() => setOrderImage('')}
                  className="absolute -top-2 -right-2 bg-red-500 text-white rounded-full p-1 shadow-md hover:bg-red-600"
                >
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 p-3 bg-blue-50 border border-blue-100 rounded-xl">
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block text-xs font-bold text-blue-700 uppercase">Tên Tuyến</label>
                  {currentRouteHasOpenOrders && (!isManager || Boolean(selectedDriverId)) && (
                    <button
                      type="button"
                      onClick={() => {
                        setRouteName(`Tuyến ${nextRouteStepNum}`);
                        setCurrentRouteHasOpenOrders(false);
                        setNextRouteStepNum((n) => n + 1);
                      }}
                      className="text-[11px] font-bold text-blue-700 bg-white hover:bg-blue-100 border border-blue-200 px-2.5 py-0.5 rounded-full transition-colors"
                    >
                      + Tạo sang Tuyến {nextRouteStepNum}
                    </button>
                  )}
                </div>
                <input
                  type="text"
                  value={routeName}
                  onChange={(e) => setRouteName(e.target.value)}
                  placeholder={
                    isManager && !selectedDriverId
                      ? 'Để trống: tự gán theo Tuyến của tài xế nhận đơn'
                      : 'VD: Tuyến 1, Tuyến 2...'
                  }
                  className="w-full p-2.5 bg-white border border-blue-200 rounded-lg focus:ring-2 focus:ring-blue-400 outline-none text-blue-900 font-bold"
                />
              </div>

              {isManager && (
                <div>
                  <label className="block text-xs font-bold text-blue-700 mb-1 uppercase">
                    Phân công Tài xế
                  </label>
                  <select
                    value={selectedDriverId}
                    onChange={(e) => setSelectedDriverId(e.target.value)}
                    className="w-full p-2.5 bg-white border border-blue-200 rounded-lg focus:ring-2 focus:ring-blue-400 outline-none text-gray-800 font-semibold text-sm"
                  >
                    <option value="">-- Để trống (Đơn mới cho Tài xế tự nhận) --</option>
                    {driversList.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.fullName} (@{d.username})
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <div className="relative z-50">
              <label className="block text-xs font-bold text-gray-500 mb-1.5 uppercase">Khách hàng</label>
              <input
                id="customerNameInput"
                required
                type="text"
                value={customerName}
                onChange={handleNameChange}
                onBlur={handleNameBlur}
                placeholder="Tên khách hàng"
                className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none transition-all font-bold text-gray-800"
                autoComplete="off"
              />
              {showCustSuggestions && customerSuggestions.length > 0 && (
                <ul className="absolute z-60 w-full bg-white border border-gray-200 rounded-xl shadow-xl mt-1 max-h-60 overflow-y-auto">
                  {customerSuggestions.map((cust) => (
                    <li
                      key={cust.id}
                      onClick={() => selectCustomer(cust)}
                      className="p-3 hover:bg-blue-50 cursor-pointer border-b border-gray-50 last:border-0"
                    >
                      <div className="flex justify-between">
                        <div className="font-bold text-gray-800 text-sm">{cust.name}</div>
                        {cust.phone && <div className="text-xs text-gray-400">{cust.phone}</div>}
                      </div>
                      <div className="text-[11px] text-gray-500 truncate mt-0.5">{cust.address}</div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="relative z-45">
              <label className="block text-xs font-bold text-gray-500 mb-1.5 uppercase">Số điện thoại</label>
              <input
                type="tel"
                value={customerPhone}
                onChange={(e) => setCustomerPhone(e.target.value)}
                placeholder="090..."
                className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none transition-all font-medium text-gray-800"
              />
            </div>

            <div className="relative z-40">
              <div className="flex justify-between items-center mb-1.5">
                <label className="block text-xs font-bold text-gray-500 uppercase">Địa chỉ giao hàng</label>
                {selectedLocation && (
                  <span className="text-[10px] font-bold text-green-600 bg-green-50 px-2 py-0.5 rounded border border-green-200">
                    ✓ Đã ghim tọa độ GPS
                  </span>
                )}
              </div>
              <textarea
                required
                rows={2}
                value={address}
                onChange={handleAddressChange}
                placeholder="Số nhà, đường, phường..."
                className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none transition-all font-medium text-gray-700"
              />
              {isSearching && (
                <div className="text-[11px] text-blue-500 font-medium mt-1">Đang tìm địa chỉ gợi ý...</div>
              )}
              {showSuggestions && searchResults.length > 0 && (
                <ul className="absolute z-50 w-full bg-white border border-gray-200 rounded-xl shadow-xl mt-1 max-h-60 overflow-y-auto">
                  {searchResults.map((result) => (
                    <li
                      key={result.place_id}
                      onClick={() => selectAddress(result)}
                      className="p-3 hover:bg-blue-50 cursor-pointer border-b border-gray-50 last:border-0 flex items-start gap-3"
                    >
                      <svg
                        className="w-4 h-4 text-gray-400 flex-none mt-1"
                        fill="none"
                        stroke="currentColor"
                        viewBox="0 0 24 24"
                      >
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
                      <span className="text-xs text-gray-700 font-medium">{result.display_name}</span>
                    </li>
                  ))}
                </ul>
              )}
              <button
                type="button"
                onClick={() => setShowMapPicker(true)}
                className="mt-2 w-full bg-green-50 hover:bg-green-100 text-green-700 font-bold py-2.5 rounded-xl border border-green-200 flex items-center justify-center gap-2 transition-all text-xs"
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
                Chọn vị trí trên bản đồ (chính xác hơn)
              </button>
            </div>

            <div>
              <label className="block text-xs font-bold text-gray-500 mb-1.5 uppercase">Ghi chú</label>
              <textarea
                rows={2}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Ghi chú đơn hàng (VD: Giao giờ hành chính, gọi trước khi đến...)"
                className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none font-medium text-gray-700"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-gray-500 mb-1.5 uppercase">Sản phẩm</label>
                <input
                  type="text"
                  value={itemsString}
                  onChange={(e) => setItemsString(e.target.value)}
                  placeholder="Tên hàng hóa"
                  className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none font-medium text-gray-700"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-gray-500 mb-1.5 uppercase">COD (VND)</label>
                <input
                  required
                  type="text"
                  inputMode="numeric"
                  value={orderValue}
                  onChange={(e) => {
                    const raw = e.target.value.replace(/\D/g, '');
                    setOrderValue(raw ? parseInt(raw, 10).toLocaleString('en-US') : '');
                  }}
                  placeholder="0"
                  className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none font-bold text-gray-800"
                />
              </div>
            </div>

            <button
              type="button"
              onClick={handleAddToQueue}
              className="w-full py-3 bg-gray-50 hover:bg-gray-100 text-gray-600 font-bold rounded-xl border border-gray-200 flex items-center justify-center gap-2 transition-all active:scale-95"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6v6m0 0v6m0-6h6m-6 0H6" />
              </svg>
              Xếp vào hàng chờ ({orderQueue.length})
            </button>
          </form>

          {orderQueue.length > 0 && (
            <div className="space-y-3 pb-4 px-1">
              <div className="flex items-center justify-between px-1">
                <h3 className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">
                  Hàng chờ ({orderQueue.length})
                </h3>
                <button
                  onClick={() => setOrderQueue([])}
                  className="text-[10px] font-bold text-red-400 hover:text-red-500 uppercase tracking-widest"
                >
                  Xóa hết
                </button>
              </div>

              {orderQueue.map((item) => (
                <div
                  key={item.tempId}
                  className="bg-white p-4 rounded-2xl shadow-sm border border-gray-100 flex justify-between items-center group animate-slide-up"
                >
                  <div className="flex-1 mr-4">
                    <div className="font-bold text-gray-800">{item.customerName}</div>
                    <div className="text-[11px] text-gray-500 line-clamp-1 mt-0.5">{item.address}</div>
                    <div className="text-sm font-bold text-blue-600 mt-1.5 flex items-center gap-2">
                      {item.orderValue.toLocaleString()} đ
                      {item.orderImage && (
                        <span className="text-[10px] bg-green-100 text-green-700 px-1.5 py-0.5 rounded border border-green-200 font-bold">
                          Có ảnh
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    onClick={() => removeFromQueue(item.tempId)}
                    className="text-gray-300 hover:text-red-500 p-2 rounded-full hover:bg-red-50 transition-all"
                  >
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="p-4 border-t border-slate-200/80 pb-safe bg-white flex-none">
        <div className="max-w-2xl mx-auto w-full">
          <button
            type="button"
            onClick={handleSubmitAll}
            disabled={isLoading || (orderQueue.length === 0 && (!customerName || !address))}
            className={`w-full py-3.5 rounded-xl font-semibold text-sm text-white flex items-center justify-center gap-2 transition-colors tabular-nums ${
              isLoading || (orderQueue.length === 0 && !customerName)
                ? 'bg-slate-300 cursor-not-allowed'
                : 'bg-blue-600 hover:bg-blue-700 active:scale-[0.99]'
            }`}
          >
            {isLoading ? (
              <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
            ) : (
              <>
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                </svg>
                {orderQueue.length > 0
                  ? `Lưu Tuyến (${orderQueue.length + (customerName.trim() && address.trim() ? 1 : 0)} đơn)`
                  : 'Lưu đơn này'}
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};

export default CreateOrderForm;
