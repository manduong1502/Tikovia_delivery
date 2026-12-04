import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Request, Response, NextFunction } from 'express';

// Khóa ký JWT phải đặt riêng trên máy chủ (file .env), KHÔNG dùng giá trị mặc định nằm công khai trong mã nguồn
const PUBLIC_DEFAULT_JWT_SECRETS = new Set(['tikovia-jwt-super-secret-2026-prod', '']);
const RAW_JWT_SECRET = (process.env.JWT_SECRET || '').trim();
const JWT_SECRET =
  RAW_JWT_SECRET && !PUBLIC_DEFAULT_JWT_SECRETS.has(RAW_JWT_SECRET) && RAW_JWT_SECRET.length >= 24
    ? RAW_JWT_SECRET
    : (() => {
        console.warn(
          '⚠️  JWT_SECRET chưa được cấu hình đủ mạnh (>= 24 ký tự, không dùng giá trị mặc định). ' +
            'Đang dùng khóa ngẫu nhiên tạm thời: mọi người sẽ phải đăng nhập lại mỗi khi máy chủ khởi động lại.'
        );
        return crypto.randomBytes(48).toString('hex');
      })();

export interface AuthTokenPayload {
  id: string;
  username: string;
  role: string;
  fullName?: string;
  exp: number;
}

// ==========================================================
// 1. MÃ HÓA & XÁC THỰC MẬT KHẨU (SCRYPT + TƯƠNG THÍCH NGƯỢC)
// ==========================================================

export const hashPassword = (password: string): string => {
  const clean = password.trim();
  if (clean.startsWith('scrypt$')) return clean;
  const salt = crypto.randomBytes(16).toString('hex');
  const derivedKey = crypto.scryptSync(clean, salt, 64).toString('hex');
  return `scrypt$${salt}$${derivedKey}`;
};

export const verifyPassword = (inputPassword: string, storedHash: string): { valid: boolean; needsRehash: boolean } => {
  if (!storedHash) return { valid: false, needsRehash: false };
  const cleanInput = inputPassword.trim();
  const cleanStored = storedHash.trim();

  if (cleanStored.startsWith('scrypt$')) {
    const parts = cleanStored.split('$');
    if (parts.length !== 3) return { valid: false, needsRehash: false };
    const [, salt, keyHex] = parts;
    const derivedKey = crypto.scryptSync(cleanInput, salt, 64);
    const keyBuffer = Buffer.from(keyHex, 'hex');
    if (derivedKey.length !== keyBuffer.length) return { valid: false, needsRehash: false };
    const valid = crypto.timingSafeEqual(derivedKey, keyBuffer);
    return { valid, needsRehash: false };
  }

  // Tương thích ngược với mật khẩu plaintext cũ trong DB (và tự động nâng cấp lên scrypt)
  const valid = cleanInput === cleanStored;
  return { valid, needsRehash: valid };
};

// ==========================================================
// 2. JWT TOKEN (STATELESS HMAC-SHA256)
// ==========================================================

const base64UrlEncode = (str: string): string =>
  Buffer.from(str, 'utf8').toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');

const base64UrlDecode = (str: string): string => {
  let b64 = str.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  return Buffer.from(b64, 'base64').toString('utf8');
};

export const signToken = (user: { id: string; username: string; role: string; fullName?: string }, expiresInDays = 30): string => {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload: AuthTokenPayload = {
    id: user.id,
    username: user.username,
    role: user.role,
    fullName: user.fullName,
    exp: Math.floor(Date.now() / 1000) + expiresInDays * 86400
  };
  const payloadB64 = base64UrlEncode(JSON.stringify(payload));
  const signature = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`${header}.${payloadB64}`)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  return `${header}.${payloadB64}.${signature}`;
};

export const verifyToken = (token: string): AuthTokenPayload | null => {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, payloadB64, signature] = parts;
    const expectedSig = crypto
      .createHmac('sha256', JWT_SECRET)
      .update(`${header}.${payloadB64}`)
      .digest('base64')
      .replace(/=/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');

    if (signature.length !== expectedSig.length || !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSig))) {
      return null;
    }
    const payload = JSON.parse(base64UrlDecode(payloadB64)) as AuthTokenPayload;
    if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
};

// ==========================================================
// 3. MIDDLEWARE XÁC THỰC & CHỐNG BRUTE-FORCE LOGIN
// ==========================================================

const loginAttempts = new Map<string, { count: number; resetAt: number }>();

export const loginRateLimiter = (req: Request, res: Response, next: NextFunction) => {
  const ip = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const record = loginAttempts.get(ip);

  if (record && now < record.resetAt) {
    if (record.count >= 20) {
      return res.status(429).json({
        error: 'Quá nhiều lần thử đăng nhập sai. Vui lòng thử lại sau vài phút.'
      });
    }
  } else if (record && now >= record.resetAt) {
    loginAttempts.delete(ip);
  }
  next();
};

export const recordLoginFailure = (req: Request) => {
  const ip = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const record = loginAttempts.get(ip);
  if (!record || now >= record.resetAt) {
    loginAttempts.set(ip, { count: 1, resetAt: now + 10 * 60 * 1000 }); // 10 phút
  } else {
    record.count += 1;
  }
};

export const clearLoginFailures = (req: Request) => {
  const ip = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.socket.remoteAddress || 'unknown';
  loginAttempts.delete(ip);
};

export const extractAuthUser = (req: Request): AuthTokenPayload | null => {
  if ((req as any).user) return (req as any).user as AuthTokenPayload;
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;
  // Chỉ chấp nhận JWT do máy chủ ký. Khóa dùng chung cũ (DRIVER_SHARED_SECRET) đã bị loại bỏ vì nằm công khai trong mã nguồn.
  return verifyToken(token);
};

type UserLookup = (id: string) => Promise<{ id: string; username: string; fullName: string; role: string; status?: string } | null>;
let lookupUserById: UserLookup | null = null;

/** Đăng ký hàm tra cứu tài khoản trong DB (tránh phụ thuộc vòng giữa security và orderService) */
export const registerUserLookup = (fn: UserLookup) => {
  lookupUserById = fn;
};

/**
 * Bắt buộc đăng nhập. Mỗi request đều đối chiếu lại tài khoản trong DB:
 * tài khoản bị khóa / bị xóa / bị đổi vai trò có hiệu lực ngay, không chờ token hết hạn.
 */
export const requireAuth = async (req: Request, res: Response, next: NextFunction) => {
  const tokenUser = extractAuthUser(req);
  if (!tokenUser) {
    res.setHeader('X-Auth-State', 'expired');
    return res.status(401).json({ error: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại.' });
  }
  try {
    if (lookupUserById) {
      const dbUser = await lookupUserById(tokenUser.id);
      if (!dbUser) {
        res.setHeader('X-Auth-State', 'expired');
        return res.status(401).json({ error: 'Tài khoản không còn tồn tại trên hệ thống.' });
      }
      if (dbUser.status && dbUser.status !== 'ACTIVE') {
        res.setHeader('X-Auth-State', 'locked');
        return res.status(403).json({ error: 'Tài khoản của bạn đã bị khóa bởi Quản trị viên.' });
      }
      (req as any).user = {
        ...tokenUser,
        username: dbUser.username,
        fullName: dbUser.fullName,
        role: dbUser.role
      };
    } else {
      (req as any).user = tokenUser;
    }
    next();
  } catch (err) {
    console.error('Auth lookup error:', err);
    return res.status(500).json({ error: 'Lỗi kiểm tra phiên đăng nhập' });
  }
};

export const requireRoles = (...allowedRoles: string[]) => {
  return (req: Request, res: Response, next: NextFunction) => {
    const user = (req as any).user as AuthTokenPayload | undefined;
    if (!user) {
      return res.status(401).json({ error: 'Yêu cầu đăng nhập.' });
    }
    if (!allowedRoles.includes(user.role)) {
      return res.status(403).json({ error: 'Bạn không có quyền thực hiện thao tác này.' });
    }
    next();
  };
};

// ==========================================================
// 4. LƯU TRỮ ẢNH BASE64 RA DISK (/api/uploads/...) GIẢM TẢI DB
// ==========================================================

export const UPLOADS_DIR = path.join(process.cwd(), 'uploads');

try {
  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  }
} catch (err) {
  console.warn('Could not create uploads directory:', err);
}

export const saveBase64ImageIfPresent = (input?: string | null, prefix = 'img'): string => {
  if (!input || typeof input !== 'string') return '';
  const trimmed = input.trim();
  if (!trimmed.startsWith('data:image/')) {
    return trimmed; // Đã là URL (ví dụ /api/uploads/... hoặc link Google Drive)
  }

  try {
    const matches = trimmed.match(/^data:image\/([a-zA-Z0-9+]+);base64,(.+)$/);
    if (!matches || matches.length !== 3) return trimmed;

    const ext = matches[1] === 'png' ? 'png' : matches[1] === 'webp' ? 'webp' : 'jpg';
    const base64Data = matches[2];
    const buffer = Buffer.from(base64Data, 'base64');

    const filename = `${prefix}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
    const filePath = path.join(UPLOADS_DIR, filename);

    fs.writeFileSync(filePath, buffer);
    return `/api/uploads/${filename}`;
  } catch (err) {
    console.error('Error saving base64 image to disk, falling back to inline string:', err);
    return trimmed;
  }
};
