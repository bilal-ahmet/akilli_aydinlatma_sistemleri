import type { ZoneSyncView } from "@/lib/zoneSync/plan";
import type { D4iBlock } from "@/lib/d4i";
import type { CommissionResult, OtaStatus } from "@/types/lighting";
import type { BrNeighbor, BrRoute } from "@/lib/binproto/brToJson";
import type {
  ScheduleAction,
  ScheduleRepeat,
  ScheduleResult,
  ScheduleTarget,
  ScheduleTimeKind,
} from "@/lib/scheduleTime";

export type ThemeMode = "light" | "dark" | "auto";

export type ZoneStatus = "ok" | "warning" | "fault";

export interface Zone {
  id: string;
  name: string;
  district: string;
  poleCount: number;
  isOn: boolean;
  /** 0–100 ışık şiddeti */
  brightness: number;
  status: ZoneStatus;
  /** Aktif efekt numarası (1-14) veya null/undefined */
  activeFx?: number | null;
}

/** Bölgenin alt grubu (`GET /api/zones/:zone/groups`). */
export interface ZoneGroupView {
  /** Topic slug'ı (değişmez) — API kimliği. Müşteriye gösterilmez. */
  slug: string;
  name: string;
  zoneSlug: string;
  /** Üye cihazların MAC'leri. */
  members: string[];
  /** Grubu cihazında uygulamış (senkron) üye sayısı. */
  synced: number;
}

export interface DeviceView {
  id: string;
  deviceId: string; // MAC (iki noktasız)
  zoneSlug: string | null;
  zoneName: string | null;
  name: string | null;
  lastSeen: string | null;
  // En güncel device_status'tan (varsa)
  brightness: number | null;
  relayStatus: string | null; // on | off
  temperature: number | null;
  rssi: number | null;
  /** Cihazın son komut yanıtı hataysa metni; sonraki başarılı yanıtta temizlenir. */
  lastError: string | null;
  lastErrorAt: string | null;
  /** Cihaza kayıtlı lamba (fixtures) sayısı — çok lambalı efektlerin `minLamps` kontrolü. */
  lampCount: number;
  /** Lambalarından birinde çalışan efekt (kanal sırasıyla ilki); yoksa null. */
  activeFx: number | null;
  /** Son `/health` mesajı (firmware 1.0.9+): sürüm, yeniden başlama sebebi, OTA durumu. */
  firmwareVersion: string | null;
  resetReason: string | null;
  ota: OtaStatus | null;
  healthAt: string | null;
  /**
   * Firmware'in ilk kayıtta bildirdiği aralıklar (saniye); bildirmediyse null.
   * `onlineWindowMs` bunlardan sunucuda hesaplanır (lib/deviceWindows.ts):
   * cihaz bu süre sessiz kalırsa "bağlantı yok" sayılır.
   */
  healthIntervalS: number | null;
  reportIntervalS: number | null;
  onlineWindowMs: number;
  /** Bağlı olduğu gateway (GW_ID); gateway raporundan ya da cihaz health'inden. */
  gatewayId: string | null;
  /** Takılı olduğu direk (`poles.id`) ve direğin numarası; bağlı değilse null. */
  poleId: string | null;
  poleCode: string | null;
  /**
   * Cihaza bağlı lambalar (fixtures snapshot'ı, kanal sırasıyla). Toplu
   * seçimde cihaz/lamba durumu buradan okunur; yalnızca `GET /api/devices`
   * doldurur, tekil yanıtlarda boş gelir.
   */
  lamps: LampView[];
  /**
   * Üyesi olduğu alt grupların slug'ları (bölgesinin grupları; tenancy'den).
   * Ad için bölgenin grup listesine bakılır.
   */
  groups: string[];
  /**
   * Dinamik bölge aboneliği durumu (lib/zoneSync): cihaza bölge/alt grup
   * listesi uygulandı mı. null = bilinmiyor (yanıt bunu taşımıyor).
   */
  zoneSync: ZoneSyncView | null;
  /**
   * "Tüm cihaz" kontrolünün son komut snapshot'ı (cihaz/alt grup/bölge/"Tüm
   * Sistem" komutları yazar; lamba komutları değiştirmez). null = hiç komut
   * almadı → bölge snapshot'ı kullanılır.
   */
  masterOn: boolean | null;
  masterBrightness: number | null;
}

/**
 * Son DALI taraması sonucu (commission_result) + geliş zamanı —
 * `GET /api/devices/:mac/commission`. Yalnızca Bakım sekmesi ister; cihaz
 * listesine (30 sn'de bir yenilenir) bilerek konmadı.
 */
export type CommissionView = CommissionResult & { at: string };

/**
 * Direk (`poles` satırı + bölge + bağlı cihaz). Direğin lambaları bağlı
 * cihazın `lamps`'ıdır; canlı durum `poles.ts → poleState` ile cihazdan türetilir.
 */
export interface PoleView {
  id: string;
  /** Belediye direk / envanter numarası (müşteri içinde benzersiz). */
  code: string;
  name: string | null;
  zoneSlug: string;
  zoneName: string;
  /** WGS84; konumu girilmemişse ikisi de null. */
  lat: number | null;
  lng: number | null;
  /** map | manual | gps | import */
  locationSource: string | null;
  locationAccuracyM: number | null;
  notes: string | null;
  /** Bağlı cihazın MAC'i; cihaz yoksa null. */
  deviceId: string | null;
  /** Kayıt zamanı (ISO); numara önerisi en son eklenen direğin kalıbını izler. */
  createdAt: string | null;
}

/** `POST /api/poles/import` önizleme/sonuç satırı. */
export interface ImportResultRow {
  line: number;
  code: string;
  action: "create" | "update" | "error";
  zoneName: string | null;
  hasLocation: boolean;
  mac: string | null;
  /** Hata sebepleri (" · " ile birleşik); hatasız satırda null. */
  message: string | null;
}

/** Bir cihazın tek lambası (DALI kanalı) — `fixtures` satırının özeti. */
export interface LampView {
  channel: number;
  name: string | null;
  isOn: boolean;
  /** 0–100 */
  brightness: number;
  activeFx: number | null;
  status: string; // ok | fault
}

/**
 * Gateway (ağ geçidi) görünümü. Türe özgü alanlar sunucuda
 * `summarizeGateway` ile role göre (teknik/sade) hazırlanır; ham mesajlar
 * (`raw`) yalnızca admin'e gider.
 */
export interface GatewayView {
  id: string;
  gatewayId: string; // GW_ID = MAC (iki noktasız)
  type: string;
  typeLabel: string;
  name: string | null;
  zoneSlug: string | null;
  zoneName: string | null;
  location: string | null;
  /** Haritadaki konum (WGS84); Ağ haritasında rotaların son halkası. */
  lat: number | null;
  lng: number | null;
  notes: string | null;
  firmwareVersion: string | null;
  lastSeen: string | null;
  /** false: LWT geldi (bağlantı koptu). */
  online: boolean | null;
  /**
   * Çevrimiçi penceresi (ms): gateway'in bildirdiği health aralığından,
   * `max(2 dk, 2,5 × aralık)`; bildirmediyse 2 dk (lib/gateways.ts).
   */
  onlineWindowMs: number;
  /** Gateway'e bağlı (bu müşterinin) cihaz sayısı — Thread partition eşleşmesi. */
  deviceCount: number;
  fields: { label: string; value: string }[];
  /** Thread topolojisi (komşular / rotalar) — yalnızca admin'e. */
  topology?: GatewayTopology;
  raw?: {
    health: Record<string, unknown> | null;
    healthAt: string | null;
    report: Record<string, unknown> | null;
    reportAt: string | null;
  };
}

/** Topoloji satırındaki RLOC16'nın eşleştiği lamba (aynı müşteri + Thread partition). */
export type TopologyDevice = { mac: string; name: string | null } | null;

/**
 * Border Router'ın son topoloji turu (BR_NEIGHBORS / BR_ROUTES). `self` satırı
 * gateway'in kendisidir (RLOC16'sı gateway health'iyle aynı).
 */
export interface GatewayTopology {
  neighbors: {
    at: string | null;
    items: Array<BrNeighbor & { device: TopologyDevice }>;
  } | null;
  routes: {
    at: string | null;
    items: Array<BrRoute & { device: TopologyDevice; self: boolean }>;
  } | null;
}

/** GET /api/schedules — zamanlanmış komut (saatler Türkiye saati). */
export interface ScheduleView {
  id: string;
  name: string | null;
  enabled: boolean;
  action: ScheduleAction;
  value: number | null;
  effectNumber: number | null;
  effectText: string | null;
  target: ScheduleTarget;
  timeKind: ScheduleTimeKind;
  timeMinutes: number | null;
  offsetMinutes: number;
  repeat: ScheduleRepeat;
  runDate: string | null;
  weekdays: number | null;
  /** null: tek seferlik bitti ya da zamanı geçti. */
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastResult: ScheduleResult | null;
  createdAt: string | null;
}

/**
 * Bir DALI adresinin (lambanın) son D4i raporu — cihaz modalindeki detay
 * paneli bunu gösterir. `raw`, cihazın gönderdiği `d4i` bloğunun tamamıdır
 * (sürücü/LED arıza sayaçları dahil).
 */
export interface D4iSnapshot {
  channel: number;
  online: boolean | null;
  d4iSupported: boolean;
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
  /** DALI durum baytı (QUERY STATUS); 255 = bilinmiyor. Bitler: lib/d4i.ts `daliStatusFlags`. */
  statusByte: number | null;
  /** `online === false` raporun nedeni (no_response …; lib/faults.ts `offlineReasonText`). */
  offlineReason: string | null;
  raw: D4iRaw | null;
  recordedAt: string | null;
  /**
   * Son paket kısmiyse (arıza başı/sonu yalnızca değişeni taşır) eksik alanlar
   * bu zamandaki rapora kadar geriye gidilerek doldurulmuştur; null/yok = son
   * paket tam. `raw` ve ölçüm alanları birleştirilmiş görünümdür (lib/d4iMerge.ts).
   */
  filledFrom?: string | null;
  /** Sürücü kimliği (binary 0x09 dali_identity; `fixtures.identity`). Yoksa hiç gelmedi. */
  identity?: FixtureIdentity | null;
}

/** IEC 62386-207 (DT6) sorgu cevapları — ham değerler; etiketler lib/daliIdentity.ts. */
export interface Dt6Info {
  extendedVersion: number | null;
  gearType: number | null;
  dimmingCurve: number | null;
  possibleOperatingModes: number | null;
  operatingMode: number | null;
  features: number | null;
  fastFadeTime: number | null;
  minFastFadeTime: number | null;
}

/** Yerel ürün kataloğundaki kayıt (`dali_products`, GTIN → marka/model). */
export interface DaliProductInfo {
  brand: string;
  model: string;
  partNumber: string | null;
}

/** Armatürün sürücü kimliği: cihazın son bildirdiği + katalog + değişim geçmişi. */
export interface FixtureIdentity {
  /** 48 bit GTIN, ondalık metin. */
  gtin: string | null;
  /** 64 bit seri no, ondalık metin — tek sürücüyü tanımlar. */
  serial: string | null;
  fw: string | null;
  hw: string | null;
  lastBank: number | null;
  dt6: Dt6Info | null;
  /** Kimliğin son okunduğu an. */
  readAt: string | null;
  /** Seri no değiştiyse (sürücü değişti) önceki seri no ve an. */
  previousSerial: string | null;
  driverChangedAt: string | null;
  /** GTIN katalogda kayıtlıysa marka/model. */
  product: DaliProductInfo | null;
}

/**
 * Kayıtlı ama son raporu `TELEMETRY_STALE_DAYS`'ten eski armatür: ölçümleri
 * gösterilmez, yalnızca son raporun zamanı (`GET /api/devices/:id/telemetry`
 * yanıtındaki `stale`).
 */
export interface StaleTelemetry {
  channel: number;
  lastReportAt: string;
}

/**
 * `d4i_periodic` payload'ının ham gövdesi. `driver`/`led` blokları sayı, metin
 * ve boolean karışık taşır (`voltage_estimated_v`, `general_failure_count_text`,
 * `voltage_plausible`…), bu yüzden `D4iBlock` ile okunur — değer çekmek için
 * `lib/d4i.ts` daraltıcılarını (`pickNumber`, `readMeasurement`) kullan.
 */
export interface D4iRaw {
  /** `online: false` raporda nedeni (firmware ERRORS enum'u). */
  error?: string;
  d4i?: {
    driver?: D4iBlock;
    led?: D4iBlock;
    energy?: D4iMetric;
    power?: D4iMetric;
    /** LED'e giden yük gücü — şebekeden çekilen `power`'dan ayrıdır. */
    load_power?: D4iMetric;
    /** Teknik detay alanları (bank_206_raw_hex, sample_state, …). */
    [key: string]: unknown;
  };
}

interface D4iMetric {
  value?: number | null;
  unit?: string | null;
  scale_exponent?: number | null;
}

/**
 * Bir arıza epizodu: başladığı an + (çözüldüyse) çözüldüğü an. `resolvedAt`
 * null ise arıza sürüyor. Kod → okunur başlık: `lib/faults.ts` faultLabel.
 */
export interface FaultEvent {
  id: number;
  /** DALI kanalı (lamba); null = cihaz seviyesi (komut hatası). */
  channel: number | null;
  code: string;
  detail: string | null;
  startedAt: string;
  resolvedAt: string | null;
}

/**
 * O AN süren bir lamba arızası — cihaz ve bölge bilgisiyle zenginleştirilmiş
 * (`GET /api/faults`). Dashboard bölge kartında "hangi cihaz/lamba" detayını ve
 * cihaz listesinde arıza rozetini bundan türetir. `channel` her zaman doludur
 * (endpoint cihaz-seviyesi komut hatalarını hariç tutar).
 */
export interface OpenFault {
  deviceId: string; // MAC
  deviceName: string | null;
  zoneSlug: string | null;
  zoneName: string | null;
  channel: number | null;
  code: string;
  detail: string | null;
  startedAt: string;
}

/**
 * `GET /api/faults?days=N` satırı: süren arızalara ek olarak son N günde
 * çözülmüş olanlar. `resolvedAt` null → sürüyor.
 */
export interface FaultRecord extends OpenFault {
  id: number;
  resolvedAt: string | null;
}

/** Bir ESP'ye bağlı tek bağımsız aydınlatma (DALI kanalı). */
export interface Fixture {
  id: string;
  deviceId: string; // MAC
  channel: number; // 0-63
  name: string | null;
  brightness: number; // 0-100
  isOn: boolean;
  activeFx: number | null;
  status: string; // ok | fault
  lastSeen: string | null;
}

/**
 * `GET /api/summary` — cihazlardan ÖLÇÜLMÜŞ sistem özeti: değerler gerçek
 * D4i raporlarından gelir, ölçüm yoksa `null`'dur.
 */
export interface LiveSummary {
  /** Şebekeden çekilen toplam güç (W); hiç ölçüm yoksa null. */
  powerW: number | null;
  /** Toplama katkı veren lamba sayısı — D4i'siz sürücüler sayılmaz. */
  powerLamps: number;
  /** LED'e giden toplam yük gücü (W). */
  loadPowerW: number | null;
  /** Lamba başına ORTALAMA LED gerilimi (V) — gerilim toplanmaz. */
  ledVoltageV: number | null;
  /** Ortalamaya giren lamba sayısı. */
  ledVoltageLamps: number;
  /** Ortalamaya en az bir tahmini/doğrulanmamış ölçüm girdi mi? */
  ledVoltageEstimated: boolean;
  /** Açık arızası olan farklı lamba sayısı (cihaz seviyesi kayıtlar hariç). */
  faultyLamps: number;
  /**
   * Cihaz (MAC) başına aynı ölçümler. Son 10 dakikada rapor vermemiş cihaz
   * burada YOKTUR — "veri bekleniyor" ayrımı buna dayanır.
   */
  devices: Record<string, DeviceMeasure>;
}

/** Tek cihazın ölçülmüş özeti — `LiveSummary` ile aynı toplama kuralları. */
export interface DeviceMeasure {
  powerW: number | null;
  loadPowerW: number | null;
  /** Lamba ortalaması — gerilim toplanmaz. */
  ledVoltageV: number | null;
  ledVoltageLamps: number;
  ledVoltageEstimated: boolean;
  /** Son 10 dakikada rapor veren lamba (DALI adresi) sayısı. */
  lamps: number;
}

