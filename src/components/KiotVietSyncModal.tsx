import React, { useState } from 'react';
import { APP_CONFIG, isServerMode } from '../../config';
import { getAuthHeaders } from '../services/authService';
import { syncCustomersFromKiotViet, syncInvoicesFromKiotViet } from '../services/mockDb';

interface KiotVietSyncModalProps {
  onClose: () => void;
  onSyncComplete: () => void;
}

const KIOTVIET_TOKEN_URL = 'https://id.kiotviet.vn/connect/token';
const KIOTVIET_API_URL = 'https://public.kiotapi.com';
const CORS_PROXY = 'https://thingproxy.freeboard.io/fetch/';

const KiotVietSyncModal: React.FC<KiotVietSyncModalProps> = ({ onClose, onSyncComplete }) => {
  const [clientId, setClientId] = useState(() => localStorage.getItem('kv_client_id') || '');
  const [clientSecret, setClientSecret] = useState('');
  const [retailer, setRetailer] = useState(() => localStorage.getItem('kv_retailer') || '');
  const [step, setStep] = useState<'AUTH' | 'SYNC'>('AUTH');
  const [accessToken, setAccessToken] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [logs, setLogs] = useState<string[]>([]);

  const addLog = (msg: string) => setLogs((prev) => [...prev, msg]);

  const getAccessToken = async () => {
    if (isServerMode()) {
      const res = await fetch(`${APP_CONFIG.API_BASE_URL}/api/kiotviet/token`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          scopes: 'PublicApi.Access',
          grant_type: 'client_credentials',
          client_id: clientId.trim(),
          client_secret: clientSecret.trim()
        })
      });
      if (!res.ok) throw new Error('Lỗi xác thực KiotViet (Kiểm tra lại Client ID & Secret)');
      const data = await res.json();
      return data.access_token;
    } else {
      const params = new URLSearchParams();
      params.append('scopes', 'PublicApi.Access');
      params.append('grant_type', 'client_credentials');
      params.append('client_id', clientId.trim());
      params.append('client_secret', clientSecret.trim());
      const res = await fetch(`${CORS_PROXY}${KIOTVIET_TOKEN_URL}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params
      });
      if (!res.ok) throw new Error('Lỗi xác thực KiotViet');
      const data = await res.json();
      return data.access_token;
    }
  };

  const fetchKiotVietResource = async (endpointUrl: string) => {
    if (isServerMode()) {
      const proxyUrl = `${APP_CONFIG.API_BASE_URL}/api/kiotviet/proxy?url=${encodeURIComponent(
        endpointUrl
      )}&token=${encodeURIComponent(accessToken)}&retailer=${encodeURIComponent(retailer.trim())}`;
      const res = await fetch(proxyUrl, { headers: getAuthHeaders() });
      if (!res.ok) throw new Error('Lỗi tải dữ liệu từ KiotViet');
      const data = await res.json();
      return data.data || [];
    } else {
      const res = await fetch(`${CORS_PROXY}${endpointUrl}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Retailer: retailer.trim()
        }
      });
      if (!res.ok) throw new Error('Lỗi tải dữ liệu từ KiotViet');
      const data = await res.json();
      return data.data || [];
    }
  };

  const handleAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setErrorMsg('');
    try {
      addLog('Đang kết nối đến KiotViet ID...');
      const token = await getAccessToken();
      setAccessToken(token);
      localStorage.setItem('kv_client_id', clientId.trim());
      localStorage.setItem('kv_retailer', retailer.trim());
      addLog('✅ Kết nối thành công! Đã nhận Access Token.');
      setStep('SYNC');
    } catch (err: any) {
      setErrorMsg(err.message || 'Lỗi kết nối. Vui lòng kiểm tra Client ID và Secret.');
      addLog('❌ Lỗi kết nối.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleSyncCustomers = async () => {
    setIsLoading(true);
    try {
      addLog('Đang tải danh sách khách hàng từ KiotViet...');
      const customers = await fetchKiotVietResource(`${KIOTVIET_API_URL}/customers?pageSize=50`);
      addLog(`Đã tải ${customers.length} khách hàng từ KiotViet.`);
      const added = await syncCustomersFromKiotViet(customers);
      addLog(`-> Đã đồng bộ ${added} khách hàng vào hệ thống.`);
      onSyncComplete();
    } catch {
      addLog('❌ Lỗi khi đồng bộ khách hàng.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleSyncInvoices = async () => {
    setIsLoading(true);
    try {
      addLog('Đang tải hóa đơn gần đây từ KiotViet...');
      const invoices = await fetchKiotVietResource(
        `${KIOTVIET_API_URL}/invoices?pageSize=20&includes=InvoiceDetails,DeliveryDetail`
      );
      addLog(`Đã tải ${invoices.length} hóa đơn.`);
      const createdCount = await syncInvoicesFromKiotViet(invoices);
      addLog(`-> Đã tạo ${createdCount} đơn hàng giao nhận mới.`);
      onSyncComplete();
    } catch {
      addLog('❌ Lỗi khi đồng bộ hóa đơn.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden animate-slide-up">
        <div className="bg-blue-600 p-4 flex justify-between items-center text-white">
          <h2 className="text-lg font-bold flex items-center gap-2">
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"
              />
            </svg>
            Đồng bộ KiotViet POS
          </h2>
          <button onClick={onClose} className="hover:bg-blue-700 p-1 rounded-full">
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="p-5 space-y-4">
          {step === 'AUTH' ? (
            <form onSubmit={handleAuth} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-gray-500 uppercase mb-1">
                  Tên gian hàng (Retailer)
                </label>
                <input
                  required
                  type="text"
                  value={retailer}
                  onChange={(e) => setRetailer(e.target.value)}
                  placeholder="VD: tikovia"
                  className="w-full p-2.5 border border-gray-300 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-gray-500 uppercase mb-1">Client ID</label>
                <input
                  required
                  type="text"
                  value={clientId}
                  onChange={(e) => setClientId(e.target.value)}
                  placeholder="Client ID từ KiotViet..."
                  className="w-full p-2.5 border border-gray-300 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-gray-500 uppercase mb-1">Client Secret</label>
                <input
                  required
                  type="password"
                  value={clientSecret}
                  onChange={(e) => setClientSecret(e.target.value)}
                  placeholder="••••••••••••"
                  className="w-full p-2.5 border border-gray-300 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none text-sm font-mono"
                />
              </div>

              {errorMsg && (
                <div className="p-3 bg-red-50 text-red-600 rounded-xl text-xs font-bold border border-red-100">
                  {errorMsg}
                </div>
              )}

              <button
                type="submit"
                disabled={isLoading}
                className="w-full py-3 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl shadow-md transition-all disabled:bg-gray-400"
              >
                {isLoading ? 'Đang kết nối...' : 'Kết nối KiotViet'}
              </button>
            </form>
          ) : (
            <div className="space-y-3">
              <div className="p-3 bg-green-50 border border-green-200 rounded-xl text-xs text-green-800 font-semibold flex justify-between items-center">
                <span>Đã kết nối gian hàng: {retailer}</span>
                <button
                  onClick={() => setStep('AUTH')}
                  className="text-blue-600 underline font-bold"
                >
                  Đổi tài khoản
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <button
                  onClick={handleSyncCustomers}
                  disabled={isLoading}
                  className="py-3 px-4 bg-purple-600 hover:bg-purple-700 text-white font-bold rounded-xl shadow text-xs transition-all disabled:bg-gray-400"
                >
                  Đồng bộ Khách hàng (50 KH)
                </button>
                <button
                  onClick={handleSyncInvoices}
                  disabled={isLoading}
                  className="py-3 px-4 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl shadow text-xs transition-all disabled:bg-gray-400"
                >
                  Lấy Hóa đơn mới (20 đơn)
                </button>
              </div>
            </div>
          )}

          {logs.length > 0 && (
            <div className="bg-gray-900 text-green-400 font-mono text-xs p-3 rounded-xl max-h-40 overflow-y-auto space-y-1">
              {logs.map((log, i) => (
                <div key={i}>{log}</div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default KiotVietSyncModal;
