import { GeoLocation } from '../types';
import { APP_CONFIG, isServerMode } from '../../config';
import { getAuthHeaders } from './authService';

// Haversine formula to calculate distance in meters
export const calculateDistance = (
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number => {
  const R = 6371e3;
  const φ1 = (lat1 * Math.PI) / 180;
  const φ2 = (lat2 * Math.PI) / 180;
  const Δφ = ((lat2 - lat1) * Math.PI) / 180;
  const Δλ = ((lon2 - lon1) * Math.PI) / 180;

  const a =
    Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
    Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return R * c;
};

export const getCurrentLocation = (): Promise<GeoLocation> => {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('Geolocation not available'));

    const onSuccess = (pos: GeolocationPosition) => {
      localStorage.setItem('gps_permission_granted', 'true');
      resolve({
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracy: pos.coords.accuracy || 0,
        timestamp: pos.timestamp || Date.now()
      });
    };

    navigator.geolocation.getCurrentPosition(
      onSuccess,
      (err) => {
        // Nếu người dùng từ chối quyền rõ ràng (PERMISSION_DENIED = 1)
        if (err.code === 1) {
          localStorage.removeItem('gps_permission_granted');
          return reject(new Error('Người dùng từ chối cấp quyền vị trí trên trình duyệt.'));
        }
        // Nếu bị timeout hoặc yếu sóng vệ tinh trong nhà kho -> tự động fallback sang định vị Wi-Fi / Trạm phát sóng
        navigator.geolocation.getCurrentPosition(
          onSuccess,
          () => {
            reject(new Error('Không thể lấy tín hiệu GPS. Vui lòng bật Vị trí trên thiết bị.'));
          },
          { enableHighAccuracy: false, timeout: 8000, maximumAge: 30000 }
        );
      },
      { enableHighAccuracy: true, timeout: 7000, maximumAge: 15000 }
    );
  });
};

export const getRoadRoute = async (
  start: { lat: number; lng: number },
  end: { lat: number; lng: number }
): Promise<{ distance: number; geometry: any } | null> => {
  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${start.lng},${start.lat};${end.lng},${end.lat}?overview=full&geometries=geojson`;
    const response = await fetch(url);
    const data = await response.json();
    if (data.code === 'Ok' && data.routes && data.routes.length > 0) {
      return {
        distance: data.routes[0].distance,
        geometry: data.routes[0].geometry
      };
    }
    return null;
  } catch {
    return null;
  }
};

const memoryReverseCache = new Map<string, string>();

export const getAddressFromCoordinates = async (lat: number, lng: number): Promise<string> => {
  if (lat === 0 && lng === 0) return 'Tọa độ không hợp lệ';

  const cacheKey = `${lat.toFixed(4)},${lng.toFixed(4)}`;
  if (memoryReverseCache.has(cacheKey)) {
    return memoryReverseCache.get(cacheKey)!;
  }

  // 1. Ưu tiên gọi qua Backend Proxy có Cache PostgreSQL
  if (isServerMode()) {
    try {
      const res = await fetch(`${APP_CONFIG.API_BASE_URL}/api/geo/reverse?lat=${lat}&lng=${lng}`, { headers: getAuthHeaders() });
      if (res.ok) {
        const data = await res.json();
        if (data && data.display_name) {
          memoryReverseCache.set(cacheKey, data.display_name);
          return data.display_name;
        }
      }
    } catch {
      // Fallback sang gọi trực tiếp
    }
  }

  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1`;
    const response = await fetch(url, {
      headers: {
        'Accept-Language': 'vi-VN',
        'User-Agent': 'SmartLogisticsPro/2.0'
      }
    });

    if (!response.ok) throw new Error('Map API error');

    const data = await response.json();
    if (data && data.display_name) {
      memoryReverseCache.set(cacheKey, data.display_name);
      return data.display_name;
    }
    return `Tọa độ: ${lat.toFixed(6)}, ${lng.toFixed(6)}`;
  } catch (error) {
    console.error('Reverse geocoding error:', error);
    return `Tọa độ: ${lat.toFixed(6)}, ${lng.toFixed(6)}`;
  }
};

export const searchAddressSuggestions = async (query: string): Promise<any[]> => {
  if (!query || query.trim().length < 2) return [];

  if (isServerMode()) {
    try {
      const res = await fetch(`${APP_CONFIG.API_BASE_URL}/api/geo/search?q=${encodeURIComponent(query.trim())}`, { headers: getAuthHeaders() });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data) && data.length > 0) return data;
      }
    } catch {}
  }

  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(
      query.trim()
    )}&countrycodes=vn&limit=5&addressdetails=1`;
    const response = await fetch(url, {
      headers: {
        'Accept-Language': 'vi-VN',
        'User-Agent': 'SmartLogisticsPro/2.0'
      }
    });
    if (!response.ok) return [];
    const data = await response.json();
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
};

export const geocodeAddress = async (address: string): Promise<{ lat: number; lng: number }> => {
  try {
    const data = await searchAddressSuggestions(address);
    if (data && data.length > 0) {
      return {
        lat: parseFloat(data[0].lat),
        lng: parseFloat(data[0].lon)
      };
    }
    throw new Error('No results found');
  } catch (error) {
    console.error('Geocoding error:', error);
    // Fallback về trung tâm Đà Nẵng
    return { lat: 16.047079, lng: 108.20623 };
  }
};
