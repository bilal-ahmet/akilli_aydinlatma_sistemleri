/**
 * Kısmi d4i_periodic raporlarını son bilinen değerlerle tamamlama — saf modül.
 *
 * Firmware (LoRaWAN'a hazırlık için paketleri küçük tutar) arıza başlayınca ve
 * bitince yalnızca DEĞİŞEN kısmı gönderir:
 *  - arıza başı: durum baytı + `driver` bloğu (arıza bayrakları),
 *  - arıza sonu: yalnızca durum baytı.
 * Tam rapor (durum + energy/power/load_power/driver/led) bir sonraki döngüde
 * gelir. Panel son paketi olduğu gibi gösterseydi arıza sonrasında boş kalırdı.
 *
 * Kurallar:
 *  - Geçmiş (`d4i_telemetry.raw`) GERÇEK paketi tutar; birleştirme okumada yapılır.
 *  - `status.*: null` = pakette yok. Binary'de DALI "yanıt yok" 0xFF olarak
 *    gelir, hiçbir zaman eksik alan olarak değil (`toJson.daliStatusKeys` eksik
 *    alanı null yazar). `d4i.sample_state: "unknown"` da eksik demektir.
 *  - d4i blokları (energy, driver, led …) bütün olarak taşınır: çözücü bir bloğu
 *    zaten ya tam ya hiç alır (`toJson` zorunlu alan kuralı).
 *  - Arıza durumu durum baytındaki arıza bitleriyle kapanır: taşınan driver/led
 *    bloğundaki arıza bayrakları, yeni paketin durum baytında 0x01|0x02 temizse
 *    sıfırlanır (sayaçlara dokunulmaz).
 */
import type { D4iPeriodic } from "@/types/lighting";
import { MAX_ARC_LEVEL, flagToBool } from "@/types/lighting";
import { DALI_STATUS_BITS } from "@/lib/d4i";
import { DRIVER_FAULTS, LED_FAULTS, isFlagActive } from "@/lib/faults";

type Json = Record<string, unknown>;

const FAULT_BITS = DALI_STATUS_BITS.gearFailure | DALI_STATUS_BITS.lampFailure;
const DALI_YES = 255;

const STATUS_KEYS = [
  "status",
  "control_gear_present",
  "lamp_failure",
  "lamp_power_on",
  "actual_level",
  "max_level",
  "physical_min_level",
  "min_level",
] as const;

/** Bir birim olarak taşınan örnekleme alanları (biri varsa grup yeni paketten gelir). */
const SAMPLE_KEYS = ["sample_state", "sample_coherent", "sample_status"] as const;

const FAULT_FLAGS: Record<"driver" | "led", string[]> = {
  driver: DRIVER_FAULTS.map((f) => f.key),
  led: LED_FAULTS.map((f) => f.key),
};

function obj(v: unknown): Json | undefined {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : undefined;
}

/** Paketin DALI durum baytı; pakette yoksa null. */
export function statusByte(raw: unknown): number | null {
  const s = obj(obj(raw)?.status)?.status;
  return typeof s === "number" ? s : null;
}

/** Paket durum baytı taşıyor ve arıza bitleri (0x01 sürücü, 0x02 lamba) temiz. */
export function statusClearsFaults(raw: unknown): boolean {
  const b = statusByte(raw);
  return b !== null && (b & FAULT_BITS) === 0;
}

/** Tam rapor: `actual_level` yalnızca periyodik tam raporda gelir. */
export function isFullReport(raw: unknown): boolean {
  const r = obj(raw);
  return r?.online === true && typeof obj(r.status)?.actual_level === "number";
}

function hasSample(d4i: Json | undefined): boolean {
  if (!d4i) return false;
  const state = d4i.sample_state;
  return (typeof state === "string" && state !== "unknown") || d4i.sample_coherent != null;
}

/** Taşınan bloğun aktif arıza bayraklarını sıfırlar (sayaçlar kalır). */
function clearFlags(block: Json, keys: string[]): Json {
  const out = { ...block };
  for (const k of keys) {
    const v = out[k];
    if (typeof v === "number" && isFlagActive(v)) out[k] = 0;
  }
  return out;
}

function mergeStatus(ns: Json, os: Json): Json {
  const out: Json = {};
  for (const k of STATUS_KEYS) out[k] = ns[k] ?? os[k] ?? null;

  const byte = typeof ns.status === "number" ? ns.status : null;
  if (byte === null) return out;
  // Durum baytı bu bilgileri zaten taşıyor: eski sorgu yanıtı taşınmaz.
  const on = (byte & DALI_STATUS_BITS.lampArcPowerOn) !== 0;
  if (ns.lamp_failure == null) out.lamp_failure = byte & DALI_STATUS_BITS.lampFailure ? DALI_YES : 0;
  if (ns.lamp_power_on == null) out.lamp_power_on = on ? DALI_YES : 0;
  if (ns.control_gear_present == null) out.control_gear_present = DALI_YES;
  if (ns.actual_level == null) {
    const prev = os.actual_level;
    out.actual_level = !on
      ? 0
      : typeof prev === "number" && prev > 0 && prev <= MAX_ARC_LEVEL
        ? prev
        : null;
  }
  return out;
}

/**
 * `newer`'ı `older`'daki eksik alanlarla tamamlar (yeni her zaman kazanır).
 * `newer` çevrimdışı (`online:false`) raporsa olduğu gibi döner; çevrimdışı
 * `older`'dan hiçbir şey taşınmaz (zincirde atlanır).
 */
export function mergeD4i(newer: unknown, older: unknown): Json {
  const n = obj(newer) ?? {};
  const o = obj(older);
  if (!o || n.online === false || o.online === false) return { ...n };

  const out: Json = { ...n };
  out.status = mergeStatus(obj(n.status) ?? {}, obj(o.status) ?? {});

  const od = obj(o.d4i);
  if (n.d4i_supported === false || !od) return out;
  const nd = obj(n.d4i) ?? {};
  const d4i: Json = {};
  const clears = statusClearsFaults(n);

  for (const [k, v] of Object.entries(od)) {
    if ((SAMPLE_KEYS as readonly string[]).includes(k)) continue;
    const block = obj(v);
    d4i[k] = clears && block && (k === "driver" || k === "led") ? clearFlags(block, FAULT_FLAGS[k]) : v;
  }
  for (const [k, v] of Object.entries(nd)) {
    if ((SAMPLE_KEYS as readonly string[]).includes(k)) continue;
    if (v !== undefined && v !== null) d4i[k] = v;
  }
  const sampleFrom = hasSample(nd) ? nd : od;
  for (const k of SAMPLE_KEYS) if (k in sampleFrom) d4i[k] = sampleFrom[k];

  out.d4i = d4i;
  out.d4i_supported = n.d4i_supported ?? o.d4i_supported;
  return out;
}

export interface FoldResult {
  raw: Json;
  /** Taşınan değerlerin en eski kaynağı; en yeni satır zaten tamsa null. */
  filledFrom: Date | null;
  /** Bir tam rapora (ya da çevrimdışı rapora) ulaşıldı mı. */
  complete: boolean;
}

/**
 * Bir lambanın satırlarını (YENİDEN ESKİYE) ilk tam rapora kadar birleştirir.
 * En yeni satır çevrimdışıysa birleştirme yapılmaz.
 */
export function foldRows(rows: Array<{ raw: unknown; recordedAt: Date | null }>): FoldResult {
  const [first, ...rest] = rows;
  if (!first) return { raw: {}, filledFrom: null, complete: false };
  let acc = obj(first.raw) ?? {};
  if (acc.online === false || isFullReport(acc)) {
    return { raw: acc, filledFrom: null, complete: true };
  }
  let filledFrom: Date | null = null;
  for (const r of rest) {
    acc = mergeD4i(acc, r.raw);
    filledFrom = r.recordedAt ?? filledFrom;
    if (isFullReport(r.raw)) return { raw: acc, filledFrom, complete: true };
  }
  return { raw: acc, filledFrom, complete: false };
}

/**
 * Pakette yer almadığı için KAPATILMAMASI gereken açık arıza kodları
 * (`syncFaultEvents` `keepOpen`). Kural: driver/led bayrakları o blok pakette
 * yokken durum baytında arıza biti sürdükçe açık kalır, bit temizlenince kapanır;
 * durum baytına bağlı kodlar (lamp_failure, gear_failure) yalnızca paket hiç
 * durum baytı taşımıyorsa korunur. Çevrimdışı raporda hiçbir şey korunmaz.
 */
export function carriedFaultFilter(raw: unknown): (code: string) => boolean {
  const r = obj(raw);
  if (!r || r.online === false) return () => false;
  const d4i = obj(r.d4i);
  const clears = statusClearsFaults(r);
  const noByte = statusByte(r) === null;
  const lampFlag = flagToBool(obj(r.status)?.lamp_failure as number | null | undefined);
  return (code) => {
    if (code.startsWith("driver.")) return !clears && !obj(d4i?.driver);
    if (code.startsWith("led.")) return !clears && !obj(d4i?.led);
    if (code === "gear_failure") return noByte;
    if (code === "lamp_failure") return noByte && lampFlag === undefined;
    return false;
  };
}

// ── Sütun değerleri ──────────────────────────────────────────

const INT32_MIN = -2_147_483_648;
const INT32_MAX = 2_147_483_647;

/**
 * Postgres INTEGER sütununa yazılacak değer: tam sayıya yuvarlanır, int32
 * dışındaki değer null olur. Sürücü bellek bankası okunamayınca DALI "bilinmiyor"
 * için 0xFF.. döndürür (örn. operating_time_s = 4294967295); firmware ölçeklenmiş
 * değerleri ondalıklı da gönderebilir (sahada `input_voltage_v: 237.2`). İkisi de INSERT'i düşürür ve
 * o lambanın telemetrisi hiç yazılmaz — raporun tamamı yine `raw`'da kalır.
 */
export function toInt(v: number | null | undefined): number | null {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  const r = Math.round(v);
  return r >= INT32_MIN && r <= INT32_MAX ? r : null;
}

/** 255 = DALI "MASK" (bilinmiyor / yanıt yok), bir seviye değil. */
export function arcLevel(d: D4iPeriodic): number | undefined {
  const v = d.status?.actual_level;
  return typeof v === "number" && v <= MAX_ARC_LEVEL ? v : undefined;
}

export interface D4iColumns {
  online: boolean | null;
  d4iSupported: boolean;
  statusByte: number | null;
  actualLevel: number | null;
  minLevel: number | null;
  maxLevel: number | null;
  physicalMinLevel: number | null;
  lampFailure: boolean | null;
  lampPowerOn: boolean | null;
  controlGearPresent: boolean | null;
  energyWh: number | null;
  powerW: number | null;
  driverTemperatureC: number | null;
  driverVoltageV: number | null;
  driverOperatingTimeS: number | null;
  ledTemperatureC: number | null;
  ledVoltageV: number | null;
  ledCurrentA: number | null;
}

/** `d4i_telemetry` sütunları — yazımda (mqtt.ts) ve birleştirilmiş görünümde tek kaynak. */
export function d4iColumns(d: D4iPeriodic): D4iColumns {
  const drv = d.d4i?.driver;
  const led = d.d4i?.led;
  return {
    online: d.online ?? null,
    d4iSupported: d.d4i_supported ?? false,
    statusByte: toInt(d.status?.status),
    actualLevel: toInt(arcLevel(d)),
    minLevel: toInt(d.status?.min_level),
    maxLevel: toInt(d.status?.max_level),
    physicalMinLevel: toInt(d.status?.physical_min_level),
    lampFailure: flagToBool(d.status?.lamp_failure) ?? null,
    lampPowerOn: flagToBool(d.status?.lamp_power_on) ?? null,
    controlGearPresent: flagToBool(d.status?.control_gear_present) ?? null,
    energyWh: d.d4i?.energy?.value ?? null,
    powerW: d.d4i?.power?.value ?? null,
    driverTemperatureC: toInt(drv?.temperature_c),
    driverVoltageV: toInt(drv?.input_voltage_v),
    driverOperatingTimeS: toInt(drv?.operating_time_s),
    ledTemperatureC: toInt(led?.temperature_c),
    ledVoltageV: led?.voltage_v ?? null,
    ledCurrentA: led?.current_a ?? null,
  };
}
