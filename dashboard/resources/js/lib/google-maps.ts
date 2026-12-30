import { importLibrary, setOptions } from '@googlemaps/js-api-loader';

const GOOGLE_MAPS_API_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined)?.trim() || '';

let optionsConfigured = false;
let mapsPromise: Promise<google.maps.MapsLibrary> | null = null;

export function hasGoogleMapsApiKey(): boolean {
    return GOOGLE_MAPS_API_KEY.length > 0;
}

export function loadGoogleMaps(): Promise<google.maps.MapsLibrary> {
    if (!GOOGLE_MAPS_API_KEY) {
        return Promise.reject(
            new Error('Google Maps API key belum dikonfigurasi. Isi VITE_GOOGLE_MAPS_API_KEY di file .env.'),
        );
    }

    if (!optionsConfigured) {
        setOptions({
            key: GOOGLE_MAPS_API_KEY,
            v: 'weekly',
            language: 'id',
            region: 'ID',
        });
        optionsConfigured = true;
    }

    if (!mapsPromise) {
        mapsPromise = importLibrary('maps').catch((err) => {
            mapsPromise = null;
            throw err;
        });
    }

    return mapsPromise;
}

export interface HtmlOverlayMarkerHandle {
    setPosition: (position: google.maps.LatLngLiteral) => void;
    destroy: () => void;
}

/**
 * Custom HTML marker berbasis google.maps.OverlayView agar tetap mendukung
 * inline `styles` (Abu-abu / Gelap / Standar) tanpa memerlukan Cloud Map ID.
 */
export function createHtmlOverlayMarker(options: {
    map: google.maps.Map;
    position: google.maps.LatLngLiteral;
    html: string;
    zIndex?: number;
    onClick?: () => void;
}): HtmlOverlayMarkerHandle {
    let currentPosition = options.position;
    let container: HTMLDivElement | null = null;

    class HtmlOverlay extends google.maps.OverlayView {
        onAdd(): void {
            container = document.createElement('div');
            container.style.position = 'absolute';
            container.style.cursor = options.onClick ? 'pointer' : 'default';
            if (options.zIndex !== undefined) {
                container.style.zIndex = String(options.zIndex);
            }
            container.innerHTML = options.html;

            if (options.onClick) {
                container.addEventListener('click', (e) => {
                    e.stopPropagation();
                    options.onClick?.();
                });
            }

            const panes = this.getPanes();
            panes?.overlayMouseTarget.appendChild(container);
        }

        draw(): void {
            if (!container) return;
            const projection = this.getProjection();
            if (!projection) return;
            const point = projection.fromLatLngToDivPixel(new google.maps.LatLng(currentPosition));
            if (!point) return;
            container.style.left = `${point.x}px`;
            container.style.top = `${point.y}px`;
        }

        onRemove(): void {
            if (container?.parentNode) {
                container.parentNode.removeChild(container);
            }
            container = null;
        }
    }

    const overlay = new HtmlOverlay();
    overlay.setMap(options.map);

    return {
        setPosition(position: google.maps.LatLngLiteral) {
            currentPosition = position;
            overlay.draw();
        },
        destroy() {
            overlay.setMap(null);
        },
    };
}
