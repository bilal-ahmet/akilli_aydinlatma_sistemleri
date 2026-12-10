import { z } from "zod";
import { EFFECT_MAX_NUMBER, MORSE_TEXT_MAX, normalizeMorseText } from "@/lib/effects";
import { GATEWAY_TYPES } from "@/lib/gateways";
import { BR_COMMAND_ACTION_LIST } from "@/lib/binproto/brFields";
import type { ZoneSyncView } from "@/lib/zoneSync/plan";
import {
  SCHEDULE_ACTIONS,
  SCHEDULE_OFFSET_MAX,
  SCHEDULE_REPEATS,
  SCHEDULE_TARGET_MAX,
  SCHEDULE_TIME_KINDS,
} from "@/lib/scheduleTime";

/**
 * MQTT payload kontratı — CLAUDE.md "Payload Formatları" bölümünün tek
 * kaynağı. LoRa geçişinde transport binary olur ama bu semantik korunur.
 */

export const ACTIONS = ["on", "off", "dim", "efekt"] as const;
export type Action = (typeof ACTIONS)[number];

/**
 * Bakım komutları (firmware 1.0.9+). Işık komutlarından AYRI tutulur: lamba
 * snapshot'ına (patchFor) dokunmazlar ve YALNIZCA tek cihaza (Meven:<MAC>/cmd)
 * gönderilirler — bkz. lib/mqtt.ts publishMaintenance.
 *   - "commission": DALI hattını tarar, adressiz yeni lambalara kanal verir.
 *   - "ota_check":  OTA kontrolünü hemen başlatır; yeni sürüm varsa cihaz
 *                   indirip yeniden başlar. Toplu gönderilmez (Thread ağı tıkanır).
 */
export const MAINTENANCE_ACTIONS = ["commission", "ota_check"] as const;
export type MaintenanceAction = (typeof MAINTENANCE_ACTIONS)[number];

export function isMaintenanceAction(a: unknown): a is MaintenanceAction {
  return typeof a === "string" && (MAINTENANCE_ACTIONS as readonly string[]).includes(a);
}

/**
 * Bölge aboneliği komutları (zone_add/remove/clear/list). Panelden değil, bölge
 * senkron motorundan (lib/zoneSync) üretilir; yanıtları lamba hatası değildir
 * (rozete/arıza geçmişine yazılmaz) — bkz. lib/mqtt.ts handleZoneAck.
 */
export const ZONE_ACTIONS = ["zone_add", "zone_remove", "zone_clear", "zone_list"] as const;
export type ZoneAction = (typeof ZONE_ACTIONS)[number];

export function isZoneAction(a: unknown): a is ZoneAction {
  return typeof a === "string" && (ZONE_ACTIONS as readonly string[]).includes(a);
}

// Kanal (DALI lambası) no: bir ESP'ye bağlı bağımsız aydınlatma adresi.
// 0-63 (DALI kısa adres). Komutta yoksa "tüm cihaz" (bütün lambalar) hedeflenir.
export const MAX_CHANNEL = 63;

// TÜM LAMBALAR = `channel` alanını HİÇ GÖNDERME. Bir dönem broadcast için 255
// gönderiliyordu; firmware bunu artık kabul etmiyor ("bilinmeyen action") —
// toplu komutlarda (tüm cihaz / bölge / tüm sistem) alan payload'a konmaz.
// API kontratı da baştan beri aynı: `channel` yokluğu = tüm cihaz.

// ── DALI arc level ↔ yüzde ───────────────────────────────────
// Cihaz parlaklığı 0-254 DALI seviyesi olarak raporlar (`status.actual_level`),
// dashboard ve komut kontratı ise 0-100 yüzde kullanır. Firmware dim değerini
// doğrusal ölçeklediği için dönüşüm de doğrusaldır — eğri değişirse tek yer
// burasıdır.
export const MAX_ARC_LEVEL = 254;

export function levelToPercent(level: number): number {
  return Math.max(0, Math.min(100, Math.round((level / MAX_ARC_LEVEL) * 100)));
}

export function percentToLevel(percent: number): number {
  return Math.max(0, Math.min(MAX_ARC_LEVEL, Math.round((percent / 100) * MAX_ARC_LEVEL)));
}

// ── D4i periyodik rapor (ESP32 → Backend) ────────────────────
// Binary D4I_PERIODIC paketinin iç JSON karşılığı (lib/binproto/toJson): DALI
// adresi (lamba) başına bir mesaj. MAC topic'ten okunur (Meven:<MAC>/bin).

/**
 * DALI sorgu yanıtı üç durumlu: 255 (evet), 0 (hayır), null (cihaz yanıtlamadı).
 * `daliFlag` ham değeri korur; yoruma `flagToBool` ile geçilir.
 */
const daliFlag = z.union([z.number().int(), z.boolean()]).nullable().optional();

export function flagToBool(v: number | boolean | null | undefined): boolean | undefined {
  if (typeof v === "boolean") return v;
  if (typeof v !== "number") return undefined;
  return v !== 0;
}

/** Ölçekli D4i büyüklüğü: raw_integer × 10^scale_exponent = value (unit). */
const d4iMetricSchema = z.object({
  raw_integer: z.union([z.string(), z.number()]).nullable().optional(),
  scale_exponent: z.number().nullable().optional(),
  value: z.number().nullable().optional(),
  unit: z.string().nullable().optional(),
});

const num = z.number().nullable().optional();

export const d4iPeriodicSchema = z.object({
  type: z.literal("d4i_periodic"),
  address: z.number().int().min(0).max(MAX_CHANNEL), // DALI kısa adres = kanal (lamba) no
  online: z.boolean().optional(),
  // online=false raporda nedeni: no_response | bank0_unreadable | bank_not_implemented
  // (lib/faults.ts → offlineReasonText).
  error: z.string().optional(),
  status: z
    .object({
      status: num, // DALI durum baytı (bit1 lamba arızası, bit2 lamba yanıyor)
      control_gear_present: daliFlag,
      lamp_failure: daliFlag,
      lamp_power_on: daliFlag,
      actual_level: num, // 0-254 arc level
      max_level: num,
      physical_min_level: num,
      min_level: num,
    })
    .optional(),
  d4i_supported: z.boolean().optional(),
  d4i: z
    .object({
      energy: d4iMetricSchema.optional(),
      power: d4iMetricSchema.optional(),
      driver: z
        .object({
          operating_time_s: num,
          startup_count: num,
          input_voltage_v: num,
          mains_frequency_hz: num,
          power_factor: num,
          temperature_c: num,
          output_current_percent: num,
        })
        .optional(),
      led: z
        .object({
          startup_count: num,
          operating_time_s: num,
          voltage_v: num,
          current_a: num,
          temperature_c: num,
        })
        .optional(),
    })
    .optional(),
});
export type D4iPeriodic = z.infer<typeof d4iPeriodicSchema>;

/** DALI durum baytı bitleri (IEC 62386 QUERY STATUS). */
const STATUS_BIT_LAMP_POWER_ON = 0x04;

/** D4i raporundan lambanın açık olup olmadığını türetir (bilinmiyorsa undefined). */
export function d4iIsOn(d: D4iPeriodic): boolean | undefined {
  const s = d.status;
  if (!s) return undefined;
  const flag = flagToBool(s.lamp_power_on);
  if (typeof flag === "boolean") return flag;
  if (typeof s.status === "number") return (s.status & STATUS_BIT_LAMP_POWER_ON) !== 0;
  // 255 = MASK (bilinmiyor), açık/kapalı hakkında bilgi vermez.
  if (typeof s.actual_level === "number" && s.actual_level <= MAX_ARC_LEVEL) {
    return s.actual_level > 0;
  }
  return undefined;
}

// ── Komut yanıtı (ESP32 → Backend, binary COMMAND_ACK) ───────
// Cihaz tekil komuttan sonra işleme sonucunu yayınlar; `action` ve u16 kısa
// `id` geri gelir. lib/mqtt.ts kısa id'yi komutun UUID'sine çevirir; eşlenemeyen
// yanıtta tahmin yapılmaz (bkz. handleBinUplink).
export const commandAckSchema = z.object({
  status: z.enum(["ok", "error"]),
  error: z.string().optional(),
  action: z.string().optional(),
  id: z.union([z.string(), z.number()]).optional(),
  // Bölge komutlarının ack'i: komuttan sonra cihazdaki bölge sayısı ve
  // (yalnızca zone_list'te) listenin tamamı.
  zone_count: z.number().int().min(0).optional(),
  zones: z.array(z.string()).optional(),
});
export type CommandAck = z.infer<typeof commandAckSchema>;

/**
 * Çözülmüş binary paketin (data türü) iç JSON'unu ayrıştırır: `type` alanı →
 * d4i ya da yok sayılan tip, yalnızca `status` → komut yanıtı.
 */
/**
 * DALI taraması sonucu (binary commission_result → iç JSON, lib/binproto/toJson
 * `commissionJson`). Tarama komutundan sonra ve cihaz açılışında gelir; son
 * sonuç `devices.last_commission`'a yazılır, Bakım sekmesinde gösterilir.
 */
export const commissionResultSchema = z
  .object({
    type: z.literal("commission_result"),
    trigger: z.string().nullable().optional(), // unknown | boot | mqtt | auto
    count: z.number().int().nullable().optional(),
    addresses: z.array(z.number().int()).optional(),
    rechecked: z.array(z.number().int()).optional(),
    rx_idle_level: z.number().nullable().optional(),
    rx_idle_changed: z.boolean().optional(),
    duration_ms: z.number().nullable().optional(),
  })
  .passthrough();
export type CommissionResult = z.infer<typeof commissionResultSchema>;

// ── DALI kimliği (binary TYPE 0x09 dali_identity) ────────────
// Armatür (DALI adresi) başına; açılışta ve her MQTT bağlantısında bir kez.
// GTIN ve seri no ondalık METİN (seri no 64 bit, number'a sığmaz).
const nint = z.number().int().nullable().optional();

export const daliIdentitySchema = z.object({
  type: z.literal("dali_identity"),
  address: z.number().int().min(0).max(MAX_CHANNEL),
  gtin: z.string().nullable().optional(),
  serial: z.string().nullable().optional(),
  fw: z.string().nullable().optional(),
  hw: z.string().nullable().optional(),
  last_bank: nint,
  dt6: z
    .object({
      extended_version: nint,
      gear_type: nint,
      dimming_curve: nint,
      possible_operating_modes: nint,
      operating_mode: nint,
      features: nint,
      fast_fade_time: nint,
      min_fast_fade_time: nint,
    })
    .nullable()
    .optional(),
});
export type DaliIdentityUplink = z.infer<typeof daliIdentitySchema>;

export type Uplink =
  | { kind: "d4i"; data: D4iPeriodic }
  | { kind: "ack"; data: CommandAck }
  | { kind: "commission"; data: CommissionResult }
  | { kind: "identity"; data: DaliIdentityUplink }
  | { kind: "ignored"; type: string };

/**
 * Cihazın bastığı ama backend'in (henüz) işlemediği tipler: tek sorgu
 * cevapları (`dali_status`, `d4i` = d4i_read sonucu). Sessizce atlanır —
 * "bilinmeyen payload" uyarısı yalnızca gerçekten tanınmayana.
 */
const IGNORED_UPLINK_TYPES: ReadonlySet<string> = new Set(["dali_status", "d4i"]);

export function parseUplink(raw: unknown): Uplink | null {
  if (typeof raw !== "object" || raw === null) return null;
  const obj = raw as Record<string, unknown>;

  if (typeof obj.type === "string" && IGNORED_UPLINK_TYPES.has(obj.type)) {
    return { kind: "ignored", type: obj.type };
  }
  if (obj.type === "d4i_periodic") {
    const p = d4iPeriodicSchema.safeParse(obj);
    return p.success ? { kind: "d4i", data: p.data } : null;
  }
  if (obj.type === "commission_result") {
    const p = commissionResultSchema.safeParse(obj);
    return p.success ? { kind: "commission", data: p.data } : null;
  }
  if (obj.type === "dali_identity") {
    const p = daliIdentitySchema.safeParse(obj);
    return p.success ? { kind: "identity", data: p.data } : null;
  }
  const p = commandAckSchema.safeParse(obj);
  return p.success ? { kind: "ack", data: p.data } : null;
}

// ── Sağlık mesajı (ESP32 → Backend, binary HEALTH) ───────────
// Binary HEALTH paketinin iç JSON karşılığı. OTA ilerlemesi buradan okunur.
// Bilinmeyen alanlar korunur (passthrough) — ham mesaj devices.health'e yazılır.
export const OTA_STATES = [
  "idle",
  "waiting_network",
  "checking",
  "downloading",
  "verifying",
  "updated",
  "failed",
] as const;

const nstr = z.string().nullable().optional();

export const otaStatusSchema = z
  .object({
    state: nstr, // OTA_STATES — yeni değerler gelirse reddedilmesin diye string
    last_result: nstr, // up_to_date | updated | blocked | failed
    busy: z.boolean().nullable().optional(),
    last_target_version: nstr,
    last_message: nstr,
    // İndirme ilerlemesi (0xE8-0xEA); indirme yokken / eski firmware'de null.
    download_percent: z.number().nullable().optional(),
    download_bytes: z.number().nullable().optional(),
    download_total_bytes: z.number().nullable().optional(),
  })
  .passthrough();
export type OtaStatus = z.infer<typeof otaStatusSchema>;

export const deviceHealthSchema = z
  .object({
    type: z.literal("health").optional(),
    firmware_version: nstr,
    reset_reason: nstr,
    ota: otaStatusSchema.nullable().optional(),
  })
  .passthrough();
export type DeviceHealth = z.infer<typeof deviceHealthSchema>;

// ── Gateway LWT (Meven:<GW_ID>/lwt, retained) ────────────────
// Gateway verisi yalnızca binary 0x03'tür (lib/binproto/brToJson); burada
// yalnızca bağlantı durumu JSON'u var.
export const gatewayLwtSchema = z.object({ online: z.boolean() }).passthrough();

// POST /api/gateways/:gatewayId/command
export const gatewayCommandSchema = z.object({
  action: z.enum(BR_COMMAND_ACTION_LIST),
});
export type GatewayCommandRequest = z.infer<typeof gatewayCommandSchema>;

// ── API request body (dashboard → backend) ───────────────────
// { action, value?, number? } — value "dim" için, number "efekt" için zorunlu.
export const commandRequestSchema = z
  .object({
    action: z.enum(ACTIONS),
    value: z.number().int().min(0).max(100).optional(),
    number: z.number().int().min(1).max(EFFECT_MAX_NUMBER).optional(),
    channel: z.number().int().min(0).max(MAX_CHANNEL).optional(), // tek lamba hedefi
    // Mors metni. Firmware yalnızca harf/rakam/boşluk kabul ettiği için
    // normalize edilir (Türkçe harfler ASCII'ye düşer, gerisi atılır).
    text: z
      .string()
      .transform(normalizeMorseText)
      .refine((t) => t.length <= MORSE_TEXT_MAX, {
        message: `Metin en fazla ${MORSE_TEXT_MAX} karakter olabilir`,
      })
      .optional(),
  })
  .refine((d) => d.action !== "dim" || typeof d.value === "number", {
    message: '"dim" aksiyonu için value (0-100) zorunludur',
    path: ["value"],
  })
  .refine((d) => d.action !== "efekt" || typeof d.number === "number", {
    message: `"efekt" aksiyonu için number (1-${EFFECT_MAX_NUMBER}) zorunludur`,
    path: ["number"],
  });
export type CommandRequest = z.infer<typeof commandRequestSchema>;

// POST /api/devices/:mac/maintenance — yalnızca tek cihaz.
export const maintenanceRequestSchema = z.object({
  action: z.enum(MAINTENANCE_ACTIONS),
});
export type MaintenanceRequest = z.infer<typeof maintenanceRequestSchema>;

// ── Zone CRUD (dashboard → backend) ──────────────────────────
export const ZONE_STATUSES = ["ok", "warning", "fault"] as const;
export type ZoneStatusValue = (typeof ZONE_STATUSES)[number];

export const zoneCreateSchema = z.object({
  name: z.string().trim().min(1, "İsim zorunlu").max(100),
  // Bölge slug'ı topic'tir ve cihaza gönderilir: firmware 32 karakter kabul eder.
  slug: z.string().trim().max(32).optional(),
  district: z.string().trim().max(100).optional(),
  poleCount: z.number().int().min(0).max(100000).optional(),
  status: z.enum(ZONE_STATUSES).optional(),
});
export type ZoneCreate = z.infer<typeof zoneCreateSchema>;

export const zoneUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    district: z.string().trim().max(100).optional(),
    poleCount: z.number().int().min(0).max(100000).optional(),
    status: z.enum(ZONE_STATUSES).optional(),
    isOn: z.boolean().optional(),
    brightness: z.number().int().min(0).max(100).optional(),
    /**
     * YALNIZCA ADMIN: bölgeyi (cihazlarıyla birlikte) başka müşteriye taşır.
     * Slug değişmez → cihazların yeniden flaşlanması gerekmez.
     */
    customerSlug: z.string().trim().min(1).max(100).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, {
    message: "En az bir alan güncellenmeli",
  });
export type ZoneUpdate = z.infer<typeof zoneUpdateSchema>;

// ── Alt gruplar (dinamik bölge aboneliği) ────────────────────
// Slug sunucuda adla bölge slug'ından üretilir (≤32, değişmez); yalnızca ad düzenlenir.
export const zoneGroupCreateSchema = z.object({
  name: z.string().trim().min(1, "Ad zorunlu").max(100),
});
export const zoneGroupUpdateSchema = zoneGroupCreateSchema;

/** Toplu üyelik: bölgenin cihazları eklenir / çıkarılır (MAC listesi). */
export const zoneGroupMembersSchema = z
  .object({
    add: z.array(z.string().trim().min(1)).max(500).optional(),
    remove: z.array(z.string().trim().min(1)).max(500).optional(),
  })
  .refine((d) => (d.add?.length ?? 0) + (d.remove?.length ?? 0) > 0, {
    message: "Eklenecek ya da çıkarılacak cihaz yok",
  });

// ── Device CRUD (dashboard → backend) ────────────────────────
// Cihaz kimliği = MAC. Girdi iki noktalı/noktasız olabilir; backend normalize eder.
export const deviceCreateSchema = z.object({
  mac: z.string().trim().min(1, "MAC adresi zorunlu"),
  zoneSlug: z.string().trim().min(1, "Bölge seçilmeli"),
  name: z.string().trim().max(100).optional(),
});
export type DeviceCreate = z.infer<typeof deviceCreateSchema>;

/**
 * Cihaz güncelleme — bölge, isim ve (yanlış girildiyse) MAC. MAC cihazın
 * kimliğidir: değişince kayıtları yeni MAC'e taşınır (bkz. PATCH route,
 * `renameDeviceMac`). İki noktalı/noktasız girilebilir.
 *
 * Bölge değişikliği komutlar için hemen geçerlidir (bölge komutu cihaz başına
 * MAC topic'ine gider). Dinamik bölge aboneliğini destekleyen firmware'e yeni
 * bölge ayrıca NVS listesi olarak gönderilir (lib/zoneSync).
 */
export const deviceUpdateSchema = z
  .object({
    zoneSlug: z.string().trim().min(1).optional(),
    mac: z.string().trim().min(1).optional(),
    // Boş string ismi temizler (null'a düşer).
    name: z.string().trim().max(100).optional(),
    // Takılı olduğu direk (id); boş string bağı kaldırır.
    poleId: z.union([z.literal(""), z.uuid()]).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, {
    message: "En az bir alan güncellenmeli",
  });
export type DeviceUpdate = z.infer<typeof deviceUpdateSchema>;

// ── Gateway CRUD (dashboard → backend) ───────────────────────
// Gateway kimliği = MAC (GW_ID). Girdi iki noktalı/noktasız olabilir.
// `zoneSlug` opsiyonel konum etiketi; PATCH'te boş string bağı kaldırır.
export const gatewayCreateSchema = z.object({
  gatewayId: z.string().trim().min(1, "Gateway kimliği zorunlu"),
  type: z.enum(GATEWAY_TYPES),
  name: z.string().trim().max(100).optional(),
  zoneSlug: z.string().trim().max(100).optional(),
  location: z.string().trim().max(200).optional(),
  notes: z.string().trim().max(1000).optional(),
  /** Haritadaki konum (WGS84); ikisi birlikte. */
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
}).refine(
  (d) => (d.lat === undefined) === (d.lng === undefined) && (d.lat === null) === (d.lng === null),
  { message: "Enlem ve boylam birlikte girilmeli" },
);
export type GatewayCreate = z.infer<typeof gatewayCreateSchema>;

/** Kimlik (GW_ID) değiştirilemez: topic'ler ve rapor geçmişi ona bağlı. */
export const gatewayUpdateSchema = z
  .object({
    type: z.enum(GATEWAY_TYPES).optional(),
    name: z.string().trim().max(100).optional(),
    zoneSlug: z.string().trim().max(100).optional(),
    location: z.string().trim().max(200).optional(),
    notes: z.string().trim().max(1000).optional(),
    /** Haritadaki konum (WGS84); ikisi birlikte, null = konumu sil. */
    lat: z.number().min(-90).max(90).nullable().optional(),
    lng: z.number().min(-180).max(180).nullable().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, {
    message: "En az bir alan güncellenmeli",
  })
  .refine(
    (d) => (d.lat === undefined) === (d.lng === undefined) && (d.lat === null) === (d.lng === null),
    { message: "Enlem ve boylam birlikte girilmeli" },
  );
export type GatewayUpdate = z.infer<typeof gatewayUpdateSchema>;

// ── Direkler (dashboard / mobil → backend) ───────────────────
// Konum WGS84 ondalık derece. Enlem ve boylam birlikte verilir ya da ikisi de
// null olur (konum silinir). `deviceMac` boş string bağı kaldırır.
export const POLE_LOCATION_SOURCES = ["map", "manual", "gps", "import"] as const;
export type PoleLocationSource = (typeof POLE_LOCATION_SOURCES)[number];

const poleFields = {
  zoneSlug: z.string().trim().min(1).max(100),
  code: z.string().trim().min(1, "Direk numarası zorunlu").max(50),
  name: z.string().trim().max(100),
  lat: z.number().min(-90).max(90).nullable(),
  lng: z.number().min(-180).max(180).nullable(),
  locationSource: z.enum(POLE_LOCATION_SOURCES),
  locationAccuracyM: z.number().min(0).max(100_000).nullable(),
  notes: z.string().trim().max(1000),
  deviceMac: z.string().trim().max(32),
};

const bothOrNeither = (d: { lat?: number | null; lng?: number | null }) =>
  (d.lat === undefined) === (d.lng === undefined) && (d.lat === null) === (d.lng === null);
const bothOrNeitherMsg = { message: "Enlem ve boylam birlikte girilmeli" };

export const poleCreateSchema = z
  .object({
    zoneSlug: poleFields.zoneSlug,
    code: poleFields.code,
    name: poleFields.name.optional(),
    lat: poleFields.lat.optional(),
    lng: poleFields.lng.optional(),
    locationSource: poleFields.locationSource.optional(),
    locationAccuracyM: poleFields.locationAccuracyM.optional(),
    notes: poleFields.notes.optional(),
    deviceMac: poleFields.deviceMac.optional(),
  })
  .refine(bothOrNeither, bothOrNeitherMsg);
export type PoleCreate = z.infer<typeof poleCreateSchema>;

export const poleUpdateSchema = z
  .object({
    zoneSlug: poleFields.zoneSlug.optional(),
    code: poleFields.code.optional(),
    name: poleFields.name.optional(),
    lat: poleFields.lat.optional(),
    lng: poleFields.lng.optional(),
    locationSource: poleFields.locationSource.optional(),
    locationAccuracyM: poleFields.locationAccuracyM.optional(),
    notes: poleFields.notes.optional(),
    deviceMac: poleFields.deviceMac.optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: "En az bir alan güncellenmeli" })
  .refine(bothOrNeither, bothOrNeitherMsg);
export type PoleUpdate = z.infer<typeof poleUpdateSchema>;

// ── Zamanlamalar (dashboard → backend) ───────────────────────
const scheduleMac = z
  .string()
  .trim()
  .regex(/^[0-9A-Fa-f]{12}$/, "Geçersiz cihaz kodu")
  .transform((s) => s.toUpperCase());

/** `planTargets` çıktısı ya da `{ all: true }` (müşterinin "Tüm Sistem"i). */
export const scheduleTargetSchema = z.union([
  z.object({ all: z.literal(true) }).strict(),
  z
    .object({
      zones: z.array(z.string().trim().min(1).max(100)).default([]),
      groups: z.array(z.string().trim().min(1).max(32)).default([]),
      devices: z.array(scheduleMac).default([]),
      lamps: z
        .array(z.object({ mac: scheduleMac, channel: z.number().int().min(0).max(MAX_CHANNEL) }))
        .default([]),
    })
    .refine((t) => t.zones.length + t.groups.length + t.devices.length + t.lamps.length > 0, {
      message: "En az bir bölge, cihaz ya da armatür seçilmeli",
    })
    .refine((t) => t.zones.length + t.groups.length + t.devices.length + t.lamps.length <= SCHEDULE_TARGET_MAX, {
      message: `En fazla ${SCHEDULE_TARGET_MAX} hedef seçilebilir`,
    }),
]);

/**
 * Zamanlama oluşturma/güncelleme gövdesi. PATCH'te gelen alanlar mevcut
 * satırla birleştirilip yine bu şemayla doğrulanır.
 */
export const scheduleInputSchema = z
  .object({
    name: z.string().trim().max(100).nullish(),
    enabled: z.boolean().optional(),
    action: z.enum(SCHEDULE_ACTIONS),
    value: z.number().int().min(0).max(100).nullish(),
    effectNumber: z.number().int().min(1).max(EFFECT_MAX_NUMBER).nullish(),
    effectText: z
      .string()
      .transform(normalizeMorseText)
      .refine((t) => t.length <= MORSE_TEXT_MAX, {
        message: `Metin en fazla ${MORSE_TEXT_MAX} karakter olabilir`,
      })
      .nullish(),
    target: scheduleTargetSchema,
    timeKind: z.enum(SCHEDULE_TIME_KINDS),
    timeMinutes: z.number().int().min(0).max(1439).nullish(),
    offsetMinutes: z.number().int().min(-SCHEDULE_OFFSET_MAX).max(SCHEDULE_OFFSET_MAX).default(0),
    repeat: z.enum(SCHEDULE_REPEATS),
    runDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Tarih YYYY-AA-GG olmalı")
      .nullish(),
    weekdays: z.number().int().min(0).max(127).nullish(),
  })
  .superRefine((d, ctx) => {
    const need = (ok: boolean, path: string, message: string) => {
      if (!ok) ctx.addIssue({ code: "custom", path: [path], message });
    };
    need(d.action !== "dim" || d.value != null, "value", "Şiddet seçilmeli");
    need(d.action !== "efekt" || d.effectNumber != null, "effectNumber", "Efekt seçilmeli");
    need(d.timeKind !== "fixed" || d.timeMinutes != null, "timeMinutes", "Saat seçilmeli");
    need(d.repeat !== "once" || !!d.runDate, "runDate", "Tarih seçilmeli");
    need(d.repeat !== "weekly" || (d.weekdays ?? 0) > 0, "weekdays", "En az bir gün seçilmeli");
  });
export type ScheduleInput = z.infer<typeof scheduleInputSchema>;

// ── Fixture (lamba/kanal) CRUD (dashboard → backend) ─────────
export const fixtureCreateSchema = z.object({
  channel: z.number().int().min(0).max(MAX_CHANNEL),
  name: z.string().trim().max(100).optional(),
});
export type FixtureCreate = z.infer<typeof fixtureCreateSchema>;

/**
 * Lamba güncelleme — isim ve/veya kanal. Boş isim ismi temizler (null'a düşer).
 *
 * DİKKAT: `channel` cihazın DALI adresidir, sadece bir dashboard etiketi değil.
 * Değiştirmek lambayı fiziksel olarak başka bir adrese yönlendirir; eski adrese
 * ait D4i geçmişi eski kanalda kalır ve cihaz o adresi raporlamaya devam
 * ederse satır yeniden oluşur. Yalnızca yanlış girilmiş adresi düzeltmek için.
 */
export const fixtureUpdateSchema = z
  .object({
    channel: z.number().int().min(0).max(MAX_CHANNEL).optional(),
    name: z.string().trim().max(100).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, {
    message: "En az bir alan güncellenmeli",
  });
export type FixtureUpdate = z.infer<typeof fixtureUpdateSchema>;

/**
 * SSE üzerinden dashboard'a iletilen canlı olay. MQTT status mesajından veya
 * komut publish anından (optimistic) türetilir.
 */
export type LiveEvent = {
  zoneSlug?: string;
  deviceId?: string;
  /**
   * "Tüm Sistem" (all) komutunun kapsam işareti. Bu olay tek bir bölgeye/cihaza
   * değil, sisteme aittir; dashboard master (Tüm Sistem) parlaklık slider'ını
   * SADECE bu olayla senkronlar. Böylece tek bir bölgenin değişimi master'ı
   * oynatmaz (o yalnızca zoneSlug'lı olaylarla güncellenir).
   */
  scope?: "all";
  /**
   * SUNUCU İÇİ: olayın ait olduğu müşteri. `emitLiveEvent` bölge/MAC'ten
   * doldurur; SSE route'u olayları buna göre süzer ve istemciye göndermeden
   * önce siler. `scope:"all"` olayı artık müşterinin "Tüm Sistem"idir.
   */
  customerId?: string;
  channel?: number; // DALI kanal (lamba) no — cihaz/lamba seviyesi olay
  action?: Action;
  value?: number;
  isOn?: boolean;
  status: "ok" | "error";
  /**
   * Cihazın komut yanıtından gelen hata metni (örn. "bilinmeyen action").
   * Yalnızca ack olaylarında dolar; dashboard bunu bildirim + cihaz rozeti
   * olarak gösterir. `status:"ok"` gelen ack rozeti temizler.
   */
  error?: string;
  /** `describeDeviceError` kodu (örn. "channel-not-found") — UI dallanması için. */
  errorCode?: string;
  /**
   * Olayın kaynağı: cihaz komut yanıtı mı, telemetri mi, komut echo'su mu,
   * bakım komutu yanıtı mı (commission/ota_check), sağlık mesajı mı.
   */
  kind?: "ack" | "telemetry" | "command" | "maintenance" | "health" | "gateway" | "zone_sync" | "commission";
  /** kind:"commission" — cihazın son DALI taraması sonucu (devices.last_commission). */
  commission?: CommissionResult;
  /**
   * kind:"zone_sync" — cihazın bölge aboneliği durumu (lib/zoneSync). Hata metni
   * burada durur, üstteki `error`'a konmaz (bildirim olarak düşmesin).
   */
  zoneSync?: ZoneSyncView;
  /**
   * kind:"gateway" — olayın ait olduğu gateway (GW_ID). Gateway olaylarında
   * `deviceId`/`zoneSlug` YOKTUR; cihaz/bölge dinleyicileri bunları atlar.
   */
  gatewayId?: string;
  /** kind:"gateway" — false: LWT geldi (bağlantı koptu). */
  online?: boolean;
  /**
   * kind:"gateway" — olay `last_seen`'i ilerletmez (yalnızca LWT / bağlantı
   * durumu). Yoksa olay anı gateway'in son görülmesidir.
   */
  presenceOnly?: boolean;
  /** kind:"gateway" — gateway komutunun (report_now / ota_check) yanıtı. */
  gatewayCommand?: {
    requestId: string | null;
    action: string | null;
    status: "ok" | "error";
    /** Ham hata metni (lib/gateways.ts → describeGatewayCommandError ile okunur). */
    error: string | null;
    result: number;
  };
  /** Komut kimliği (commands.request_id) — ack/maintenance olaylarında, cihaz geri yolladıysa. */
  requestId?: string;
  /** kind:"maintenance" — yanıtın ait olduğu bakım komutu. */
  maintenanceAction?: MaintenanceAction;
  /** kind:"health" / "gateway" — cihazın ya da gateway'in bildirdiği firmware sürümü (+ cihazda OTA durumu). */
  firmwareVersion?: string | null;
  ota?: OtaStatus | null;
  brightness?: number;
  activeFx?: number | null; // aktif efekt numarası (null = efekt yok)
  at: string;
  // Komut-echo event'lerinde (recordCommand) doldurulur; publish anındaki
  // sıraya göre monoton artar. Gerçek cihaz telemetrisinde (handleData) yok —
  // ardışık komutların arka plandaki DB yazımı farklı sürede bitip SSE'ye ters
  // sırayla düşebildiğinden (Kural #10), frontend bunu eski/yeni ayrımı için kullanır.
  seq?: number;
};
