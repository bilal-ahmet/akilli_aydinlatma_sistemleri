/**
 * Sürücü kimliği (binary 0x09 dali_identity) — saf modül, istemci ve sunucu.
 *
 * - GTIN ürünü tanımlar (model); seri no tek sürücüyü. Seri no değişirse
 *   sürücü değişmiştir.
 * - Marka/model için DALI Alliance ürün veritabanı kaynaktır, ama sitenin
 *   `/products` yoluna otomatik erişim yasaktır (robots.txt + kullanım
 *   şartları). Bu yüzden sunucu siteyi çekmez: kullanıcıya bağlantı verilir,
 *   marka/model admin'in elle girdiği yerel katalogdan (`dali_products`) gelir.
 * - DT6 bit anlamları IEC 62386-207'den; yalnızca admin'e (teknik) gösterilir.
 */
import type { DaliProductInfo, Dt6Info, FixtureIdentity } from "@/app/_lib/types";

/** DALI Alliance ürün veritabanında GTIN araması (kullanıcının açacağı bağlantı). */
export function daliAllianceUrl(gtin: string): string {
  return `https://www.dali-alliance.org/products?gtin=${encodeURIComponent(gtin)}`;
}

/** GTIN-8/12/13/14 → yalnızca rakam, 8-14 hane. */
export const GTIN_RE = /^\d{8,14}$/;

type BitTable = ReadonlyArray<readonly [bit: number, label: string]>;

/** QUERY GEAR TYPE */
export const DT6_GEAR_TYPE: BitTable = [
  [0, "dahili LED güç kaynağı"],
  [1, "dahili LED modülü"],
  [2, "AC besleme"],
  [3, "DC besleme"],
];

/** QUERY POSSIBLE OPERATING MODES */
export const DT6_POSSIBLE_MODES: BitTable = [
  [0, "PWM"],
  [1, "AM"],
  [2, "akım kontrollü çıkış"],
  [3, "yüksek akım darbe"],
];

/** QUERY OPERATING MODE (etkin mod) */
export const DT6_OPERATING_MODE: BitTable = [
  [0, "PWM"],
  [1, "AM"],
  [2, "akım kontrollü çıkış"],
  [3, "yüksek akım darbe"],
  [4, "logaritmik olmayan kısma eğrisi"],
];

/** QUERY FEATURES */
export const DT6_FEATURES: BitTable = [
  [0, "kısa devre algılama"],
  [1, "açık devre algılama"],
  [2, "yük azalması algılama"],
  [3, "yük artışı algılama"],
  [4, "akım koruması"],
  [5, "termal kapanma"],
  [6, "termal aşırı yükte ışık azaltma"],
  [7, "fiziksel seçim"],
];

/** Bit maskesindeki etkin bitlerin etiketleri (tanımsız bit "bit N" olarak). */
export function dt6Flags(mask: number | null, table: BitTable): string[] | null {
  if (mask === null) return null;
  const labels: string[] = [];
  for (let bit = 0; bit < 8; bit++) {
    if (!(mask & (1 << bit))) continue;
    labels.push(table.find(([b]) => b === bit)?.[1] ?? `bit ${bit}`);
  }
  return labels;
}

/** Maske + etiketler: "0x63 — kısa devre algılama · açık devre algılama". */
export function dt6MaskText(mask: number | null, table: BitTable): string | null {
  const flags = dt6Flags(mask, table);
  if (mask === null || flags === null) return null;
  const hex = `0x${mask.toString(16).toUpperCase().padStart(2, "0")}`;
  return `${hex} — ${flags.length > 0 ? flags.join(" · ") : "yok"}`;
}

/** QUERY DIMMING CURVE: 0 standart (logaritmik), 1 doğrusal. */
export function dimmingCurveText(v: number | null): string | null {
  if (v === null) return null;
  return v === 0 ? "standart (logaritmik)" : v === 1 ? "doğrusal" : `bilinmeyen (${v})`;
}

/** Hızlı geçiş süresi: 0 kapalı, n × 25 ms. */
export function fastFadeText(v: number | null): string | null {
  if (v === null) return null;
  return v === 0 ? "kapalı" : `${v * 25} ms`;
}

// ── Sunucu: DB satırından API şekline ────────────────────────

type Json = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" && v ? v : null);
const int = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** `fixtures.identity` (handleIdentity'nin yazdığı) + katalog → `FixtureIdentity`. */
export function toFixtureIdentity(
  row: {
    identity: unknown;
    identityAt: Date | null;
    previousSerial: string | null;
    driverChangedAt: Date | null;
  },
  product: DaliProductInfo | null,
): FixtureIdentity | null {
  const id = row.identity as Json | null;
  if (!id || typeof id !== "object") return null;
  const dt6 = id.dt6 as Json | null;
  const dt6Info: Dt6Info | null =
    dt6 && typeof dt6 === "object"
      ? {
          extendedVersion: int(dt6.extended_version),
          gearType: int(dt6.gear_type),
          dimmingCurve: int(dt6.dimming_curve),
          possibleOperatingModes: int(dt6.possible_operating_modes),
          operatingMode: int(dt6.operating_mode),
          features: int(dt6.features),
          fastFadeTime: int(dt6.fast_fade_time),
          minFastFadeTime: int(dt6.min_fast_fade_time),
        }
      : null;
  return {
    gtin: str(id.gtin),
    serial: str(id.serial),
    fw: str(id.fw),
    hw: str(id.hw),
    lastBank: int(id.last_bank),
    dt6: dt6Info,
    readAt: row.identityAt ? row.identityAt.toISOString() : null,
    previousSerial: row.previousSerial,
    driverChangedAt: row.driverChangedAt ? row.driverChangedAt.toISOString() : null,
    product,
  };
}
