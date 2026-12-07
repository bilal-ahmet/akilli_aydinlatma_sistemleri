/**
 * D4i raporundaki ölçümleri okunur değerlere çeviren saf yardımcılar.
 *
 * Sürücü artık LED ölçümlerini kendisi DOĞRULUYOR: güvenmediği değeri `null`'a
 * çekip yanına ham (`*_reported_*`) ve — hesaplayabiliyorsa — tahmini
 * (`*_estimated_*`) değeri koyuyor. Ham değer tek başına yanıltıcı olabiliyor
 * (LED gerilimi 1,8 V, sıcaklık -7 °C gibi), bu yüzden UI her ölçümü
 * "doğrulanmış / tahmini / doğrulanmamış" olarak ayırt eder.
 *
 * `d4iPeriodicSchema` bilinmeyen alanları strip ettiği için bu alanların TEK
 * kaynağı `d4i_telemetry.raw` (ham payload) — bkz. lib/mqtt.ts handleD4i.
 */

/** Ham `d4i` alt bloğu (driver/led): sayı, metin ve boolean karışık gelir. */
export type D4iBlock = Record<string, unknown>;

export function pickNumber(block: D4iBlock | undefined, key: string): number | null {
  const v = block?.[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export function pickBool(block: D4iBlock | undefined, key: string): boolean | null {
  const v = block?.[key];
  return typeof v === "boolean" ? v : null;
}

export function pickString(block: D4iBlock | undefined, key: string): string | null {
  const v = block?.[key];
  return typeof v === "string" && v.length > 0 ? v : null;
}

/**
 * Bir ölçümün gösterilebilir hâli.
 * - `exact`      → sürücünün doğruladığı değer, olduğu gibi yazılır
 * - `estimated`  → sürücünün tahmini; UI'da `≈` ile gösterilir
 * - `unverified` → ham ölçüm, doğrulama başarısız; UI'da `*` ile işaretlenir
 */
export type ReadingKind = "exact" | "estimated" | "unverified";

export interface Reading {
  value: number;
  kind: ReadingKind;
  /** Sürücünün raporladığı ham değer — teknik detayda gösterilir. */
  reported?: number;
  /** Firmware'in verdiği sebep kodu (`load_power_current_mismatch` vb.). */
  reason?: string;
}

/**
 * `name` + `unit` deseniyle bir ölçümü okur (örn. "voltage" + "v" →
 * `voltage_v` / `voltage_estimated_v` / `voltage_reported_v`).
 *
 * Öncelik: doğrulanmış → tahmini → ham. Eski payload'lar yalnızca `voltage_v`
 * gönderdiği için ilk kuraldan geçer, yani geriye uyumludur.
 */
export function readMeasurement(
  block: D4iBlock | undefined,
  name: string,
  unit: string,
): Reading | null {
  if (!block) return null;

  const exact = pickNumber(block, `${name}_${unit}`);
  const estimated = pickNumber(block, `${name}_estimated_${unit}`);
  const reported = pickNumber(block, `${name}_reported_${unit}`);
  const reason =
    pickString(block, `${name}_implausibility_reason`) ??
    pickString(block, `${name}_estimation_reason`) ??
    undefined;

  if (exact !== null) return { value: exact, kind: "exact" };

  if (estimated !== null) {
    return {
      value: estimated,
      kind: "estimated",
      ...(reported !== null ? { reported } : {}),
      ...(reason ? { reason } : {}),
    };
  }

  if (reported !== null) {
    // Doğrulama hiç yapılmadıysa (eski firmware) ham değere güveniriz.
    const plausible = pickBool(block, `${name}_plausible`);
    return {
      value: reported,
      kind: plausible === false ? "unverified" : "exact",
      ...(reason ? { reason } : {}),
    };
  }

  return null;
}

const tr0 = new Intl.NumberFormat("tr-TR", { maximumFractionDigits: 0 });

export interface CounterReading {
  /** Ekrana yazılacak metin ("253+" ya da "10"). */
  text: string;
  /** Sayaç tavana ulaşıp saymayı bıraktı mı? */
  saturated: boolean;
  /** Ham sayı — sıfır/dolu ayrımıyla vurgu seçmek için. */
  count: number | null;
}

/**
 * Arıza sayacını okur. DALI sayaçları 1 bayt olduğu için tavana ulaşınca
 * saymayı bırakır; firmware bunu `${key}_count_saturated` ile bildirir ve
 * `${key}_count_text` içinde "253+" gibi hazır metin gönderir.
 */
export function readCounter(block: D4iBlock | undefined, key: string): CounterReading | null {
  const count = pickNumber(block, `${key}_count`);
  if (count === null) return null;

  const saturated = pickBool(block, `${key}_count_saturated`) === true;
  const text = pickString(block, `${key}_count_text`);

  return {
    count,
    saturated,
    text: text ?? (saturated ? `${tr0.format(count)}+` : tr0.format(count)),
  };
}

/**
 * Doğrulama/tahmin sebebi kodlarının kataloğu. `lib/deviceErrors.ts` ile aynı
 * ilke: tanınmayan kod YUTULMAZ, ham haliyle gösterilir — firmware yeni bir
 * sebep eklerse ekranda görürüz.
 */
const REASONS: Record<string, string> = {
  load_power_current_mismatch: "Yük gücü ile akım ölçümü birbirini tutmuyor",
  gear_temperature_mismatch: "Sürücü sıcaklığıyla uyuşmuyor",
  suspected_missing_plus_60_offset: "Sürücü +60 °C ofsetini uygulamamış görünüyor",
  // Binary protokol v1: yük gücü kontrolü (LOAD_POWER_CHECK = 2)
  led_voltage_current_mismatch: "LED gerilimi ile akımı yük gücünü tutmuyor",
  // Binary protokol v1: ölçüm durumu kodları (msg_measurement_status_t). Ölçüm
  // doğrulanamadığında `*_implausibility_reason` olarak da gelir.
  local_level_command_during_sample: "Ölçüm sırasında seviye komutu geldi",
  snapshot_query_failed: "Anlık durum sorgusu başarısız",
  operating_state_changed_during_sample: "Ölçüm sırasında çalışma durumu değişti",
  fade_in_progress: "Geçiş (fade) sürerken ölçüldü",
  status_level_mismatch: "Durum baytı ile seviye uyuşmuyor",
  light_source_off: "Lamba kapalıyken ölçüldü",
  operating_state_unknown: "Çalışma durumu bilinmiyor",
  plausibility_context_unavailable: "Doğrulama için bağlam yok",
  voltage_corrected_16bit_mv_wrap: "16 bit mV taşması düzeltildi",
  input_power_current_mismatch: "Giriş gücü ile akım uyuşmuyor",
  current_too_low_for_check: "Akım doğrulama için çok düşük",
  power_reference_unavailable: "Güç referansı yok",
};

export function reasonLabel(code: string): string {
  return REASONS[code] ?? code;
}

// ── DALI durum baytı (IEC 62386 QUERY STATUS) ─────────────────

/** Durum baytı bitleri: tek kaynak (lib/faults.ts arıza bitlerini buradan okur). */
export const DALI_STATUS_BITS = {
  gearFailure: 0x01,
  lampFailure: 0x02,
  lampArcPowerOn: 0x04,
  limitError: 0x08,
  fadeRunning: 0x10,
  resetState: 0x20,
  missingShortAddress: 0x40,
  powerFailure: 0x80,
} as const;

const DALI_STATUS_LABELS: ReadonlyArray<readonly [number, string]> = [
  [DALI_STATUS_BITS.gearFailure, "sürücü arızası"],
  [DALI_STATUS_BITS.lampFailure, "lamba arızası"],
  [DALI_STATUS_BITS.lampArcPowerOn, "ark gücü açık"],
  [DALI_STATUS_BITS.limitError, "limit hatası (seviye sınır dışı)"],
  [DALI_STATUS_BITS.fadeRunning, "fade sürüyor"],
  [DALI_STATUS_BITS.resetState, "reset durumunda"],
  [DALI_STATUS_BITS.missingShortAddress, "kısa adres yok"],
  [DALI_STATUS_BITS.powerFailure, "güç kesintisi sonrası (komut bekleniyor)"],
];

/**
 * Durum baytında etkin bitlerin teknik adları (yalnızca admin "Teknik detay").
 * 255 (MASK) bilinmiyor demektir → null. Hiç bit yoksa boş dizi.
 */
export function daliStatusFlags(byte: number | null | undefined): string[] | null {
  if (typeof byte !== "number" || !Number.isInteger(byte) || byte < 0 || byte > 254) return null;
  return DALI_STATUS_LABELS.filter(([bit]) => (byte & bit) !== 0).map(([, label]) => label);
}
