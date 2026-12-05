import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { router as apiRouter } from './routes/api';
import { pool } from './config/db';
import { UPLOADS_DIR } from './utils/security';
import { startGoogleSheetPolling } from './services/googleSyncService';

dotenv.config();

const app = express();
const PORT = parseInt(process.env.PORT || '4003', 10);

// Middlewares
app.use(cors({ origin: '*' }));
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));

// Phục vụ file ảnh tĩnh đã lưu trên đĩa qua /api/uploads
app.use('/api/uploads', express.static(UPLOADS_DIR, {
  maxAge: '30d',
  immutable: true
}));

// Routes
app.use('/api', apiRouter);

// Root greeting
app.get('/', (req, res) => {
  res.json({
    service: 'Tikovia Delivery API Microservice',
    status: 'Running',
    version: '2.0.0',
    db: process.env.DB_NAME || 'tikovia_delivery'
  });
});

// Tự động kiểm tra và nâng cấp Schema khi khởi động
const ensureDatabaseMigrations = async () => {
  try {
    await pool.query(`
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS pod_address TEXT;
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS pod_timestamp BIGINT;
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS order_image TEXT;
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS route_id VARCHAR(100);
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_method VARCHAR(30) DEFAULT 'CASH';
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS is_settled BOOLEAN DEFAULT FALSE;
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS shift_report_id VARCHAR(100);
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancel_reason TEXT;
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS completed_at_formatted VARCHAR(100);
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS overtime_string VARCHAR(100);
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS sync_google_status VARCHAR(20) DEFAULT 'SYNCED';
      CREATE INDEX IF NOT EXISTS idx_orders_route_id ON orders(route_id);

      ALTER TABLE shift_reports ADD COLUMN IF NOT EXISTS order_ids JSONB DEFAULT '[]'::jsonb;
      ALTER TABLE shift_reports ADD COLUMN IF NOT EXISTS route_breakdown JSONB DEFAULT '[]'::jsonb;
      ALTER TABLE shift_reports ADD COLUMN IF NOT EXISTS total_cash NUMERIC(15, 2);
      ALTER TABLE shift_reports ADD COLUMN IF NOT EXISTS total_bank NUMERIC(15, 2);

      CREATE TABLE IF NOT EXISTS daily_summaries (
        id VARCHAR(100) PRIMARY KEY,
        report_date VARCHAR(50) UNIQUE NOT NULL,
        previous_balance NUMERIC(15, 2) DEFAULT 0,
        total_thu NUMERIC(15, 2) DEFAULT 0,
        total_chi NUMERIC(15, 2) DEFAULT 0,
        current_balance NUMERIC(15, 2) DEFAULT 0,
        accountant_name VARCHAR(100),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      ALTER TABLE daily_summaries ADD COLUMN IF NOT EXISTS calc_version INT DEFAULT 1;
      CREATE INDEX IF NOT EXISTS idx_orders_shift_report_id ON orders(shift_report_id);

      CREATE TABLE IF NOT EXISTS geo_cache (
        cache_key VARCHAR(255) PRIMARY KEY,
        lat DOUBLE PRECISION,
        lng DOUBLE PRECISION,
        display_name TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      -- Làm sạch dữ liệu lịch sử đã đồng bộ từ Google Sheets:
      -- 1) Đánh dấu đã tất toán cho các đơn DELIVERED của những ngày cũ để không tràn sang ca mới
      UPDATE orders
      SET is_settled = TRUE
      WHERE status = 'DELIVERED'
        AND COALESCE(is_settled, FALSE) = FALSE
        AND created_at < (date_trunc('day', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh')
        AND (
          pod_timestamp IS NULL
          OR pod_timestamp < EXTRACT(EPOCH FROM (date_trunc('day', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh')) * 1000
        );

      -- 2) Xóa tọa độ giả mặc định TP.HCM (10.762622, 106.660172) khi hóa đơn chưa ghim tọa độ thật
      UPDATE orders
      SET lat = NULL, lng = NULL
      WHERE lat IS NOT NULL
        AND lng IS NOT NULL
        AND ABS(lat - 10.762622) < 0.005
        AND ABS(lng - 106.660172) < 0.005;

      UPDATE customers
      SET lat = NULL, lng = NULL
      WHERE lat IS NOT NULL
        AND lng IS NOT NULL
        AND ABS(lat - 10.762622) < 0.005
        AND ABS(lng - 106.660172) < 0.005;

      -- 3) Chuẩn hóa SĐT: tách đúng 10 số khi kèm chữ (VD: "0348697836 số kế toán 118"), khôi phục số 0 đầu cho SĐT 9 số
      UPDATE orders
      SET customer_phone = SUBSTRING(customer_phone FROM '(0[35789][0-9]{8})')
      WHERE customer_phone IS NOT NULL
        AND customer_phone ~ '[^0-9+]'
        AND customer_phone ~ '0[35789][0-9]{8}';

      -- 3) Khôi phục số 0 đầu cho SĐT 9 số bị mất (VD: 975977617 -> 0975977617), xóa dấu chấm thừa và tách SĐT ghi trong tên KH
      UPDATE orders
      SET customer_phone = '0' || REGEXP_REPLACE(customer_phone, '[^0-9]', '', 'g')
      WHERE customer_phone IS NOT NULL
        AND REGEXP_REPLACE(customer_phone, '[^0-9]', '', 'g') ~ '^[35789][0-9]{8}$';

      UPDATE orders
      SET customer_phone = REGEXP_REPLACE(customer_phone, '[^0-9+]', '', 'g')
      WHERE customer_phone IS NOT NULL
        AND customer_phone ~ '[^0-9+]'
        AND REGEXP_REPLACE(customer_phone, '[^0-9]', '', 'g') ~ '^0[0-9]{9,10}$';

      UPDATE orders
      SET customer_phone = SUBSTRING(customer_name FROM '(0[35789][0-9]{8})')
      WHERE (customer_phone IS NULL OR customer_phone = '')
        AND customer_name ~ '0[35789][0-9]{8}';

      UPDATE customers
      SET phone = '0' || REGEXP_REPLACE(phone, '[^0-9]', '', 'g')
      WHERE phone IS NOT NULL
        AND REGEXP_REPLACE(phone, '[^0-9]', '', 'g') ~ '^[35789][0-9]{8}$';

      -- 4) Khử nhiễu dữ liệu test tháng 3-7 khỏi mục "Chờ duyệt" và "Tồn quỹ kỳ trước" của Kế toán (vẫn giữ nguyên lịch sử để tra cứu)
      UPDATE shift_reports
      SET status = 'CONFIRMED',
          confirmed_at = COALESCE(confirmed_at, created_at),
          confirmed_by = COALESCE(confirmed_by, 'Hệ thống (Lịch sử)')
      WHERE status = 'PENDING'
        AND created_at < TIMESTAMPTZ '2026-12-01T00:00:00+07:00';

      -- Tách chuỗi nhiều link ảnh cách nhau bởi dấu xuống dòng trong shift_reports lịch sử
      UPDATE shift_reports
      SET shift_images = to_jsonb(regexp_split_to_array(shift_images->>0, E'[\\r\\n]+'))
      WHERE jsonb_typeof(shift_images) = 'array'
        AND jsonb_array_length(shift_images) = 1
        AND (shift_images->>0) ~ E'[\\r\\n]';

      -- Neo mốc tồn quỹ 0đ cuối tháng 11/2026 để các phiếu thử nghiệm 49 triệu hồi tháng 3 không cộng dồn vào Tồn đầu kỳ tháng 12
      INSERT INTO daily_summaries (
        id, report_date, previous_balance, total_thu, total_chi, current_balance, accountant_name, calc_version, created_at, updated_at
      ) VALUES (
        'SUM-20261130', '30/11/2026', 0, 0, 0, 0, 'Khởi tạo sổ kỳ mới', 2,
        TIMESTAMPTZ '2026-11-30T23:59:59+07:00', TIMESTAMPTZ '2026-11-30T23:59:59+07:00'
      ) ON CONFLICT (report_date) DO NOTHING;
    `);
    console.log('✅ Database auto-migration verified successfully.');
  } catch (err) {
    console.warn('⚠️ Auto-migration warning (tables may not be initialized yet):', err);
  }
};

// Startup check
const startServer = async () => {
  try {
    const dbTest = await pool.query('SELECT NOW()');
    console.log('✅ Connected to PostgreSQL successfully at:', dbTest.rows[0].now);
    await ensureDatabaseMigrations();
    // Khởi chạy đồng bộ tự động hóa đơn mới & dữ liệu lịch sử từ Google Sheets về PostgreSQL
    startGoogleSheetPolling(20000);
  } catch (err) {
    console.warn('⚠️ Warning: PostgreSQL connection failed at startup. Will retry on queries.', err);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 Tikovia Delivery API server running on port ${PORT}`);
  });
};

startServer();
