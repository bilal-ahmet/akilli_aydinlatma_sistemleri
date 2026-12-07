import type { D4iPeriodic } from "@/types/lighting";
import { flagToBool } from "@/types/lighting";
import { DALI_STATUS_BITS, pickNumber, type D4iBlock } from "@/lib/d4i";

/**
 * Arıza kataloğu — TEK kaynak. Hem D4i panelindeki rozetler, hem arıza
 * geçmişindeki (`fault_events`) kod→başlık çözümü buradan okur.
 *
 * Kod biçimi: `lamp_failure` (durum baytı/DALI), `driver.<key>` ve `led.<key>`
 * (D4i blokları), `command.<errorCode>` (cihazın komut yanıtı hatası —
 * lib/deviceErrors.ts kodu).
 */

/** DALI sorgu yanıtı "evet" mi: 255 (ya da 1) aktif, 0 değil, null bilinmiyor. */
export function isFlagActive(v: number | null | undefined): boolean {
  return v === 1 || v === 255;
}

export interface FaultKey {
  /** D4i bloğundaki alan adı (`general_failure` …). */
  key: string;
  /** Panelde sayacın üstünde görünen kısa etiket. */
  label: string;
  /** Müşteri kullanıcılarına gösterilen sade etiket (yoksa `label`). */
  plainLabel?: string;
  /** Etiketin yanındaki ⓘ işaretinin açıklaması (tooltip). */
  note?: string;
  /** `note`'un sade karşılığı. */
  plainNote?: string;
}

/** Etiket seçimi: admin teknik, müşteri sade. */
export function faultKeyLabel(f: FaultKey, technical: boolean): string {
  return technical ? f.label : (f.plainLabel ?? f.label);
}

export function faultKeyNote(f: FaultKey, technical: boolean): string | undefined {
  return technical ? f.note : (f.plainNote ?? f.note);
}

/**
 * `general_failure`, sürücünün TUTTUĞU AYRI bir sayaçtır; yan yana duran özel
 * arıza sayaçlarının toplamı değildir (üstelik sayaçlar tavana ulaşınca — saha
 * örneklerinde 253 — saymayı bırakır). UI'da toplam sanılmasın diye not düşülür.
 */
const GENERAL_NOTE =
  "Sürücünün kendi genel arıza sayacı — yandaki arızaların toplamı değildir.";
const GENERAL_NOTE_PLAIN =
  "Sürücü ünitesinin kendi tuttuğu genel arıza sayısı — yandaki arızaların toplamı değildir.";

const GENERAL = {
  key: "general_failure",
  label: "Genel arıza",
  note: GENERAL_NOTE,
  plainNote: GENERAL_NOTE_PLAIN,
};
const DERATING = { key: "thermal_derating", label: "Termal kısma", plainLabel: "Aşırı ısınma: güç azaltıldı" };
const SHUTDOWN = { key: "thermal_shutdown", label: "Termal kapanma", plainLabel: "Aşırı ısınma: armatür kapandı" };

export const DRIVER_FAULTS: FaultKey[] = [
  GENERAL,
  { key: "undervoltage_failure", label: "Düşük gerilim", plainLabel: "Şebeke gerilimi düşük" },
  { key: "overvoltage_failure", label: "Aşırı gerilim", plainLabel: "Şebeke gerilimi yüksek" },
  { key: "power_limitation", label: "Güç sınırlama", plainLabel: "Güç sınırlaması: ışık kısıldı" },
  DERATING,
  SHUTDOWN,
];

export const LED_FAULTS: FaultKey[] = [
  GENERAL,
  { key: "short_circuit", label: "Kısa devre", plainLabel: "Kısa devre" },
  { key: "open_circuit", label: "Açık devre", plainLabel: "Açık devre (bağlantı kopuk)" },
  DERATING,
  SHUTDOWN,
];

/** Geçmiş listesinde tek başına anlamlı olması için blok adı da yazılır. */
const LABELS: Record<string, string> = {
  offline: "Çevrimdışı",
  lamp_failure: "Lamba arızası",
  gear_failure: "Balast arızası",
  ...Object.fromEntries(DRIVER_FAULTS.map((f) => [`driver.${f.key}`, `Sürücü · ${f.label}`])),
  ...Object.fromEntries(LED_FAULTS.map((f) => [`led.${f.key}`, `LED · ${f.label}`])),
};

/** Müşteri başlıkları (ara seviye): "Sürücü ünitesi", "Armatür", termal yerine ısınma. */
const PLAIN_LABELS: Record<string, string> = {
  offline: "Bağlantı yok",
  lamp_failure: "Armatür arızası",
  gear_failure: "Sürücü ünitesi arızası",
  ...Object.fromEntries(
    DRIVER_FAULTS.map((f) => [`driver.${f.key}`, `Sürücü ünitesi · ${f.plainLabel ?? f.label}`]),
  ),
  "led.general_failure": "LED modülü arızası",
  "led.short_circuit": "LED modülü · Kısa devre",
  "led.open_circuit": "LED modülü · Açık devre (bağlantı kopuk)",
  "led.thermal_derating": "LED modülü · Aşırı ısınma: güç azaltıldı",
  "led.thermal_shutdown": "LED modülü · Aşırı ısınma: kapandı",
};

/**
 * Arıza kodunu okunur başlığa çevirir. Teknik dilde tanınmayan kod ham haliyle
 * döner (yeni kod gözden kaçmasın); müşteriye "Diğer arıza".
 */
export function faultLabel(code: string, technical = true): string {
  const labels = technical ? LABELS : PLAIN_LABELS;
  if (labels[code]) return labels[code];
  // Komut hataları: gövde metni `detail`de zaten var, başlık genel kalır.
  if (code.startsWith("command")) return technical ? "Komut hatası" : "Komut uygulanamadı";
  return technical ? code : "Diğer arıza";
}

/** Arızanın hangi parçaya ait olduğu — listelerde başlığın yanında gösterilir. */
export type FaultCategory = "connection" | "lamp" | "driver" | "led" | "command";

const CATEGORY_LABELS: Record<FaultCategory, { technical: string; plain: string }> = {
  connection: { technical: "DALI bağlantısı", plain: "Bağlantı" },
  lamp: { technical: "Lamba", plain: "Armatür" },
  driver: { technical: "Sürücü", plain: "Sürücü ünitesi" },
  led: { technical: "LED modülü", plain: "LED modülü" },
  command: { technical: "Komut", plain: "Komut" },
};

export function faultCategory(code: string): FaultCategory {
  if (code === "offline") return "connection";
  if (code === "lamp_failure") return "lamp";
  if (code === "gear_failure" || code.startsWith("driver.")) return "driver";
  if (code.startsWith("led.")) return "led";
  return "command";
}

export function faultCategoryLabel(category: FaultCategory, technical = true): string {
  return CATEGORY_LABELS[category][technical ? "technical" : "plain"];
}

/**
 * Sürücünün kendini koruduğu durumlar arıza değil uyarıdır: ışık hâlâ yanıyor
 * ama kısılmış.
 */
const WARNING_CODES = new Set(["driver.thermal_derating", "driver.power_limitation", "led.thermal_derating"]);

export function isWarningCode(code: string): boolean {
  return WARNING_CODES.has(code);
}

interface FaultText {
  /** Ne oluyor. */
  what: string;
}

/** Kod → durum açıklaması. Teknik metin admin'e; `plain` müşteriye (kısa, durum bildiren,
 * gündelik ifadesiz; DALI/D4i gibi protokol terimleri yok). */
const DESCRIPTIONS: Record<string, { technical: FaultText; plain: FaultText }> = {
  offline: {
    technical: { what: "ESP bu DALI adresindeki sürücüden yanıt alamıyor (online: false)." },
    plain: { what: "Armatürden yanıt alınamıyor." },
  },
  lamp_failure: {
    technical: { what: "Sürücü lamba arızası bildiriyor (lamp_failure / durum baytı 0x02)." },
    plain: { what: "Armatür ışık vermiyor." },
  },
  gear_failure: {
    technical: { what: "DALI durum baytında sürücü (control gear) arıza biti aktif (0x01)." },
    plain: { what: "Armatürün sürücü ünitesinde arıza algılandı." },
  },
  "driver.general_failure": {
    technical: { what: "Sürücünün D4i genel arıza bayrağı aktif." },
    plain: { what: "Sürücü ünitesi arıza bildirdi." },
  },
  "driver.undervoltage_failure": {
    technical: { what: "Sürücü girişindeki şebeke gerilimi alt sınırın altında." },
    plain: { what: "Armatüre gelen şebeke gerilimi düşük." },
  },
  "driver.overvoltage_failure": {
    technical: { what: "Sürücü girişindeki şebeke gerilimi üst sınırın üstünde." },
    plain: { what: "Armatüre gelen şebeke gerilimi yüksek." },
  },
  "driver.power_limitation": {
    technical: { what: "Sürücü çıkış gücünü sınırlıyor; ışık istenen seviyenin altında olabilir." },
    plain: { what: "Güç sınırlaması devrede; ışık seviyesi istenenin altında olabilir." },
  },
  "driver.thermal_derating": {
    technical: { what: "Sürücü sıcaklık sınırına yaklaştığı için çıkışı kısıyor." },
    plain: { what: "Aşırı ısınma nedeniyle armatürün gücü azaltıldı." },
  },
  "driver.thermal_shutdown": {
    technical: { what: "Sürücü aşırı sıcaklık nedeniyle çıkışı kapattı." },
    plain: { what: "Aşırı ısınma nedeniyle armatür kapandı." },
  },
  "led.general_failure": {
    technical: { what: "LED modülünün D4i genel arıza bayrağı aktif." },
    plain: { what: "LED modülü arıza bildirdi." },
  },
  "led.short_circuit": {
    technical: { what: "LED çıkışında kısa devre algılandı." },
    plain: { what: "Armatürde kısa devre algılandı." },
  },
  "led.open_circuit": {
    technical: { what: "LED çıkışında açık devre: yük bağlı değil ya da kablo kopuk." },
    plain: { what: "Armatürde açık devre: LED bağlantısı kopuk." },
  },
  "led.thermal_derating": {
    technical: { what: "LED modülü sıcaklık sınırına yaklaştığı için akım kısılıyor." },
    plain: { what: "Aşırı ısınma nedeniyle armatürün gücü azaltıldı." },
  },
  "led.thermal_shutdown": {
    technical: { what: "LED modülü aşırı sıcaklık nedeniyle kapatıldı." },
    plain: { what: "Aşırı ısınma nedeniyle armatür kapandı." },
  },
};

/**
 * Armatür bağlantısız (`online: false`) raporunun nedeni — d4i_periodic `error`
 * (firmware ERRORS enum'u). `fault_events.detail`'e yazılır.
 */
const OFFLINE_REASONS: Record<string, { technical: string; plain: string }> = {
  no_response: { technical: "DALI yanıt yok (no_response)", plain: "Haberleşme hattı yanıt vermiyor (bağlantı kopuk)" },
  bank0_unreadable: {
    technical: "Bank 0 okunamadı (bank0_unreadable)",
    plain: "Armatür bilgileri okunamıyor",
  },
  bank_not_implemented: {
    technical: "Sürücü D4i bankını desteklemiyor (bank_not_implemented)",
    plain: "Armatür ölçüm bilgisi göndermiyor",
  },
};

/** Bağlantısız nedeninin okunur metni; tanınmayan değer yutulmaz, ham döner. */
export function offlineReasonText(reason: string | null | undefined, technical = true): string | null {
  if (!reason) return null;
  const r = OFFLINE_REASONS[reason];
  return r ? r[technical ? "technical" : "plain"] : reason;
}

/**
 * Arızanın açıklaması; katalogda yoksa null. `detail` verilirse koda özgü
 * ayrıntı eklenir (şimdilik yalnızca `offline` → bağlantısız nedeni).
 */
export function faultDescription(code: string, technical = true, detail?: string | null): FaultText | null {
  const d = DESCRIPTIONS[code];
  if (!d) return null;
  const text = d[technical ? "technical" : "plain"];
  const reason = code === "offline" ? offlineReasonText(detail, technical) : null;
  return reason ? { what: `${text.what} Neden: ${reason}.` } : text;
}

/** DALI durum baytı bitleri (IEC 62386 QUERY STATUS). */
const STATUS_BIT_GEAR_FAILURE = DALI_STATUS_BITS.gearFailure;
const STATUS_BIT_LAMP_FAILURE = DALI_STATUS_BITS.lampFailure;

/**
 * Bir D4i raporunda O AN aktif olan arıza kodları. Arıza geçmişi, lamba
 * rozeti (`fixtures.status`) ve bölge durumu hep bu listeden karar verir.
 *
 * Sürücü/LED bayrakları `raw` üzerinden okunur: `d4iPeriodicSchema` bilinmeyen
 * alanları (arıza bayrakları ve sayaçları dahil) strip ettiği için parse
 * edilmiş `d` bunları taşımaz — ham payload tek kaynaktır.
 */
export function activeFaultCodes(d: D4iPeriodic, raw: unknown): string[] {
  const codes: string[] = [];

  if (d.online === false) codes.push("offline");

  const s = d.status;
  if (s) {
    const lampFail = flagToBool(s.lamp_failure);
    const byte = typeof s.status === "number" ? s.status : null;
    if (lampFail === true || (byte !== null && (byte & STATUS_BIT_LAMP_FAILURE) !== 0)) {
      codes.push("lamp_failure");
    }
    if (byte !== null && (byte & STATUS_BIT_GEAR_FAILURE) !== 0) codes.push("gear_failure");
  }

  const d4i = (raw as { d4i?: Record<string, unknown> } | null)?.d4i;
  for (const [block, keys] of [
    ["driver", DRIVER_FAULTS],
    ["led", LED_FAULTS],
  ] as const) {
    const b = d4i?.[block] as D4iBlock | undefined;
    if (!b) continue;
    for (const { key } of keys) {
      if (isFlagActive(pickNumber(b, key))) codes.push(`${block}.${key}`);
    }
  }

  return codes;
}
