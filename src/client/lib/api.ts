export class ApiError extends Error {
  public readonly status: number;
  public readonly retryAfterSeconds?: number;
  public readonly data?: Record<string, unknown>;

  constructor(
    message: string,
    status: number,
    data?: Record<string, unknown>,
    retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

type UnauthorizedHandler = (reason: string) => Promise<void>;
let unauthorizedHandler: UnauthorizedHandler | null = null;

export function setUnauthorizedHandler(fn: UnauthorizedHandler | null): void {
  unauthorizedHandler = fn;
}

let activeNodeId = 'local';

export function setActiveNodeId(nodeId: string): void {
  const clean = String(nodeId || '').trim();
  activeNodeId = clean && clean !== 'local' ? clean : 'local';
}

export function getActiveNodeId(): string {
  return activeNodeId;
}

export function shouldProxyApiPath(url: string): boolean {
  if (!activeNodeId || activeNodeId === 'local') return false;
  try {
    const parsed = new URL(url, 'http://localhost');
    const pathname = parsed.pathname;
    if (!pathname.startsWith('/api/')) return false;
    if (pathname === '/api/health') return false;
    if (pathname === '/api/setup' || pathname.startsWith('/api/setup/')) return false;
    if (pathname === '/api/auth' || pathname.startsWith('/api/auth/')) return false;
    if (pathname === '/api/nodes' || pathname.startsWith('/api/nodes/')) return false;
    if (pathname === '/api/pair' || pathname.startsWith('/api/pair/')) return false;
    if (
      pathname === '/api/system/settings' ||
      pathname === '/api/system/password' ||
      pathname === '/api/system/integrations/test'
    ) {
      return false;
    }
    return true;
  } catch {
    return (
      url.startsWith('/api/') &&
      url !== '/api/health' &&
      !url.startsWith('/api/setup') &&
      !url.startsWith('/api/auth/') &&
      !url.startsWith('/api/nodes') &&
      !url.startsWith('/api/pair') &&
      !url.startsWith('/api/system/settings') &&
      !url.startsWith('/api/system/password') &&
      !url.startsWith('/api/system/integrations/test')
    );
  }
}

export function getTargetNodeHeaders(): Record<string, string> {
  return activeNodeId && activeNodeId !== 'local'
    ? { 'X-Target-Node': activeNodeId }
    : {};
}

export function buildApiUrl(url: string): string {
  if (!shouldProxyApiPath(url)) return url;
  const parsed = new URL(url, 'http://localhost');
  parsed.searchParams.set('_node', activeNodeId);
  return `${parsed.pathname}${parsed.search}`;
}

export function formatMmSs(totalSeconds: number): string {
  const safe = Math.max(0, Math.ceil(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function mapErrorMessage(
  status: number,
  serverError?: string,
  retryAfterSeconds?: number,
): string {
  const msg = String(serverError || '');
  if (status === 401) {
    return 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่อีกครั้ง';
  }
  if (status === 409) {
    return msg || 'เซิร์ฟเวอร์นี้กำลังทำการ Backup อยู่ กรุณารอให้เสร็จก่อน';
  }
  if (status === 413) {
    return msg || 'ไฟล์มีขนาดใหญ่เกินกำหนด';
  }
  if (status === 429) {
    if (/modrinth/i.test(msg)) {
      return 'Modrinth จำกัดคำขอชั่วคราว (Rate Limit) กรุณารอสักครู่แล้วลองค้นหาใหม่';
    }
    const mmss = formatMmSs(retryAfterSeconds ?? 300);
    return `กรอกรหัสผ่านผิดเกิน 5 ครั้ง กรุณารอ ${mmss} แล้วลองใหม่อีกครั้ง`;
  }
  if (status === 502 || status === 504) {
    if (/modrinth|fetch|network|timeout|api/i.test(msg) || !msg) {
      return 'ไม่สามารถเชื่อมต่อ Modrinth API ได้ ตรวจสอบอินเทอร์เน็ตแล้วกดลองใหม่';
    }
  }
  if (/SHA-?1|SHA-?512|checksum/i.test(msg)) {
    return 'การตรวจสอบความปลอดภัยไฟล์ (Checksum) ไม่ผ่าน ระบบยกเลิกการติดตั้งอัตโนมัติแล้ว';
  }
  if (/Zip Slip|ไม่ปลอดภัย|\.mrpack|modrinth\.index\.json/i.test(msg)) {
    return 'ไม่สามารถแตกไฟล์ได้: ไฟล์แพ็กไม่ถูกต้องหรือพบเส้นทางไฟล์ไม่ปลอดภัย';
  }
  if (/EBUSY|EPERM|ถูกล็อก|กำลังถูกใช้งาน/i.test(msg)) {
    return 'ไฟล์กำลังถูกเซิร์ฟเวอร์ใช้งานอยู่ กรุณาปิดเซิร์ฟเวอร์ก่อนเปิด/ปิดหรือลบไฟล์นี้';
  }
  if (status === 400 && /พาธ|ชื่อ|ไม่ถูกต้อง/i.test(msg)) {
    return msg || 'ชื่อหรือเส้นทางไฟล์ไม่ถูกต้อง ห้ามเว้นวรรคหรือใช้อักขระพิเศษ';
  }
  return msg || 'เกิดข้อผิดพลาดในการเชื่อมต่อระบบ';
}

export interface ApiFetchOptions extends RequestInit {
  skipAuthPrompt?: boolean;
}

export async function apiFetch<T = Record<string, unknown>>(
  url: string,
  options: ApiFetchOptions = {},
): Promise<T> {
  const { skipAuthPrompt = false, headers = {}, ...rest } = options;
  const finalHeaders: Record<string, string> = {
    ...(headers as Record<string, string>),
  };

  if (shouldProxyApiPath(url) && !finalHeaders['X-Target-Node']) {
    finalHeaders['X-Target-Node'] = activeNodeId;
  }

  if (
    rest.body &&
    !(rest.body instanceof FormData) &&
    !finalHeaders['Content-Type']
  ) {
    finalHeaders['Content-Type'] = 'application/json';
  }

  let response = await fetch(url, {
    credentials: 'same-origin',
    headers: finalHeaders,
    ...rest,
  });

  if (response.status === 401 && !skipAuthPrompt && unauthorizedHandler) {
    await unauthorizedHandler('เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่อีกครั้ง');
    response = await fetch(url, {
      credentials: 'same-origin',
      headers: finalHeaders,
      ...rest,
    });
  }

  const contentType = response.headers.get('content-type') || '';
  const data: Record<string, unknown> = contentType.includes('application/json')
    ? ((await response.json()) as Record<string, unknown>)
    : { success: response.ok, text: await response.text() };

  if (!response.ok) {
    const retryAfter =
      typeof data.retryAfterSeconds === 'number'
        ? data.retryAfterSeconds
        : Number.parseInt(response.headers.get('retry-after') || '', 10) ||
          undefined;
    const message = mapErrorMessage(
      response.status,
      typeof data.error === 'string' ? data.error : undefined,
      retryAfter,
    );
    throw new ApiError(message, response.status, data, retryAfter);
  }

  return data as T;
}

export function apiGet<T = Record<string, unknown>>(
  url: string,
  options?: ApiFetchOptions,
): Promise<T> {
  return apiFetch<T>(url, { ...options, method: 'GET' });
}

export function apiPost<T = Record<string, unknown>>(
  url: string,
  body: unknown = {},
  options?: ApiFetchOptions,
): Promise<T> {
  return apiFetch<T>(url, {
    ...options,
    method: 'POST',
    body: body instanceof FormData ? body : JSON.stringify(body),
  });
}

export function apiPut<T = Record<string, unknown>>(
  url: string,
  body: unknown = {},
  options?: ApiFetchOptions,
): Promise<T> {
  return apiFetch<T>(url, {
    ...options,
    method: 'PUT',
    body: body instanceof FormData ? body : JSON.stringify(body),
  });
}

export function apiDelete<T = Record<string, unknown>>(
  url: string,
  options?: ApiFetchOptions,
): Promise<T> {
  return apiFetch<T>(url, { ...options, method: 'DELETE' });
}

export interface UploadProgressInfo {
  percent: number;
  loadedBytes: number;
  totalBytes: number;
}

export function xhrUploadWithProgress<T = Record<string, unknown>>({
  url,
  formData,
  onProgress,
}: {
  url: string;
  formData: FormData;
  onProgress?: (info: UploadProgressInfo) => void;
}): { promise: Promise<T>; abort: () => void } {
  const xhr = new XMLHttpRequest();

  const promise = new Promise<T>((resolve, reject) => {
    xhr.open('POST', url, true);
    xhr.withCredentials = true;
    if (shouldProxyApiPath(url)) {
      xhr.setRequestHeader('X-Target-Node', activeNodeId);
    }

    xhr.upload.onprogress = (ev) => {
      if (!onProgress) return;
      const total = ev.lengthComputable && ev.total > 0 ? ev.total : ev.loaded;
      const percent = total > 0 ? Math.min(100, Math.round((ev.loaded / total) * 100)) : 0;
      onProgress({
        percent,
        loadedBytes: ev.loaded,
        totalBytes: total,
      });
    };

    xhr.onload = () => {
      let data: Record<string, unknown> = {};
      try {
        data = JSON.parse(xhr.responseText || '{}') as Record<string, unknown>;
      } catch {
        data = { error: xhr.responseText };
      }

      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data as T);
        return;
      }

      if (xhr.status === 401 && unauthorizedHandler) {
        void unauthorizedHandler('เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่อีกครั้ง');
      }
      reject(
        new ApiError(
          mapErrorMessage(
            xhr.status,
            typeof data.error === 'string' ? data.error : undefined,
          ),
          xhr.status,
          data,
        ),
      );
    };

    xhr.onerror = () => {
      reject(new ApiError('อัปโหลดไฟล์ล้มเหลว (การเชื่อมต่อขาดหาย)', 0));
    };

    xhr.onabort = () => {
      reject(new ApiError('ยกเลิกการอัปโหลดแล้ว', 0));
    };

    xhr.send(formData);
  });

  return {
    promise,
    abort: () => xhr.abort(),
  };
}
