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
    // Khởi chạy đồng bộ tự động hóa đơn KiotViet & dữ liệu lịch sử từ Google Sheets về PostgreSQL
    startGoogleSheetPolling(20000);
  } catch (err) {
    console.warn('⚠️ Warning: PostgreSQL connection failed at startup. Will retry on queries.', err);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 Tikovia Delivery API server running on port ${PORT}`);
  });
};

startServer();
