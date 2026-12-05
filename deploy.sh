#!/bin/bash
# ==============================================================================
# TIKOVIA DELIVERY - CẨM NANG & LỆNH CẬP NHẬT TRÊN VPS (SSH TERMINAL)
# Thư mục triển khai trên VPS: /mnt/ssd500/tiko/tikovia-delivery
# ==============================================================================
#
# 📌 CÁC LỆNH SỬ DỤNG HÀNG NGÀY TRÊN TERMINAL SSH:
#
# 1. Khi vừa push code xong, muốn cập nhật nhanh code & build lại container (DÙNG THƯỜNG XUYÊN):
#    sudo git fetch --all && sudo git reset --hard origin/main && sudo docker compose up -d --build
#    (Lần đầu sau bản nâng cấp bảo mật phải chạy `bash deploy.sh` để tự tạo JWT_SECRET trong file .env)
#
# 2. Khi có sửa đổi hoặc thêm bảng mới trong database (server/schema.sql):
#    sudo docker exec -i tiko-bizpos-db psql -U tikovia -d tikovia_delivery < server/schema.sql
#
# 3. Hoặc chạy tự động toàn bộ quy trình bằng 1 lệnh:
#    bash deploy.sh
#
# ==============================================================================

set -e

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" >/dev/null 2>&1 && pwd)"
cd "$DIR"

echo "=========================================="
echo "🚀 1. CẬP NHẬT SOURCE CODE TỪ GITHUB"
echo "=========================================="
sudo git config --global --add safe.directory "$DIR" || true
sudo git fetch --all
sudo git reset --hard origin/main

echo "=========================================="
echo "🔐 1b. KIỂM TRA KHÓA BẢO MẬT (.env)"
echo "=========================================="
# File .env chỉ nằm trên máy chủ (đã có trong .gitignore), không bao giờ đẩy lên GitHub
if [ ! -f .env ] || ! sudo grep -q '^JWT_SECRET=' .env; then
  echo "Chưa có JWT_SECRET -> tự tạo khóa ngẫu nhiên 64 ký tự vào file .env"
  echo "JWT_SECRET=$(openssl rand -hex 32)" | sudo tee -a .env > /dev/null
  sudo chown "$(id -u):$(id -g)" .env
  chmod 600 .env
else
  echo "Đã có JWT_SECRET trong .env (giữ nguyên)"
fi

echo "=========================================="
echo "🗄️ 2. KHỞI TẠO / CẬP NHẬT DATABASE POSTGRESQL"
echo "=========================================="
# Tạo database tikovia_delivery nếu chưa có trên container tiko-bizpos-db
sudo docker exec -i tiko-bizpos-db psql -U tikovia -d bizpos -tc "SELECT 1 FROM pg_database WHERE datname = 'tikovia_delivery'" | grep -q 1 || \
sudo docker exec -i tiko-bizpos-db psql -U tikovia -d bizpos -c "CREATE DATABASE tikovia_delivery;"

# Nạp bảng và dữ liệu mẫu từ schema.sql
sudo docker exec -i tiko-bizpos-db psql -U tikovia -d tikovia_delivery < server/schema.sql

echo "=========================================="
echo "📦 3. BUILD & KHỞI CHẠY DOCKER CONTAINERS"
echo "=========================================="
# Dọn dẹp container cũ nếu bị kẹt
sudo docker rm -f tiko-delivery-web tiko-delivery-api 2>/dev/null || true

# Khởi chạy 2 service Frontend (4002) và Backend API (4003)
sudo docker compose up -d --build

echo "=========================================="
echo "✅ DEPLOY HOÀN TẤT THÀNH CÔNG!"
echo "=========================================="
sudo docker ps | grep tiko-delivery
