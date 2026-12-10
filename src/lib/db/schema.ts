import {
  pgTable,
  uuid,
  varchar,
  text,
  integer,
  boolean,
  timestamp,
  bigserial,
  doublePrecision,
  real,
  jsonb,
  index,
  unique,
  check,
  primaryKey,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { ScheduleResult, ScheduleTarget } from "@/lib/scheduleTime";

/**
 * Şema, CLAUDE.md'deki SQL tablolarını temel alır. İki pragmatik uzantı var
 * (yorumlarda işaretli): `zones`'a public `slug` (MQTT topic / API id'si) ve
 * dashboard'un zone seviyesinde okuyabilmesi için snapshot alanları
 * (district, pole_count, is_on, brightness, status). Kural #6 — "dashboard
 * her zaman DB'den okur" — bu sayede zone granülaritesinde sağlanır.
 * Ham cihaz telemetrisi yine `device_status`'a akar.
 */

/**
 * Müşteri (kiracı). Her bölge tam olarak bir müşteriye aittir; cihazın
 * müşterisi bölgesinden türetilir (tek doğruluk kaynağı). Pasif müşterinin
 * kullanıcıları giriş yapamaz, cihazları ise çalışmaya devam eder.
 */
export const customers = pgTable("customers", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: varchar("slug", { length: 100 }).notNull().unique(), // URL: /c/<slug>
  name: varchar("name", { length: 150 }).notNull(),
  contactName: varchar("contact_name", { length: 150 }),
  contactEmail: varchar("contact_email", { length: 150 }),
  contactPhone: varchar("contact_phone", { length: 50 }),
  notes: text("notes"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});

/**
 * Panel kullanıcıları. `admin` platformun tamamını yönetir (customer_id NULL);
 * `manager` kendi müşterisinde tam yetkili, `viewer` salt okunur.
 * `token_version` şifre değişiminde/pasifleştirmede artar → eski oturumlar düşer.
 */
export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    username: varchar("username", { length: 64 }).notNull().unique(), // küçük harf
    passwordHash: text("password_hash").notNull(),
    displayName: varchar("display_name", { length: 150 }),
    role: varchar("role", { length: 20 }).notNull(), // admin | manager | viewer
    customerId: uuid("customer_id").references(() => customers.id),
    isActive: boolean("is_active").notNull().default(true),
    mustChangePassword: boolean("must_change_password").notNull().default(false),
    tokenVersion: integer("token_version").notNull().default(0),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    index("idx_users_customer_id").on(t.customerId),
    check(
      "chk_users_role_customer",
      sql`(${t.role} = 'admin' AND ${t.customerId} IS NULL) OR (${t.role} IN ('manager','viewer') AND ${t.customerId} IS NOT NULL)`,
    ),
  ],
);

/**
 * Mobil cihaz oturumları — bir satır = bir cihazdaki giriş. Refresh token
 * opak rastgele bir değerdir; yalnızca sha256 özeti saklanır. Her refresh'te
 * döner (rotasyon): yeni özet `refresh_hash`'e, eskisi `prev_refresh_hash`'e
 * geçer. Eski token kısa tolerans penceresi dışında tekrar gelirse token
 * çalınmış sayılır ve oturum iptal edilir (bkz. lib/auth/mobileSession.ts).
 *
 * `token_version` oturum açıldığındaki kullanıcı sürümüdür; şifre değişimi
 * ya da sıfırlama `users.token_version`'ı artırınca refresh reddedilir.
 * İleride push bildirimi için cihaz token'ı da bu satıra bağlanır.
 */
export const authSessions = pgTable(
  "auth_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    refreshHash: varchar("refresh_hash", { length: 64 }).notNull().unique(),
    prevRefreshHash: varchar("prev_refresh_hash", { length: 64 }),
    tokenVersion: integer("token_version").notNull(),
    deviceName: varchar("device_name", { length: 100 }),
    platform: varchar("platform", { length: 20 }), // android | ios
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** Son rotasyon anı — eski token'ın tolerans penceresi buna göre hesaplanır. */
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    index("idx_auth_sessions_user_id").on(t.userId),
    index("idx_auth_sessions_prev_hash").on(t.prevRefreshHash),
  ],
);

export const zones = pgTable("zones", {
  id: uuid("id").primaryKey().defaultRandom(),
  // [uzantı] MQTT topic ve API route'larında kullanılan stabil public id.
  slug: varchar("slug", { length: 100 }).notNull().unique(),
  // Sahip müşteri. Bölgenin cihazları da bu müşteriye aittir.
  customerId: uuid("customer_id")
    .notNull()
    .references(() => customers.id),
  name: varchar("name", { length: 100 }).notNull(),
  description: text("description"),
  // [uzantı] dashboard snapshot alanları
  district: varchar("district", { length: 100 }),
  poleCount: integer("pole_count").notNull().default(0),
  isOn: boolean("is_on").notNull().default(false),
  brightness: integer("brightness").notNull().default(0),
  status: varchar("status", { length: 20 }).notNull().default("ok"), // ok | warning | fault
  activeFx: integer("active_fx"), // aktif efekt numarası (1-14, null = yok)
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
}, (t) => [index("idx_zones_customer_id").on(t.customerId)]);

/**
 * Silinmiş bölgelerin ve alt grupların slug'ları. Slug = MQTT topic (`Meven:<slug>/cmd`) ve
 * sahada o slug ile flaşlanmış cihazlar bölge silindikten sonra da o topic'i
 * dinlemeye devam eder. Slug başka bir müşteriye verilirse o müşterinin bölge
 * komutları eski cihazlara ulaşır — bu yüzden silinen slug bir daha verilmez.
 */
export const retiredZoneSlugs = pgTable("retired_zone_slugs", {
  slug: varchar("slug", { length: 100 }).primaryKey(),
  customerId: uuid("customer_id"),
  retiredAt: timestamp("retired_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Alt grup: bir bölgenin cihazlarından oluşan ek topic (`Meven:<slug>/cmd`).
 * Cihaz üyesi olduğu grupların slug'larını NVS'te tutar ve o topic'leri de
 * dinler (dinamik bölge aboneliği, lib/zoneSync). Slug bölge slug'larıyla aynı
 * ad alanındadır (global benzersiz, ≤32 karakter, silinince emekliye ayrılır).
 * Ad değişebilir, slug değişmez.
 */
export const zoneGroups = pgTable(
  "zone_groups",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    zoneId: uuid("zone_id")
      .notNull()
      .references(() => zones.id, { onDelete: "cascade" }),
    slug: varchar("slug", { length: 32 }).notNull().unique(),
    name: varchar("name", { length: 100 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [index("idx_zone_groups_zone_id").on(t.zoneId)],
);

/** Alt grup üyeliği. Üye, grubun bölgesindeki bir cihazdır (MAC, mantıksal ref). */
export const zoneGroupMembers = pgTable(
  "zone_group_members",
  {
    groupId: uuid("group_id")
      .notNull()
      .references(() => zoneGroups.id, { onDelete: "cascade" }),
    deviceId: varchar("device_id", { length: 100 }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.groupId, t.deviceId] }),
    index("idx_zone_group_members_device").on(t.deviceId),
  ],
);

/**
 * Cihazın bildirdiği bölge listesi + senkron durumu (MAC başına). Bilinçli
 * olarak `devices`'a bağlı değil: silinen cihazın temizliği (istenen = ∅ →
 * zone_clear) bu satır sayesinde yapılır. `reported` NULL = bilinmiyor.
 */
export const deviceZoneSync = pgTable("device_zone_sync", {
  mac: varchar("mac", { length: 100 }).primaryKey(),
  reported: text("reported").array(),
  reportedAt: timestamp("reported_at", { withTimezone: true }),
  // unknown | pending | synced | error | unsupported | no_response
  status: varchar("status", { length: 20 }).notNull().default("unknown"),
  lastError: varchar("last_error", { length: 200 }),
  lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
  unsupportedFw: varchar("unsupported_fw", { length: 32 }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
});

/**
 * Denetim kaydı: kim, hangi müşteri adına, ne yaptı. Admin müşteri panelinde
 * işlem yaptığında `customer_id` o müşteridir, `user_id` admin'dir.
 * Komutlar burada değil `commands.user_id`'de izlenir (yüksek frekanslı).
 */
export const auditLog = pgTable(
  "audit_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    userId: uuid("user_id"),
    username: varchar("username", { length: 64 }),
    customerId: uuid("customer_id"),
    action: varchar("action", { length: 60 }).notNull(), // zone.create, auth.login_failed…
    target: varchar("target", { length: 150 }),
    detail: jsonb("detail"),
    ip: varchar("ip", { length: 64 }),
  },
  (t) => [
    index("idx_audit_log_customer_at").on(t.customerId, t.at.desc()),
    index("idx_audit_log_at").on(t.at.desc()),
  ],
);

/**
 * Direk: sahadaki fiziksel aydınlatma direği, konumuyla. Bir direkte en fazla
 * bir cihaz (ESP) olur (`devices.pole_id` UNIQUE); direğin lambaları o cihazın
 * DALI kanallarıdır (`fixtures`). Direk cihazdan önce var olabilir (envanter
 * içe aktarılır, cihaz sonra takılır) ve cihaz değişse de kalır.
 *
 * Müşteri bölgeden türetilir (ayrı `customer_id` yok): bölge başka müşteriye
 * taşınınca direkleri de gider. `code` (belediye envanter no) müşteri içinde
 * benzersizdir — kontrol uygulamada (`lib/poleStore.ts`).
 */
export const poles = pgTable(
  "poles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    zoneId: uuid("zone_id")
      .notNull()
      .references(() => zones.id, { onDelete: "cascade" }),
    code: varchar("code", { length: 50 }).notNull(),
    name: varchar("name", { length: 100 }),
    // WGS84 ondalık derece; konumu henüz girilmemiş direkte NULL.
    lat: doublePrecision("lat"),
    lng: doublePrecision("lng"),
    locationSource: varchar("location_source", { length: 10 }), // map | manual | gps | import
    locationAccuracyM: real("location_accuracy_m"),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [index("idx_poles_zone_code").on(t.zoneId, t.code)],
);

export const devices = pgTable("devices", {
  id: uuid("id").primaryKey().defaultRandom(),
  deviceId: varchar("device_id", { length: 100 }).notNull().unique(), // ESP32 tanımlayıcısı
  zoneId: uuid("zone_id").references(() => zones.id),
  name: varchar("name", { length: 100 }),
  lastSeen: timestamp("last_seen", { withTimezone: true }),
  // Cihazın son komut yanıtı hata ise metni burada durur (dashboard rozeti).
  // Sonraki `{"status":"ok"}` yanıtında temizlenir.
  lastError: varchar("last_error", { length: 200 }),
  lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
  // Firmware 1.0.9+ `Meven:<MAC>/health` mesajı (~30 sn): son sürüm, ham mesaj
  // (OTA durumu dahil) ve zamanı. Mesaj başına satır değil, tek UPDATE.
  firmwareVersion: varchar("firmware_version", { length: 32 }),
  health: jsonb("health").$type<Record<string, unknown>>(),
  healthAt: timestamp("health_at", { withTimezone: true }),
  // Firmware'in bildirdiği aralıklar (saniye). Yalnızca ilk kayıtta (join)
  // health'te gelir; gelmediği mesajlarda ezilmez. NULL = bildirilmedi →
  // varsayılan pencereler (lib/deviceWindows.ts).
  healthIntervalS: integer("health_interval_s"),
  reportIntervalS: integer("report_interval_s"),
  // Cihazın bağlı olduğu gateway (gateways.gateway_id'ye mantıksal ref). Gateway
  // raporundaki `nodes` listesinden ya da cihaz health'indeki `gateway`
  // alanından dolar; gateway silinince NULL'lanır.
  gatewayId: varchar("gateway_id", { length: 100 }),
  // "Tüm cihaz" kontrolünün son komut snapshot'ı (üstten alta): kanalsız cihaz
  // komutu, alt grup, bölge ve "Tüm Sistem" komutları yazar; lamba (kanal)
  // komutları ve telemetri DEĞİŞTİRMEZ. NULL = hiç komut almadı → panel bölge
  // snapshot'ına düşer. Cihaz modalinin açılış değeri buradan gelir.
  masterOn: boolean("master_on"),
  masterBrightness: integer("master_brightness"),
  // Takılı olduğu direk. Bir direkte tek cihaz (UNIQUE; NULL'lar serbest).
  // Direk ile cihaz aynı bölgede olmalı (lib/poleStore.ts); direk silinince NULL.
  poleId: uuid("pole_id")
    .unique()
    .references(() => poles.id, { onDelete: "set null" }),
  // Son DALI taraması sonucu (binary commission_result): bulunan adresler,
  // tetikleyici, süre. Tarama başına tek UPDATE; NULL = hiç sonuç gelmedi.
  lastCommission: jsonb("last_commission").$type<Record<string, unknown>>(),
  lastCommissionAt: timestamp("last_commission_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});

/**
 * Gateway (ağ geçidi): sahadaki cihazların ağa çıktığı kutu — Thread Border
 * Router, 4G/WiFi router, ileride LoRaWAN gateway. Cihazlarla AYNI topic
 * şemasını kullanır (`Meven:<GW_ID>/cmd|data|health`); backend gateway
 * mesajını cihazınkinden payload'daki `type` ile ayırır (bkz.
 * lib/gateways.ts). Türe özgü bilgi şemasız tutulur: son `/health` mesajı
 * `health`'te, son `/data` mesajı `report`'ta (mesaj başına satır açılmaz).
 */
export const gateways = pgTable(
  "gateways",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    gatewayId: varchar("gateway_id", { length: 100 }).notNull().unique(), // GW_ID = MAC
    customerId: uuid("customer_id")
      .notNull()
      .references(() => customers.id),
    // Opsiyonel konum etiketi; bir gateway birden çok bölgeye hizmet edebilir.
    zoneId: uuid("zone_id").references(() => zones.id, { onDelete: "set null" }),
    type: varchar("type", { length: 30 }).notNull(), // thread_br | cellular | wifi | lorawan
    name: varchar("name", { length: 100 }),
    location: varchar("location", { length: 200 }),
    // Haritadaki konum (WGS84); Ağ haritasında rotaların son halkası. İkisi birlikte.
    lat: doublePrecision("lat"),
    lng: doublePrecision("lng"),
    notes: text("notes"),
    firmwareVersion: varchar("firmware_version", { length: 32 }),
    lastSeen: timestamp("last_seen", { withTimezone: true }),
    // Son health/LWT'deki `online`; false = LWT geldi (bağlantı koptu).
    online: boolean("online"),
    health: jsonb("health").$type<Record<string, unknown>>(),
    healthAt: timestamp("health_at", { withTimezone: true }),
    report: jsonb("report").$type<Record<string, unknown>>(),
    reportAt: timestamp("report_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [index("idx_gateways_customer_id").on(t.customerId)],
);

/**
 * Bir ESP'ye (cihaza) bağlı tek bağımsız aydınlatma = "fixture" (DALI kanalı).
 * Bir cihazda birden çok lamba olabilir; her biri ayrı `channel` (0-63) ile
 * adreslenir ve bağımsız aç/kapa/dim/efekt ile sürülür. Cihaz raporundan
 * (Meven:<MAC>/data → channels[]) otomatik upsert edilir; dashboard'dan manuel
 * de eklenebilir. Kimlik deseni `device_status` ile aynı: deviceId = MAC.
 */
export const fixtures = pgTable(
  "fixtures",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    deviceId: varchar("device_id", { length: 100 }).notNull(), // MAC
    channel: integer("channel").notNull(), // DALI kanal (lamba) no, 0-63
    name: varchar("name", { length: 100 }),
    brightness: integer("brightness").notNull().default(0),
    isOn: boolean("is_on").notNull().default(false),
    activeFx: integer("active_fx"), // aktif efekt numarası (1-14, null = yok)
    status: varchar("status", { length: 20 }).notNull().default("ok"), // ok | fault
    lastSeen: timestamp("last_seen", { withTimezone: true }),
    // Sürücü kimliği (binary 0x09 dali_identity: GTIN, seri no, sürüm, DT6);
    // açılışta ve her MQTT bağlantısında bir kez gelir (0022_dali_identity).
    identity: jsonb("identity"),
    identityAt: timestamp("identity_at", { withTimezone: true }),
    // Seri no değişince (sürücü değişti): önceki seri no + değişim anı.
    previousSerial: varchar("previous_serial", { length: 30 }),
    driverChangedAt: timestamp("driver_changed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    unique("uq_fixtures_device_channel").on(t.deviceId, t.channel),
    index("idx_fixtures_device_id").on(t.deviceId),
  ],
);

export const deviceStatus = pgTable(
  "device_status",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    deviceId: varchar("device_id", { length: 100 }).notNull(), // MAC
    // Yeni veri payload alanları (Meven:<MAC>/data)
    brightness: integer("brightness"),
    relayStatus: varchar("relay_status", { length: 8 }), // on | off
    temperature: integer("temperature"),
    rssi: integer("rssi"),
    status: varchar("status", { length: 20 }), // ok | error
    // Eski alanlar (geri uyum; veri payload'ında artık yok)
    action: varchar("action", { length: 20 }),
    value: integer("value"),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    index("idx_device_status_device_id").on(t.deviceId),
    index("idx_device_status_recorded_at").on(t.recordedAt.desc()),
  ],
);

/**
 * D4i periyodik raporu (`{"type":"d4i_periodic", ...}`) — DALI adresi (lamba)
 * başına bir satır, append-only geçmiş. Sık okunan/grafiğe girecek büyüklükler
 * ayrı sütunda; sürücü ve LED'in tüm arıza sayaçları dahil ham `d4i` bloğu
 * `raw` içinde saklanır (kontrat büyüdükçe migration gerekmesin diye).
 *
 * Not: cihaz ~30 sn'de bir kanal başına yayın yapar; uzun vadede saklama
 * politikası (örn. 90 günden eskiyi sil) gerekecek.
 */
export const d4iTelemetry = pgTable(
  "d4i_telemetry",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    deviceId: varchar("device_id", { length: 100 }).notNull(), // MAC (topic'ten)
    channel: integer("channel").notNull(), // payload'daki `address`
    online: boolean("online"),
    d4iSupported: boolean("d4i_supported").notNull().default(false),
    // DALI durum bloğu
    statusByte: integer("status_byte"),
    actualLevel: integer("actual_level"), // 0-254 arc level
    minLevel: integer("min_level"),
    maxLevel: integer("max_level"),
    physicalMinLevel: integer("physical_min_level"),
    lampFailure: boolean("lamp_failure"),
    lampPowerOn: boolean("lamp_power_on"),
    controlGearPresent: boolean("control_gear_present"),
    // D4i başlık metrikleri
    energyWh: doublePrecision("energy_wh"),
    powerW: doublePrecision("power_w"),
    driverTemperatureC: integer("driver_temperature_c"),
    driverVoltageV: integer("driver_voltage_v"),
    driverOperatingTimeS: integer("driver_operating_time_s"),
    ledTemperatureC: integer("led_temperature_c"),
    ledVoltageV: doublePrecision("led_voltage_v"),
    ledCurrentA: doublePrecision("led_current_a"),
    // Ham `d4i` bloğunun tamamı (sürücü/LED arıza sayaçları vb.)
    raw: jsonb("raw"),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    index("idx_d4i_telemetry_device_channel").on(t.deviceId, t.channel),
    index("idx_d4i_telemetry_recorded_at").on(t.recordedAt.desc()),
    // Admin "Kayıtlar": cihazın son N raporu (kanal fark etmeksizin).
    index("idx_d4i_telemetry_device_recorded").on(t.deviceId, t.recordedAt.desc()),
  ],
);

/**
 * Health geçmişi — her `/health` mesajı (Thread/RF bloğu dahil) bir satır.
 * `devices.health` yalnızca son mesajı tutar; bu tablo admin'in "Kayıtlar"
 * sekmesi ve indirme içindir. Yalnızca kayıtlı cihazlar yazılır, 90 günden
 * eskiler `lib/retention.ts` ile silinir (müşteriye gösterilmez).
 */
export const deviceHealthLog = pgTable(
  "device_health_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    deviceId: varchar("device_id", { length: 100 }).notNull(), // MAC
    health: jsonb("health").$type<Record<string, unknown>>().notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_device_health_log_device_recorded").on(t.deviceId, t.recordedAt.desc()),
    index("idx_device_health_log_recorded_at").on(t.recordedAt),
  ],
);

/**
 * Arıza geçmişi — bir arızanın BAŞLANGICI ve ÇÖZÜLDÜĞÜ an, epizot başına tek
 * satır. `d4i_telemetry` her raporu (kanal başına ~30 sn) sakladığı için arıza
 * geçmişi oradan türetilemez: 7 günlük geçmiş bile yüz binlerce satır tarar.
 * Bu tabloya yalnızca DURUM DEĞİŞİMİNDE yazılır (bkz. lib/faultLog.ts).
 *
 * `resolved_at IS NULL` → arıza hâlâ sürüyor. Kod kataloğu: lib/faults.ts.
 */
export const faultEvents = pgTable(
  "fault_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    deviceId: varchar("device_id", { length: 100 }).notNull(), // MAC
    // DALI adresi (lamba). NULL = cihaz seviyesi arıza (komut hatası).
    channel: integer("channel"),
    code: varchar("code", { length: 60 }).notNull(), // "lamp_failure", "driver.thermal_shutdown", "command.channel-not-found"…
    detail: varchar("detail", { length: 300 }), // ham hata metni (komut hatası) vb.
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [
    index("idx_fault_events_device_started").on(t.deviceId, t.startedAt.desc()),
    // Açık arızaları çözmek için: her raporda (deviceId, channel, resolvedAt IS NULL) sorgulanır.
    index("idx_fault_events_open").on(t.deviceId, t.channel, t.resolvedAt),
  ],
);

export const commands = pgTable("commands", {
  id: uuid("id").primaryKey().defaultRandom(),
  requestId: uuid("request_id").notNull().unique(), // idempotency
  targetType: varchar("target_type", { length: 20 }).notNull(), // zone | group | device | customer | all
  targetId: varchar("target_id", { length: 100 }).notNull(),
  // Komutu veren kullanıcı ve komutun verildiği müşteri ("all" için NULL).
  userId: uuid("user_id"),
  customerId: uuid("customer_id"),
  channel: integer("channel"), // hedef DALI kanal (lamba) no; null = tüm cihaz
  action: varchar("action", { length: 20 }).notNull(),
  value: integer("value"),
  status: varchar("status", { length: 20 }).notNull().default("pending"), // pending | delivered | failed
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }),
});

/**
 * Zamanlanmış komut. Sunucudaki zamanlayıcı (`lib/scheduler.ts`) `next_run_at`
 * geldiğinde `target`'a komutu yayınlar. `target` istemcideki `planTargets`'ın
 * çıktısıdır: bütün cihazları seçili bölge `zones`'ta durur, böylece bölgeye
 * sonradan eklenen cihaz da komutu alır. Saatler Türkiye saatidir
 * (`lib/scheduleTime.ts`).
 */
export const schedules = pgTable(
  "schedules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    customerId: uuid("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 100 }),
    enabled: boolean("enabled").notNull().default(true),
    action: varchar("action", { length: 20 }).notNull(), // on | off | dim | efekt | stop_fx
    value: integer("value"), // on (isteğe bağlı şiddet) / dim
    effectNumber: integer("effect_number"),
    effectText: varchar("effect_text", { length: 32 }),
    target: jsonb("target").$type<ScheduleTarget>().notNull(),
    timeKind: varchar("time_kind", { length: 10 }).notNull(), // fixed | sunset | sunrise
    timeMinutes: integer("time_minutes"), // fixed: 0-1439, gece yarısından dakika
    offsetMinutes: integer("offset_minutes").notNull().default(0), // sunset/sunrise farkı
    repeat: varchar("repeat", { length: 10 }).notNull(), // once | weekly
    runDate: varchar("run_date", { length: 10 }), // once: YYYY-MM-DD (yerel)
    weekdays: integer("weekdays"), // weekly: bit maskesi, Pzt=1 … Paz=64
    nextRunAt: timestamp("next_run_at", { withTimezone: true }), // null = bitti
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    lastResult: jsonb("last_result").$type<ScheduleResult>(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    index("idx_schedules_customer_id").on(t.customerId),
    index("idx_schedules_next_run_at").on(t.nextRunAt),
  ],
);

/**
 * Google Maps kullanım sayacı: gün (UTC) başına kurulan Google haritası sayısı.
 * Ücretsiz kotayı aşmamak için `lib/mapUsage.ts` bu sayaca bakar; sınır dolunca
 * harita OpenStreetMap'e (MapLibre) düşer. Tüm müşteriler için ortaktır —
 * Google anahtar başına faturalar.
 */
export const mapUsage = pgTable("map_usage", {
  day: varchar("day", { length: 10 }).primaryKey(), // YYYY-MM-DD (UTC)
  googleLoads: integer("google_loads").notNull().default(0),
  /** Google Routes API istekleri (yol tarifi, `lib/googleRoutes.ts`). */
  routeRequests: integer("route_requests").notNull().default(0),
  /** Google Geocoding API istekleri (yol tarifinde adres başlangıcı). */
  geocodeRequests: integer("geocode_requests").notNull().default(0),
  /** Google Places API (New) istekleri: adres önerisi + seçilen yerin konumu. */
  placesRequests: integer("places_requests").notNull().default(0),
});

export type CustomerRow = typeof customers.$inferSelect;
export type UserRow = typeof users.$inferSelect;
export type AuthSessionRow = typeof authSessions.$inferSelect;
export type AuditLogRow = typeof auditLog.$inferSelect;
export type ZoneRow = typeof zones.$inferSelect;
export type DeviceRow = typeof devices.$inferSelect;
export type PoleRow = typeof poles.$inferSelect;
export type GatewayRow = typeof gateways.$inferSelect;
export type FixtureRow = typeof fixtures.$inferSelect;
export type DeviceStatusRow = typeof deviceStatus.$inferSelect;
export type D4iTelemetryRow = typeof d4iTelemetry.$inferSelect;
export type FaultEventRow = typeof faultEvents.$inferSelect;
export type CommandRow = typeof commands.$inferSelect;
export type ScheduleRow = typeof schedules.$inferSelect;
export type ZoneGroupRow = typeof zoneGroups.$inferSelect;
export type DeviceZoneSyncRow = typeof deviceZoneSync.$inferSelect;

/**
 * Sürücü ürün kataloğu: GTIN → marka/model. Admin elle girer (DALI Alliance
 * ürün veritabanına otomatik erişim robots.txt ve kullanım şartlarıyla
 * yasak; panel kullanıcıya yalnızca bağlantı verir). Ürün bilgisi herkese
 * açık veri olduğu için müşteriden bağımsız, tek tablo (0022_dali_identity).
 */
export const daliProducts = pgTable("dali_products", {
  gtin: varchar("gtin", { length: 20 }).primaryKey(),
  brand: varchar("brand", { length: 100 }).notNull(),
  model: varchar("model", { length: 150 }).notNull(),
  partNumber: varchar("part_number", { length: 60 }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: uuid("updated_by"),
});
