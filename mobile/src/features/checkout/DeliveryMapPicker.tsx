import { useEffect, useRef, useState, useCallback } from 'react';
import { IonIcon } from '@ionic/react';
import {
  alertCircleOutline,
  closeCircleOutline,
  locateOutline,
  locationOutline,
  searchOutline,
} from 'ionicons/icons';
import {
  GPS_MAP_MAX_ZOOM,
  GPS_MAP_VIEW_ZOOM,
  POOR_GPS_ACCURACY_M,
  formatAccuracy,
  getAccuratePosition,
  type GpsPosition,
} from '../../shared/geo';
import {
  loadGoogleGeocoding,
  loadGoogleMaps,
  loadGooglePlaces,
} from '../../lib/google-maps';

export type DeliveryLocation = {
  lat: number;
  lng: number;
  areaName?: string;
  roadAddress?: string;
};

interface DeliveryMapPickerProps {
  lat: number;
  lng: number;
  onChange: (loc: DeliveryLocation) => void;
  className?: string;
  mapHeightClassName?: string;
  /** Saat peta dibuka, langsung pindahkan pin ke lokasi GPS perangkat (akurasi tinggi). */
  autoLocate?: boolean;
}

export type SearchResultItem = {
  id: string;
  name: string;
  display_name: string;
  prediction: google.maps.places.PlacePrediction;
};

/** Batas wilayah pencarian alamat: Pulau Sulawesi (seluruh 6 provinsi). */
const SULAWESI_BOUNDS: google.maps.LatLngBoundsLiteral = {
  south: -6.85,
  west: 118.65,
  north: 2.2,
  east: 125.6,
};

const COORD_ONLY_RE = /^\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*$/;

export function isCoordinateText(value?: string | null): boolean {
  return Boolean(value && COORD_ONLY_RE.test(value));
}

function isPlusCodeOnly(value: string): boolean {
  return /^[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3}\b/.test(value.trim());
}

async function reverseGeocodeWithGoogle(
  geocoder: google.maps.Geocoder,
  latitude: number,
  longitude: number,
): Promise<{ shortName: string; fullName: string } | null> {
  const response = await geocoder.geocode({ location: { lat: latitude, lng: longitude } });
  const results = response.results ?? [];
  if (results.length === 0) return null;

  // Utamakan hasil yang punya nama jalan/wilayah jelas (bukan hanya Plus Code)
  const best =
    results.find((r) => r.formatted_address && !isPlusCodeOnly(r.formatted_address)) ??
    results[0];

  const fullName = (best.formatted_address || '').trim();
  if (!fullName || isCoordinateText(fullName)) return null;

  const components = best.address_components || [];
  const findComponent = (...types: string[]) =>
    components.find((c) => types.some((t) => c.types.includes(t)))?.long_name || '';

  const road = findComponent('route', 'neighborhood', 'sublocality_level_2', 'sublocality_level_1', 'sublocality');
  const city = findComponent('administrative_area_level_3', 'administrative_area_level_2', 'locality', 'administrative_area_level_1');
  const shortParts = [road, city].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i);
  const shortName =
    shortParts.join(', ') ||
    fullName.split(',').slice(0, 2).join(', ').trim();

  if (!shortName || isCoordinateText(shortName)) {
    return { shortName: fullName, fullName };
  }

  return { shortName, fullName };
}

function formatGeocodeErrorMessage(err: unknown): string {
  const raw = (err instanceof Error ? err.message : String(err ?? '')).trim();
  if (/REQUEST_DENIED|not authorized|API.*disabled/i.test(raw)) {
    return 'Google Geocoding API ditolak oleh API key (cek API restrictions di Credentials GCP). Ketik alamat manual di bawah.';
  }
  if (/OVER_QUERY_LIMIT/i.test(raw)) {
    return 'Kuota Google Geocoding API habis sementara. Ketik alamat lengkap secara manual di bawah.';
  }
  return raw
    ? `Alamat jalan belum dapat dibaca dari Google Geocoding (${raw.slice(0, 120)}). Ketik alamat manual di bawah.`
    : 'Alamat jalan belum dapat dibaca dari Google Geocoding. Ketik alamat lengkap secara manual di bawah.';
}

export function DeliveryMapPicker({
  lat,
  lng,
  onChange,
  className = '',
  mapHeightClassName = 'h-64',
  autoLocate = false,
}: DeliveryMapPickerProps) {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<google.maps.Map | null>(null);
  const accuracyCircleRef = useRef<google.maps.Circle | null>(null);
  const geocoderRef = useRef<google.maps.Geocoder | null>(null);
  const sessionTokenRef = useRef<google.maps.places.AutocompleteSessionToken | null>(null);
  /** User sudah menggeser peta sendiri → jangan timpa dengan hasil GPS otomatis. */
  const userDraggedRef = useRef(false);
  const searchContainerRef = useRef<HTMLDivElement | null>(null);

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const latRef = useRef(lat);
  const lngRef = useRef(lng);
  latRef.current = lat;
  lngRef.current = lng;

  const isUserDraggingRef = useRef(false);
  const suppressNextIdleRef = useRef(false);
  const lastEmittedCoordsRef = useRef<{ lat: number; lng: number }>({ lat, lng });
  const geocodeReqIdRef = useRef(0);
  const searchReqIdRef = useRef(0);
  const autoLocateRef = useRef(autoLocate);
  const pendingGpsRef = useRef<{ pos: GpsPosition; auto: boolean } | null>(null);
  const locateReqIdRef = useRef(0);

  // Search state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResultItem[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [showResults, setShowResults] = useState(false);
  const [noResultsFound, setNoResultsFound] = useState(false);
  const [searchError, setSearchError] = useState('');

  const [mapError, setMapError] = useState('');
  const [locating, setLocating] = useState(false);
  const [geocoding, setGeocoding] = useState(false);
  const [geocodeError, setGeocodeError] = useState('');
  const [isMovingMap, setIsMovingMap] = useState(false);
  const [currentArea, setCurrentArea] = useState<string>('');
  const [gpsAccuracy, setGpsAccuracy] = useState<number | null>(null);
  const [gpsError, setGpsError] = useState('');
  const [gpsWarning, setGpsWarning] = useState('');

  // Close search dropdown on click outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (searchContainerRef.current && !searchContainerRef.current.contains(e.target as Node)) {
        setShowResults(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Reverse geocode lat/lng using Google Geocoder only (never fill address with coordinates)
  const fetchAddressFromCoords = useCallback(async (latitude: number, longitude: number) => {
    const reqId = ++geocodeReqIdRef.current;
    setGeocoding(true);
    setGeocodeError('');
    try {
      if (!geocoderRef.current) {
        const { Geocoder } = await loadGoogleGeocoding();
        geocoderRef.current = new Geocoder();
      }
      const result = await reverseGeocodeWithGoogle(geocoderRef.current, latitude, longitude);

      if (reqId !== geocodeReqIdRef.current) return;

      lastEmittedCoordsRef.current = { lat: latitude, lng: longitude };
      if (result) {
        setCurrentArea(result.shortName);
        onChangeRef.current({
          lat: latitude,
          lng: longitude,
          areaName: result.shortName,
          roadAddress: result.fullName,
        });
      } else {
        setCurrentArea('');
        setGeocodeError('Alamat jalan belum dapat dibaca dari Google Geocoding. Ketik alamat lengkap secara manual di bawah.');
        onChangeRef.current({
          lat: latitude,
          lng: longitude,
        });
      }
    } catch (err) {
      console.warn('[DeliveryMapPicker] Google Geocoding error:', err);
      if (reqId !== geocodeReqIdRef.current) return;
      lastEmittedCoordsRef.current = { lat: latitude, lng: longitude };
      setCurrentArea('');
      setGeocodeError(formatGeocodeErrorMessage(err));
      onChangeRef.current({
        lat: latitude,
        lng: longitude,
      });
    } finally {
      if (reqId === geocodeReqIdRef.current) {
        setGeocoding(false);
      }
    }
  }, []);

  // Execute address search via Google Places AutocompleteSuggestion
  const executeSearch = useCallback(async (q: string) => {
    const query = q.trim();
    if (!query || query.length < 2) {
      setSearchResults([]);
      setShowResults(false);
      setNoResultsFound(false);
      setSearchError('');
      return;
    }

    const reqId = ++searchReqIdRef.current;
    setIsSearching(true);
    setNoResultsFound(false);
    setSearchError('');
    try {
      const { AutocompleteSessionToken, AutocompleteSuggestion } = await loadGooglePlaces();
      if (reqId !== searchReqIdRef.current) return;

      if (!sessionTokenRef.current) {
        sessionTokenRef.current = new AutocompleteSessionToken();
      }

      const { suggestions } = await AutocompleteSuggestion.fetchAutocompleteSuggestions({
        input: query,
        includedRegionCodes: ['id'],
        language: 'id',
        region: 'ID',
        locationRestriction: SULAWESI_BOUNDS,
        origin: { lat: latRef.current, lng: lngRef.current },
        sessionToken: sessionTokenRef.current,
      });

      if (reqId !== searchReqIdRef.current) return;

      const items: SearchResultItem[] = [];
      for (const s of suggestions ?? []) {
        const pred = s.placePrediction;
        if (!pred) continue;
        const main = pred.mainText?.text || pred.text?.text || query;
        const secondary = pred.secondaryText?.text || '';
        items.push({
          id: pred.placeId || `${main}-${items.length}`,
          name: main,
          display_name: secondary ? `${main}, ${secondary}` : (pred.text?.text || main),
          prediction: pred,
        });
      }

      setSearchResults(items);
      setShowResults(true);
      setNoResultsFound(items.length === 0);
    } catch (err) {
      if (reqId !== searchReqIdRef.current) return;
      setSearchResults([]);
      setShowResults(false);
      setSearchError(err instanceof Error ? err.message : 'Pencarian alamat Google Places gagal.');
    } finally {
      if (reqId === searchReqIdRef.current) {
        setIsSearching(false);
      }
    }
  }, []);

  // Debounced search when user types
  useEffect(() => {
    if (!searchQuery.trim() || searchQuery.trim().length < 2) {
      setSearchResults([]);
      setShowResults(false);
      setNoResultsFound(false);
      setIsSearching(false);
      setSearchError('');
      return;
    }

    const timer = setTimeout(() => {
      void executeSearch(searchQuery);
    }, 350);

    return () => clearTimeout(timer);
  }, [searchQuery, executeSearch]);

  const applyGpsPosition = useCallback(
    (map: google.maps.Map, pos: GpsPosition, auto: boolean, isFinal: boolean) => {
      setGpsAccuracy(pos.accuracy);
      if (!accuracyCircleRef.current) {
        accuracyCircleRef.current = new google.maps.Circle({
          map,
          center: { lat: pos.lat, lng: pos.lng },
          radius: pos.accuracy,
          strokeColor: pos.accuracy > POOR_GPS_ACCURACY_M ? '#d97706' : '#2563eb',
          strokeWeight: 1,
          fillColor: pos.accuracy > POOR_GPS_ACCURACY_M ? '#f59e0b' : '#3b82f6',
          fillOpacity: 0.12,
          clickable: false,
        });
      } else {
        accuracyCircleRef.current.setCenter({ lat: pos.lat, lng: pos.lng });
        accuracyCircleRef.current.setRadius(pos.accuracy);
        accuracyCircleRef.current.setOptions({
          strokeColor: pos.accuracy > POOR_GPS_ACCURACY_M ? '#d97706' : '#2563eb',
          fillColor: pos.accuracy > POOR_GPS_ACCURACY_M ? '#f59e0b' : '#3b82f6',
        });
      }

      const isPoor = pos.accuracy > POOR_GPS_ACCURACY_M;
      const targetZoom = pos.accuracy > 1500 ? 13 : pos.accuracy > 500 ? 15 : GPS_MAP_VIEW_ZOOM;

      if (isFinal) {
        if (isPoor) {
          setGpsWarning(
            `Akurasi lokasi perangkat rendah (±${formatAccuracy(pos.accuracy)}, kemungkinan dari jaringan/IP bukan GPS). Geser pin manual atau cari alamat di kolom pencarian agar titik tepat.`,
          );
        } else {
          setGpsWarning('');
        }
      }

      lastEmittedCoordsRef.current = { lat: pos.lat, lng: pos.lng };
      // Jangan reverse-geocode untuk fix sementara atau autoLocate dengan akurasi sangat buruk (>500 m)
      const shouldSkipGeocode = !isFinal || (auto && pos.accuracy > 500);
      suppressNextIdleRef.current = shouldSkipGeocode;

      if (auto) {
        map.setCenter({ lat: pos.lat, lng: pos.lng });
      } else {
        map.panTo({ lat: pos.lat, lng: pos.lng });
      }
      map.setZoom(targetZoom);

      if (isFinal && !shouldSkipGeocode) {
        // Pastikan alamat diperbarui meskipun map center tidak berubah signifikan
        void fetchAddressFromCoords(pos.lat, pos.lng);
      } else if (isFinal && shouldSkipGeocode) {
        // Tetap sinkronkan koordinat ke parent tanpa menimpa alamat teks dengan lokasi yang meleset jauh
        onChangeRef.current({ lat: pos.lat, lng: pos.lng });
      }
    },
    [fetchAddressFromCoords],
  );

  // Initialize Google Map ONCE on mount
  useEffect(() => {
    let cancelled = false;
    const listeners: google.maps.MapsEventListener[] = [];

    const initialLat = latRef.current;
    const initialLng = lngRef.current;

    loadGoogleMaps()
      .then(({ Map }) => {
        if (cancelled || !mapContainerRef.current || mapInstanceRef.current) return;

        const map = new Map(mapContainerRef.current, {
          center: { lat: initialLat, lng: initialLng },
          zoom: GPS_MAP_VIEW_ZOOM,
          maxZoom: GPS_MAP_MAX_ZOOM,
          disableDefaultUI: true,
          gestureHandling: 'greedy',
        });

        listeners.push(
          map.addListener('dragstart', () => {
            userDraggedRef.current = true;
            isUserDraggingRef.current = true;
            suppressNextIdleRef.current = false;
            setGeocodeError('');
            setGpsWarning('');
            setIsMovingMap(true);
          }),
        );

        listeners.push(
          map.addListener('center_changed', () => {
            if (isUserDraggingRef.current) {
              setIsMovingMap(true);
            }
          }),
        );

        listeners.push(
          map.addListener('idle', () => {
            setIsMovingMap(false);
            if (suppressNextIdleRef.current) {
              suppressNextIdleRef.current = false;
              isUserDraggingRef.current = false;
              return;
            }
            const center = map.getCenter();
            if (center) {
              const cLat = center.lat();
              const cLng = center.lng();
              lastEmittedCoordsRef.current = { lat: cLat, lng: cLng };
              void fetchAddressFromCoords(cLat, cLng);
            }
            setTimeout(() => {
              isUserDraggingRef.current = false;
            }, 50);
          }),
        );

        mapInstanceRef.current = map;
        setMapError('');

        // Jika autoLocate aktif, tunda reverse-geocode default agar tidak menimpa alamat sebelum GPS selesai
        if (autoLocateRef.current && !userDraggedRef.current) {
          suppressNextIdleRef.current = true;
        }

        // Terapkan hasil GPS yang mungkin sudah selesai lebih dulu sebelum peta siap
        if (pendingGpsRef.current) {
          const pending = pendingGpsRef.current;
          pendingGpsRef.current = null;
          if (!(pending.auto && userDraggedRef.current)) {
            applyGpsPosition(map, pending.pos, pending.auto, true);
          }
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setMapError(err instanceof Error ? err.message : 'Gagal memuat Google Maps.');
      });

    return () => {
      cancelled = true;
      listeners.forEach((l) => l.remove());
      accuracyCircleRef.current?.setMap(null);
      accuracyCircleRef.current = null;
      mapInstanceRef.current = null;
    };
  }, [fetchAddressFromCoords, applyGpsPosition]);

  // Update map center ONLY when prop coordinates change externally
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;
    if (isUserDraggingRef.current) return;

    const EPS = 0.000001;
    const last = lastEmittedCoordsRef.current;
    if (Math.abs(last.lat - lat) < EPS && Math.abs(last.lng - lng) < EPS) {
      return;
    }

    const center = map.getCenter();
    if (!center || Math.abs(center.lat() - lat) > EPS || Math.abs(center.lng() - lng) > EPS) {
      lastEmittedCoordsRef.current = { lat, lng };
      suppressNextIdleRef.current = true;
      map.setCenter({ lat, lng });
    }
  }, [lat, lng]);

  const handleSelectSearchResult = async (item: SearchResultItem) => {
    setShowResults(false);
    setIsSearching(true);
    setSearchError('');
    try {
      const place = item.prediction.toPlace();
      await place.fetchFields({ fields: ['location', 'displayName', 'formattedAddress'] });
      // Selesaikan sesi autocomplete sesuai praktik billing Google Places
      sessionTokenRef.current = null;

      const loc = place.location;
      if (!loc) {
        setSearchError('Koordinat lokasi tidak ditemukan untuk alamat yang dipilih.');
        return;
      }

      const nextLat = loc.lat();
      const nextLng = loc.lng();
      const areaName = place.displayName || item.name;
      const roadAddress = place.formattedAddress || item.display_name;

      lastEmittedCoordsRef.current = { lat: nextLat, lng: nextLng };
      suppressNextIdleRef.current = true;

      if (mapInstanceRef.current) {
        mapInstanceRef.current.panTo({ lat: nextLat, lng: nextLng });
        mapInstanceRef.current.setZoom(GPS_MAP_VIEW_ZOOM);
      }

      setCurrentArea(areaName);
      setSearchQuery(areaName);
      setGeocodeError('');
      setGpsWarning('');

      onChangeRef.current({
        lat: nextLat,
        lng: nextLng,
        areaName,
        roadAddress,
      });
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Gagal mengambil detail lokasi dari Google Places.');
    } finally {
      setIsSearching(false);
    }
  };

  /**
   * Pindahkan pin ke lokasi GPS perangkat. Menunggu fix akurasi tinggi (≤15 m,
   * maks 20 dtk) sambil memperbarui peta secara progresif saat fix makin akurat;
   * lingkar biru/kuning = radius akurasi GPS.
   */
  const locateMe = useCallback(
    async (auto: boolean) => {
      const reqId = ++locateReqIdRef.current;
      setLocating(true);
      setGpsError('');
      setGpsWarning('');

      const pos = await getAccuratePosition(15, 20000, (progressPos) => {
        if (reqId !== locateReqIdRef.current) return;
        if (auto && userDraggedRef.current) return;
        const map = mapInstanceRef.current;
        if (map) {
          applyGpsPosition(map, progressPos, auto, false);
        } else {
          setGpsAccuracy(progressPos.accuracy);
        }
      });

      if (reqId !== locateReqIdRef.current) return;
      setLocating(false);

      if (!pos) {
        setGpsError('Lokasi GPS tidak didapat. Aktifkan GPS & izin lokasi, atau geser pin manual.');
        return;
      }
      if (auto && userDraggedRef.current) return;

      const map = mapInstanceRef.current;
      if (!map) {
        pendingGpsRef.current = { pos, auto };
        return;
      }

      applyGpsPosition(map, pos, auto, true);
    },
    [applyGpsPosition],
  );

  const handleLocateMe = () => {
    void locateMe(false);
  };

  useEffect(() => {
    if (autoLocate) void locateMe(true);
    // Hanya sekali saat peta dibuka.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className={`space-y-3 ${className}`}>
      {/* 1. ADDRESS SEARCH BAR & AUTOCOMPLETE (Google Places API) */}
      <div ref={searchContainerRef} className="relative z-30">
        <div className="relative">
          <IonIcon
            icon={searchOutline}
            className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-base text-[#ea580c]"
          />
          <input
            type="text"
            placeholder="Cari jalan, komplek, ruko, atau daerah proyek..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void executeSearch(searchQuery);
              }
            }}
            onFocus={() => {
              if (searchResults.length > 0) setShowResults(true);
            }}
            className="w-full rounded-xl border-2 border-slate-200 bg-white py-2.5 pl-10 pr-20 text-xs font-semibold text-slate-900 placeholder:text-slate-400 placeholder:font-normal focus:border-[#0c1d37] focus:ring-2 focus:ring-[#0c1d37]/15 transition-all outline-none shadow-2xs"
          />

          <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
            {isSearching ? (
              <span className="text-xs animate-spin text-[#ea580c] px-1">⏳</span>
            ) : searchQuery ? (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setSearchResults([]);
                  setShowResults(false);
                  setNoResultsFound(false);
                  setSearchError('');
                  sessionTokenRef.current = null;
                }}
                className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer"
              >
                <IonIcon icon={closeCircleOutline} className="text-base" />
              </button>
            ) : null}

            <button
              type="button"
              onClick={() => void executeSearch(searchQuery)}
              className="flex size-7 items-center justify-center rounded-lg bg-[#0c1d37] hover:bg-slate-800 text-white shadow-2xs transition-all cursor-pointer"
              title="Cari Alamat"
            >
              <IonIcon icon={searchOutline} className="text-xs" />
            </button>
          </div>
        </div>

        {/* Autocomplete Search Results Dropdown */}
        {showResults && (
          <div className="absolute top-full left-0 right-0 mt-1.5 max-h-60 overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-xl z-50 divide-y divide-slate-100 animate-in fade-in slide-in-from-top-1 duration-150">
            {searchResults.length > 0 ? (
              searchResults.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => void handleSelectSearchResult(item)}
                  className="w-full text-left p-3 hover:bg-orange-50/60 transition-colors flex items-start gap-2.5 cursor-pointer"
                >
                  <div className="flex size-7 items-center justify-center rounded-lg bg-orange-100 text-[#ea580c] shrink-0 mt-0.5">
                    <IonIcon icon={locationOutline} className="text-sm" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-bold text-slate-900 line-clamp-1">
                      {item.name}
                    </p>
                    <p className="text-[11px] text-slate-500 line-clamp-2 leading-tight mt-0.5">
                      {item.display_name}
                    </p>
                  </div>
                </button>
              ))
            ) : noResultsFound ? (
              <div className="p-4 text-center text-xs text-slate-500 space-y-1">
                <p className="font-semibold text-slate-700">Lokasi tidak ditemukan</p>
                <p className="text-[11px] text-slate-400">
                  Coba ketik kata kunci yang lebih spesifik atau geser pin langsung pada peta.
                </p>
              </div>
            ) : null}
          </div>
        )}
        {searchError && (
          <p className="mt-1 text-[11px] font-semibold text-[#d91424]">{searchError}</p>
        )}
      </div>

      {/* 2. MAP INTERACTIVE CANVAS WITH FIXED CENTER PIN */}
      <div className={`relative ${mapHeightClassName} w-full overflow-hidden rounded-2xl border-2 border-slate-200/90 shadow-inner bg-slate-100 select-none`}>
        <div ref={mapContainerRef} className="h-full w-full z-10 cursor-grab active:cursor-grabbing" />

        {mapError && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-slate-900/80 p-4 text-center text-white">
            <div className="max-w-xs space-y-1.5">
              <IonIcon icon={alertCircleOutline} className="text-2xl text-amber-400" />
              <p className="text-xs font-bold">Google Maps Gagal Dimuat</p>
              <p className="text-[11px] text-slate-200">{mapError}</p>
            </div>
          </div>
        )}

        {/* FIXED CENTER PIN OVERLAY (User moves map underneath) */}
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
          <div className="relative flex flex-col items-center">
            <div
              className={`absolute -top-7 whitespace-nowrap rounded-full bg-slate-900/85 px-2.5 py-0.5 text-[10px] font-semibold text-white shadow-md backdrop-blur-xs transition-opacity duration-150 ${
                isMovingMap ? 'opacity-100' : 'opacity-0'
              }`}
            >
              Lepaskan untuk pilih lokasi
            </div>

            <div
              className={`flex size-10 items-center justify-center rounded-2xl bg-gradient-to-tr from-[#ea580c] to-[#f97316] text-white shadow-xl shadow-orange-500/50 border-2 border-white ring-2 ring-[#ea580c]/30 transition-all duration-200 ease-out ${
                isMovingMap ? '-translate-y-3 scale-110' : 'translate-y-0 scale-100'
              }`}
            >
              <IonIcon icon={locationOutline} className="text-xl" />
            </div>

            <div className="flex flex-col items-center -mt-1">
              <div
                className={`size-2 rotate-45 bg-[#ea580c] transition-transform duration-200 ${
                  isMovingMap ? 'scale-75' : 'scale-100'
                }`}
              />
              <div
                className={`mt-1 h-1.5 rounded-full bg-slate-900/40 blur-[1px] transition-all duration-200 ${
                  isMovingMap ? 'w-2 opacity-30' : 'w-4 opacity-70'
                }`}
              />
            </div>
          </div>
        </div>

        {/* Floating GPS Button */}
        <div className="absolute right-3 top-3 z-20 flex flex-col gap-2">
          <button
            type="button"
            onClick={handleLocateMe}
            disabled={locating}
            className="flex size-10 items-center justify-center rounded-xl bg-white/95 text-[#0c1d37] shadow-md border border-slate-200 backdrop-blur-xs hover:bg-slate-50 transition-all cursor-pointer disabled:opacity-50"
            title="Gunakan Lokasi GPS Saya"
          >
            <IonIcon icon={locateOutline} className={`text-lg ${locating ? 'animate-spin text-[#ea580c]' : 'text-[#ea580c]'}`} />
          </button>
        </div>

        {/* Bottom Location Coordinates & Area Info */}
        <div className="absolute bottom-2.5 left-2.5 right-2.5 z-20 flex items-center justify-between rounded-xl bg-white/95 px-3 py-2 text-[11px] shadow-md border border-slate-200/90 backdrop-blur-md">
          <div className="flex items-center gap-1.5 truncate">
            <IonIcon icon={locationOutline} className="text-sm text-[#ea580c] shrink-0" />
            <span className="font-bold text-[#0c1d37] truncate">
              {isMovingMap
                ? 'Menggeser peta...'
                : geocoding
                ? 'Menentukan alamat...'
                : currentArea || 'Geser pin atau cari alamat'}
            </span>
          </div>
          <span className="shrink-0 text-right text-[10px] font-mono text-slate-400 leading-tight">
            {lat.toFixed(6)}, {lng.toFixed(6)}
            {gpsAccuracy !== null && (
              <span
                className={`block font-sans font-semibold ${
                  gpsAccuracy > POOR_GPS_ACCURACY_M ? 'text-amber-600' : 'text-blue-600'
                }`}
              >
                GPS ±{formatAccuracy(gpsAccuracy)}
              </span>
            )}
          </span>
        </div>
      </div>

      {locating && (
        <p className="text-[11px] font-semibold text-blue-600">
          Mencari lokasi GPS akurat{gpsAccuracy !== null ? ` (saat ini ±${formatAccuracy(gpsAccuracy)})` : ''}...
        </p>
      )}
      {gpsWarning && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] font-medium text-amber-800">
          {gpsWarning}
        </p>
      )}
      {geocodeError && <p className="text-[11px] font-semibold text-amber-700">{geocodeError}</p>}
      {gpsError && <p className="text-[11px] font-semibold text-[#d91424]">{gpsError}</p>}
    </div>
  );
}
