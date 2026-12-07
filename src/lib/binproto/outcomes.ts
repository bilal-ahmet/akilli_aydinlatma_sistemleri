/**
 * Binary uplink alım sonucu (lib/binUplink.ts `BinOutcome`) → okunur Türkçe
 * etiket. Admin "Sistem tanılama" kartı ve cihaz Bakım sekmesinin "Protokol"
 * satırı aynı katalogu kullanır. Saf modül (istemci de import eder).
 */

const OUTCOME_LABELS: Record<string, string> = {
  accepted: "işlendi",
  FIELD: "tanımsız alan (alan tablosunda yok)",
  MISSING_FIELD: "zorunlu alan eksik",
  CRC: "CRC hatası (bozuk paket)",
  TOO_SHORT: "paket çok kısa",
  VERSION: "bilinmeyen protokol sürümü",
  TRUNCATED: "paket yarıda kesilmiş",
  NO_TYPE: "mesaj tipi yok",
  UNKNOWN_TYPE: "bilinmeyen mesaj tipi",
  LORA: "LoRa paketi (henüz desteklenmiyor)",
  GATEWAY: "ağ geçidi kimliğinden lamba paketi",
};

export function binOutcomeLabel(outcome: string): string {
  return OUTCOME_LABELS[outcome] ?? outcome;
}

/** Alan tablosu uyuşmazlığı: firmware backend'in bilmediği bir tablo kullanıyor. */
export function isAlarmOutcome(outcome: string): boolean {
  return outcome === "FIELD" || outcome === "MISSING_FIELD";
}

/** Bilgi amaçlı sonuçlar (hata değil): sayaçta gösterilir, uyarı üretmez. */
export function isBenignOutcome(outcome: string): boolean {
  return outcome === "accepted" || outcome === "LORA" || outcome === "UNKNOWN_TYPE";
}
