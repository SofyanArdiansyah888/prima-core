import { useCallback, useEffect, useRef, useState } from 'react';
import { IonIcon, type RefresherEventDetail } from '@ionic/react';
import {
  alertCircleOutline,
  arrowBackOutline,
  checkmarkCircleOutline,
  closeOutline,
  locateOutline,
  locationOutline,
  navigateOutline,
  refreshOutline,
  shieldCheckmarkOutline,
} from 'ionicons/icons';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { staffApi } from '../../data/staffApi';
import { formatRupiah } from '../../domain/format';
import type { SalesApprovalQuote, SalesOrderSummary } from '../../domain/types';
import { Card, Screen, SitePhotoCapture } from '../../shared/ui';
import { CashPaymentCard } from './CashPaymentCard';
import {
  GPS_MAP_MAX_ZOOM,
  GPS_MAP_VIEW_ZOOM,
  googleMapsDirUrl,
  useLiveGpsPosition,
  type GpsPosition,
} from '../../shared/geo';
import {
  createHtmlOverlayMarker,
  loadGoogleMaps,
  type HtmlOverlayMarkerHandle,
} from '../../lib/google-maps';

const STATUS_LABEL: Record<string, string> = {
  PENDING_APPROVAL: 'Perlu Survei',
  CONFIRMED: 'Disetujui',
  PROCESSING: 'Diproses',
  ON_DELIVERY: 'Dalam Pengiriman',
  COMPLETED: 'Selesai',
  CANCELLED: 'Ditolak / Batal',
};

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) *
    Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 100) / 100;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch);
}

export default function SalesOrderDetailPage() {
  const { uuid } = useParams<{ uuid: string }>();
  const navigate = useNavigate();
  const { pathname } = useLocation();

  const [order, setOrder] = useState<SalesOrderSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [mapError, setMapError] = useState('');

  // Form State
  const [lat, setLat] = useState<number>(-5.112);
  const [lng, setLng] = useState<number>(119.489);
  const [address, setAddress] = useState('');
  const [surveyNotes, setSurveyNotes] = useState('');
  // Jarak jalan aktual (km) yang diisi sales; kosong = pakai jarak GPS
  const [manualKm, setManualKm] = useState('');
  const [usesPump, setUsesPump] = useState(false);

  // Rejection modal
  const [rejectModalOpen, setRejectModalOpen] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');

  // Request lifecycle refs
  const reqIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const loadedUuidRef = useRef<string | null>(null);

  // Google Maps references
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<google.maps.Map | null>(null);
  const plantOverlayRef = useRef<HtmlOverlayMarkerHandle | null>(null);
  const projectOverlayRef = useRef<HtmlOverlayMarkerHandle | null>(null);
  const infoWindowRef = useRef<google.maps.InfoWindow | null>(null);
  const polylineRef = useRef<google.maps.Polyline | null>(null);
  const gpsMarkerRef = useRef<google.maps.Marker | null>(null);
  const gpsAccuracyRef = useRef<google.maps.Circle | null>(null);
  const centeredOnGpsRef = useRef(false);
  const [mapReady, setMapReady] = useState(false);

  // Lokasi GPS sales (akurasi tinggi) = titik awal peta & rute.
  const isRouteActive = Boolean(uuid && pathname === `/sales/orders/${uuid}`);
  const { position: gps, error: gpsError } = useLiveGpsPosition(isRouteActive);
  const gpsRef = useRef<GpsPosition | null>(null);
  gpsRef.current = gps;

  const plantLat = order?.plant?.lat ?? -5.112;
  const plantLng = order?.plant?.lng ?? 119.489;
  const liveDistance = haversineKm(plantLat, plantLng, lat, lng);
  const distanceFromMe = gps ? haversineKm(gps.lat, gps.lng, lat, lng) : null;
  const pumpAvailable = (order?.concrete_pump_rate ?? 0) > 0 || Boolean(order?.uses_concrete_pump);
  const manualKmValue = Number(manualKm);
  const manualKmInvalid = manualKm.trim() !== '' && (!Number.isFinite(manualKmValue) || manualKmValue <= 0 || manualKmValue > 500);

  // Pratinjau ongkir & total dari server (rumus sama dengan saat ACC)
  const [quote, setQuote] = useState<SalesApprovalQuote | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const isPending = order?.status === 'PENDING_APPROVAL';

  useEffect(() => {
    if (!uuid || !isPending || manualKmInvalid) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setQuoteLoading(true);
      try {
        const res = await staffApi.getSalesApprovalQuote(
          uuid,
          {
            delivery_lat: lat,
            delivery_lng: lng,
            distance_km: manualKm.trim() !== '' ? manualKmValue : null,
            ...(pumpAvailable ? { uses_concrete_pump: usesPump } : {}),
          },
          controller.signal,
        );
        setQuote(res.data);
      } catch {
        if (!controller.signal.aborted) setQuote(null);
      } finally {
        if (!controller.signal.aborted) setQuoteLoading(false);
      }
    }, 400);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [uuid, isPending, lat, lng, manualKm, manualKmValue, manualKmInvalid, usesPump, pumpAvailable]);

  const fetchDetail = useCallback(async (silent = false) => {
    if (!uuid) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const reqId = ++reqIdRef.current;

    if (!silent) setLoading(true);
    else setRefreshing(true);
    setError('');

    try {
      const res = await staffApi.getSalesOrderDetail(uuid, controller.signal);
      if (reqId !== reqIdRef.current || controller.signal.aborted) return;

      const data = res.data;
      const isInitialForOrder = loadedUuidRef.current !== data.uuid;
      setOrder(data);
      loadedUuidRef.current = data.uuid;

      // Isi form survei saat pertama membuka pesanan atau jika pesanan sudah bukan PENDING_APPROVAL
      if (isInitialForOrder || data.status !== 'PENDING_APPROVAL') {
        const initialLat = data.delivery_lat ?? data.plant?.lat ?? -5.112;
        const initialLng = data.delivery_lng ?? data.plant?.lng ?? 119.489;
        setLat(initialLat);
        setLng(initialLng);
        setAddress(data.delivery_address || '');
        setSurveyNotes(data.survey_notes || '');
        setManualKm(data.is_distance_manual ? String(data.distance_km) : '');
        setUsesPump(Boolean(data.uses_concrete_pump));
      }
    } catch (e: unknown) {
      if (reqId !== reqIdRef.current || controller.signal.aborted) return;
      setError(e instanceof Error ? e.message : 'Gagal memuat detail pesanan.');
    } finally {
      if (reqId === reqIdRef.current && !controller.signal.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [uuid]);

  // Muat ulang setiap kali rute detail pesanan dimasuki (mengatasi cache IonRouterOutlet saat status tunai berubah di dashboard).
  useEffect(() => {
    if (!isRouteActive || !uuid) {
      abortRef.current?.abort();
      return;
    }

    const silent = loadedUuidRef.current === uuid;
    void fetchDetail(silent);

    return () => {
      abortRef.current?.abort();
    };
  }, [isRouteActive, uuid, fetchDetail]);

  // Segarkan otomatis saat app/tab kembali ke foreground (mis. setelah admin menolak tunai di dashboard).
  useEffect(() => {
    if (!isRouteActive || !uuid) return;
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void fetchDetail(true);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [isRouteActive, uuid, fetchDetail]);

  const handlePullRefresh = async (event: CustomEvent<RefresherEventDetail>) => {
    try {
      await fetchDetail(true);
    } finally {
      event.detail.complete();
    }
  };

  // Google Maps Init
  useEffect(() => {
    if (!mapContainerRef.current || !order) return;
    if (mapInstanceRef.current) return;

    let cancelled = false;
    const start = gpsRef.current;

    loadGoogleMaps()
      .then(({ Map }) => {
        if (cancelled || !mapContainerRef.current || mapInstanceRef.current) return;

        const map = new Map(mapContainerRef.current, {
          center: start ? { lat: start.lat, lng: start.lng } : { lat, lng },
          zoom: GPS_MAP_VIEW_ZOOM,
          maxZoom: GPS_MAP_MAX_ZOOM,
          mapTypeControl: false,
          streetViewControl: false,
          fullscreenControl: false,
          gestureHandling: 'greedy',
        });
        centeredOnGpsRef.current = Boolean(start);

        const infoWindow = new google.maps.InfoWindow();
        infoWindowRef.current = infoWindow;

        // Plant Marker
        plantOverlayRef.current = createHtmlOverlayMarker({
          map,
          position: { lat: plantLat, lng: plantLng },
          zIndex: 10,
          html: `<div style="transform: translate(-50%, -50%); background-color: #0c1d37; color: white; border-radius: 9999px; width: 30px; height: 30px; display: flex; align-items: center; justify-content: center; font-size: 14px; border: 2px solid white; box-shadow: 0 2px 5px rgba(0,0,0,0.4);">🏭</div>`,
          onClick: () => {
            infoWindow.setPosition({ lat: plantLat, lng: plantLng });
            infoWindow.setContent(
              `<div style="font-size:12px;line-height:1.4"><b>${escapeHtml(order.plant?.name || 'Batching Plant')}</b><br>Titik Asal Armada</div>`,
            );
            infoWindow.open(map);
          },
        });

        // Pin lokasi customer (terkunci, tidak bisa digeser)
        const pinAddress = escapeHtml(order.delivery_address || 'Alamat belum diisi');
        projectOverlayRef.current = createHtmlOverlayMarker({
          map,
          position: { lat, lng },
          zIndex: 20,
          html: `<div style="transform: translate(-50%, -50%); background-color: #d91424; color: white; border-radius: 9999px; width: 34px; height: 34px; display: flex; align-items: center; justify-content: center; font-size: 16px; border: 2px solid white; box-shadow: 0 3px 8px rgba(0,0,0,0.5); cursor: pointer;">🚚</div>`,
          onClick: () => {
            infoWindow.setPosition({ lat, lng });
            infoWindow.setContent(
              `<div style="max-width:220px;font-size:12px;line-height:1.4">`
                + `<b>Lokasi Proyek Customer</b><br>`
                + `<span>${pinAddress}</span><br>`
                + `<span style="font-family:monospace;color:#475569">${lat.toFixed(6)}, ${lng.toFixed(6)}</span><br>`
                + `<a href="${escapeHtml(googleMapsDirUrl(lat, lng, gpsRef.current))}" target="_blank" rel="noreferrer" style="display:inline-block;margin-top:6px;font-weight:700;color:#2563eb">Rute ke Lokasi (Google Maps) ↗</a>`
                + `</div>`,
            );
            infoWindow.open(map);
          },
        });

        // Garis rute putus-putus: dari lokasi GPS sales (atau plant bila GPS belum ada) ke customer
        const routeStart: google.maps.LatLngLiteral = start
          ? { lat: start.lat, lng: start.lng }
          : { lat: plantLat, lng: plantLng };

        polylineRef.current = new google.maps.Polyline({
          path: [routeStart, { lat, lng }],
          strokeOpacity: 0,
          icons: [
            {
              icon: {
                path: 'M 0,-1 0,1',
                strokeOpacity: 0.9,
                strokeWeight: 3,
                strokeColor: '#ea580c',
                scale: 3,
              },
              offset: '0',
              repeat: '12px',
            },
          ],
          map,
        });

        mapInstanceRef.current = map;
        setMapReady(true);
        setMapError('');
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setMapError(err instanceof Error ? err.message : 'Gagal memuat Google Maps.');
      });

    return () => {
      cancelled = true;
    };
  }, [order?.uuid]);

  // Cleanup map on unmount
  useEffect(() => {
    return () => {
      plantOverlayRef.current?.destroy();
      projectOverlayRef.current?.destroy();
      polylineRef.current?.setMap(null);
      gpsMarkerRef.current?.setMap(null);
      gpsAccuracyRef.current?.setMap(null);
      infoWindowRef.current?.close();
      plantOverlayRef.current = null;
      projectOverlayRef.current = null;
      polylineRef.current = null;
      gpsMarkerRef.current = null;
      gpsAccuracyRef.current = null;
      infoWindowRef.current = null;
      mapInstanceRef.current = null;
    };
  }, []);

  // Update map pin & route
  useEffect(() => {
    if (!mapReady) return;
    projectOverlayRef.current?.setPosition({ lat, lng });
    plantOverlayRef.current?.setPosition({ lat: plantLat, lng: plantLng });

    if (polylineRef.current) {
      const routeStart: google.maps.LatLngLiteral = gps
        ? { lat: gps.lat, lng: gps.lng }
        : { lat: plantLat, lng: plantLng };
      polylineRef.current.setPath([routeStart, { lat, lng }]);
    }
  }, [lat, lng, plantLat, plantLng, gps, mapReady]);

  // Titik lokasi GPS sales + lingkar akurasi; pusatkan peta sekali saat fix pertama didapat.
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map || !mapReady || !gps) return;

    const pos: google.maps.LatLngLiteral = { lat: gps.lat, lng: gps.lng };

    if (!gpsAccuracyRef.current) {
      gpsAccuracyRef.current = new google.maps.Circle({
        map,
        center: pos,
        radius: gps.accuracy,
        strokeColor: '#2563eb',
        strokeWeight: 1,
        fillColor: '#3b82f6',
        fillOpacity: 0.12,
        clickable: false,
      });
    } else {
      gpsAccuracyRef.current.setCenter(pos);
      gpsAccuracyRef.current.setRadius(gps.accuracy);
    }

    if (!gpsMarkerRef.current) {
      const gpsMarker = new google.maps.Marker({
        map,
        position: pos,
        title: 'Lokasi Anda',
        icon: {
          path: google.maps.SymbolPath.CIRCLE,
          scale: 8,
          fillColor: '#2563eb',
          fillOpacity: 1,
          strokeColor: '#ffffff',
          strokeWeight: 3,
        },
      });
      gpsMarker.addListener('click', () => {
        const p = gpsRef.current;
        const iw = infoWindowRef.current;
        if (!iw) return;
        iw.setContent(
          p
            ? `<div style="font-size:12px"><b>Lokasi Anda</b><br><span style="font-family:monospace">${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}</span><br>Akurasi ±${Math.round(p.accuracy)} m</div>`
            : '<div style="font-size:12px"><b>Lokasi Anda</b></div>',
        );
        iw.open({ map, anchor: gpsMarker });
      });
      gpsMarkerRef.current = gpsMarker;
    } else {
      gpsMarkerRef.current.setPosition(pos);
    }

    if (!centeredOnGpsRef.current) {
      centeredOnGpsRef.current = true;
      map.setCenter(pos);
      map.setZoom(GPS_MAP_VIEW_ZOOM);
    }
  }, [gps, mapReady]);

  const centerOnMe = () => {
    const map = mapInstanceRef.current;
    if (map && gps) {
      map.panTo({ lat: gps.lat, lng: gps.lng });
      map.setZoom(GPS_MAP_VIEW_ZOOM);
    }
  };

  const centerOnProject = () => {
    const map = mapInstanceRef.current;
    if (map) {
      map.panTo({ lat, lng });
      map.setZoom(GPS_MAP_VIEW_ZOOM);
    }
  };

  const handleApprove = async () => {
    if (!uuid) return;
    setSubmitting(true);
    setError('');
    try {
      const res = await staffApi.approveSalesOrder(uuid, {
        delivery_lat: lat,
        delivery_lng: lng,
        delivery_address: address,
        survey_notes: surveyNotes,
        distance_km: manualKm.trim() !== '' ? Number(manualKm) : null,
        ...(pumpAvailable ? { uses_concrete_pump: usesPump } : {}),
      });
      setSuccessMsg(res.message);
      setOrder(res.data);
      setTimeout(() => navigate('/sales/orders', { replace: true }), 1500);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Gagal menyetujui pesanan.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReject = async () => {
    if (!uuid || !rejectionReason.trim()) return;
    setSubmitting(true);
    setError('');
    try {
      const res = await staffApi.rejectSalesOrder(uuid, {
        rejection_reason: rejectionReason.trim(),
      });
      setSuccessMsg(res.message);
      setRejectModalOpen(false);
      setOrder(res.data);
      setTimeout(() => navigate('/sales/orders', { replace: true }), 1500);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Gagal menolak pesanan.');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <Screen>
        <div className="py-24 text-center text-xs text-slate-500">
          <div className="inline-block size-6 animate-spin rounded-full border-2 border-slate-300 border-t-[#0c1d37] mb-2" />
          <p>Memuat peta &amp; detail pesanan...</p>
        </div>
      </Screen>
    );
  }

  if (!order) {
    return (
      <Screen>
        <div className="p-4 text-center space-y-3">
          <p className="text-xs text-red-600">{error || 'Pesanan tidak ditemukan.'}</p>
          <div className="flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => void fetchDetail(false)}
              className="rounded-lg bg-[#0c1d37] px-3 py-1.5 text-xs font-bold text-white"
            >
              Coba Lagi
            </button>
            <button
              type="button"
              onClick={() => navigate('/sales/orders')}
              className="text-xs font-bold text-[#0c1d37] underline"
            >
              Kembali ke Daftar
            </button>
          </div>
        </div>
      </Screen>
    );
  }

  return (
    <Screen onRefresh={handlePullRefresh}>
      {/* Top Bar */}
      <div className="sticky top-0 z-40 flex items-center justify-between border-b border-slate-200 bg-[#0c1d37] px-4 py-3 text-white shadow-md">
        <button
          type="button"
          onClick={() => navigate('/sales/orders')}
          className="flex items-center gap-1.5 text-xs font-bold text-slate-200 hover:text-white"
        >
          <IonIcon icon={arrowBackOutline} className="text-base" />
          <span>Kembali</span>
        </button>

        <span className="font-mono text-xs font-black text-amber-400">
          {order.code}
        </span>

        <button
          type="button"
          onClick={() => void fetchDetail(true)}
          disabled={refreshing}
          className="flex items-center gap-1 rounded-lg bg-white/10 px-2 py-1 text-[11px] font-bold text-slate-100 hover:bg-white/20 disabled:opacity-60"
          title="Segarkan status pesanan"
        >
          <IonIcon icon={refreshOutline} className={`text-sm ${refreshing ? 'animate-spin' : ''}`} />
          <span>Segarkan</span>
        </button>
      </div>

      <div className="p-4 space-y-4">
        {/* Banner Status */}
        {successMsg && (
          <div className="flex items-center gap-2 rounded-xl bg-emerald-50 border border-emerald-300 p-3 text-xs text-emerald-800">
            <IonIcon icon={checkmarkCircleOutline} className="text-base text-emerald-600 shrink-0" />
            <span className="font-bold">{successMsg}</span>
          </div>
        )}

        {error && (
          <div className="flex items-center gap-2 rounded-xl bg-red-50 border border-red-300 p-3 text-xs text-[#d91424]">
            <IonIcon icon={alertCircleOutline} className="text-base text-[#d91424] shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Customer & Order Summary Card */}
        <Card className="p-3.5 border-slate-200 bg-white">
          <div className="flex items-start justify-between">
            <div>
              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Pemesan</p>
              <h2 className="text-sm font-black text-slate-900">{order.customer_name}</h2>
              <p className="text-xs text-slate-600">{order.customer_phone}</p>
            </div>
            <span
              className={`shrink-0 rounded-lg border px-2 py-0.5 text-[10px] font-black ${
                order.status === 'PENDING_APPROVAL'
                  ? 'border-amber-300 bg-amber-100 text-amber-800'
                  : order.status === 'CANCELLED'
                  ? 'border-red-200 bg-red-100 text-red-700'
                  : 'border-emerald-200 bg-emerald-100 text-emerald-800'
              }`}
            >
              {STATUS_LABEL[order.status] ?? order.status}
            </span>
          </div>

          <div className="mt-2.5 pt-2 border-t border-slate-100 text-xs text-slate-600 space-y-1">
            <p><strong>Proyek:</strong> {order.project_title}</p>
            <p><strong>Total Muatan:</strong> {order.items.map((i) => `${i.name} (${i.quantity} ${i.unit})`).join(', ')}</p>
            <p>
              <strong>Jarak:</strong> {order.distance_km} km
              {order.is_distance_manual && order.gps_distance_km != null && (
                <span className="text-slate-400"> (input sales · GPS {order.gps_distance_km} km)</span>
              )}
            </p>
            {order.uses_concrete_pump && (
              <p><strong>Concrete Pump (CP):</strong> Ya · {formatRupiah(order.concrete_pump_fee ?? 0)}</p>
            )}
            {order.delivery_fee !== undefined && (
              <p><strong>Ongkir:</strong> {formatRupiah(order.delivery_fee)} · <strong>Total:</strong> {formatRupiah(order.total_price)}</p>
            )}
          </div>
        </Card>

        <CashPaymentCard order={order} onUpdated={setOrder} />

        {/* Interactive Map Box */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <label className="font-extrabold text-slate-800">
              Verifikasi Akses Truk Mixer Besar (🚚)
            </label>
            <span className="text-right font-bold text-emerald-700">
              Plant: {liveDistance} km
              {distanceFromMe !== null && <> · Anda: {distanceFromMe} km</>}
            </span>
          </div>

          <div className="relative overflow-hidden rounded-2xl border-2 border-slate-300 bg-slate-100 shadow-sm h-64">
            <div ref={mapContainerRef} className="w-full h-full z-0" />
            {mapError && (
              <div className="absolute inset-0 z-30 flex items-center justify-center bg-slate-900/80 p-4 text-center text-white">
                <div className="max-w-xs space-y-1">
                  <IonIcon icon={alertCircleOutline} className="text-2xl text-amber-400" />
                  <p className="text-xs font-bold">Google Maps Gagal Dimuat</p>
                  <p className="text-[11px] text-slate-200">{mapError}</p>
                </div>
              </div>
            )}
            <div className="absolute bottom-2 right-2 z-20 flex flex-col items-end gap-1.5">
              <button
                type="button"
                onClick={centerOnMe}
                disabled={!gps}
                className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white/95 px-2 py-1.5 text-[10px] font-bold text-blue-700 shadow-md disabled:opacity-60"
              >
                <IonIcon icon={locateOutline} className={`text-sm ${gps ? '' : 'animate-spin'}`} />
                <span>{gps ? `Lokasi Saya (±${Math.round(gps.accuracy)} m)` : 'Mencari GPS...'}</span>
              </button>
              <button
                type="button"
                onClick={centerOnProject}
                className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white/95 px-2 py-1.5 text-[10px] font-bold text-[#d91424] shadow-md"
              >
                <IonIcon icon={locationOutline} className="text-sm" />
                <span>Lokasi Proyek</span>
              </button>
            </div>
            {order.status === 'PENDING_APPROVAL' && (
              <div className="pointer-events-none absolute left-2 right-2 top-2 z-20 rounded-lg border border-slate-200 bg-white/90 px-2.5 py-1 text-[10px] font-bold text-slate-800 shadow-xs backdrop-blur-xs">
                📍 Ketuk pin merah (🚚) untuk melihat alamat lengkap &amp; koordinat lokasi customer.
              </div>
            )}
          </div>
          <a
            href={googleMapsDirUrl(lat, lng, gps)}
            target="_blank"
            rel="noreferrer"
            className="flex items-center justify-center gap-1.5 rounded-xl border border-blue-300 bg-blue-50 py-2.5 text-xs font-bold text-blue-700 hover:bg-blue-100 active:scale-[0.98] transition-all"
          >
            <IonIcon icon={navigateOutline} className="text-base text-blue-600" />
            <span>Rute ke Lokasi Proyek (Google Maps)</span>
          </a>
          <p className="text-center font-mono text-[10px] text-slate-400">Koordinat: {lat.toFixed(6)}, {lng.toFixed(6)}</p>
          {gpsError && <p className="text-center text-[10px] font-semibold text-[#d91424]">{gpsError}</p>}
        </div>

        {/* Foto bukti survei di lokasi */}
        <Card className="p-3 border border-slate-200 shadow-xs">
          <SitePhotoCapture
            title="Foto Survei di Lokasi"
            stampLabel="SALES"
            reference={order.code}
            photos={order.site_photos ?? []}
            readOnly={order.status !== 'PENDING_APPROVAL'}
            upload={async (input) => (await staffApi.uploadSalesPhoto(order.uuid, input)).data}
            onUploaded={(photo) =>
              setOrder((prev) => (prev ? { ...prev, site_photos: [photo, ...(prev.site_photos ?? [])] } : prev))
            }
          />
        </Card>

        {/* Adjustment Form */}
        <div className="space-y-3 text-xs">
          <div>
            <label className="font-bold text-slate-700 block mb-1">
              Alamat Titik Akses / Pembongkaran:
            </label>
            <textarea
              rows={2}
              value={address}
              disabled={order.status !== 'PENDING_APPROVAL'}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="Alamat jalan akses armada..."
              className="w-full rounded-xl border border-slate-300 bg-white p-2.5 text-xs text-slate-900 focus:border-[#0c1d37] outline-none"
            />
          </div>

          {order.status === 'PENDING_APPROVAL' && (
            <div>
              <label htmlFor="manual-km" className="font-bold text-slate-700 block mb-1">
                Jarak Jalan Aktual dari Plant (km):
              </label>
              <input
                id="manual-km"
                type="number"
                inputMode="decimal"
                min={0}
                step="0.1"
                value={manualKm}
                onChange={(e) => setManualKm(e.target.value)}
                placeholder={`Kosongkan untuk pakai GPS (${liveDistance} km)`}
                className={`w-full rounded-xl border bg-white p-2.5 font-mono text-xs text-slate-900 outline-none focus:border-[#0c1d37] ${
                  manualKmInvalid ? 'border-red-400' : 'border-slate-300'
                }`}
              />
              <p className={`mt-1 text-[10px] ${manualKmInvalid ? 'text-[#d91424] font-semibold' : 'text-slate-500'}`}>
                {manualKmInvalid
                  ? 'Isi jarak antara 0,1 – 500 km.'
                  : 'Isi bila jarak jalan sebenarnya berbeda dari garis lurus GPS. Ongkir dihitung ulang dari km ini saat ACC.'}
              </p>
            </div>
          )}

          {order.status === 'PENDING_APPROVAL' && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-2.5">
              <p className="text-[10px] font-black uppercase tracking-wide text-emerald-800">
                Ongkir saat ACC {quoteLoading && <span className="font-normal normal-case text-slate-500">· menghitung…</span>}
              </p>
              {quote && !manualKmInvalid ? (
                <div className={`mt-1 space-y-0.5 text-slate-700 ${quoteLoading ? 'opacity-60' : ''}`}>
                  <p>
                    Jarak dipakai: <strong>{quote.distance_km} km</strong>{' '}
                    <span className="text-slate-500">({quote.is_distance_manual ? 'jarak aktual' : 'GPS'})</span>
                  </p>
                  <p>
                    Ongkir: <strong>{formatRupiah(quote.delivery_fee)}</strong>
                    {order.delivery_fee !== undefined && Number(quote.delivery_fee) !== Number(order.delivery_fee) && (
                      <span className="ml-1 text-slate-400 line-through">{formatRupiah(order.delivery_fee)}</span>
                    )}
                  </p>
                  <p>
                    Total tagihan: <strong>{formatRupiah(quote.total_price)}</strong>
                  </p>
                </div>
              ) : (
                <p className="mt-1 text-slate-500">{manualKmInvalid ? 'Perbaiki jarak untuk melihat ongkir.' : 'Memuat…'}</p>
              )}
            </div>
          )}

          {order.status === 'PENDING_APPROVAL' && pumpAvailable && (
            <label className="flex items-start gap-2.5 rounded-xl border border-slate-300 bg-white p-2.5">
              <input
                type="checkbox"
                checked={usesPump}
                onChange={(e) => setUsesPump(e.target.checked)}
                className="mt-0.5 size-4 accent-[#ea580c]"
              />
              <span>
                <span className="font-bold text-slate-800">Pakai Concrete Pump (CP)</span>
                {(order.concrete_pump_rate ?? 0) > 0 && (
                  <span className="ml-1 text-slate-500">· {formatRupiah(order.concrete_pump_rate ?? 0)}</span>
                )}
                <span className="block text-[10px] text-slate-500">Centang bila hasil survei butuh pompa cor.</span>
              </span>
            </label>
          )}

          <div>
            <label className="font-bold text-slate-700 block mb-1">
              Catatan Hasil Survei Lapangan:
            </label>
            <textarea
              rows={3}
              value={surveyNotes}
              disabled={order.status !== 'PENDING_APPROVAL'}
              onChange={(e) => setSurveyNotes(e.target.value)}
              placeholder="Contoh: Gang sempit, truk mixer parkir di depan gapura jalan poros. Diperlukan pompa cor / talang tambahan."
              className="w-full rounded-xl border border-slate-300 bg-white p-2.5 text-xs text-slate-900 focus:border-[#0c1d37] outline-none"
            />
          </div>

          {/* Action Buttons (Only if PENDING_APPROVAL) */}
          {order.status === 'PENDING_APPROVAL' ? (
            <div className="pt-2 flex gap-2">
              <button
                type="button"
                disabled={submitting || manualKmInvalid}
                onClick={handleApprove}
                className="flex-1 flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 py-3 px-4 text-xs font-black text-white shadow-md active:scale-[0.98] transition-all disabled:opacity-60 cursor-pointer"
              >
                <IonIcon icon={shieldCheckmarkOutline} className="text-base" />
                <span>{submitting ? 'Memproses...' : 'Setujui & ACC Lokasi'}</span>
              </button>

              <button
                type="button"
                disabled={submitting}
                onClick={() => setRejectModalOpen(true)}
                className="rounded-xl border border-red-300 bg-red-50 hover:bg-red-100 py-3 px-4 text-xs font-black text-[#d91424] active:scale-[0.98] transition-all disabled:opacity-60 cursor-pointer"
              >
                Tolak
              </button>
            </div>
          ) : (
            <div className="rounded-xl bg-slate-100 p-3 text-center text-xs text-slate-600 border border-slate-200">
              Pesanan ini telah diproses (Status: <strong>{STATUS_LABEL[order.status] ?? order.status}</strong>).
            </div>
          )}
        </div>
      </div>

      {/* Reject Modal */}
      {rejectModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl space-y-3.5">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-black text-[#d91424]">Tolak Pesanan Ini?</h3>
              <button
                type="button"
                onClick={() => setRejectModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <IonIcon icon={closeOutline} className="text-lg" />
              </button>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              Berikan alasan penolakan mengapa lokasi proyek tidak dapat dijangkau oleh armada:
            </p>

            <textarea
              rows={3}
              value={rejectionReason}
              onChange={(e) => setRejectionReason(e.target.value)}
              placeholder="Contoh: Akses jalan tidak muat truk mixer, jembatan kayu lapuk maksimal 2 ton..."
              className="w-full rounded-xl border border-slate-300 p-2.5 text-xs text-slate-900 outline-none focus:border-red-500"
            />

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setRejectModalOpen(false)}
                className="flex-1 py-2.5 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={!rejectionReason.trim() || submitting}
                onClick={handleReject}
                className="flex-1 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-xs font-bold text-white disabled:opacity-60"
              >
                {submitting ? 'Menolak...' : 'Konfirmasi Tolak'}
              </button>
            </div>
          </div>
        </div>
      )}
    </Screen>
  );
}
