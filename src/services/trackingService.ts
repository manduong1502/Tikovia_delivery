import { initializeApp } from 'firebase/app';
import { getDatabase, ref, set, onValue, off, remove } from 'firebase/database';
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

export const subscribeToDrivers = (callback: (drivers: any[]) => void) => {
  const driversRef = ref(db, 'drivers');
  let firebaseDrivers: any[] = [];

  const unsubscribe = onValue(
    driversRef,
    (snapshot) => {
      const data = snapshot.val();
      if (data) {
        firebaseDrivers = Object.keys(data).map((key) => ({
          id: key,
          ...data[key]
        }));
        callback(firebaseDrivers);
      } else {
        firebaseDrivers = [];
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
              callback(
                pgDrivers.map((d: any) => ({
                  id: d.driverId,
                  name: d.driverName,
                  lat: d.lat,
                  lng: d.lng,
                  lastUpdated: d.updatedAt ? new Date(d.updatedAt).getTime() : Date.now()
                }))
              );
            }
          }
        } catch {}
      }
    }
  );

  return () => off(driversRef, 'value', unsubscribe);
};

export const removeDriverLocation = (driverId: string) => {
  remove(ref(db, 'drivers/' + driverId)).catch(() => {});
};
