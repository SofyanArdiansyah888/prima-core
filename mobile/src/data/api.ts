import type { CatalogCategory, Customer, CustomerOrder, HomeBanner, PaymentOption, Product, Quote } from '../domain/types';

const rawApiUrl = (import.meta.env.VITE_API_URL as string | undefined) || 'https://pkm.orcaid.cloud';
const API_URL = rawApiUrl.replace(/\/+$/, '');
const TOKEN_KEY = 'pkm_customer_token';

const DEFAULT_TIMEOUT_MS = 15_000;

export class ApiError extends Error {
  status?: number;
  isNetworkError?: boolean;

  constructor(message: string, status?: number, isNetworkError = false) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.isNetworkError = isNetworkError;
  }
}

let onUnauthorized = () => {};

export function setUnauthorizedHandler(handler: () => void) {
  onUnauthorized = handler;
}

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string | null) {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
}

async function request<T>(path: string, options: RequestInit = {}, auth = true, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set('Accept', 'application/json');

  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  if (auth) {
    const token = getToken();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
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
    response = await fetch(`${API_URL}/api/customer/v1${path}`, {
      ...options,
      headers,
      signal: controller.signal,
    });
  } catch (err) {
    if (externalSignal?.aborted && !timedOut) {
      throw err;
    }
    if (timedOut) {
      throw new ApiError('Koneksi ke server habis waktu. Periksa jaringan Anda lalu coba lagi.', undefined, true);
    }
    throw new ApiError('Tidak dapat terhubung ke server. Periksa koneksi internet Anda.', undefined, true);
  } finally {
    clearTimeout(timeoutId);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }

  const body = await response.json().catch(() => ({}));

  if (response.status === 401 && auth) {
    onUnauthorized();
  }

  if (!response.ok) {
    const errors = body.errors as Record<string, string[]> | undefined;
    const first = errors ? Object.values(errors).flat()[0] : undefined;
    throw new ApiError(first || body.message || 'Permintaan gagal.', response.status);
  }

  return body as T;
}

export const api = {
  register(payload: { name: string; phone: string; password: string; password_confirmation: string; code: string; email?: string }) {
    return request<{ token: string; customer: Customer }>('/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }, false);
  },
  login(payload: { phone: string; password: string }) {
    return request<{ token: string; customer: Customer }>('/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }, false);
  },
  requestOtp(payload: { phone: string; purpose: 'login' | 'reset' | 'register' }) {
    return request<{ message: string }>('/otp/request', {
      method: 'POST',
      body: JSON.stringify(payload),
    }, false);
  },
  verifyOtp(payload: { phone: string; code: string }) {
    return request<{ token: string; customer: Customer }>('/otp/verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    }, false);
  },
  resetPassword(payload: { phone: string; code: string; password: string; password_confirmation: string }) {
    return request<{ message: string }>('/password/reset', {
      method: 'POST',
      body: JSON.stringify(payload),
    }, false);
  },
  logout() {
    return request<{ message: string }>('/logout', { method: 'POST' });
  },
  me(signal?: AbortSignal) {
    return request<{ data: Customer }>('/me', { signal });
  },
  updateMe(payload: { name: string; phone: string; email?: string | null }) {
    return request<{ data: Customer }>('/me', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },
  categories(signal?: AbortSignal) {
    return request<{ data: CatalogCategory[] }>('/categories', { signal });
  },
  banners(signal?: AbortSignal) {
    return request<{ data: HomeBanner[] }>('/banners', { signal });
  },
  products(category?: string, signal?: AbortSignal) {
    const query = category ? `?category=${encodeURIComponent(category)}` : '';
    return request<{ data: Product[] }>(`/products${query}`, { signal });
  },
  product(uuid: string, signal?: AbortSignal) {
    return request<{ data: Product }>(`/products/${uuid}`, { signal });
  },
  quote(payload: {
    delivery_lat: number;
    delivery_lng: number;
    use_concrete_pump?: boolean;
    items: { product_uuid: string; quantity: number }[];
  }) {
    return request<{ data: Quote }>('/delivery/quote', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  orders(page = 1, signal?: AbortSignal) {
    return request<{ data: CustomerOrder[]; meta: { current_page: number; last_page: number } }>(`/orders?page=${page}`, { signal });
  },
  order(uuid: string, signal?: AbortSignal) {
    return request<{ data: CustomerOrder }>(`/orders/${uuid}`, { signal });
  },
  createOrder(payload: {
    project_title: string;
    delivery_address: string;
    delivery_lat: number;
    delivery_lng: number;
    payment_method: string;
    notes?: string;
    use_concrete_pump?: boolean;
    items: { product_uuid: string; quantity: number }[];
  }) {
    return request<{ data: CustomerOrder }>('/orders', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  paymentOptions(uuid: string) {
    return request<{ data: { selected: string | null; options: PaymentOption[] } }>(`/orders/${uuid}/payment-options`);
  },
  payOrder(uuid: string, channel?: string, refresh = false) {
    return request<{ data: CustomerOrder }>(`/orders/${uuid}/pay`, {
      method: 'POST',
      body: JSON.stringify({ refresh, channel }),
    });
  },
  syncPayment(uuid: string) {
    return request<{ data: CustomerOrder }>(`/orders/${uuid}/sync-payment`, { method: 'POST' });
  },
  cancelOrder(uuid: string) {
    return request<{ data: CustomerOrder }>(`/orders/${uuid}/cancel`, { method: 'POST' });
  },
  confirmComplete(uuid: string) {
    return request<{ data: CustomerOrder; message: string }>(`/orders/${uuid}/confirm-complete`, { method: 'POST' });
  },
  async downloadDocument(uuid: string, type: 'spk' | 'suratJalan' | 'eFaktur', customFilename?: string): Promise<void> {
    const typeMap: Record<string, string> = {
      spk: 'spk',
      suratJalan: 'surat-jalan',
      eFaktur: 'faktur',
      'surat-jalan': 'surat-jalan',
      faktur: 'faktur',
    };
    const mappedType = typeMap[type] || type;
    const token = getToken();
    const headers: Record<string, string> = {
      Accept: 'application/pdf',
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const res = await fetch(`${API_URL}/api/customer/v1/orders/${uuid}/documents/${mappedType}/download`, {
      headers,
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new ApiError(err.message || 'Gagal mengunduh dokumen.');
    }

    const blob = await res.blob();
    const blobUrl = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = customFilename || `${mappedType}-${uuid.substring(0, 8)}.pdf`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.URL.revokeObjectURL(blobUrl);
  },
};
