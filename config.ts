// Cấu hình kết nối của giao diện web.
// LƯU Ý BẢO MẬT: file này được đóng gói vào trình duyệt nên ai cũng xem được.
// Không đặt mật khẩu, khóa bí mật hay link Google Apps Script ở đây.
// Việc đồng bộ Google Sheets do máy chủ (biến môi trường GOOGLE_SCRIPT_URL) đảm nhận.

export const APP_CONFIG = {
    // Để trống: trình duyệt không gọi thẳng Google Apps Script nữa (máy chủ là nguồn dữ liệu duy nhất)
    GOOGLE_SCRIPT_URL: '',

    // Backend API (đường dẫn tương đối /api, đi qua Nginx cùng tên miền)
    API_BASE_URL: ''
};

export const isGoogleMode = () => {
    return APP_CONFIG.GOOGLE_SCRIPT_URL.length > 0;
};

export const isServerMode = () => {
    return true;
};
