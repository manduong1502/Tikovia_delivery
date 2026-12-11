import { initializeApp } from 'firebase/app';
import { getDatabase, ref, set, onValue, remove } from 'firebase/database';
import { APP_CONFIG, isServerMode } from '../../config';
import { getAuthHeaders } from './authService';

const firebaseConfig = {
  apiKey: 'AIzaSyBa8lMbvu-GeiZg0UXllYtT6OKYStlIT-E',
  authDomain: 'livetrackingtikovia.firebaseapp.com',
  databaseURL: 'https://livetrackingtikovia-default-rtdb.asia-southeast1.firebasedatabase.app',
  projectId: 'livetrackingtikovia',
  storageBucket: 'livetrackingtikovia.firebasestorage.app',
  messagingSenderId: '200075627099',
  appId: '1:200075627099:web:d33d2f330c08ef8d230d7e',
  measurementId: 'G-B4BHV1HQB1'
};

const app = initializeApp(firebaseConfig);
const db = getDatabase(app);

let lastBackendPing = 0;

export const sendDriverLocation = (
  driverId: string,
  info: {
    name: string;
    lat: number;
    lng: number;
    orderId?: string;
  }
) => {
  const driverRef = ref(db, 'drivers/' + driverId);
  set(driverRef, {
    ...info,
    lastUpdated: Date.now()
  }).catch((err) => console.error('Lỗi gửi vị trí Firebase:', err));

  // Đồng bộ song song về PostgreSQL tối đa 10 giây / lần
  const now = Date.now();
  if (isServerMode() && now - lastBackendPing > 10000) {
    lastBackendPing = now;
    fetch(`${APP_CONFIG.API_BASE_URL}/api/tracking/location`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({
        driverId,
        driverName: info.name,
        lat: info.lat,
        lng: info.lng
      })
    }).catch(() => {});
  }
};

// Chỉ hiển thị tài xế có tín hiệu GPS mới trong vòng 2 giờ gần nhất (loại bỏ các chấm vị trí cũ bị treo từ ngày trước)
const LIVE_DRIVER_MAX_AGE_MS = 2 * 60 * 60 * 1000;

export const subscribeToDrivers = (callback: (drivers: any[]) => void) => {
  const driversRef = ref(db, 'drivers');

  const unsubscribe = onValue(
    driversRef,
    (snapshot) => {
      const data = snapshot.val();
      const now = Date.now();
      if (data) {
        const activeDrivers = Object.keys(data)
          .map((key) => ({
            id: key,
            ...data[key]
          }))
          .filter((d) => {
            if (!d.lat || !d.lng) return false;
            const ts = Number(d.lastUpdated || 0);
            return ts > 0 && now - ts <= LIVE_DRIVER_MAX_AGE_MS;
          });
        callback(activeDrivers);
      } else {
        callback([]);
      }
    },
    async () => {
      // Fallback sang PostgreSQL nếu Firebase bị lỗi kết nối
      if (isServerMode()) {
        try {
          const res = await fetch(`${APP_CONFIG.API_BASE_URL}/api/tracking/drivers`, {
            headers: getAuthHeaders()
          });
          if (res.ok) {
            const pgDrivers = await res.json();
            if (Array.isArray(pgDrivers)) {
              const now = Date.now();
              callback(
                pgDrivers
                  .map((d: any) => ({
                    id: d.driverId,
                    name: d.driverName,
                    lat: d.lat,
                    lng: d.lng,
                    lastUpdated: d.updatedAt ? new Date(d.updatedAt).getTime() : now
                  }))
                  .filter((d) => now - d.lastUpdated <= LIVE_DRIVER_MAX_AGE_MS)
              );
            }
          }
        } catch {}
      }
    }
  );

  return () => {
    try {
      unsubscribe();
    } catch {}
  };
};

export const removeDriverLocation = (driverId: string) => {
  remove(ref(db, 'drivers/' + driverId)).catch(() => {});
};
