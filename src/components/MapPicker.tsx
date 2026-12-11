import React, { useEffect, useRef, useState } from 'react';
import * as L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { getAddressFromCoordinates, getCurrentLocation } from '../services/geoService';

interface MapPickerProps {
  onLocationSelected: (location: { lat: number; lng: number }, address: string) => void;
  onCancel: () => void;
  initialLocation?: { lat: number; lng: number };
}

const MapPicker: React.FC<MapPickerProps> = ({ onLocationSelected, onCancel, initialLocation }) => {
  const mapRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const [address, setAddress] = useState<string>('Đang lấy địa chỉ...');
  const [isLoading, setIsLoading] = useState(false);

  const updateAddress = async (lat: number, lng: number) => {
    setIsLoading(true);
    try {
      const addr = await getAddressFromCoordinates(lat, lng);
      setAddress(addr);
    } catch {
      setAddress(`Tọa độ: ${lat.toFixed(6)}, ${lng.toFixed(6)}`);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (!mapRef.current) return;
    let cancelled = false;

    const startCenter = initialLocation || { lat: 16.0544, lng: 108.2022 };
    const pinIcon = L.divIcon({
      className: 'custom-pin',
      html: `<div style="background-color: #2563eb; width: 28px; height: 28px; border-radius: 50%; border: 3px solid white; box-shadow: 0 3px 10px rgba(37,99,235,0.45); display: flex; align-items: center; justify-content: center; color: white; font-weight: bold; font-size: 14px;">•</div>`,
      iconSize: [28, 28],
      iconAnchor: [14, 14]
    });

    const map = L.map(mapRef.current, { zoomControl: true }).setView(
      [startCenter.lat, startCenter.lng],
      initialLocation ? 16 : 13
    );
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '© OpenStreetMap'
    }).addTo(map);

    const marker = L.marker([startCenter.lat, startCenter.lng], { icon: pinIcon, draggable: true }).addTo(map);
    markerRef.current = marker;
    mapInstanceRef.current = map;

    updateAddress(startCenter.lat, startCenter.lng);

    map.on('click', (e: L.LeafletMouseEvent) => {
      const { lat, lng } = e.latlng;
      marker.setLatLng([lat, lng]);
      updateAddress(lat, lng);
    });

    marker.on('dragend', () => {
      const { lat, lng } = marker.getLatLng();
      updateAddress(lat, lng);
    });

    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            try {
              map.invalidateSize(false);
            } catch {}
          })
        : null;
    ro?.observe(mapRef.current);
    const t1 = setTimeout(() => {
      try {
        map.invalidateSize(true);
      } catch {}
    }, 100);

    // Nếu chưa có tọa độ ban đầu và thiết bị có bật GPS thì tự di chuyển tới vị trí hiện tại
    if (!initialLocation) {
      getCurrentLocation()
        .then((loc) => {
          if (cancelled || !mapInstanceRef.current || !markerRef.current) return;
          mapInstanceRef.current.setView([loc.lat, loc.lng], 15);
          markerRef.current.setLatLng([loc.lat, loc.lng]);
          updateAddress(loc.lat, loc.lng);
        })
        .catch(() => {
          // Giữ nguyên tâm Đà Nẵng mặc định trên PC desktop để người dùng click chọn điểm bất kỳ
        });
    }

    return () => {
      cancelled = true;
      clearTimeout(t1);
      ro?.disconnect();
      map.remove();
      mapInstanceRef.current = null;
      markerRef.current = null;
    };
  }, [initialLocation]);

  const handleConfirm = () => {
    if (markerRef.current) {
      const { lat, lng } = markerRef.current.getLatLng();
      onLocationSelected({ lat, lng }, address);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-white">
      <div className="safe-top-header px-4 pb-3.5 bg-white border-b border-slate-200 flex justify-between items-center z-10">
        <button onClick={onCancel} className="text-slate-700 text-sm font-semibold px-4 py-1.5 bg-slate-100 hover:bg-slate-200 rounded-full transition-colors">
          Hủy
        </button>
        <div className="text-center">
          <h2 className="font-bold text-base text-slate-900">Chọn vị trí giao hàng</h2>
          <p className="text-[11px] text-slate-500">Bấm lên bản đồ hoặc kéo chấm xanh tới đúng địa chỉ</p>
        </div>
        <div className="w-[60px]"></div>
      </div>

      <div className="flex-1 relative">
        <div ref={mapRef} className="absolute inset-0 z-0" />
        <button
          onClick={handleConfirm}
          className="absolute bottom-5 right-4 z-[1000] shadow-lg text-white font-bold px-6 py-3 bg-blue-600 hover:bg-blue-700 rounded-full active:scale-95 transition-all"
        >
          Xác nhận vị trí này
        </button>
      </div>

      <div className="p-4 bg-slate-50 border-t border-slate-200 z-10">
        <p className="font-medium text-xs text-slate-500 mb-1">Địa chỉ đã chọn:</p>
        <p className="font-bold text-sm text-slate-800 line-clamp-2">
          {isLoading ? 'Đang xác định tên đường...' : address}
        </p>
      </div>
    </div>
  );
};

export default MapPicker;