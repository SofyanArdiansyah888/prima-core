import type { DriverDeliverySummary, SalesApprovalQuote, SalesOrderSummary, SitePhoto, StaffUser } from '../domain/types';

// Fallback sama dengan api.ts: build tanpa VITE_API_URL (mis. APK) tetap menembak server produksi.
const API_URL = ((import.meta.env.VITE_API_URL as string | undefined) || 'https://pkm.orcaid.cloud').replace(/\/+$/, '');
const STAFF_TOKEN_KEY = 'pkm_staff_token';
const STAFF_USER_KEY = 'pkm_staff_user';

export function getStaffToken(): string | null {
  return localStorage.getItem(STAFF_TOKEN_KEY);
}

export function setStaffToken(token: string | null): void {
  if (token) {
    localStorage.setItem(STAFF_TOKEN_KEY, token);
  } else {
    localStorage.removeItem(STAFF_TOKEN_KEY);
  }
}

export function getStaffUser(): StaffUser | null {
  const raw = localStorage.getItem(STAFF_USER_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as StaffUser;
  } catch {
    return null;
  }
}

export function setStaffUser(user: StaffUser | null): void {
  if (user) {
    localStorage.setItem(STAFF_USER_KEY, JSON.stringify(user));
  } else {
    localStorage.removeItem(STAFF_USER_KEY);
  }
}

const DEFAULT_STAFF_TIMEOUT_MS = 15_000;

async function staffRequest<T>(endpoint: string, options: RequestInit = {}, timeoutMs = DEFAULT_STAFF_TIMEOUT_MS): Promise<T> {
  const token = getStaffToken();
  const isForm = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    // FormData: biarkan browser mengisi Content-Type multipart beserta boundary
    ...(isForm ? {} : { 'Content-Type': 'application/json' }),
    ...(options.headers as Record<string, string>),
  };

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const controller = new AbortController();
  let timedOut = false;
  const externalSignal = options.signal;

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let response: Response;
  try {
    response = await fetch(`${API_URL}${endpoint}`, {
      ...options,
      headers,
      signal: controller.signal,
    });
  } catch (err) {
    if (externalSignal?.aborted && !timedOut) {
      throw err;
    }
    if (timedOut) {
      throw new Error('Koneksi ke server habis waktu. Periksa jaringan Anda lalu coba lagi.');
    }
    throw new Error('Tidak dapat terhubung ke server. Periksa koneksi internet Anda.');
  } finally {
    clearTimeout(timeoutId);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }

  const body = (await response.json().catch(() => ({}))) as Record<string, any>;

  if (!response.ok) {
    const errorMsg =
      body.message ||
      (body.errors ? Object.values(body.errors).flat().join(', ') : 'Terjadi kesalahan sistem.');
    throw new Error(errorMsg);
  }

  return body as T;
}

export type SitePhotoUpload = {
  photo: Blob;
  lat?: number | null;
  lng?: number | null;
  accuracy?: number | null;
};

function photoForm(input: SitePhotoUpload): FormData {
  const form = new FormData();
  form.append('photo', input.photo, `lokasi-${Date.now()}.jpg`);
  if (input.lat != null && input.lng != null) {
    form.append('lat', String(input.lat));
    form.append('lng', String(input.lng));
  }
  if (input.accuracy != null) form.append('accuracy', String(Math.round(input.accuracy)));
  return form;
}

export const staffApi = {
  uploadSalesPhoto(orderUuid: string, input: SitePhotoUpload) {
    return staffRequest<{ message: string; data: SitePhoto }>(`/api/sales/v1/orders/${orderUuid}/photos`, {
      method: 'POST',
      body: photoForm(input),
    });
  },
  uploadDriverPhoto(suratJalanUuid: string, input: SitePhotoUpload) {
    return staffRequest<{ message: string; data: SitePhoto }>(`/api/driver/v1/deliveries/${suratJalanUuid}/photos`, {
      method: 'POST',
      body: photoForm(input),
    });
  },
  async loginStaff(payload: { login: string; password: string }): Promise<{ token: string; user: StaffUser }> {
    const res = await staffRequest<{ token: string; user: StaffUser }>('/api/staff/v1/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    setStaffToken(res.token);
    setStaffUser(res.user);
    return res;
  },

  logoutStaff() {
    if (getStaffToken()) {
      void staffRequest('/api/staff/v1/logout', { method: 'POST' }).catch(() => undefined);
    }
    setStaffToken(null);
    setStaffUser(null);
  },

  // Sales APIs
  getSalesOrders(tab: 'pending' | 'history' = 'pending', signal?: AbortSignal) {
    return staffRequest<{ data: SalesOrderSummary[]; meta: { current_page: number; last_page: number; total: number } }>(
      `/api/sales/v1/orders?tab=${tab}`,
      { signal }
    );
  },

  getSalesOrderDetail(uuid: string, signal?: AbortSignal) {
    return staffRequest<{ data: SalesOrderSummary }>(`/api/sales/v1/orders/${uuid}`, { signal });
  },

  /** Pratinjau ongkir & total bila di-ACC dengan jarak aktual / titik / CP ini (tidak menyimpan). */
  getSalesApprovalQuote(
    uuid: string,
    input: { delivery_lat: number; delivery_lng: number; distance_km?: number | null; uses_concrete_pump?: boolean },
    signal?: AbortSignal
  ) {
    const params = new URLSearchParams({ delivery_lat: String(input.delivery_lat), delivery_lng: String(input.delivery_lng) });
    if (input.distance_km != null) params.set('distance_km', String(input.distance_km));
    if (input.uses_concrete_pump !== undefined) params.set('uses_concrete_pump', input.uses_concrete_pump ? '1' : '0');
    return staffRequest<{ data: SalesApprovalQuote }>(`/api/sales/v1/orders/${uuid}/approval-quote?${params}`, { signal });
  },

  approveSalesOrder(
    uuid: string,
    payload: {
      delivery_lat?: number;
      delivery_lng?: number;
      delivery_address?: string;
      survey_notes?: string;
      /** Jarak jalan aktual (km) dari sales; menggantikan jarak GPS untuk ongkir */
      distance_km?: number | null;
      uses_concrete_pump?: boolean;
    }
  ) {
    return staffRequest<{ message: string; data: SalesOrderSummary }>(`/api/sales/v1/orders/${uuid}/approve`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /** Catat pembayaran tunai yang diterima sales di lapangan (perlu verifikasi admin / keuangan). */
  recordCashPayment(uuid: string, input: { amount: number; photo: Blob; notes?: string }) {
    const form = new FormData();
    form.append('amount', String(input.amount));
    form.append('photo', input.photo, `kuitansi-${Date.now()}.jpg`);
    if (input.notes) form.append('notes', input.notes);
    return staffRequest<{ message: string; data: SalesOrderSummary }>(`/api/sales/v1/orders/${uuid}/cash-payment`, {
      method: 'POST',
      body: form,
    });
  },

  rejectSalesOrder(uuid: string, payload: { rejection_reason: string }) {
    return staffRequest<{ message: string; data: SalesOrderSummary }>(`/api/sales/v1/orders/${uuid}/reject`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // Driver APIs
  getDriverDeliveries(tab: 'active' | 'completed' = 'active', signal?: AbortSignal) {
    return staffRequest<{ data: DriverDeliverySummary[]; meta: { current_page: number; last_page: number; total: number } }>(
      `/api/driver/v1/deliveries?tab=${tab}`,
      { signal }
    );
  },

  completeDriverDelivery(uuid: string, payload: { recipient_name: string; notes?: string }) {
    return staffRequest<{ message: string; data: DriverDeliverySummary }>(`/api/driver/v1/deliveries/${uuid}/complete`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};
