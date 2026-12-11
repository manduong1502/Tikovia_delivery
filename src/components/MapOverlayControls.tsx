import React, { useState } from 'react';

interface MapOverlayControlsProps {
  liveDriverCount: number;
  deliveringCount: number;
  arrivedCount: number;
  deliveredCount: number;
  assignedCount: number;
  canceledCount: number;
  pinnedCount: number;
  totalCount: number;
  onFitBounds: () => void;
}

const MapOverlayControls: React.FC<MapOverlayControlsProps> = ({
  liveDriverCount,
  deliveringCount,
  arrivedCount,
  deliveredCount,
  assignedCount,
  canceledCount,
  pinnedCount,
  totalCount,
  onFitBounds
}) => {
  const [isLegendOpen, setIsLegendOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 640 : true
  );

  return (
    <>
      {/* Góc trên phải: Trạng thái ghim tọa độ + Nút căn giữa bản đồ */}
      <div className="absolute top-3 right-3 z-[500] flex items-center gap-2 pointer-events-auto">
        <span
          className="hidden sm:inline-flex items-center bg-white/95 border border-slate-200/90 text-slate-600 px-2.5 py-1.5 rounded-lg shadow-sm text-xs font-medium tabular-nums"
          title="Các đơn chưa ghim sẵn tọa độ sẽ tự cập nhật vị trí GPS thực tế khi tài xế giao tới nơi"
        >
          Có tọa độ: {pinnedCount}/{totalCount}
        </span>
        <button
          type="button"
          onClick={onFitBounds}
          className="bg-white/95 hover:bg-white text-slate-800 hover:text-blue-600 border border-slate-200/90 px-3 py-1.5 rounded-lg shadow-sm text-xs font-semibold inline-flex items-center gap-1.5 transition-colors active:scale-95"
          title="Thu phóng vừa toàn bộ điểm giao & tài xế"
        >
          <svg className="w-3.5 h-3.5 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5l-5-5m5 5v-4m0 4h-4"
            />
          </svg>
          Căn giữa
        </button>
      </div>

      {/* Góc dưới trái: Hộp chú thích ký hiệu gọn gàng, đóng/mở 1 chạm */}
      <div className="absolute bottom-3 left-3 z-[500] pointer-events-auto">
        {isLegendOpen ? (
          <div className="w-52 bg-white/95 backdrop-blur-sm border border-slate-200/90 rounded-xl shadow-md overflow-hidden text-xs">
            <button
              type="button"
              onClick={() => setIsLegendOpen(false)}
              className="w-full px-3 py-2 flex items-center justify-between border-b border-slate-100 hover:bg-slate-50/80 transition-colors"
              title="Thu gọn bảng ký hiệu"
            >
              <span className="font-semibold text-slate-800">Ký hiệu bản đồ</span>
              <svg className="w-3.5 h-3.5 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
            </button>

            <div className="px-3 py-2 space-y-1.5 tabular-nums">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 text-slate-700 font-medium">
                  <span className="w-4 h-4 rounded-full bg-red-500 flex items-center justify-center text-white shrink-0">
                    <svg className="w-2.5 h-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M13 10V3L4 14h7v7l9-11h-7z" />
                    </svg>
                  </span>
                  Tài xế đang chạy
                </span>
                <span className="font-semibold text-slate-700">{liveDriverCount}</span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 text-slate-700">
                  <span className="w-4 h-4 flex items-center justify-center shrink-0">
                    <span className="w-2.5 h-2.5 rounded-full bg-blue-500"></span>
                  </span>
                  Đang giao
                </span>
                <span className="font-semibold text-slate-600">{deliveringCount}</span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 text-slate-700">
                  <span className="w-4 h-4 flex items-center justify-center shrink-0">
                    <span className="w-2.5 h-2.5 rounded-full bg-purple-500"></span>
                  </span>
                  Đã đến nơi
                </span>
                <span className="font-semibold text-slate-600">{arrivedCount}</span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 text-slate-700">
                  <span className="w-4 h-4 rounded-full bg-emerald-500 flex items-center justify-center text-white shrink-0">
                    <svg className="w-2.5 h-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                    </svg>
                  </span>
                  Hoàn tất
                </span>
                <span className="font-semibold text-slate-600">{deliveredCount}</span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 text-slate-700">
                  <span className="w-4 h-4 flex items-center justify-center shrink-0">
                    <span className="w-2.5 h-2.5 rounded-full bg-slate-400"></span>
                  </span>
                  Chờ giao
                </span>
                <span className="font-semibold text-slate-600">{assignedCount}</span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 text-slate-700">
                  <span className="w-4 h-4 rounded-full bg-red-600 flex items-center justify-center text-white shrink-0">
                    <svg className="w-2.5 h-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </span>
                  Đã hủy
                </span>
                <span className="font-semibold text-slate-600">{canceledCount}</span>
              </div>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setIsLegendOpen(true)}
            className="bg-white/95 hover:bg-white border border-slate-200/90 px-3 py-1.5 rounded-lg shadow-sm text-xs font-semibold text-slate-700 inline-flex items-center gap-2 transition-colors"
            title="Mở bảng chú thích ký hiệu bản đồ"
          >
            <span className="inline-flex items-center -space-x-1">
              <span className="w-2.5 h-2.5 rounded-full bg-red-500 ring-1 ring-white"></span>
              <span className="w-2.5 h-2.5 rounded-full bg-blue-500 ring-1 ring-white"></span>
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 ring-1 ring-white"></span>
            </span>
            Ký hiệu ({liveDriverCount + pinnedCount})
            <svg className="w-3.5 h-3.5 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 15l7-7 7 7" />
            </svg>
          </button>
        )}
      </div>
    </>
  );
};

export default MapOverlayControls;
