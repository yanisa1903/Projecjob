import { createHash } from 'node:crypto';

const TTD_API_URL = 'https://api.thailandtourismdirectory.go.th/openapi/read';
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_LIMIT = 100;
const VALID_TYPES = new Set([1, 2, 3, 4, 5, 6]);
const CACHE_TTL_MS = 15 * 60 * 1000;
const STALE_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;
const responseCache = new Map();
const pendingRequests = new Map();

function cacheKey(options) {
  return `${options.type}:${options.provinceCode}:${options.skip}:${options.limit}`;
}

function cacheResponse(key, value) {
  responseCache.delete(key);
  responseCache.set(key, { value, savedAt: Date.now() });
  if (responseCache.size > MAX_CACHE_ENTRIES) {
    responseCache.delete(responseCache.keys().next().value);
  }
}

function sendJson(response, statusCode, value) {
  response.statusCode = statusCode;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.end(JSON.stringify(value));
}

function text(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function number(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined;
  if (typeof value === 'string' && !value.trim()) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function boolean(value) {
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === '1') return true;
  if (value === 0 || value === '0') return false;
  return null;
}

function imageUrls(value) {
  const candidates = Array.isArray(value) ? value : [value];
  return [...new Set(candidates
    .map(text)
    .filter((item) => /^https?:\/\//i.test(item)))];
}

function findRecords(payload) {
  const pending = [payload];
  let hasEmptyArray = false;
  while (pending.length) {
    const value = pending.shift();
    if (Array.isArray(value)) {
      if (value.length === 0) {
        hasEmptyArray = true;
      } else if (value.every((item) => item && typeof item === 'object' && !Array.isArray(item)
        && typeof item.Name === 'string')) {
        return value;
      }
      continue;
    }
    if (value && typeof value === 'object') pending.push(...Object.values(value));
  }
  return hasEmptyArray ? [] : null;
}

function normalizeRecord(record, type) {
  const name = text(record.Name);
  const province = text(record.Province);
  const district = text(record.District);
  const latitude = number(record.Latitude);
  const longitude = number(record.Longitude);
  const url = text(record.URL);
  const imageUrlsValue = imageUrls(record.IntroImage);
  const recordId = typeof record.ID === 'string' || typeof record.ID === 'number'
    ? String(record.ID)
    : '';
  const stableValue = recordId || [type, name, province, district, latitude, longitude, url].join('|');

  return {
    id: recordId || createHash('sha256').update(stableValue).digest('hex'),
    type,
    name,
    detail: text(record.Detail),
    introImage: imageUrlsValue,
    url: /^https?:\/\//i.test(url) ? url : '',
    latitude,
    longitude,
    district,
    province,
    region: text(record.Region),
    category: text(record.Type),
    isOpen: boolean(record.IsOpen),
  };
}

function requestOptions(url) {
  const type = Number(url.searchParams.get('type') || 1);
  const skip = Number(url.searchParams.get('skip') || 0);
  const limit = Number(url.searchParams.get('limit') || MAX_LIMIT);
  const provinceCodeValue = url.searchParams.get('provinceCode');
  const provinceCode = provinceCodeValue === null ? 10 : Number(provinceCodeValue);
  if (!VALID_TYPES.has(type)) throw new Error('type ต้องเป็นจำนวนเต็ม 1-6');
  if (!Number.isSafeInteger(skip) || skip < 0) throw new Error('skip ต้องเป็นจำนวนเต็มตั้งแต่ 0 ขึ้นไป');
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new Error(`limit ต้องอยู่ระหว่าง 1-${MAX_LIMIT}`);
  }
  if (provinceCode !== undefined && (!Number.isSafeInteger(provinceCode) || provinceCode < 1)) {
    throw new Error('provinceCode ต้องเป็นจำนวนเต็มบวก');
  }
  return { type, skip, limit, provinceCode };
}

async function requestTtdOnce({ apiKey, secretKey, ...options }) {
  if (!apiKey || !secretKey) {
    const error = new Error('ยังไม่ได้ตั้งค่า MOTS_API_KEY และ MOTS_SECRET_KEY ใน environment ของเซิร์ฟเวอร์');
    error.statusCode = 503;
    throw error;
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const body = {
      APIKey: apiKey,
      SecretKey: secretKey,
      Lang: 'th',
      Skip: options.skip,
      Limit: options.limit,
      Type: options.type,
    };
    body.ProvinceCode = options.provinceCode;

    const upstream = await fetch(TTD_API_URL, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const responseText = await upstream.text();
    let payload;
    try {
      payload = JSON.parse(responseText);
    } catch {
      throw new Error('TTD API ส่งข้อมูลที่ไม่ใช่ JSON');
    }
    if (!upstream.ok) {
      const error = new Error(`TTD API ปฏิเสธคำขอ (HTTP ${upstream.status})`);
      error.statusCode = 502;
      error.retryable = upstream.status >= 500;
      throw error;
    }
    if (payload?.status === 'error') {
      const error = new Error(`TTD API ปฏิเสธคำขอ: ${text(payload.msg) || 'ตรวจสอบ credentials และพารามิเตอร์'}`);
      error.statusCode = 502;
      error.retryable = false;
      throw error;
    }
    const rawRecords = findRecords(payload);
    if (!rawRecords || !Number.isSafeInteger(payload?.count) || payload.count < 0) {
      throw new Error('TTD API ส่งรูปแบบข้อมูลไม่ถูกต้อง: ต้องมี results และ count');
    }
    return {
      records: rawRecords.map((record) => normalizeRecord(record, options.type)).filter((record) => record.name),
      total: payload.count,
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function requestTtd(options) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await requestTtdOnce(options);
    } catch (error) {
      lastError = error;
      if (error.retryable === false || error.statusCode === 503 || attempt === 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 300 * (2 ** attempt)));
    }
  }
  throw lastError;
}

async function loadTtdPage(options, env) {
  const key = cacheKey(options);
  const cached = responseCache.get(key);
  if (cached && Date.now() - cached.savedAt < CACHE_TTL_MS) {
    return { ...cached.value, stale: false };
  }

  const pending = pendingRequests.get(key);
  if (pending) return pending;

  const request = (async () => {
    try {
      const value = await requestTtd({ ...options, apiKey: env.MOTS_API_KEY, secretKey: env.MOTS_SECRET_KEY });
      cacheResponse(key, value);
      return { ...value, stale: false };
    } catch (error) {
      if (cached && Date.now() - cached.savedAt < STALE_CACHE_TTL_MS) {
        console.warn('TTD API unavailable; serving a previously cached page:', error.message);
        return { ...cached.value, stale: true };
      }
      throw error;
    } finally {
      pendingRequests.delete(key);
    }
  })();
  pendingRequests.set(key, request);
  return request;
}

export async function handleTtdApi(request, response, env = process.env) {
  if (request.method !== 'GET') {
    sendJson(response, 405, { error: 'รองรับเฉพาะ GET request' });
    return;
  }
  let url;
  try {
    url = new URL(request.url || '/', 'http://localhost');
  } catch {
    sendJson(response, 400, { error: 'รูปแบบ URL ไม่ถูกต้อง' });
    return;
  }

  const route = url.pathname.slice('/api/ttd/'.length);
  if (!['read', 'test', 'record'].includes(route)) {
    sendJson(response, 404, { error: 'ไม่พบ endpoint TTD ที่ร้องขอ' });
    return;
  }

  let options;
  try {
    options = requestOptions(url);
    if (route === 'test') options = { ...options, skip: 0, limit: 10, type: 1, provinceCode: options.provinceCode || 10 };
  } catch (error) {
    sendJson(response, 400, { error: error.message });
    return;
  }

  try {
    if (route === 'record') {
      const id = url.searchParams.get('id');
      if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) {
        sendJson(response, 400, { error: 'id ไม่ถูกต้อง' });
        return;
      }
      let skip = 0;
      while (true) {
        const page = await loadTtdPage({ ...options, skip, limit: MAX_LIMIT }, env);
        const record = page.records.find((item) => item.id === id);
        if (record) {
          sendJson(response, 200, { record });
          return;
        }
        if (skip + page.records.length >= page.total || page.records.length === 0) break;
        skip += page.records.length;
      }
      sendJson(response, 404, { error: 'ไม่พบข้อมูลสถานที่ใน TTD API' });
      return;
    }
    if (route === 'test') {
      const page = await requestTtd({ ...options, apiKey: env.MOTS_API_KEY, secretKey: env.MOTS_SECRET_KEY });
      sendJson(response, 200, { ok: true, message: 'เชื่อมต่อ TTD API สำเร็จ', recordCount: page.records.length });
      return;
    }
    const page = await loadTtdPage(options, env);
    sendJson(response, 200, {
      records: page.records,
      total: page.total,
      skip: options.skip,
      limit: options.limit,
      hasMore: options.skip + page.records.length < page.total,
      stale: page.stale,
    });
  } catch (error) {
    const timedOut = error.name === 'AbortError';
    const statusCode = error.statusCode || (timedOut ? 504 : 502);
    const message = timedOut
      ? 'TTD API ใช้เวลาตอบกลับเกินกำหนด'
      : error.message || 'ไม่สามารถเชื่อมต่อ TTD API ได้';
    if (statusCode !== 503) console.error('Unable to request TTD API:', error);
    sendJson(response, statusCode, { error: message });
  }
}
