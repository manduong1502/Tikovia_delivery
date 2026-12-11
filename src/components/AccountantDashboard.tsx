import React, { useState, useEffect, useRef, useMemo } from 'react';
import * as L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
    Order,
    OrderStatus,
    isTodayDate,
    getOrderActualCOD,
    formatPaymentMethod,
    matchesOrderDateFilter,
    formatOrderShortDate,
    hasAssignedDriver,
    sortOverviewOrders,
    summarizeCollections,
    getShiftReportCash,
    getShiftReportBank,
    getShiftReportNetCash,
    isShiftReportConfirmed,
    isPlaceholderCoord,
    parseFlexibleDate,
    getOrderBusinessDate,
    parseRouteNumber,
    isGenericRoutePlaceholder
} from '../types';
import { computeCashbook, SUMMARY_CALC_VERSION } from '../services/cashbook';
import {
    getCurrentUser,
    getShiftReports,
    getExpenses,
    saveExpenses,
    deleteExpense,
    confirmShiftReport,
    getDailySummaries,
    saveDailySummary
} from '../services/authService';
import { subscribeToDrivers } from '../services/trackingService';
import { getOrders } from '../services/mockDb';
import CameraCapture from './CameraCapture';
import MapOverlayControls from './MapOverlayControls';

interface AccountantDashboardProps {
    orders: Order[];
    onBack: () => void;
}

interface ExpenseRow {
    id: string;
    note: string;
    amount: string;
    image: string;
}

const statusLabels: Record<OrderStatus, string> = {
    [OrderStatus.ASSIGNED]: 'Đã gán',
    [OrderStatus.DELIVERING]: 'Đang giao',
    [OrderStatus.ARRIVED]: 'Đã đến',
    [OrderStatus.DELIVERED]: 'Hoàn tất',
    [OrderStatus.CANCELED]: 'Đã hủy'
};

const getDirectDriveUrl = (url: string | undefined | null) => {
    if (!url) return '';
    if (url.includes('drive.google.com')) {
        try {
            let id = '';
            if (url.includes('/file/d/')) {
                id = url.split('/file/d/')[1].split('/')[0];
            } else if (url.includes('id=')) {
                id = url.split('id=')[1].split('&')[0];
            }
            if (id) {
                return `https://drive.google.com/thumbnail?id=${id}&sz=w1000`;
            }
        } catch (e) {
            return url;
        }
    }
    return url;
};

const getTodayYMD = () => {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const mergeOrdersArchive = (prev: Order[], incoming: Order[]): Order[] => {
    if (prev.length === 0 || incoming.length >= prev.length) return incoming;
    const map = new Map<string, Order>();
    for (const o of incoming) map.set(o.id, o);
    for (const o of prev) {
        if (!map.has(o.id)) map.set(o.id, o);
    }
    return Array.from(map.values());
};

const ACCOUNTANT_PAGE_SIZE = 100;

const AccountantDashboard: React.FC<AccountantDashboardProps> = ({ orders: initialOrders, onBack }) => {
    const currentUser = getCurrentUser();
    const [activeTab, setActiveTab] = useState<'OVERVIEW' | 'MAP' | 'SHIFT_REPORTS' | 'EXPENSES' | 'SUMMARY'>('OVERVIEW');
    const [liveDrivers, setLiveDrivers] = useState<any[]>([]);
    const hasLoadedFullHistoryRef = useRef(false);

    // Data states
    const [ordersData, setOrdersData] = useState<Order[]>(initialOrders);
    const [shiftReports, setShiftReports] = useState<any[]>([]);
    const [expensesList, setExpensesList] = useState<any[]>([]);
    const [dailySummaries, setDailySummaries] = useState<any[]>([]);
    const [isRefreshing, setIsRefreshing] = useState(false);
    const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
    const [confirmingId, setConfirmingId] = useState<string | null>(null);
    const [previewImages, setPreviewImages] = useState<string[]>([]);
    const [currentPreviewIndex, setCurrentPreviewIndex] = useState<number>(0);

    // Filter states for Overview & Shift Reports
    const [dateFilter, setDateFilter] = useState<'TODAY' | 'YESTERDAY' | 'WEEK' | 'CUSTOM' | 'ALL'>('TODAY');
    const [customFromDate, setCustomFromDate] = useState<string>(() => getTodayYMD());
    const [customToDate, setCustomToDate] = useState<string>(() => getTodayYMD());
    const [searchQuery, setSearchQuery] = useState('');
    const [tablePage, setTablePage] = useState(1);
    const [shiftFilter, setShiftFilter] = useState<'TODAY' | 'PENDING' | 'ALL'>('TODAY');
    const [expandedShiftRoutes, setExpandedShiftRoutes] = useState<Record<string, boolean>>({});

    // Expense Form states
    const [expenseRows, setExpenseRows] = useState<ExpenseRow[]>([{ id: Date.now().toString(), note: '', amount: '', image: '' }]);
    const [activeCameraRow, setActiveCameraRow] = useState<string | null>(null);
    const [isSavingExpense, setIsSavingExpense] = useState(false);
    const [expenseMessage, setExpenseMessage] = useState('');

    const [isSavingSummary, setIsSavingSummary] = useState(false);
    const [summaryMessage, setSummaryMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
    const [customPrevBalance, setCustomPrevBalance] = useState<string | null>(null);
    const [isEditingPrevBalance, setIsEditingPrevBalance] = useState(false);

    const mapContainerRef = useRef<HTMLDivElement>(null);
    const mapInstanceRef = useRef<any>(null);

    useEffect(() => {
        setOrdersData((prev) => mergeOrdersArchive(prev, initialOrders));
    }, [initialOrders]);

    useEffect(() => {
        if ((dateFilter === 'CUSTOM' || dateFilter === 'ALL') && !hasLoadedFullHistoryRef.current) {
            hasLoadedFullHistoryRef.current = true;
            (async () => {
                setIsRefreshing(true);
                try {
                    const all = await getOrders({ fullHistory: true });
                    setOrdersData((prev) => mergeOrdersArchive(prev, all));
                } catch (err) {
                    console.error(err);
                } finally {
                    setIsRefreshing(false);
                }
            })();
        }
    }, [dateFilter]);

    useEffect(() => {
        setTablePage(1);
    }, [dateFilter, customFromDate, customToDate, searchQuery]);

    // --- FETCH DATA LIÊN TỤC ---
    const fetchAccountingData = async () => {
        setIsRefreshing(true);
        try {
            const [reports, exps, latestOrders, summaries] = await Promise.all([
                getShiftReports(),
                getExpenses(),
                getOrders(),
                getDailySummaries()
            ]);
            setShiftReports(Array.isArray(reports) ? reports : []);
            setExpensesList(Array.isArray(exps) ? exps : []);
            if (Array.isArray(latestOrders)) setOrdersData((prev) => mergeOrdersArchive(prev, latestOrders));
            setDailySummaries(Array.isArray(summaries) ? summaries : []);
        } catch (error) {
            console.error('Lỗi lấy dữ liệu kế toán:', error);
        } finally {
            setIsRefreshing(false);
        }
    };

    const handleConfirmReportsByDriver = async (driverName: string, reportIds: string[]) => {
        setConfirmingId(driverName);
        try {
            for (const id of reportIds) {
                await confirmShiftReport(id);
            }
            await fetchAccountingData();
        } catch (error: any) {
            alert(error?.message || 'Lỗi xác nhận nộp ca, vui lòng thử lại.');
        } finally {
            setConfirmingId(null);
        }
    };

    const handleDeleteExpenseItem = async (id: string) => {
        if (!window.confirm('Bạn có chắc muốn xóa khoản chi này?')) return;
        try {
            await deleteExpense(id);
            await fetchAccountingData();
        } catch (err: any) {
            alert(err.message || 'Không thể xóa khoản chi trên máy chủ.');
        }
    };

    useEffect(() => {
        fetchAccountingData();
        const interval = setInterval(fetchAccountingData, 10000);
        return () => clearInterval(interval);
    }, []);

    useEffect(() => {
        if (activeTab === 'MAP') {
            const unsubscribe = subscribeToDrivers((data) => {
                setLiveDrivers(data);
            });
            return () => unsubscribe();
        }
        return;
    }, [activeTab]);

    const filteredOverviewOrders = useMemo(() => {
        const now = new Date();
        const customRange = { from: customFromDate, to: customToDate };
        const matched = ordersData.filter(o => {
            if (!matchesOrderDateFilter(o, dateFilter, now, customRange)) return false;
            if (searchQuery.trim()) {
                const q = searchQuery.toLowerCase().trim();
                const matchId = (o.id || '').toLowerCase().includes(q);
                const matchName = (o.customerName || '').toLowerCase().includes(q);
                const matchPhone = (o.customerPhone || '').toLowerCase().includes(q);
                const matchAddr = (o.address || '').toLowerCase().includes(q);
                const matchDriver = (o.driverName || '').toLowerCase().includes(q);
                const matchRoute = (o.routeId || '').toLowerCase().includes(q);
                if (!matchId && !matchName && !matchPhone && !matchAddr && !matchDriver && !matchRoute) return false;
            }
            return true;
        });
        // Đưa toàn bộ đơn đã có tài xế nhận lên đầu trang Tổng quan để dễ theo dõi
        return sortOverviewOrders(matched);
    }, [ordersData, dateFilter, customFromDate, customToDate, searchQuery]);

    const totalOverviewPages = Math.max(1, Math.ceil(filteredOverviewOrders.length / ACCOUNTANT_PAGE_SIZE));
    const pagedOverviewOrders = useMemo(
        () => filteredOverviewOrders.slice((tablePage - 1) * ACCOUNTANT_PAGE_SIZE, tablePage * ACCOUNTANT_PAGE_SIZE),
        [filteredOverviewOrders, tablePage]
    );

    const hasAutoFittedMapRef = useRef(false);

    const fitAccountantMapBounds = () => {
        const map = mapInstanceRef.current;
        if (!map) return;
        try {
            map.invalidateSize(true);
            const pts: [number, number][] = [];
            filteredOverviewOrders.forEach(o => {
                if (o.location && !isPlaceholderCoord(o.location.lat, o.location.lng)) {
                    pts.push([o.location.lat, o.location.lng]);
                }
            });
            liveDrivers.forEach(d => {
                if (d.lat && d.lng) pts.push([d.lat, d.lng]);
            });
            if (pts.length > 0) {
                map.fitBounds(L.latLngBounds(pts), { padding: [50, 50], maxZoom: 16 });
            } else {
                map.setView([16.0544, 108.2022], 13);
            }
        } catch {}
    };

    useEffect(() => {
        if (activeTab !== 'MAP' || !mapContainerRef.current) return;
        hasAutoFittedMapRef.current = false;

        const map = L.map(mapContainerRef.current, { zoomControl: true }).setView([16.0544, 108.2022], 13);
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 19,
            attribution: '© OpenStreetMap'
        }).addTo(map);
        mapInstanceRef.current = map;

        const ro = typeof ResizeObserver !== 'undefined'
            ? new ResizeObserver(() => {
                try {
                    map.invalidateSize(false);
                } catch {}
            })
            : null;
        ro?.observe(mapContainerRef.current);

        const t1 = setTimeout(() => { try { map.invalidateSize(true); } catch {} }, 100);
        const t2 = setTimeout(() => { try { map.invalidateSize(true); } catch {} }, 450);

        return () => {
            clearTimeout(t1);
            clearTimeout(t2);
            ro?.disconnect();
            map.remove();
            mapInstanceRef.current = null;
        };
    }, [activeTab]);

    useEffect(() => {
        if (activeTab !== 'MAP' || !mapInstanceRef.current) return;
        const map = mapInstanceRef.current;
        map.eachLayer((layer: any) => {
            if (layer instanceof L.Marker) map.removeLayer(layer);
        });

        const markers = L.featureGroup();
        const pinnedOrders = filteredOverviewOrders.filter(
            o => o.location && !isPlaceholderCoord(o.location.lat, o.location.lng)
        );
        pinnedOrders.forEach((order: Order) => {
            let color = '#3b82f6';
            let symbol = '';
            if (order.status === OrderStatus.DELIVERED) {
                color = '#22c55e';
                symbol = '<svg style="width:12px;height:12px" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M5 13l4 4L19 7"/></svg>';
            } else if (order.status === OrderStatus.ASSIGNED) {
                color = '#9ca3af';
            } else if (order.status === OrderStatus.ARRIVED) {
                color = '#a855f7';
            } else if (order.status === OrderStatus.CANCELED) {
                color = '#dc2626';
                symbol = '<svg style="width:11px;height:11px" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M6 18L18 6M6 6l12 12"/></svg>';
            }

            const markerHtml = `<div style="background-color: ${color}; width: 24px; height: 24px; border-radius: 50%; border: 2px solid white; display: flex; align-items: center; justify-content: center; box-shadow: 0 2px 5px rgba(0,0,0,0.35); color: white; font-weight: bold; font-size: 11px;">${symbol}</div>`;
            const icon = L.divIcon({ className: 'custom-pin', html: markerHtml, iconSize: [24, 24], iconAnchor: [12, 12] });

            const marker = L.marker([order.location.lat, order.location.lng], { icon })
                .bindPopup(`<b>${order.id}</b><br/>KH: ${order.customerName}<br/>Tài xế: ${order.driverName || 'Chưa gán'}<br/>COD: ${(order.orderValue || 0).toLocaleString()}đ<br/>Trạng thái: ${statusLabels[order.status]}`);
            markers.addLayer(marker);
        });
        if (pinnedOrders.length > 0) markers.addTo(map);

        liveDrivers.forEach(driver => {
            if (driver.lat && driver.lng) {
                const driverIcon = L.divIcon({
                    className: 'driver-live-icon',
                    html: `<div style="background-color: #ef4444; width: 34px; height: 34px; border-radius: 50%; border: 3px solid white; box-shadow: 0 0 14px rgba(239, 68, 68, 0.65); display: flex; align-items: center; justify-content: center; position: relative;">
                            <svg style="width: 18px; height: 18px; color: white;" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 10V3L4 14h7v7l9-11h-7z"></path></svg>
                           </div>`,
                    iconSize: [34, 34],
                    iconAnchor: [17, 17]
                });
                L.marker([driver.lat, driver.lng], { icon: driverIcon, zIndexOffset: 1000 })
                    .bindPopup(`<b>${driver.name}</b><br/>Đang giao: ${driver.orderId || 'Trống'}`)
                    .addTo(map);
            }
        });

        if (!hasAutoFittedMapRef.current && (pinnedOrders.length > 0 || liveDrivers.length > 0)) {
            hasAutoFittedMapRef.current = true;
            setTimeout(fitAccountantMapBounds, 150);
        }
    }, [activeTab, filteredOverviewOrders, liveDrivers]);

    // --- TÍNH TOÁN DATA ---
    const overviewCollections = summarizeCollections(filteredOverviewOrders);
    const totalRevenue = overviewCollections.total;
    const totalCashRevenue = overviewCollections.cash;
    const totalBankRevenue = overviewCollections.bank;
    const pendingRevenue = filteredOverviewOrders
        .filter(o => o.status !== OrderStatus.DELIVERED && o.status !== OrderStatus.CANCELED)
        .reduce((sum, o) => sum + (o.orderValue || 0), 0);
    const statusCounts = filteredOverviewOrders.reduce((acc, o) => {
        acc[o.status] = (acc[o.status] || 0) + 1;
        return acc;
    }, {} as Record<string, number>);
    const activeDriversCount = new Set(
        filteredOverviewOrders
            .filter(o => o.status === OrderStatus.DELIVERING || o.status === OrderStatus.ASSIGNED || o.status === OrderStatus.ARRIVED)
            .map(o => o.driverName)
    ).size;

    const handleExportAccountingCSV = () => {
        const headers = ['Mã đơn', 'Thời gian', 'Tuyến', 'Tài xế', 'Khách hàng', 'SĐT', 'Địa chỉ', 'Tiền hàng', 'Thực thu COD', 'Hình thức TT', 'Đã nộp ca', 'Trạng thái'];
        const rows = filteredOverviewOrders.map(o => {
            const actualCOD = getOrderActualCOD(o);
            return [
                o.id,
                o.createdAt || '',
                o.routeId || '',
                o.driverName || '',
                `"${(o.customerName || '').replace(/"/g, '""')}"`,
                o.customerPhone || '',
                `"${(o.address || '').replace(/"/g, '""')}"`,
                o.orderValue || 0,
                actualCOD !== null ? actualCOD : '',
                formatPaymentMethod(o.paymentMethod || o.codTransaction?.method),
                o.isSettled ? 'Đã nộp' : 'Chưa nộp',
                statusLabels[o.status] || o.status
            ].join(',');
        });
        const csvContent = '\uFEFF' + [headers.join(','), ...rows].join('\n');
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.setAttribute('download', `ke-toan-tikovia-${new Date().toISOString().slice(0, 10)}.csv`);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    };

    const safeShiftReports = Array.isArray(shiftReports) ? shiftReports : [];
    const safeExpensesList = Array.isArray(expensesList) ? expensesList : [];

    const isReportConfirmed = (r: any) => isShiftReportConfirmed(r);

    const filteredShiftReports = safeShiftReports.filter(r => {
        if (shiftFilter === 'TODAY') return isTodayDate(r.createdAt || r.timestamp);
        if (shiftFilter === 'PENDING') return !isReportConfirmed(r);
        return true;
    });

    const pendingReportsCount = safeShiftReports.filter(r => !isReportConfirmed(r)).length;

    // Tiền mặt tài xế phải nộp (đã trừ phí ứng) và phần CK/QR cần đối chiếu sao kê ngân hàng
    const totalDisplayedShiftMoney = filteredShiftReports.reduce((sum, r) => sum + getShiftReportNetCash(r), 0);
    const totalDisplayedShiftBank = filteredShiftReports.reduce((sum, r) => sum + getShiftReportBank(r), 0);

    // Chuẩn hóa danh sách Tuyến (Tuyến 1 -> Tuyến 2 -> Tuyến 3...) và gom đơn hàng vào đúng từng Tuyến cho mỗi báo cáo
    const getDayKeyFromAny = (input: any): string => {
        const d = parseFlexibleDate(input);
        if (!d) return 'unknown-day';
        const pad = (n: number) => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    };

    const normalizedRoutesByReportKey = useMemo(() => {
        const result = new Map<
            string,
            Array<{
                routeKey: string;
                routeName: string;
                cod: number;
                cash?: number;
                bank?: number;
                count: number;
                orders: Order[];
            }>
        >();

        const byDriverDay = new Map<string, Array<{ rep: any; repKey: string }>>();
        safeShiftReports.forEach((rep, idx) => {
            const repKey = String(rep.id || `rep-${idx}`);
            const driverKey = String(rep.driverId || rep.driverUsername || rep.driverName || 'other')
                .trim()
                .toLowerCase();
            const dayKey = getDayKeyFromAny(rep.createdAt || rep.timestamp);
            const k = `${driverKey}__${dayKey}`;
            const list = byDriverDay.get(k) || [];
            list.push({ rep, repKey });
            byDriverDay.set(k, list);
        });

        byDriverDay.forEach((entries) => {
            const chrono = [...entries].sort((a, b) => {
                const tA = parseFlexibleDate(a.rep.createdAt || a.rep.timestamp)?.getTime() ?? 0;
                const tB = parseFlexibleDate(b.rep.createdAt || b.rep.timestamp)?.getTime() ?? 0;
                return tA - tB;
            });

            const usedNums = new Set<number>();
            let maxNum = 0;

            for (const { rep, repKey } of chrono) {
                // Tập hợp toàn bộ đơn thuộc báo cáo này
                const reportOrdersMap = new Map<string, Order>();
                if (Array.isArray(rep.orders)) {
                    rep.orders.forEach((o: Order) => {
                        if (o && o.id) reportOrdersMap.set(o.id, o);
                    });
                }
                if (Array.isArray(rep.orderIds)) {
                    rep.orderIds.forEach((oid: string) => {
                        if (!reportOrdersMap.has(oid)) {
                            const found = ordersData.find((x) => x.id === oid);
                            if (found) reportOrdersMap.set(found.id, found);
                        }
                    });
                }
                ordersData.forEach((x) => {
                    if (x.shiftReportId && rep.id && x.shiftReportId === rep.id && !reportOrdersMap.has(x.id)) {
                        reportOrdersMap.set(x.id, x);
                    }
                });
                const allRepOrders = Array.from(reportOrdersMap.values());

                const rawRoutes =
                    Array.isArray(rep.routeBreakdown) && rep.routeBreakdown.length > 0
                        ? rep.routeBreakdown
                        : [
                              {
                                  routeName: String(rep.shiftName || '').replace(/^Nộp tuyến:\s*/i, '').trim(),
                                  cod: Number(rep.totalCOD) || 0,
                                  cash: getShiftReportCash(rep),
                                  bank: getShiftReportBank(rep),
                                  count: Number(rep.totalDelivered) || allRepOrders.length,
                                  orders: allRepOrders
                              }
                          ];

                const usedOrderIdsInRep = new Set<string>();
                const builtRoutes = rawRoutes.map((bDown: any, bIdx: number) => {
                    const rawName = String(bDown?.routeName || '').trim();
                    let finalName = rawName;
                    if (isGenericRoutePlaceholder(rawName)) {
                        maxNum += 1;
                        usedNums.add(maxNum);
                        finalName = `Tuyến ${maxNum}`;
                    } else {
                        const p = parseRouteNumber(rawName);
                        if (p !== null) {
                            if (!usedNums.has(p)) {
                                usedNums.add(p);
                                maxNum = Math.max(maxNum, p);
                                finalName = `Tuyến ${p}`;
                            } else {
                                maxNum += 1;
                                usedNums.add(maxNum);
                                finalName = `Tuyến ${maxNum}`;
                            }
                        } else {
                            maxNum += 1;
                        }
                    }

                    let routeOrders: Order[] = [];
                    if (Array.isArray(bDown?.orders) && bDown.orders.length > 0) {
                        routeOrders = bDown.orders;
                    } else if (Array.isArray(bDown?.orderIds) && bDown.orderIds.length > 0) {
                        const idSet = new Set(bDown.orderIds.map(String));
                        routeOrders = allRepOrders.filter((o) => idSet.has(String(o.id)));
                    } else if (rawRoutes.length === 1) {
                        routeOrders = allRepOrders;
                    } else {
                        routeOrders = allRepOrders.filter((o) => {
                            if (usedOrderIdsInRep.has(o.id)) return false;
                            const rLow = String(o.routeId || '').trim().toLowerCase();
                            return (
                                rLow === finalName.toLowerCase() ||
                                (rawName && !isGenericRoutePlaceholder(rawName) && rLow === rawName.toLowerCase())
                            );
                        });
                    }
                    routeOrders.forEach((o) => usedOrderIdsInRep.add(o.id));

                    return {
                        routeKey: `${repKey}__${bIdx}`,
                        routeName: finalName,
                        cod: Number(bDown?.cod) || 0,
                        cash: bDown?.cash !== undefined ? Number(bDown.cash) : undefined,
                        bank: bDown?.bank !== undefined ? Number(bDown.bank) : undefined,
                        count: routeOrders.length > 0 ? routeOrders.length : Number(bDown?.count) || 0,
                        orders: routeOrders
                    };
                });

                // Gắn nốt các đơn còn dư trong báo cáo chưa khớp tên tuyến vào tuyến cuối cùng của báo cáo đó
                const leftover = allRepOrders.filter((o) => !usedOrderIdsInRep.has(o.id));
                if (leftover.length > 0 && builtRoutes.length > 0) {
                    const last = builtRoutes[builtRoutes.length - 1];
                    last.orders = [...last.orders, ...leftover];
                    last.count = last.orders.length;
                }

                // Dự phòng khi chạy chế độ không qua Backend: tự động khớp đơn DELIVERED cùng ngày của tài xế đó
                const totalMatchedInRep = builtRoutes.reduce((s, rt) => s + rt.orders.length, 0);
                if (totalMatchedInRep === 0 && ordersData.length > 0) {
                    const repDayKey = getDayKeyFromAny(rep.createdAt || rep.timestamp);
                    const sameDayDelivered = ordersData.filter((o) => {
                        if (o.status !== OrderStatus.DELIVERED) return false;
                        if (o.shiftReportId && rep.id && o.shiftReportId !== rep.id) return false;
                        const matchDriver =
                            (rep.driverId && o.driverId === rep.driverId) ||
                            (rep.driverName &&
                                String(o.driverName || '').trim().toLowerCase() ===
                                    String(rep.driverName).trim().toLowerCase());
                        if (!matchDriver) return false;
                        const oDay = getOrderBusinessDate(o);
                        if (!oDay) return false;
                        const pad = (n: number) => String(n).padStart(2, '0');
                        const oKey = `${oDay.getFullYear()}-${pad(oDay.getMonth() + 1)}-${pad(oDay.getDate())}`;
                        return oKey === repDayKey;
                    });
                    if (sameDayDelivered.length > 0 && builtRoutes.length === 1) {
                        builtRoutes[0].orders = sameDayDelivered;
                        builtRoutes[0].count = sameDayDelivered.length;
                    } else if (sameDayDelivered.length > 0) {
                        let cursor = 0;
                        builtRoutes.forEach((rt, rIdx) => {
                            if (rIdx === builtRoutes.length - 1) {
                                rt.orders = sameDayDelivered.slice(cursor);
                            } else {
                                const picked: Order[] = [];
                                let accSum = 0;
                                while (cursor < sameDayDelivered.length) {
                                    const cand = sameDayDelivered[cursor];
                                    const val = getOrderActualCOD(cand) ?? cand.orderValue ?? 0;
                                    if (picked.length === 0 || accSum + val <= rt.cod + 1) {
                                        picked.push(cand);
                                        accSum += val;
                                        cursor += 1;
                                        if (Math.abs(accSum - rt.cod) <= 1) break;
                                    } else {
                                        break;
                                    }
                                }
                                rt.orders = picked;
                            }
                            rt.count = rt.orders.length > 0 ? rt.orders.length : rt.count;
                        });
                    }
                }

                result.set(repKey, builtRoutes);
            }
        });

        return result;
    }, [safeShiftReports, ordersData]);

    // Group reports by driverName
    const reportsByDriver = filteredShiftReports.reduce((acc, report) => {
        const name = report.driverName || 'Khác';
        if (!acc[name]) {
            acc[name] = {
                driverName: name,
                reports: [],
                totalThucNop: 0,
                confirmedThucNop: 0,
                unconfirmedThucNop: 0,
                totalCOD: 0,
                totalCash: 0,
                totalBank: 0,
                totalFee: 0,
                feeNotes: [],
                images: [],
                idList: [],
                unconfirmedIds: [],
                allConfirmed: true
            };
        }

        acc[name].reports.push(report);
        acc[name].totalCOD += Number(report.totalCOD) || 0;
        acc[name].totalCash += getShiftReportCash(report);
        acc[name].totalBank += getShiftReportBank(report);
        acc[name].totalFee += Number(report.additionalFee) || 0;
        if (report.feeNote && String(report.feeNote).trim()) {
            acc[name].feeNotes.push(String(report.feeNote).trim());
        }

        const thucNop = getShiftReportNetCash(report);
        acc[name].totalThucNop += thucNop;
        acc[name].idList.push(report.id);

        if (!isReportConfirmed(report)) {
            acc[name].allConfirmed = false;
            acc[name].unconfirmedIds.push(report.id);
            acc[name].unconfirmedThucNop += thucNop;
        } else {
            acc[name].confirmedThucNop += thucNop;
        }

        if (report.feeImage) acc[name].images.push(report.feeImage);
        if (report.shiftImages) {
            if (Array.isArray(report.shiftImages)) {
                acc[name].images.push(...report.shiftImages);
            } else if (typeof report.shiftImages === 'string') {
                const str = report.shiftImages;
                if (str.startsWith('[')) {
                    try {
                        acc[name].images.push(...JSON.parse(str));
                    } catch (e) {}
                } else {
                    acc[name].images.push(...str.split(/[\n,]+/).map((i: string) => i.trim()).filter(Boolean));
                }
            }
        }
        if (report.shiftImage) acc[name].images.push(report.shiftImage);

        return acc;
    }, {} as Record<string, any>);

    const groupedReports = (Object.values(reportsByDriver) as Array<{
        driverName: string;
        reports: any[];
        totalThucNop: number;
        confirmedThucNop: number;
        unconfirmedThucNop: number;
        totalCOD: number;
        totalCash: number;
        totalBank: number;
        totalFee: number;
        feeNotes: string[];
        images: string[];
        idList: string[];
        unconfirmedIds: string[];
        allConfirmed: boolean;
    }>).map((grp) => ({
        ...grp,
        // Sắp xếp ngày mới nhất lên trên, nhưng TRONG CÙNG 1 NGÀY thì xếp theo thứ tự Tuyến 1 -> Tuyến 2 -> Tuyến 3
        reports: [...grp.reports].sort((a, b) => {
            const dayA = getDayKeyFromAny(a.createdAt || a.timestamp);
            const dayB = getDayKeyFromAny(b.createdAt || b.timestamp);
            if (dayA !== dayB) return dayB.localeCompare(dayA);
            const tA = parseFlexibleDate(a.createdAt || a.timestamp)?.getTime() ?? 0;
            const tB = parseFlexibleDate(b.createdAt || b.timestamp)?.getTime() ?? 0;
            return tA - tB;
        })
    }));

    // --- XỬ LÝ NHẬP CHI TIÊU ĐỘNG (BẮT BUỘC CHỤP / TẢI ẢNH XONG MỚI CHO LÊN PHIẾU CHI) ---
    const handleExpenseChange = (index: number, field: keyof ExpenseRow, value: string) => {
        const newRows = [...expenseRows];
        newRows[index] = { ...newRows[index], [field]: value };
        setExpenseRows(newRows);
    };

    const handleAddExpenseRow = () => {
        setExpenseRows(prev => [...prev, { id: `${Date.now()}-${Math.random()}`, note: '', amount: '', image: '' }]);
    };

    const handleRemoveExpenseRow = (id: string) => {
        if (expenseRows.length === 1) {
            setExpenseRows([{ id: Date.now().toString(), note: '', amount: '', image: '' }]);
            return;
        }
        setExpenseRows(expenseRows.filter(r => r.id !== id));
    };

    const compressExpenseImage = (base64Str: string): Promise<string> =>
        new Promise((resolve) => {
            const img = new Image();
            img.src = base64Str;
            img.onload = () => {
                const canvas = document.createElement('canvas');
                const MAX_W = 800;
                let w = img.width;
                let h = img.height;
                if (w > MAX_W) {
                    h *= MAX_W / w;
                    w = MAX_W;
                }
                canvas.width = w;
                canvas.height = h;
                canvas.getContext('2d')?.drawImage(img, 0, 0, w, h);
                resolve(canvas.toDataURL('image/jpeg', 0.7));
            };
            img.onerror = () => resolve(base64Str);
        });

    const handleExpenseImageCapture = async (imageData: string) => {
        if (activeCameraRow) {
            const compressed = await compressExpenseImage(imageData);
            setExpenseRows(prev =>
                prev.map(row => (row.id === activeCameraRow ? { ...row, image: compressed } : row))
            );
        }
        setActiveCameraRow(null);
    };

    const handleExpenseFileUpload = (rowId: string, e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = async (ev) => {
            const raw = ev.target?.result as string;
            if (!raw) return;
            const compressed = await compressExpenseImage(raw);
            setExpenseRows(prev => prev.map(r => (r.id === rowId ? { ...r, image: compressed } : r)));
        };
        reader.readAsDataURL(file);
        e.target.value = '';
    };

    const submitExpenses = async () => {
        const missingImageRow = expenseRows.find(
            r => !r.image && (r.note.trim() !== '' || (parseInt(String(r.amount).replace(/\D/g, ''), 10) || 0) > 0)
        );
        if (missingImageRow) {
            setExpenseMessage('Bắt buộc phải chụp hoặc tải ảnh chứng từ xong mới được lên phiếu chi!');
            setTimeout(() => setExpenseMessage(''), 4000);
            return;
        }

        const incompleteAfterPhoto = expenseRows.find(
            r => Boolean(r.image) && (r.note.trim() === '' || (parseInt(String(r.amount).replace(/\D/g, ''), 10) || 0) <= 0)
        );
        if (incompleteAfterPhoto) {
            setExpenseMessage('Đã có ảnh chứng từ — vui lòng nhập đầy đủ Nội dung chi và Số tiền (> 0đ) cho phiếu chi!');
            setTimeout(() => setExpenseMessage(''), 4000);
            return;
        }

        const validExpenses = expenseRows.filter(
            r => Boolean(r.image) && r.note.trim() !== '' && (parseInt(String(r.amount).replace(/\D/g, ''), 10) || 0) > 0
        );
        if (validExpenses.length === 0) {
            setExpenseMessage('Vui lòng chụp ảnh chứng từ trước, sau đó nhập nội dung và số tiền để lên phiếu chi!');
            setTimeout(() => setExpenseMessage(''), 4000);
            return;
        }

        setIsSavingExpense(true);
        try {
            const formattedExpenses = validExpenses.map(e => ({
                note: e.note.trim(),
                amount: parseInt(String(e.amount).replace(/\D/g, ''), 10) || 0,
                image: e.image,
                timestamp: new Date().toLocaleString('vi-VN')
            }));

            await saveExpenses(formattedExpenses, currentUser?.fullName || 'Kế toán');
            setExpenseMessage('Lên phiếu chi thành công!');
            setExpenseRows([{ id: Date.now().toString(), note: '', amount: '', image: '' }]);
            await fetchAccountingData();
        } catch (error: any) {
            setExpenseMessage(error?.message || 'Lỗi khi lưu phiếu chi. Vui lòng thử lại.');
        } finally {
            setIsSavingExpense(false);
            setTimeout(() => setExpenseMessage(''), 3500);
        }
    };

    // --- TỔNG KẾT DÒNG TIỀN ---
    const nowObj = new Date();
    const todayStrDisplay = `${String(nowObj.getDate()).padStart(2, '0')}/${String(nowObj.getMonth() + 1).padStart(2, '0')}/${nowObj.getFullYear()}`;

    const calculateSummary = () => {
        // Sổ quỹ TIỀN MẶT: chỉ cộng tiền mặt (đã trừ phí ứng) của báo cáo Kế toán ĐÃ XÁC NHẬN nhận tiền, theo thời điểm xác nhận.
        // Tồn đầu kỳ = tồn cuối lần chốt sổ gần nhất + mọi thu/chi phát sinh sau lần chốt đó (kể cả các ngày quên chốt sổ).
        const parsedCustom =
            customPrevBalance !== null ? parseInt(customPrevBalance.replace(/[^\d-]/g, ''), 10) || 0 : null;
        return computeCashbook({
            shiftReports: safeShiftReports,
            expenses: safeExpensesList,
            summaries: dailySummaries,
            customPreviousBalance: parsedCustom
        });
    };

    const handleSaveSummary = async () => {
        if (!window.confirm('Bạn có chắc muốn lưu chốt sổ tồn quỹ hôm nay vào hệ thống không?')) return;

        setIsSavingSummary(true);
        setSummaryMessage(null);

        const currentData = calculateSummary();
        const todayDateStr = todayStrDisplay;

        try {
            const res = await saveDailySummary({
                reportDate: todayDateStr,
                date: todayDateStr,
                previousBalance: currentData.previousBalance,
                totalThu: currentData.todayThu,
                totalChi: currentData.todayChi,
                currentBalance: currentData.currentBalance,
                accountantName: currentUser?.fullName || 'Kế toán',
                calcVersion: SUMMARY_CALC_VERSION
            });

            if (res) {
                setSummaryMessage({ type: 'success', text: 'Chốt sổ hôm nay thành công! Đã lưu vào Cơ sở dữ liệu & Google Sheets.' });
                localStorage.setItem('lastSummaryDate', todayDateStr);
                setIsEditingPrevBalance(false);
                await fetchAccountingData();
                setCustomPrevBalance(null);
            } else {
                throw new Error('Lỗi lưu dữ liệu');
            }
        } catch (error: any) {
            setSummaryMessage({ type: 'error', text: error?.message || 'Lỗi không thể chốt sổ, vui lòng thử lại.' });
        } finally {
            setIsSavingSummary(false);
            setTimeout(() => setSummaryMessage(null), 5000);
        }
    };

    const summaryData = calculateSummary();

    if (activeCameraRow) {
        return <CameraCapture onCapture={handleExpenseImageCapture} onCancel={() => setActiveCameraRow(null)} />;
    }

    return (
        <div className="flex flex-col h-full bg-slate-50 relative">
            <div className="bg-white safe-top-header px-4 pb-3.5 sticky top-0 z-10 border-b border-slate-200/80 flex-none">
                <div className="max-w-6xl mx-auto w-full flex items-center justify-between gap-2">
                    <div className="flex flex-col">
                        <h1 className="font-bold text-slate-900 text-lg leading-tight">Kế toán viên</h1>
                        <span className="text-xs text-slate-500 font-medium">Xin chào, {currentUser?.fullName}</span>
                    </div>
                    <div className="flex items-center gap-2">
                        <button
                            onClick={handleExportAccountingCSV}
                            className="text-xs font-semibold bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 px-3.5 py-2 rounded-full transition-colors flex items-center gap-1.5"
                            title="Xuất báo cáo ra Excel (.csv)"
                        >
                            <svg className="w-3.5 h-3.5 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                            Xuất Excel
                        </button>
                        <button onClick={onBack} className="text-red-600 font-semibold text-xs flex items-center gap-1.5 bg-red-50 hover:bg-red-100 border border-red-200/60 px-3.5 py-2 rounded-full transition-colors active:scale-95">
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" /></svg>
                            Đăng xuất
                        </button>
                    </div>
                </div>
            </div>

            <div className="bg-white border-b border-slate-200/80 flex-none">
                <div className="max-w-6xl mx-auto w-full flex overflow-x-auto no-scrollbar px-2">
                    <button onClick={() => setActiveTab('OVERVIEW')} className={`px-4 py-3 text-xs sm:text-sm font-semibold border-b-2 whitespace-nowrap transition-colors ${activeTab === 'OVERVIEW' ? 'border-blue-600 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>Tổng quan</button>
                    <button onClick={() => setActiveTab('MAP')} className={`px-4 py-3 text-xs sm:text-sm font-semibold border-b-2 whitespace-nowrap transition-colors ${activeTab === 'MAP' ? 'border-blue-600 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>Bản đồ Live</button>
                    <button onClick={() => setActiveTab('SHIFT_REPORTS')} className={`px-4 py-3 text-xs sm:text-sm font-semibold border-b-2 whitespace-nowrap transition-colors relative tabular-nums ${activeTab === 'SHIFT_REPORTS' ? 'border-blue-600 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>
                        Chốt ca
                        {pendingReportsCount > 0 && (
                            <span className="ml-1.5 bg-red-600 text-white text-[11px] font-bold px-1.5 py-0.5 rounded-full leading-none">
                                {pendingReportsCount}
                            </span>
                        )}
                    </button>
                    <button onClick={() => setActiveTab('EXPENSES')} className={`px-4 py-3 text-xs sm:text-sm font-semibold border-b-2 whitespace-nowrap transition-colors ${activeTab === 'EXPENSES' ? 'border-blue-600 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>Tổng chi</button>
                    <button onClick={() => setActiveTab('SUMMARY')} className={`px-4 py-3 text-xs sm:text-sm font-semibold border-b-2 whitespace-nowrap transition-colors ${activeTab === 'SUMMARY' ? 'border-blue-600 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>Tổng kết</button>
                </div>
            </div>

            <div className="flex-1 overflow-y-auto no-scrollbar pb-12">
                {activeTab === 'OVERVIEW' && (
                    <div className="max-w-6xl mx-auto w-full p-4 space-y-4">
                        {/* Bộ lọc thời gian & Tìm kiếm */}
                        <div className="bg-white p-3.5 rounded-xl border border-slate-200/80 space-y-2.5">
                            <div className="flex flex-wrap gap-1.5">
                                {([
                                    { key: 'TODAY', label: 'Hôm nay' },
                                    { key: 'YESTERDAY', label: 'Hôm qua' },
                                    { key: 'WEEK', label: '7 ngày' },
                                    { key: 'CUSTOM', label: 'Chọn ngày' },
                                    { key: 'ALL', label: 'Tất cả lịch sử' }
                                ] as const).map(item => (
                                    <button
                                        key={item.key}
                                        onClick={() => setDateFilter(item.key)}
                                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${dateFilter === item.key ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
                                    >
                                        {item.label}
                                    </button>
                                ))}
                            </div>
                            {dateFilter === 'CUSTOM' && (
                                <div className="flex flex-wrap items-center gap-2 bg-blue-50/60 border border-blue-100 px-3 py-2 rounded-lg text-xs">
                                    <span className="font-semibold text-slate-600">Từ ngày:</span>
                                    <input
                                        type="date"
                                        value={customFromDate}
                                        onChange={(e) => setCustomFromDate(e.target.value)}
                                        className="px-2.5 py-1.5 rounded-md border border-slate-200 bg-white font-medium text-slate-800 outline-none focus:border-blue-600"
                                    />
                                    <span className="font-semibold text-slate-600">Đến ngày:</span>
                                    <input
                                        type="date"
                                        value={customToDate}
                                        onChange={(e) => setCustomToDate(e.target.value)}
                                        className="px-2.5 py-1.5 rounded-md border border-slate-200 bg-white font-medium text-slate-800 outline-none focus:border-blue-600"
                                    />
                                </div>
                            )}
                            <input
                                type="text"
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                placeholder="Tìm mã đơn, tên khách, SĐT, địa chỉ, tài xế, tuyến..."
                                className="w-full text-xs sm:text-sm px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg outline-none focus:bg-white focus:border-blue-600 transition-colors"
                            />
                        </div>

                        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
                            <div className="bg-white p-4 rounded-xl border border-slate-200/80">
                                <div className="text-slate-500 text-xs font-medium mb-1">Doanh thu thực tế</div>
                                <div className="text-xl font-bold text-emerald-600">{totalRevenue.toLocaleString()} đ</div>
                                {totalRevenue > 0 && (
                                    <div className="text-[11px] text-slate-500 mt-1 font-medium">
                                        TM: <b className="text-slate-700">{totalCashRevenue.toLocaleString()}đ</b> • CK/QR: <b className="text-blue-600">{totalBankRevenue.toLocaleString()}đ</b>
                                    </div>
                                )}
                            </div>
                            <div className="bg-white p-4 rounded-xl border border-slate-200/80">
                                <div className="text-slate-500 text-xs font-medium mb-1">COD đang giao</div>
                                <div className="text-xl font-bold text-blue-600">{pendingRevenue.toLocaleString()} đ</div>
                            </div>
                            <div className="bg-white p-4 rounded-xl border border-slate-200/80">
                                <div className="text-slate-500 text-xs font-medium mb-1">Tài xế hoạt động</div>
                                <div className="text-xl font-bold text-slate-900">{activeDriversCount}</div>
                            </div>
                            <div className="bg-white p-4 rounded-xl border border-slate-200/80">
                                <div className="text-slate-500 text-xs font-medium mb-1">Đã hoàn tất</div>
                                <div className="text-xl font-bold text-slate-900">{statusCounts[OrderStatus.DELIVERED] || 0} <span className="text-xs font-normal text-slate-500">/ {filteredOverviewOrders.length} đơn</span></div>
                            </div>
                        </div>

                        <div className="bg-white rounded-xl border border-slate-200/80 overflow-hidden">
                            <div className="px-4 py-3 border-b border-slate-200/80 font-semibold text-slate-800 bg-slate-50/70 flex flex-wrap justify-between items-center gap-2">
                                <div className="flex flex-wrap items-center gap-2">
                                    <span className="text-sm tabular-nums">Danh sách đơn hàng ({filteredOverviewOrders.length})</span>
                                    {(() => {
                                        const claimedCnt = filteredOverviewOrders.filter(o => hasAssignedDriver(o)).length;
                                        const unassignedCnt = filteredOverviewOrders.length - claimedCnt;
                                        return (
                                            <span className="text-[11px] font-semibold bg-blue-50 text-blue-700 border border-blue-200 px-2.5 py-0.5 rounded-full tabular-nums">
                                                Đã nhận: {claimedCnt} • Chưa gán: {unassignedCnt}
                                            </span>
                                        );
                                    })()}
                                </div>
                                <span className={`text-xs font-medium ${isRefreshing ? 'text-blue-600' : 'text-slate-400'}`}>Cập nhật tự động</span>
                            </div>
                            <div className="overflow-x-auto">
                                <table className="w-full text-sm text-left">
                                    <thead className="text-xs font-semibold text-slate-500 bg-slate-50 border-b border-slate-200/70">
                                        <tr>
                                            <th className="px-4 py-3">Tuyến</th>
                                            <th className="px-4 py-3">Tài xế</th>
                                            <th className="px-4 py-3">Khách hàng</th>
                                            <th className="px-4 py-3 text-right">Tiền hàng</th>
                                            <th className="px-4 py-3 text-right">Thực nhận (COD)</th>
                                            <th className="px-4 py-3 text-right">Trạng thái</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100">
                                        {pagedOverviewOrders.map((order) => {
                                            const actualCOD = getOrderActualCOD(order);
                                            const shortDate = formatOrderShortDate(order);
                                            const isClaimed = hasAssignedDriver(order);

                                            return (
                                                <tr
                                                    key={order.id}
                                                    onClick={() => setSelectedOrder(order)}
                                                    className={`hover:bg-blue-50/60 cursor-pointer transition-colors ${isClaimed ? 'bg-blue-50/25' : ''}`}
                                                >
                                                    <td className="px-4 py-3 font-semibold text-blue-600 whitespace-nowrap text-xs sm:text-sm">
                                                        <div>{order.routeId || order.id}</div>
                                                        {shortDate && <div className="text-[11px] font-normal text-slate-400 tabular-nums mt-0.5">{shortDate}</div>}
                                                    </td>
                                                    <td className="px-4 py-3 text-slate-700 text-xs sm:text-sm">
                                                        {isClaimed ? (
                                                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-blue-50 text-blue-800 border border-blue-200 font-semibold whitespace-nowrap text-xs">
                                                                <span className="w-1.5 h-1.5 rounded-full bg-blue-600"></span>
                                                                {order.driverName || order.driverId}
                                                            </span>
                                                        ) : (
                                                            <span className="text-amber-600 italic font-medium whitespace-nowrap text-xs">Chưa gán</span>
                                                        )}
                                                    </td>
                                                    <td className="px-4 py-3 font-semibold text-slate-800 text-xs sm:text-sm">
                                                        <div className="line-clamp-1 min-w-[130px]">{order.customerName}</div>
                                                        {order.customerPhone && <div className="text-xs font-normal text-slate-500 tabular-nums mt-0.5">{order.customerPhone}</div>}
                                                    </td>
                                                    <td className="px-4 py-3 text-right tabular-nums text-slate-600 whitespace-nowrap text-xs sm:text-sm">{(order.orderValue || 0).toLocaleString()}</td>
                                                    <td className="px-4 py-3 text-right tabular-nums font-semibold text-emerald-600 whitespace-nowrap text-xs sm:text-sm">
                                                        <div>
                                                            {actualCOD !== null ? actualCOD.toLocaleString() : '-'}
                                                            {order.status === OrderStatus.DELIVERED &&
                                                                formatPaymentMethod(order.paymentMethod || order.codTransaction?.method) !== 'Tiền mặt' && (
                                                                    <span className="ml-1.5 text-[11px] bg-blue-50 text-blue-700 px-2 py-0.5 rounded-md border border-blue-200 font-medium">
                                                                        {formatPaymentMethod(order.paymentMethod || order.codTransaction?.method)}
                                                                    </span>
                                                                )}
                                                            {order.isSettled && <span className="ml-1.5 text-[11px] bg-emerald-50 text-emerald-700 px-2 py-0.5 rounded-md border border-emerald-200 font-medium">Đã nộp</span>}
                                                        </div>
                                                        {order.status === OrderStatus.DELIVERED &&
                                                            actualCOD !== null &&
                                                            actualCOD < (order.orderValue || 0) && (
                                                                <span className="inline-block mt-1 text-[11px] bg-red-50 text-red-600 border border-red-200 px-2 py-0.5 rounded-md font-semibold">
                                                                    Thiếu {((order.orderValue || 0) - actualCOD).toLocaleString()}đ
                                                                </span>
                                                            )}
                                                    </td>
                                                    <td className="px-4 py-3 text-right whitespace-nowrap">
                                                        <span className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border whitespace-nowrap ${
                                                            order.status === OrderStatus.DELIVERED ? 'bg-emerald-50 text-emerald-700 border-emerald-200' :
                                                            order.status === OrderStatus.DELIVERING ? 'bg-blue-50 text-blue-700 border-blue-200' :
                                                            order.status === OrderStatus.CANCELED ? 'bg-red-50 text-red-700 border-red-200' :
                                                            'bg-slate-100 text-slate-600 border-slate-200'
                                                        }`}>
                                                            {statusLabels[order.status]}
                                                        </span>
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                            {totalOverviewPages > 1 && (
                                <div className="px-4 py-3 border-t border-slate-200/80 bg-slate-50/60 flex items-center justify-between text-xs tabular-nums">
                                    <span className="text-slate-500 font-medium">
                                        Trang {tablePage} / {totalOverviewPages} (Tổng {filteredOverviewOrders.length.toLocaleString()} đơn)
                                    </span>
                                    <div className="flex items-center gap-2">
                                        <button
                                            disabled={tablePage <= 1}
                                            onClick={() => setTablePage((p) => Math.max(1, p - 1))}
                                            className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white font-semibold text-slate-700 disabled:opacity-40 hover:bg-slate-100"
                                        >
                                            Trước
                                        </button>
                                        <button
                                            disabled={tablePage >= totalOverviewPages}
                                            onClick={() => setTablePage((p) => Math.min(totalOverviewPages, p + 1))}
                                            className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white font-semibold text-slate-700 disabled:opacity-40 hover:bg-slate-100"
                                        >
                                            Sau
                                        </button>
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                )}

                {activeTab === 'MAP' && (() => {
                    const pinnedMapOrders = filteredOverviewOrders.filter(
                        o => o.location && !isPlaceholderCoord(o.location.lat, o.location.lng)
                    );
                    const countByStatus = (st: OrderStatus) => pinnedMapOrders.filter(o => o.status === st).length;
                    const liveDriverCount = liveDrivers.filter(d => d.lat && d.lng).length;

                    return (
                        <div
                            className="max-w-6xl mx-auto w-full p-3 sm:p-4 flex flex-col"
                            style={{ height: 'calc(100vh - 122px)', minHeight: '520px', boxSizing: 'border-box' }}
                        >
                            <div className="flex-1 w-full rounded-2xl overflow-hidden border border-slate-200/90 shadow-sm relative bg-slate-100">
                                <div
                                    id="accountant-map"
                                    ref={mapContainerRef}
                                    style={{ width: '100%', height: '100%', minHeight: '480px' }}
                                />
                                <MapOverlayControls
                                    liveDriverCount={liveDriverCount}
                                    deliveringCount={countByStatus(OrderStatus.DELIVERING)}
                                    arrivedCount={countByStatus(OrderStatus.ARRIVED)}
                                    deliveredCount={countByStatus(OrderStatus.DELIVERED)}
                                    assignedCount={countByStatus(OrderStatus.ASSIGNED)}
                                    canceledCount={countByStatus(OrderStatus.CANCELED)}
                                    pinnedCount={pinnedMapOrders.length}
                                    totalCount={filteredOverviewOrders.length}
                                    onFitBounds={fitAccountantMapBounds}
                                />
                            </div>
                        </div>
                    );
                })()}

                {activeTab === 'SHIFT_REPORTS' && (
                    <div className="max-w-3xl mx-auto w-full p-4 space-y-4 tabular-nums">
                        <div className="bg-blue-600 rounded-2xl p-5 text-white shadow-sm flex items-center justify-between">
                            <div>
                                <h2 className="text-blue-100 text-xs font-medium mb-1">
                                    Tiền mặt nộp chốt ca ({shiftFilter === 'TODAY' ? 'Hôm nay' : shiftFilter === 'PENDING' ? 'Chờ duyệt' : 'Tất cả'})
                                </h2>
                                <div className="text-3xl font-bold tracking-tight">{totalDisplayedShiftMoney.toLocaleString()} <span className="text-base font-normal text-blue-200">đ</span></div>
                                {totalDisplayedShiftBank > 0 && (
                                    <div className="text-xs text-blue-100 mt-1.5">
                                        CK / QR cần đối chiếu sao kê: <b className="text-white">{totalDisplayedShiftBank.toLocaleString()}đ</b>
                                    </div>
                                )}
                            </div>
                            <div className="bg-white/15 p-3 rounded-full">
                                <svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                            </div>
                        </div>

                        <div className="flex flex-wrap justify-between items-center gap-2 px-1 pt-2">
                            <div className="flex gap-1.5">
                                <button
                                    onClick={() => setShiftFilter('TODAY')}
                                    className={`px-3 py-1.5 rounded-lg text-xs font-bold ${shiftFilter === 'TODAY' ? 'bg-blue-600 text-white' : 'bg-white text-gray-600 border border-gray-200'}`}
                                >
                                    Hôm nay
                                </button>
                                <button
                                    onClick={() => setShiftFilter('PENDING')}
                                    className={`px-3 py-1.5 rounded-lg text-xs font-bold ${shiftFilter === 'PENDING' ? 'bg-orange-500 text-white' : 'bg-white text-gray-600 border border-gray-200'}`}
                                >
                                    Chờ duyệt ({pendingReportsCount})
                                </button>
                                <button
                                    onClick={() => setShiftFilter('ALL')}
                                    className={`px-3 py-1.5 rounded-lg text-xs font-bold ${shiftFilter === 'ALL' ? 'bg-blue-600 text-white' : 'bg-white text-gray-600 border border-gray-200'}`}
                                >
                                    Tất cả ({safeShiftReports.length})
                                </button>
                            </div>
                            <button onClick={fetchAccountingData} className="text-xs text-blue-600 font-bold bg-blue-50 px-3 py-1.5 rounded-full flex items-center gap-1">
                                <svg className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
                                Làm mới
                            </button>
                        </div>

                        {filteredShiftReports.length === 0 ? (
                            <div className="text-center py-10 bg-white rounded-xl border border-gray-100">
                                <p className="text-gray-400 font-medium">Chưa có báo cáo chốt ca nào trong mục này</p>
                            </div>
                        ) : (
                            <div className="space-y-4">
                                {groupedReports.map((group, idx) => {
                                    const groupRouteEntries = group.reports.reduce(
                                        (
                                            accList: Array<{
                                                report: any;
                                                route: {
                                                    routeKey: string;
                                                    routeName: string;
                                                    cod: number;
                                                    cash?: number;
                                                    bank?: number;
                                                    count: number;
                                                    orders: Order[];
                                                };
                                                bIdx: number;
                                            }>,
                                            r: any
                                        ) => {
                                            const repIndexInSafe = safeShiftReports.indexOf(r);
                                            const repKey = String(r.id || `rep-${repIndexInSafe}`);
                                            const routes = normalizedRoutesByReportKey.get(repKey) || [];
                                            routes.forEach((rt, bIdx) => {
                                                accList.push({ report: r, route: rt, bIdx });
                                            });
                                            return accList;
                                        },
                                        []
                                    );
                                    const expandableKeys = groupRouteEntries
                                        .filter((x) => x.route.orders.length > 0)
                                        .map((x) => x.route.routeKey);
                                    const allGroupExpanded =
                                        expandableKeys.length > 0 &&
                                        expandableKeys.every((k) => Boolean(expandedShiftRoutes[k]));

                                    return (
                                    <div key={idx} className="bg-white border border-gray-100 rounded-2xl p-5 shadow-sm hover:shadow-md transition-shadow">
                                        <div className="flex justify-between items-start mb-4 gap-2">
                                            <div>
                                                <div className="font-bold text-gray-800 text-lg flex items-center gap-2">
                                                    <div className="w-8 h-8 rounded-full bg-blue-100 text-blue-600 flex items-center justify-center shrink-0">
                                                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" /></svg>
                                                    </div>
                                                    {group.driverName}
                                                </div>
                                                <div className="text-xs text-gray-500 font-medium ml-10 flex flex-wrap items-center gap-2">
                                                    <span>
                                                        Tiếp nhận {group.reports.length} báo cáo • {groupRouteEntries.length} tuyến
                                                    </span>
                                                    {expandableKeys.length > 0 && (
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                setExpandedShiftRoutes((prev) => {
                                                                    const next = { ...prev };
                                                                    expandableKeys.forEach((k) => {
                                                                        next[k] = !allGroupExpanded;
                                                                    });
                                                                    return next;
                                                                });
                                                            }}
                                                            className="text-blue-600 hover:text-blue-700 font-semibold underline underline-offset-2"
                                                        >
                                                            {allGroupExpanded ? 'Thu gọn tất cả tuyến' : 'Mở xem đơn tất cả tuyến'}
                                                        </button>
                                                    )}
                                                </div>
                                            </div>
                                            {group.allConfirmed ? (
                                                <div className="bg-emerald-50 text-emerald-700 font-semibold px-3 py-1.5 rounded-lg text-xs border border-emerald-200 flex items-center gap-1 shrink-0">
                                                    <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" /></svg>
                                                    Đã duyệt hết
                                                </div>
                                            ) : (
                                                <div className="bg-orange-50 text-orange-700 font-semibold px-3 py-1.5 rounded-lg text-xs border border-orange-200 flex items-center gap-1.5 shrink-0">
                                                    <span className="w-2 h-2 rounded-full bg-orange-500"></span>
                                                    Chờ Kế toán duyệt ({group.unconfirmedIds.length})
                                                </div>
                                            )}
                                        </div>

                                        <div className="mb-4 space-y-2.5">
                                            {groupRouteEntries.map(({ report: r, route }) => {
                                                const confirmedThis = isReportConfirmed(r);
                                                const statusBadge = confirmedThis ? (
                                                    <span className="text-[11px] font-semibold bg-emerald-50 text-emerald-700 px-2 py-0.5 rounded border border-emerald-200">Đã thu</span>
                                                ) : (
                                                    <span className="text-[11px] font-semibold bg-orange-50 text-orange-700 px-2 py-0.5 rounded border border-orange-200">Chờ thu</span>
                                                );
                                                const renderSplit = (cash?: number, bank?: number) =>
                                                    cash !== undefined && bank !== undefined && bank > 0 ? (
                                                        <span className="block text-[11px] text-slate-500 text-right font-medium">
                                                            TM {Number(cash).toLocaleString()} • CK/QR {Number(bank).toLocaleString()}
                                                        </span>
                                                    ) : null;

                                                const routeOrders = route.orders;
                                                const hasOrders = routeOrders.length > 0;
                                                const isExpanded = Boolean(expandedShiftRoutes[route.routeKey]);
                                                const routeNumBadge = parseRouteNumber(route.routeName);
                                                const displayCount = hasOrders ? routeOrders.length : route.count;

                                                return (
                                                    <div
                                                        key={route.routeKey}
                                                        className={`rounded-xl border transition-colors overflow-hidden ${
                                                            isExpanded
                                                                ? 'bg-white border-blue-200 shadow-sm'
                                                                : 'bg-slate-50/90 border-slate-200/80 hover:border-blue-200'
                                                        }`}
                                                    >
                                                        <div
                                                            role={hasOrders ? 'button' : undefined}
                                                            tabIndex={hasOrders ? 0 : undefined}
                                                            onClick={() => {
                                                                if (!hasOrders) return;
                                                                setExpandedShiftRoutes((prev) => ({
                                                                    ...prev,
                                                                    [route.routeKey]: !prev[route.routeKey]
                                                                }));
                                                            }}
                                                            onKeyDown={(e) => {
                                                                if (!hasOrders) return;
                                                                if (e.key === 'Enter' || e.key === ' ') {
                                                                    e.preventDefault();
                                                                    setExpandedShiftRoutes((prev) => ({
                                                                        ...prev,
                                                                        [route.routeKey]: !prev[route.routeKey]
                                                                    }));
                                                                }
                                                            }}
                                                            className={`p-3 flex justify-between items-center gap-3 ${
                                                                hasOrders ? 'cursor-pointer hover:bg-blue-50/40 transition-colors' : ''
                                                            }`}
                                                        >
                                                            <div className="flex items-center gap-2.5 min-w-0">
                                                                <div className="w-7 h-7 rounded-lg bg-blue-50 text-blue-700 border border-blue-200/80 font-bold text-xs flex items-center justify-center shrink-0">
                                                                    {routeNumBadge !== null ? routeNumBadge : '•'}
                                                                </div>
                                                                <div className="min-w-0">
                                                                    <div className="flex items-center gap-1.5 flex-wrap">
                                                                        <span className="font-bold text-slate-800 text-[13px] sm:text-sm">
                                                                            {route.routeName}
                                                                        </span>
                                                                        {displayCount > 0 && (
                                                                            <span className="text-[11px] font-semibold bg-white text-slate-600 px-2 py-0.5 rounded border border-slate-200">
                                                                                {displayCount} đơn
                                                                            </span>
                                                                        )}
                                                                        {statusBadge}
                                                                    </div>
                                                                    <span className="text-[11px] text-slate-400 block mt-0.5">
                                                                        {r.timestamp}
                                                                    </span>
                                                                </div>
                                                            </div>

                                                            <div className="flex items-center gap-2.5 shrink-0">
                                                                <div className="text-right">
                                                                    <span className="font-bold text-blue-600 block text-sm sm:text-base">
                                                                        {(Number(route.cod) || 0).toLocaleString()}đ
                                                                    </span>
                                                                    {renderSplit(route.cash, route.bank)}
                                                                </div>
                                                                {hasOrders && (
                                                                    <span
                                                                        className={`text-[11px] font-semibold px-2.5 py-1 rounded-lg border inline-flex items-center gap-1 transition-colors ${
                                                                            isExpanded
                                                                                ? 'bg-slate-100 text-slate-700 border-slate-200'
                                                                                : 'bg-blue-50 text-blue-700 border-blue-200'
                                                                        }`}
                                                                    >
                                                                        <span className="hidden sm:inline">
                                                                            {isExpanded ? 'Thu gọn' : `Xem ${routeOrders.length} đơn`}
                                                                        </span>
                                                                        <svg
                                                                            className={`w-3.5 h-3.5 transition-transform ${
                                                                                isExpanded ? 'rotate-180' : ''
                                                                            }`}
                                                                            fill="none"
                                                                            stroke="currentColor"
                                                                            viewBox="0 0 24 24"
                                                                        >
                                                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M19 9l-7 7-7-7" />
                                                                        </svg>
                                                                    </span>
                                                                )}
                                                            </div>
                                                        </div>

                                                        {/* Danh sách các đơn hàng thuộc riêng Tuyến này — bấm vào đơn để mở popup chi tiết */}
                                                        {isExpanded && hasOrders && (
                                                            <div className="border-t border-slate-200/80 bg-white divide-y divide-slate-100">
                                                                <div className="px-3 py-1.5 bg-slate-50 flex items-center justify-between text-[11px] font-semibold text-slate-500">
                                                                    <span>
                                                                        Các đơn trong {route.routeName} ({routeOrders.length} đơn)
                                                                    </span>
                                                                    <span className="text-blue-600">Bấm vào đơn để xem chi tiết</span>
                                                                </div>
                                                                {routeOrders.map((ord) => {
                                                                    const actualCOD = getOrderActualCOD(ord);
                                                                    const payLabel = formatPaymentMethod(ord.paymentMethod || ord.codTransaction?.method);
                                                                    const isBank = payLabel !== 'Tiền mặt';
                                                                    const shortage =
                                                                        actualCOD !== null && actualCOD < (ord.orderValue || 0)
                                                                            ? (ord.orderValue || 0) - actualCOD
                                                                            : 0;
                                                                    return (
                                                                        <button
                                                                            key={ord.id}
                                                                            type="button"
                                                                            onClick={() =>
                                                                                setSelectedOrder({
                                                                                    ...ord,
                                                                                    routeId:
                                                                                        ord.routeId && !isGenericRoutePlaceholder(ord.routeId)
                                                                                            ? ord.routeId
                                                                                            : route.routeName
                                                                                })
                                                                            }
                                                                            className="w-full text-left px-3 py-2.5 hover:bg-blue-50/60 transition-colors flex items-center justify-between gap-3 group"
                                                                        >
                                                                            <div className="min-w-0 flex-1">
                                                                                <div className="flex items-center gap-1.5 flex-wrap">
                                                                                    <span className="text-[11px] font-mono font-semibold text-blue-700 bg-blue-50 px-1.5 py-0.5 rounded border border-blue-100">
                                                                                        {ord.id}
                                                                                    </span>
                                                                                    <span className="font-semibold text-slate-800 text-xs sm:text-[13px] truncate">
                                                                                        {ord.customerName}
                                                                                    </span>
                                                                                </div>
                                                                                <div className="text-[11px] text-slate-500 line-clamp-1 mt-0.5">
                                                                                    {ord.customerPhone ? `${ord.customerPhone} • ` : ''}
                                                                                    {ord.items && ord.items.length > 0
                                                                                        ? ord.items.join(', ')
                                                                                        : ord.address || 'Không có mô tả mặt hàng'}
                                                                                </div>
                                                                            </div>
                                                                            <div className="text-right shrink-0 flex items-center gap-2">
                                                                                <div>
                                                                                    <div className="font-bold text-emerald-600 text-xs sm:text-[13px]">
                                                                                        {(actualCOD ?? ord.orderValue ?? 0).toLocaleString()}đ
                                                                                    </div>
                                                                                    <div className="flex items-center justify-end gap-1 mt-0.5">
                                                                                        <span
                                                                                            className={`text-[10px] px-1.5 py-0.5 rounded font-semibold border ${
                                                                                                isBank
                                                                                                    ? 'bg-blue-50 text-blue-700 border-blue-200'
                                                                                                    : 'bg-slate-100 text-slate-600 border-slate-200'
                                                                                            }`}
                                                                                        >
                                                                                            {payLabel}
                                                                                        </span>
                                                                                        {shortage > 0 && (
                                                                                            <span className="text-[10px] px-1.5 py-0.5 rounded font-semibold bg-red-50 text-red-600 border border-red-200">
                                                                                                Thiếu {shortage.toLocaleString()}đ
                                                                                            </span>
                                                                                        )}
                                                                                    </div>
                                                                                </div>
                                                                                <svg className="w-4 h-4 text-slate-400 group-hover:text-blue-600 transition-colors" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                                                                                </svg>
                                                                            </div>
                                                                        </button>
                                                                    );
                                                                })}
                                                            </div>
                                                        )}
                                                    </div>
                                                );
                                            })}
                                        </div>

                                        <div className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm bg-slate-50 p-4 rounded-xl border border-slate-100 mb-4">
                                            <div className="text-slate-500 font-medium">Tổng thu hộ:</div>
                                            <div className="text-right font-bold text-slate-800">{group.totalCOD.toLocaleString()}đ</div>

                                            <div className="text-slate-500 font-medium">CK / QR (đã vào tài khoản):</div>
                                            <div className="text-right font-semibold text-slate-600">-{group.totalBank.toLocaleString()}đ</div>

                                            <div className="text-slate-500 font-medium">Tiền mặt tài xế giữ:</div>
                                            <div className="text-right font-bold text-slate-800">{group.totalCash.toLocaleString()}đ</div>

                                            <div className="text-slate-500 font-medium">Phí phát sinh đã ứng:</div>
                                            <div className="text-right font-bold text-red-600">-{group.totalFee.toLocaleString()}đ</div>

                                            {group.feeNotes && group.feeNotes.length > 0 && (
                                                <div className="col-span-2 text-xs bg-amber-50 text-amber-800 px-3 py-2 rounded-lg border border-amber-200 font-medium">
                                                    <b>Lý do phí:</b> {group.feeNotes.join(' | ')}
                                                </div>
                                            )}
                                        </div>

                                        {!group.allConfirmed && group.confirmedThucNop !== 0 && (
                                            <div className="flex justify-between items-center bg-orange-50 px-3.5 py-2.5 rounded-xl border border-orange-200 mb-3">
                                                <div className="text-xs font-bold text-orange-800">
                                                    Cần thu thêm đợt này ({group.unconfirmedIds.length} báo cáo mới):
                                                    <span className="block text-[11px] font-medium text-slate-500">Đã thu trước đó: {group.confirmedThucNop.toLocaleString()}đ</span>
                                                </div>
                                                <div className="text-lg font-bold text-orange-600">{group.unconfirmedThucNop.toLocaleString()}đ</div>
                                            </div>
                                        )}

                                        <div className="flex justify-between items-center mb-4">
                                            <div className="text-sm font-bold text-slate-600">
                                                {group.totalThucNop >= 0
                                                    ? group.reports.length > 1 ? 'Tiền mặt phải nộp (lũy kế):' : 'Tiền mặt phải nộp:'
                                                    : 'Công ty hoàn cho tài xế:'}
                                            </div>
                                            <div className="text-2xl font-bold text-blue-600 tracking-tight">{Math.abs(group.totalThucNop).toLocaleString()}đ</div>
                                        </div>

                                        <div className="pt-4 border-t border-gray-100 flex gap-3">
                                            {group.images && group.images.length > 0 && (
                                                <button onClick={() => { setPreviewImages(group.images); setCurrentPreviewIndex(0); }} className="flex-1 bg-white border-2 border-gray-100 text-gray-700 text-center py-3 rounded-xl text-[13px] font-bold hover:bg-gray-50 hover:border-blue-200 hover:text-blue-600 transition-all flex items-center justify-center gap-2">
                                                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>
                                                    Hóa đơn ({group.images.length})
                                                </button>
                                            )}

                                            {!group.allConfirmed && (
                                                <button
                                                    onClick={() => handleConfirmReportsByDriver(group.driverName, group.unconfirmedIds.length > 0 ? group.unconfirmedIds : group.idList)}
                                                    disabled={confirmingId === group.driverName}
                                                    className={`flex-[1.5] text-white py-3 rounded-xl text-[13px] font-semibold transition-colors flex items-center justify-center gap-2 shadow-sm
                                                    ${confirmingId === group.driverName ? 'bg-slate-400 cursor-not-allowed' : 'bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99]'}`}
                                                >
                                                    {confirmingId === group.driverName ? (
                                                        <><div className="w-5 h-5 border-2 border-white/40 border-t-white rounded-full animate-spin"></div> Đang chốt sổ...</>
                                                    ) : (
                                                        <><svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                                                        {group.confirmedThucNop !== 0
                                                            ? `Xác nhận đã thu thêm ${group.unconfirmedThucNop.toLocaleString()}đ`
                                                            : `Xác nhận đã nhận ${group.unconfirmedThucNop.toLocaleString()}đ tiền mặt`}</>
                                                    )}
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                )}

                {activeTab === 'EXPENSES' && (() => {
                    const readyRows = expenseRows.filter(
                        r => Boolean(r.image) && r.note.trim() !== '' && (parseInt(String(r.amount).replace(/\D/g, ''), 10) || 0) > 0
                    );
                    const hasIncompletePhotoRow = expenseRows.some(
                        r => Boolean(r.image) && (r.note.trim() === '' || (parseInt(String(r.amount).replace(/\D/g, ''), 10) || 0) <= 0)
                    );
                    const canSubmitVoucher = readyRows.length > 0 && !hasIncompletePhotoRow && !isSavingExpense;
                    const totalExpense = expenseRows.reduce(
                        (sum, row) => sum + (row.image ? parseInt(String(row.amount).replace(/\D/g, ''), 10) || 0 : 0),
                        0
                    );

                    return (
                        <div className="max-w-3xl mx-auto w-full p-4 space-y-4 tabular-nums">
                            <div className="flex flex-wrap justify-between items-center gap-2">
                                <div>
                                    <h2 className="font-bold text-slate-900 text-base">Lập phiếu chi tiêu</h2>
                                    <p className="text-xs text-slate-500 mt-0.5">
                                        Quy định: Chụp hoặc tải ảnh hóa đơn / chứng từ trước, sau đó mới điền thông tin lên phiếu chi.
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    onClick={handleAddExpenseRow}
                                    className="px-3 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-xs font-semibold transition-colors"
                                >
                                    + Thêm phiếu chi khác
                                </button>
                            </div>

                            <div className="space-y-3">
                                {expenseRows.map((row, index) => {
                                    const hasPhoto = Boolean(row.image);
                                    return (
                                        <div
                                            key={row.id}
                                            className={`bg-white rounded-xl border p-4 shadow-sm transition-colors ${
                                                hasPhoto ? 'border-emerald-200' : 'border-slate-200/90'
                                            }`}
                                        >
                                            <div className="flex items-center justify-between mb-3">
                                                <div className="flex items-center gap-2">
                                                    <span className="text-xs font-bold text-slate-700">
                                                        Phiếu chi #{index + 1}
                                                    </span>
                                                    {hasPhoto ? (
                                                        <span className="text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 px-2 py-0.5 rounded-md">
                                                            Đã có ảnh chứng từ — Mời nhập thông tin chi
                                                        </span>
                                                    ) : (
                                                        <span className="text-[11px] font-semibold bg-amber-50 text-amber-700 border border-amber-200 px-2 py-0.5 rounded-md">
                                                            Bước 1: Cần chụp ảnh chứng từ trước
                                                        </span>
                                                    )}
                                                </div>
                                                {(expenseRows.length > 1 || hasPhoto || row.note || row.amount) && (
                                                    <button
                                                        type="button"
                                                        onClick={() => handleRemoveExpenseRow(row.id)}
                                                        className="text-xs font-semibold text-red-500 hover:text-red-700 px-2 py-1 rounded hover:bg-red-50 transition-colors"
                                                    >
                                                        Hủy phiếu này
                                                    </button>
                                                )}
                                            </div>

                                            {/* Bước 1: Chụp ảnh hoặc tải ảnh chứng từ */}
                                            {!hasPhoto ? (
                                                <div className="bg-slate-50 border border-dashed border-slate-300 rounded-xl p-4 text-center space-y-3 mb-3">
                                                    <p className="text-xs text-slate-600 font-medium">
                                                        Vui lòng chụp ảnh hóa đơn / chứng từ chi tiêu để mở khóa phiếu chi
                                                    </p>
                                                    <div className="flex flex-wrap justify-center gap-2.5">
                                                        <button
                                                            type="button"
                                                            onClick={() => setActiveCameraRow(row.id)}
                                                            className="px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs sm:text-sm font-bold shadow-sm flex items-center gap-2 active:scale-95 transition-all"
                                                        >
                                                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 13a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
                                                            Chụp ảnh chứng từ
                                                        </button>
                                                        <label className="cursor-pointer px-4 py-2.5 rounded-xl bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 text-xs sm:text-sm font-semibold flex items-center gap-2 transition-colors">
                                                            <svg className="w-4 h-4 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" /></svg>
                                                            Chọn ảnh từ máy
                                                            <input
                                                                type="file"
                                                                accept="image/*"
                                                                className="hidden"
                                                                onChange={(e) => handleExpenseFileUpload(row.id, e)}
                                                            />
                                                        </label>
                                                    </div>
                                                </div>
                                            ) : (
                                                <div className="flex items-center justify-between gap-3 bg-emerald-50/50 border border-emerald-200/80 rounded-xl p-2.5 mb-3">
                                                    <div className="flex items-center gap-3">
                                                        <img
                                                            src={getDirectDriveUrl(row.image)}
                                                            alt="Ảnh chứng từ"
                                                            onClick={() => { setPreviewImages([row.image]); setCurrentPreviewIndex(0); }}
                                                            className="w-14 h-14 object-cover rounded-lg border border-emerald-300 cursor-zoom-in shrink-0 bg-slate-900"
                                                        />
                                                        <div className="text-xs">
                                                            <div className="font-bold text-emerald-800">Đã đính kèm ảnh chứng từ</div>
                                                            <div className="text-slate-500">Bấm vào ảnh để phóng to kiểm tra</div>
                                                        </div>
                                                    </div>
                                                    <div className="flex items-center gap-1.5 shrink-0">
                                                        <button
                                                            type="button"
                                                            onClick={() => setActiveCameraRow(row.id)}
                                                            className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-semibold"
                                                        >
                                                            Chụp lại
                                                        </button>
                                                        <label className="cursor-pointer px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-semibold">
                                                            Đổi ảnh
                                                            <input
                                                                type="file"
                                                                accept="image/*"
                                                                className="hidden"
                                                                onChange={(e) => handleExpenseFileUpload(row.id, e)}
                                                            />
                                                        </label>
                                                    </div>
                                                </div>
                                            )}

                                            {/* Bước 2: Nhập nội dung & số tiền (chỉ mở khóa sau khi đã có ảnh) */}
                                            <div className={`grid grid-cols-1 sm:grid-cols-12 gap-3 ${!hasPhoto ? 'opacity-50 pointer-events-none select-none' : ''}`}>
                                                <div className="sm:col-span-7">
                                                    <label className="block text-xs font-semibold text-slate-600 mb-1">Nội dung chi</label>
                                                    <input
                                                        type="text"
                                                        disabled={!hasPhoto}
                                                        placeholder={hasPhoto ? 'VD: Mua đá kho, đổ xăng, văn phòng phẩm...' : 'Chụp ảnh chứng từ trước khi nhập...'}
                                                        value={row.note}
                                                        onChange={(e) => handleExpenseChange(index, 'note', e.target.value)}
                                                        className="w-full text-sm px-3 py-2.5 border border-slate-200 rounded-lg outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-500/15 bg-white disabled:bg-slate-100"
                                                    />
                                                </div>
                                                <div className="sm:col-span-5">
                                                    <label className="block text-xs font-semibold text-slate-600 mb-1">Số tiền chi (đ)</label>
                                                    <input
                                                        type="text"
                                                        inputMode="numeric"
                                                        disabled={!hasPhoto}
                                                        placeholder={hasPhoto ? 'Nhập số tiền...' : '0'}
                                                        value={row.amount}
                                                        onChange={(e) => {
                                                            const raw = e.target.value.replace(/\D/g, '');
                                                            handleExpenseChange(index, 'amount', raw ? parseInt(raw, 10).toLocaleString('en-US') : '');
                                                        }}
                                                        className="w-full text-sm tabular-nums font-bold text-right px-3 py-2.5 border border-slate-200 rounded-lg outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-500/15 text-red-600 bg-white disabled:bg-slate-100"
                                                    />
                                                </div>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>

                            {totalExpense > 0 && (
                                <div className="flex justify-between items-center px-4 py-3 bg-red-50 rounded-xl border border-red-200">
                                    <span className="font-bold text-red-800 text-sm">Tổng tiền lên phiếu chi ({readyRows.length} phiếu)</span>
                                    <span className="tabular-nums font-bold text-red-600 text-lg">{totalExpense.toLocaleString()} đ</span>
                                </div>
                            )}

                            {expenseMessage && (
                                <div className={`text-sm font-semibold text-center py-2.5 px-3 rounded-xl border ${expenseMessage.includes('thành công') ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-red-50 text-red-600 border-red-200'}`}>
                                    {expenseMessage}
                                </div>
                            )}

                            <button
                                onClick={submitExpenses}
                                disabled={!canSubmitVoucher}
                                className={`w-full py-3.5 rounded-xl text-white font-bold text-base shadow-sm transition-all flex items-center justify-center gap-2 mt-2
                                    ${!canSubmitVoucher ? 'bg-slate-300 text-slate-500 cursor-not-allowed' : 'bg-red-600 hover:bg-red-700 active:scale-[0.99]'}`}
                            >
                                {isSavingExpense ? (
                                    <><div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin"></div> Đang lưu phiếu chi...</>
                                ) : !expenseRows.some(r => Boolean(r.image)) ? (
                                    <>Chụp ảnh chứng từ trước để lên phiếu chi</>
                                ) : !canSubmitVoucher ? (
                                    <>Nhập đủ Nội dung chi & Số tiền (&gt; 0đ) để lên phiếu chi</>
                                ) : (
                                    <><svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg> Lên phiếu chi ({readyRows.length})</>
                                )}
                            </button>

                        {/* Danh sách khoản chi đã lưu */}
                        <div className="bg-white rounded-xl shadow-sm border border-slate-200/80 p-4 mt-4">
                            <h3 className="font-bold text-slate-800 mb-3 text-sm">Lịch sử khoản chi ({safeExpensesList.length})</h3>
                            <div className="space-y-2 max-h-80 overflow-y-auto">
                                {safeExpensesList.length === 0 ? (
                                    <p className="text-center text-xs text-slate-400 py-4">Chưa có khoản chi nào</p>
                                ) : (
                                    safeExpensesList.map(exp => (
                                        <div key={exp.id} className="flex justify-between items-center p-3 bg-slate-50 rounded-lg border border-slate-100 gap-3">
                                            <div className="flex items-center gap-3 min-w-0">
                                                {exp.image && (
                                                    <img
                                                        src={getDirectDriveUrl(exp.image)}
                                                        alt={exp.note}
                                                        onClick={() => { setPreviewImages([exp.image]); setCurrentPreviewIndex(0); }}
                                                        className="w-10 h-10 object-cover rounded-lg border border-slate-200 cursor-zoom-in shrink-0 bg-slate-900"
                                                    />
                                                )}
                                                <div className="flex flex-col min-w-0">
                                                    <span className="font-semibold text-slate-800 text-sm truncate">{exp.note}</span>
                                                    <span className="text-xs text-slate-400">{String(exp.timestamp)} • Bởi: {exp.createdBy}</span>
                                                </div>
                                            </div>
                                            <div className="flex items-center gap-2 shrink-0">
                                                <span className="font-bold text-red-600 text-sm tabular-nums">-{Number(exp.amount).toLocaleString()}đ</span>
                                                {exp.image && (
                                                    <button onClick={() => { setPreviewImages([exp.image]); setCurrentPreviewIndex(0); }} className="text-blue-600 bg-blue-50 p-1.5 rounded-md hover:bg-blue-100" title="Xem ảnh chứng từ">
                                                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>
                                                    </button>
                                                )}
                                                <button
                                                    onClick={() => handleDeleteExpenseItem(exp.id)}
                                                    className="text-slate-400 hover:text-red-600 p-1.5 rounded-lg hover:bg-red-50 transition-colors"
                                                    title="Xóa khoản chi"
                                                >
                                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                                                </button>
                                            </div>
                                        </div>
                                    ))
                                )}
                            </div>
                        </div>
                    </div>
                );
                })()}

                {activeTab === 'SUMMARY' && (
                    <div className="max-w-3xl mx-auto w-full p-4 space-y-5 tabular-nums">
                        <div className="bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 relative overflow-hidden">
                            <h2 className="text-slate-700 text-sm font-bold mb-5 flex justify-between items-center">
                                <span className="flex items-center gap-2">
                                    <span className="w-2.5 h-2.5 rounded-full bg-blue-600"></span>
                                    Cân đối dòng tiền hôm nay
                                </span>
                                <span className="text-xs bg-blue-50 text-blue-700 px-2.5 py-1 rounded-md font-semibold">{todayStrDisplay}</span>
                            </h2>

                            <div className="space-y-4 text-sm sm:text-base font-medium">
                                <div className="flex justify-between items-center pb-3 border-b border-slate-100">
                                    <span className="text-slate-600 flex items-center gap-2">
                                        Tồn quỹ kỳ trước (+)
                                        <button
                                            type="button"
                                            onClick={() => {
                                                if (!isEditingPrevBalance && customPrevBalance === null) {
                                                    setCustomPrevBalance(summaryData.previousBalance.toLocaleString('en-US'));
                                                }
                                                setIsEditingPrevBalance(!isEditingPrevBalance);
                                            }}
                                            className="text-xs font-semibold text-blue-600 bg-blue-50 px-2.5 py-0.5 rounded-md hover:bg-blue-100 transition-colors"
                                        >
                                            {isEditingPrevBalance ? 'Xong' : 'Điều chỉnh'}
                                        </button>
                                    </span>
                                    {isEditingPrevBalance ? (
                                        <input
                                            type="text"
                                            inputMode="numeric"
                                            value={customPrevBalance ?? ''}
                                            onChange={(e) => {
                                                const raw = e.target.value.replace(/\D/g, '');
                                                setCustomPrevBalance(raw ? parseInt(raw, 10).toLocaleString('en-US') : '0');
                                            }}
                                            className="w-36 text-right tabular-nums font-bold text-slate-900 border border-blue-500 rounded-lg px-2.5 py-1 text-sm outline-none"
                                        />
                                    ) : (
                                        <span className="tabular-nums font-bold text-slate-900">{summaryData.previousBalance.toLocaleString()}đ</span>
                                    )}
                                </div>
                                {customPrevBalance === null && summaryData.previousBalanceSource === 'CARRIED_FROM_PRIOR' && summaryData.carriedGapAmount !== 0 && (
                                    <div className="-mt-2 text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                                        Gồm tồn cuối ngày {summaryData.priorSummaryDate} và {summaryData.carriedGapAmount > 0 ? '+' : ''}{summaryData.carriedGapAmount.toLocaleString()}đ thu/chi phát sinh sau lần chốt sổ đó.
                                    </div>
                                )}
                                <div className="flex justify-between items-center pb-3 border-b border-slate-100">
                                    <span className="text-slate-600 flex items-center gap-2"><span className="w-2 h-2 rounded-full bg-emerald-500"></span> Thu tiền mặt nộp ca (đã xác nhận)</span>
                                    <span className="tabular-nums font-bold text-emerald-600">{summaryData.todayThu >= 0 ? '+' : ''}{summaryData.todayThu.toLocaleString()}đ</span>
                                </div>
                                <div className="flex justify-between items-center pb-3 border-b border-slate-100">
                                    <span className="text-slate-600 flex items-center gap-2"><span className="w-2 h-2 rounded-full bg-red-500"></span> Tổng chi hôm nay</span>
                                    <span className="tabular-nums font-bold text-red-600">-{summaryData.todayChi.toLocaleString()}đ</span>
                                </div>

                                <div className="pt-2">
                                    <div className="text-xs text-slate-500 font-semibold mb-1">Tồn quỹ hiện tại (Tiền mặt thực tế)</div>
                                    <div className="text-3xl sm:text-4xl font-bold text-blue-600 tracking-tight">{summaryData.currentBalance.toLocaleString()}<span className="text-lg font-normal text-slate-500 ml-1">đ</span></div>
                                </div>

                                {(summaryData.pendingCount > 0 || summaryData.bankToday > 0) && (
                                    <div className="space-y-2 pt-1 text-xs sm:text-sm">
                                        {summaryData.pendingCount > 0 && (
                                            <div className="flex justify-between items-center gap-3 bg-orange-50 border border-orange-200 text-orange-800 rounded-lg px-3 py-2">
                                                <span>Tài xế đã báo nộp, chưa xác nhận nhận tiền ({summaryData.pendingCount} báo cáo) — chưa cộng vào quỹ</span>
                                                <b className="whitespace-nowrap">{summaryData.pendingCash.toLocaleString()}đ</b>
                                            </div>
                                        )}
                                        {summaryData.bankToday > 0 && (
                                            <div className="flex justify-between items-center gap-3 bg-blue-50 border border-blue-200 text-blue-800 rounded-lg px-3 py-2">
                                                <span>CK / QR trong báo cáo hôm nay — tiền vào tài khoản, không tính vào quỹ tiền mặt</span>
                                                <b className="whitespace-nowrap">{summaryData.bankToday.toLocaleString()}đ</b>
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                        </div>

                        <div className="bg-white rounded-xl shadow-sm border border-slate-200/80 p-4">
                            <h3 className="font-bold text-slate-800 mb-3 text-sm">Khoản chi hôm nay ({safeExpensesList.filter(e => isTodayDate(e.createdAt || e.timestamp)).length})</h3>
                            <div className="space-y-2 max-h-60 overflow-y-auto">
                                {safeExpensesList.filter(e => isTodayDate(e.createdAt || e.timestamp)).length === 0 ? (
                                    <p className="text-center text-xs text-slate-400 py-4">Chưa có khoản chi nào hôm nay</p>
                                ) : (
                                    safeExpensesList.filter(e => isTodayDate(e.createdAt || e.timestamp)).map(exp => (
                                        <div key={exp.id} className="flex justify-between items-center p-3 bg-slate-50 rounded-lg border border-slate-100">
                                            <div className="flex flex-col">
                                                <span className="font-semibold text-slate-800 text-sm">{exp.note}</span>
                                                <span className="text-xs text-slate-400">{String(exp.timestamp)} • Bởi: {exp.createdBy}</span>
                                            </div>
                                            <div className="flex items-center gap-3">
                                                <span className="font-bold text-red-600 text-sm tabular-nums">-{Number(exp.amount).toLocaleString()}đ</span>
                                                {exp.image && (
                                                    <button onClick={() => { setPreviewImages([exp.image]); setCurrentPreviewIndex(0); }} className="text-blue-600 bg-blue-50 p-1.5 rounded-md hover:bg-blue-100">
                                                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>
                                                    </button>
                                                )}
                                            </div>
                                        </div>
                                    ))
                                )}
                            </div>
                        </div>

                        {dailySummaries.length > 0 && (
                            <div className="bg-white rounded-xl shadow-sm border border-slate-200/80 p-4">
                                <h3 className="font-bold text-slate-800 mb-3 text-sm">Lịch sử chốt sổ gần đây</h3>
                                <div className="space-y-2 max-h-60 overflow-y-auto">
                                    {dailySummaries.slice(0, 10).map((s: any, idx: number) => (
                                        <div key={s.id || idx} className="flex justify-between items-center p-3 bg-slate-50 rounded-lg border border-slate-100 text-xs">
                                            <div>
                                                <span className="font-bold text-slate-800 block mb-0.5">Ngày: {s.reportDate || s.date}</span>
                                                <span className="text-slate-500 tabular-nums">Tồn đầu: {Number(s.previousBalance || 0).toLocaleString()}đ • Thu: +{Number(s.totalThu || 0).toLocaleString()}đ • Chi: -{Number(s.totalChi || 0).toLocaleString()}đ</span>
                                            </div>
                                            <div className="text-right">
                                                <span className="font-bold text-blue-600 block tabular-nums text-sm">{Number(s.currentBalance || 0).toLocaleString()}đ</span>
                                                <span className="text-xs text-slate-400">{s.accountantName}</span>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}

                        {summaryMessage && (
                            <div className={`p-3 rounded-xl text-sm font-semibold flex items-center justify-center gap-2 
                                ${summaryMessage.type === 'success' ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-red-50 text-red-600 border border-red-200'}`}>
                                {summaryMessage.type === 'success' ? (
                                    <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" /></svg>
                                ) : (
                                    <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" /></svg>
                                )}
                                {summaryMessage.text}
                            </div>
                        )}

                        <button
                            onClick={handleSaveSummary}
                            disabled={isSavingSummary}
                            className={`w-full py-3.5 mt-4 rounded-xl text-white font-bold text-base shadow-sm active:scale-[0.99] transition-all flex items-center justify-center gap-2
                                ${isSavingSummary ? 'bg-slate-400 cursor-not-allowed' : 'bg-indigo-600 hover:bg-indigo-700'}`}
                        >
                            {isSavingSummary ? (
                                <><div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin"></div> Đang xử lý...</>
                            ) : (
                                <><svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7H5a2 2 0 00-2 2v9a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-3m-1 4l-3 3m0 0l-3-3m3 3V4" /></svg> Lưu / Cập nhật chốt sổ hôm nay</>
                            )}
                        </button>
                    </div>
                )}
            </div>

            {selectedOrder && (
                <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center pointer-events-none">
                    <div className="fixed inset-0 bg-black/50 pointer-events-auto transition-opacity" onClick={() => setSelectedOrder(null)}></div>
                    <div className="relative w-full max-w-lg bg-white rounded-t-2xl sm:rounded-xl shadow-2xl max-h-[90vh] overflow-y-auto pointer-events-auto animate-slide-up sm:animate-none">
                        <div className="sticky top-0 bg-white border-b border-slate-100 p-4 flex items-center justify-between z-10 rounded-t-2xl">
                            <div className="flex flex-col"><h2 className="text-lg font-bold text-slate-800">Chi tiết đơn hàng</h2><span className="text-xs text-slate-400 font-mono">{selectedOrder.id}</span></div>
                            <button onClick={() => setSelectedOrder(null)} className="bg-slate-100 p-2 rounded-full hover:bg-slate-200"><svg className="w-5 h-5 text-slate-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg></button>
                        </div>
                        <div className="p-5 space-y-5 tabular-nums">
                            <div className="flex items-center justify-between bg-blue-50 p-3.5 rounded-xl border border-blue-100">
                                <div><div className="text-xs text-blue-700 font-semibold mb-0.5">Trạng thái hiện tại</div><div className="text-blue-900 font-bold text-base">{statusLabels[selectedOrder.status]}</div></div>
                                <div className="text-right"><div className="text-xs text-blue-700 font-semibold mb-0.5">Nhân viên phụ trách</div><div className="text-blue-900 font-semibold">{selectedOrder.driverName || 'Chưa gán'}</div></div>
                            </div>
                            <div className="space-y-4">
                                <div>
                                    <label className="text-xs font-semibold text-slate-500">Khách hàng</label>
                                    <div className="font-bold text-slate-800 text-base">{selectedOrder.customerName}</div>
                                    {selectedOrder.customerPhone && <div className="text-blue-600 font-semibold text-sm mt-0.5">{selectedOrder.customerPhone}</div>}
                                    <div className="text-slate-600 text-sm mt-0.5">{selectedOrder.address}</div>
                                    {(selectedOrder.routeId || selectedOrder.completedAtFormatted || selectedOrder.createdAt) && (
                                        <div className="text-xs text-slate-400 mt-1 flex flex-wrap gap-2">
                                            {selectedOrder.routeId && <span className="bg-slate-100 text-slate-700 font-semibold px-2 py-0.5 rounded">{selectedOrder.routeId}</span>}
                                            <span>{selectedOrder.completedAtFormatted || formatOrderShortDate(selectedOrder)}</span>
                                        </div>
                                    )}
                                </div>
                                <div className="flex justify-between border-t border-b border-slate-100 py-4">
                                    <div><label className="text-xs font-semibold text-slate-500">Giá trị đơn</label><div className="tabular-nums font-bold text-slate-800 text-base">{(selectedOrder.orderValue || 0).toLocaleString()} đ</div></div>
                                    <div><label className="text-xs font-semibold text-slate-500">Thực thu</label><div className="tabular-nums font-bold text-emerald-600 text-base">{(getOrderActualCOD(selectedOrder) ?? 0).toLocaleString()} đ</div></div>
                                    <div className="text-right"><label className="text-xs font-semibold text-slate-500">Hình thức</label><div className="text-slate-800 font-semibold text-sm">{formatPaymentMethod(selectedOrder.paymentMethod || selectedOrder.codTransaction?.method)}</div></div>
                                </div>
                                <div>
                                    <label className="text-xs font-semibold text-slate-500 block mb-1">
                                        Danh sách mặt hàng ({selectedOrder.items?.length || 0})
                                    </label>
                                    {selectedOrder.items && selectedOrder.items.length > 0 ? (
                                        <ul className="list-disc pl-5 text-sm text-slate-700 space-y-0.5 bg-slate-50 p-3 rounded-lg border border-slate-100">
                                            {selectedOrder.items.map((item, idx) => (
                                                <li key={idx}>{item}</li>
                                            ))}
                                        </ul>
                                    ) : (
                                        <div className="text-xs text-slate-400 italic">Không có mô tả chi tiết mặt hàng</div>
                                    )}
                                </div>
                                {selectedOrder.orderImage && (
                                    <div>
                                        <label className="text-xs font-semibold text-slate-500 block mb-1.5">Ảnh hóa đơn / kiện hàng</label>
                                        <img
                                            src={getDirectDriveUrl(selectedOrder.orderImage)}
                                            alt="Ảnh hóa đơn"
                                            onClick={() => { setPreviewImages([selectedOrder.orderImage as string]); setCurrentPreviewIndex(0); }}
                                            className="w-full max-h-44 object-contain rounded-xl border border-slate-200 bg-slate-900 cursor-zoom-in"
                                        />
                                    </div>
                                )}
                                {selectedOrder.cancelReason && (
                                    <div className="bg-red-50 p-3 rounded-lg border border-red-200 text-xs text-red-700 font-medium">
                                        <b>Lý do sự cố / hủy:</b> {selectedOrder.cancelReason}
                                    </div>
                                )}
                                {selectedOrder.note && (
                                    <div className="bg-amber-50 p-3 rounded-lg border border-amber-200 text-xs text-slate-800 font-medium">
                                        <b>Ghi chú:</b> {selectedOrder.note}
                                    </div>
                                )}
                            </div>

                            <div>
                                <label className="text-xs font-semibold text-slate-500 mb-2 block">Hình ảnh xác thực (POD)</label>
                                {selectedOrder.proofOfDelivery && selectedOrder.proofOfDelivery.imageUrl ? (
                                    <div className="group relative rounded-xl overflow-hidden border border-gray-200 shadow-sm bg-gray-900">
                                        <img
                                            src={getDirectDriveUrl(selectedOrder.proofOfDelivery.imageUrl)}
                                            alt="Proof of Delivery"
                                            onClick={() => { setPreviewImages([selectedOrder.proofOfDelivery!.imageUrl]); setCurrentPreviewIndex(0); }}
                                            className="w-full h-auto max-h-[600px] object-contain mx-auto cursor-zoom-in"
                                        />
                                        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/50 to-transparent p-4 pt-12 text-white">
                                            <div className="text-xs font-medium space-y-1">
                                                <div className="flex items-center gap-1.5 text-gray-200">
                                                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                                                    {new Date(selectedOrder.proofOfDelivery.timestamp || Date.now()).toLocaleString('vi-VN')}
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                ) : (
                                    <div className="bg-gray-100 rounded-xl p-8 text-center text-gray-400 border border-dashed border-gray-300"><svg className="w-10 h-10 mx-auto mb-2 text-gray-300" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>Chưa có ảnh xác thực</div>
                                )}
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {previewImages.length > 0 && (
                <div
                    className="fixed inset-0 z-[100] flex items-center justify-center bg-black/90 backdrop-blur-md p-4 animate-fade-in"
                    onClick={() => setPreviewImages([])}
                >
                    <div className="relative w-full max-w-2xl h-full flex flex-col items-center justify-center gap-4">
                        <button
                            onClick={(e) => { e.stopPropagation(); setPreviewImages([]); }}
                            className="absolute z-10 top-4 left-4 text-white/70 bg-black/50 p-2 rounded-full hover:bg-black/80 hover:text-white transition-colors border border-white/10 shadow-lg"
                        >
                            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M6 18L18 6M6 6l12 12" /></svg>
                        </button>

                        <div className="relative flex-1 w-full flex items-center justify-center">
                            {previewImages.length > 1 && (
                                <button
                                    onClick={(e) => { e.stopPropagation(); setCurrentPreviewIndex(prev => prev > 0 ? prev - 1 : previewImages.length - 1); }}
                                    className="absolute left-2 z-10 bg-black/50 text-white p-3 rounded-full hover:bg-blue-600 transition-colors border border-white/20 shadow-lg backdrop-blur-md"
                                >
                                    <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M15 19l-7-7 7-7" /></svg>
                                </button>
                            )}

                            <img
                                src={getDirectDriveUrl(previewImages[currentPreviewIndex])}
                                alt={`Preview ${currentPreviewIndex + 1}`}
                                className="max-w-full max-h-[80vh] object-contain rounded-xl shadow-2xl ring-1 ring-white/10"
                                onClick={(e) => e.stopPropagation()}
                            />

                            {previewImages.length > 1 && (
                                <button
                                    onClick={(e) => { e.stopPropagation(); setCurrentPreviewIndex(prev => prev < previewImages.length - 1 ? prev + 1 : 0); }}
                                    className="absolute right-2 z-10 bg-black/50 text-white p-3 rounded-full hover:bg-blue-600 transition-colors border border-white/20 shadow-lg backdrop-blur-md"
                                >
                                    <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M9 5l7 7-7 7" /></svg>
                                </button>
                            )}
                        </div>

                        {previewImages.length > 1 && (
                            <div className="flex justify-center gap-2 pb-8" onClick={(e) => e.stopPropagation()}>
                                {previewImages.map((_, idx) => (
                                    <button
                                        key={idx}
                                        onClick={() => setCurrentPreviewIndex(idx)}
                                        className={`w-2.5 h-2.5 rounded-full transition-all ${idx === currentPreviewIndex ? 'bg-blue-500 scale-125' : 'bg-white/40 hover:bg-white/70'}`}
                                    />
                                ))}
                            </div>
                        )}

                        {previewImages.length > 1 && (
                            <div className="absolute bottom-8 right-8 text-white/50 font-mono text-sm font-bold tracking-widest bg-black/40 px-3 py-1 rounded-full backdrop-blur">
                                {currentPreviewIndex + 1} / {previewImages.length}
                            </div>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
};

export default AccountantDashboard;
