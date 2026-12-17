import { THAI_PROVINCES } from '../data/provinces';

export type TtdType = 1 | 2 | 3 | 4 | 5 | 6;

export const TTD_TYPES: Array<{ value: TtdType; label: string }> = [
  { value: 1, label: 'แหล่งท่องเที่ยว' },
  { value: 2, label: 'กิจกรรมการท่องเที่ยว' },
  { value: 3, label: 'ที่พัก' },
  { value: 4, label: 'สปา' },
  { value: 5, label: 'ร้านอาหาร' },
  { value: 6, label: 'ร้านค้า' },
];

const provinceCodes: Record<string, number> = {
  กรุงเทพมหานคร: 10, สมุทรปราการ: 11, นนทบุรี: 12, ปทุมธานี: 13, พระนครศรีอยุธยา: 14, อ่างทอง: 15,
  ลพบุรี: 16, สิงห์บุรี: 17, ชัยนาท: 18, สระบุรี: 19, ชลบุรี: 20, ระยอง: 21, จันทบุรี: 22, ตราด: 23,
  ฉะเชิงเทรา: 24, ปราจีนบุรี: 25, นครนายก: 26, สระแก้ว: 27, นครราชสีมา: 30, บุรีรัมย์: 31, สุรินทร์: 32,
  ศรีสะเกษ: 33, อุบลราชธานี: 34, ยโสธร: 35, ชัยภูมิ: 36, อำนาจเจริญ: 37, บึงกาฬ: 38, หนองบัวลำภู: 39,
  ขอนแก่น: 40, อุดรธานี: 41, เลย: 42, หนองคาย: 43, มหาสารคาม: 44, ร้อยเอ็ด: 45, กาฬสินธุ์: 46,
  สกลนคร: 47, นครพนม: 48, มุกดาหาร: 49, เชียงใหม่: 50, ลำพูน: 51, ลำปาง: 52, อุตรดิตถ์: 53, แพร่: 54,
  น่าน: 55, พะเยา: 56, เชียงราย: 57, แม่ฮ่องสอน: 58, นครสวรรค์: 60, อุทัยธานี: 61, กำแพงเพชร: 62,
  ตาก: 63, สุโขทัย: 64, พิษณุโลก: 65, พิจิตร: 66, เพชรบูรณ์: 67, ราชบุรี: 70, กาญจนบุรี: 71,
  สุพรรณบุรี: 72, นครปฐม: 73, สมุทรสาคร: 74, สมุทรสงคราม: 75, เพชรบุรี: 76, ประจวบคีรีขันธ์: 77,
  นครศรีธรรมราช: 80, กระบี่: 81, พังงา: 82, ภูเก็ต: 83, สุราษฎร์ธานี: 84, ระนอง: 85, ชุมพร: 86,
  สงขลา: 90, สตูล: 91, ตรัง: 92, พัทลุง: 93, ปัตตานี: 94, ยะลา: 95, นราธิวาส: 96,
};
const LOCAL_CACHE_PREFIX = 'ttd-records-v1';
const LOCAL_CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

type TtdRecords = TtdPlace[] & { stale?: boolean };

function markFreshness(records: TtdPlace[], stale: boolean): TtdRecords {
  return Object.assign(records, { stale });
}

function readLocalRecords(type: TtdType, provinceCode: number): TtdPlace[] | undefined {
  if (typeof window === 'undefined') return undefined;
  const key = `${LOCAL_CACHE_PREFIX}:${type}:${provinceCode}`;
  try {
    const stored = window.localStorage.getItem(key);
    if (!stored) return undefined;
    const value = JSON.parse(stored) as { savedAt?: number; records?: TtdPlace[] };
    if (!Number.isFinite(value.savedAt) || Date.now() - Number(value.savedAt) > LOCAL_CACHE_MAX_AGE_MS
      || !Array.isArray(value.records)) {
      window.localStorage.removeItem(key);
      return undefined;
    }
    return value.records;
  } catch (error) {
    console.warn('Unable to read cached TTD records:', error);
    return undefined;
  }
}

function saveLocalRecords(type: TtdType, provinceCode: number, records: TtdPlace[]) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(`${LOCAL_CACHE_PREFIX}:${type}:${provinceCode}`, JSON.stringify({
      savedAt: Date.now(),
      records,
    }));
  } catch (error) {
    console.warn('Unable to save cached TTD records:', error);
  }
}

export const TTD_PROVINCES = THAI_PROVINCES.map((name) => ({
  name,
  code: provinceCodes[name],
})).filter((province): province is { name: string; code: number } => province.code !== undefined);

export type TtdPlace = {
  id: string;
  type: TtdType;
  name: string;
  detail: string;
  introImage: string[];
  url: string;
  latitude?: number;
  longitude?: number;
  district: string;
  province: string;
  region: string;
  category: string;
  isOpen: boolean | null;
};

export type TtdPage = {
  records: TtdPlace[];
  total: number;
  skip: number;
  limit: number;
  hasMore: boolean;
  stale: boolean;
};

type TtdPageResponse = {
  records: TtdPlace[];
  total: number;
  skip: number;
  limit: number;
  hasMore: boolean;
  stale: boolean;
};

function assertTtdType(type: number): asserts type is TtdType {
  if (!Number.isInteger(type) || type < 1 || type > 6) {
    throw new Error('ประเภทข้อมูล TTD ต้องเป็นจำนวนเต็ม 1-6');
  }
}

async function requestJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal });
  const payload = await response.json().catch(() => null) as { error?: string } | null;
  if (!response.ok) {
    throw new Error(typeof payload?.error === 'string' ? payload.error : `TTD API request failed: ${response.status}`);
  }
  if (!payload) throw new Error('TTD API ส่งข้อมูล JSON ไม่ถูกต้อง');
  return payload as T;
}

export async function fetchTtdPage(
  type: TtdType,
  options: { skip?: number; limit?: number; provinceCode?: number; signal?: AbortSignal } = {},
): Promise<TtdPage> {
  assertTtdType(type);
  const skip = options.skip ?? 0;
  const limit = options.limit ?? 100;
  if (!Number.isSafeInteger(skip) || skip < 0) throw new Error('skip ต้องเป็นจำนวนเต็มตั้งแต่ 0 ขึ้นไป');
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('limit ต้องอยู่ระหว่าง 1-100');
  const params = new URLSearchParams({ type: String(type), skip: String(skip), limit: String(limit) });
  params.set('provinceCode', String(options.provinceCode ?? 10));
  const response = await requestJson<TtdPageResponse>(`/api/ttd/read?${params}`, options.signal);
  if (!Array.isArray(response.records)
    || !Number.isSafeInteger(response.skip)
    || !Number.isInteger(response.limit)
    || !Number.isSafeInteger(response.total)
    || typeof response.hasMore !== 'boolean'
    || typeof response.stale !== 'boolean') {
    throw new Error('TTD API ส่งรูปแบบข้อมูลไม่ถูกต้อง');
  }
  return response;
}

export async function fetchTtdRecords(
  type: TtdType,
  options: { provinceCode?: number; signal?: AbortSignal } = {},
): Promise<TtdRecords> {
  const records: TtdPlace[] = [];
  const provinceCode = options.provinceCode ?? 10;
  let stale = false;
  let skip = 0;
  try {
    while (true) {
      const page = await fetchTtdPage(type, { skip, limit: 100, ...options });
      records.push(...page.records);
      stale ||= page.stale;
      if (!page.hasMore) {
        saveLocalRecords(type, provinceCode, records);
        return markFreshness(records, stale);
      }
      if (page.records.length === 0) throw new Error('TTD API แจ้งว่ามีหน้าถัดไปแต่ไม่ส่งข้อมูล');
      skip += page.records.length;
    }
  } catch (error) {
    if (options.signal?.aborted) throw error;
    const cachedRecords = readLocalRecords(type, provinceCode);
    if (cachedRecords) {
      console.warn('TTD API unavailable; using cached browser records:', error);
      return markFreshness(cachedRecords, true);
    }
    throw error;
  }
}

export async function fetchTtdRecord(
  type: TtdType,
  id: string,
  signal?: AbortSignal,
  provinceCode = 10,
): Promise<TtdPlace> {
  assertTtdType(type);
  const params = new URLSearchParams({ type: String(type), id, provinceCode: String(provinceCode) });
  const response = await requestJson<{ record: TtdPlace }>(`/api/ttd/record?${params}`, signal);
  if (!response.record || response.record.id !== id) throw new Error('TTD API ส่งรายละเอียดสถานที่ไม่ถูกต้อง');
  return response.record;
}

export async function testTtdConnection(signal?: AbortSignal): Promise<{ ok: boolean; message: string; recordCount: number }> {
  return requestJson('/api/ttd/test?provinceCode=10', signal);
}
