import type { ZoneSyncStatus } from "@/lib/zoneSync/plan";

/**
 * Bölge senkronu durum metinleri (sade + teknik) ve rozet rengi. Cihaz Bakım
 * sekmesi (`DeviceZoneSync`) ve admin "Sistem tanılama" kartı kullanır.
 */
export const ZONE_SYNC_STATUS_TEXT: Record<ZoneSyncStatus, { plain: string; technical: string; tone: string }> = {
  synced: { plain: "Uygulandı", technical: "Senkron", tone: "bg-ok-soft text-ok" },
  pending: { plain: "Gönderiliyor", technical: "Gönderiliyor (pending)", tone: "bg-accent-soft text-accent" },
  no_response: {
    plain: "Cihaz bağlandığında uygulanacak",
    technical: "Yanıtsız — HELLO'da sürecek",
    tone: "bg-accent-soft text-accent",
  },
  error: { plain: "Uygulanamadı", technical: "Hata", tone: "bg-danger/10 text-danger" },
  unsupported: {
    plain: "Cihaz yazılımı desteklemiyor",
    technical: "Firmware zone komutlarını tanımıyor (unsupported)",
    tone: "bg-panel text-muted",
  },
  unknown: { plain: "Henüz doğrulanmadı", technical: "Bilinmiyor (unknown)", tone: "bg-panel text-muted" },
};
