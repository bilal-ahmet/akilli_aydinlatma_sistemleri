/**
 * Admin "Sistem tanılama": protokol ve bölge senkronu özetlerinden sorun listesi
 * (saf). Sayfa üstündeki uyarı bandı ve iki kart aynı kuralı kullanır.
 *
 * - alarm: veri kaybı var (cihazın paketleri işlenmiyor) — kırmızı.
 * - warn: dikkat gerektiren ama veri kaybı olmayan durum — sarı.
 * Bilgi amaçlı durumlar (yanıtsız cihaz HELLO'da sürer, LoRa paketi…) sorun sayılmaz.
 */
import type { BinProtoSnapshot } from "@/lib/binUplink";
import type { ZoneSyncSnapshot } from "@/lib/zoneSync/engine";
import { binOutcomeLabel } from "@/lib/binproto/outcomes";
import { formatMac } from "@/lib/mac";

export type DiagnosticLevel = "alarm" | "warn";

export interface DiagnosticIssue {
  level: DiagnosticLevel;
  area: "protocol" | "zone_sync";
  text: string;
}

const who = (mac: string, label: string | null) => `${formatMac(mac)}${label ? ` (${label})` : ""}`;

export function protocolIssues(bin: BinProtoSnapshot | null): DiagnosticIssue[] {
  if (!bin) return [];
  const out: DiagnosticIssue[] = [];
  if (bin.alarm) {
    out.push({
      level: "alarm",
      area: "protocol",
      text: `Alan tablosu uyuşmazlığı: ${who(bin.alarm.mac, bin.alarm.label)} — ${binOutcomeLabel(
        bin.alarm.outcome,
      )}. Firmware tabloda olmayan bir alan gönderiyor; tablo güncellenene kadar bu paketler işlenmez.`,
    });
  }
  if (bin.jsonRejected.length > 0) {
    out.push({
      level: "alarm",
      area: "protocol",
      text: `${bin.jsonRejected.length} cihaz eski firmware ile JSON gönderiyor; verisi işlenmiyor ve komut alamıyor.`,
    });
  }
  if (bin.corruptRecent > 0) {
    out.push({
      level: "warn",
      area: "protocol",
      text: `Son 24 saatte ${bin.corruptRecent} bozuk paket alındı (CRC, kısa ya da yarıda kesilmiş).`,
    });
  }
  return out;
}

export function zoneSyncIssues(zone: ZoneSyncSnapshot | null): DiagnosticIssue[] {
  if (!zone) return [];
  const out: DiagnosticIssue[] = [];
  const errors = zone.counts.error ?? 0;
  if (errors > 0) {
    out.push({
      level: "warn",
      area: "zone_sync",
      text: `${errors} cihaza bölge bilgisi uygulanamadı.`,
    });
  }
  if (zone.invalidSlugs.length > 0) {
    out.push({
      level: "warn",
      area: "zone_sync",
      text: `${zone.invalidSlugs.length} bölge / alt grup adı (slug) cihaza gönderilemiyor (kural dışı).`,
    });
  }
  return out;
}

export function diagnosticsIssues(
  bin: BinProtoSnapshot | null,
  zone: ZoneSyncSnapshot | null,
): DiagnosticIssue[] {
  return [...protocolIssues(bin), ...zoneSyncIssues(zone)];
}

/** Bir sorun listesinin en ağır düzeyi; sorun yoksa null. */
export function worstLevel(issues: readonly DiagnosticIssue[]): DiagnosticLevel | null {
  if (issues.some((i) => i.level === "alarm")) return "alarm";
  return issues.length > 0 ? "warn" : null;
}
