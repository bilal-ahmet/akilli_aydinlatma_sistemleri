/**
 * Saf testler: DALI durum baytı, armatür bağlantısız nedeni, protokol ret
 * etiketleri ve admin "Sistem tanılama" sorun kuralları.
 *   npm run check:diagnostics
 */
import { daliStatusFlags } from "../src/lib/d4i";
import { faultDescription, offlineReasonText } from "../src/lib/faults";
import { binOutcomeLabel, isBenignOutcome } from "../src/lib/binproto/outcomes";
import { diagnosticsIssues, worstLevel } from "../src/app/admin/diagnostics";
import type { BinProtoSnapshot } from "../src/lib/binUplink";
import type { ZoneSyncSnapshot } from "../src/lib/zoneSync/engine";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "✓" : "✗"} ${name}${ok || !detail ? "" : ` — ${detail}`}`);
  if (!ok) failures++;
}

// ── DALI durum baytı ─────────────────────────────────────────
check("0x14 → ark gücü açık + fade", JSON.stringify(daliStatusFlags(0x14)) === JSON.stringify(["ark gücü açık", "fade sürüyor"]));
check("0 → bayrak yok", daliStatusFlags(0)?.length === 0);
check("255 (MASK) → bilinmiyor", daliStatusFlags(255) === null);
check("null → null", daliStatusFlags(null) === null);
check("0xC0 → kısa adres yok + güç kesintisi", daliStatusFlags(0xc0)?.length === 2);

// ── Bağlantısız nedeni ───────────────────────────────────────
check("no_response teknik", offlineReasonText("no_response", true) === "DALI yanıt yok (no_response)");
check("no_response sade", offlineReasonText("no_response", false) === "Haberleşme hattı yanıt vermiyor (bağlantı kopuk)");
check("tanınmayan neden ham döner", offlineReasonText("yeni_kod", false) === "yeni_kod");
check("neden yok → null", offlineReasonText(null) === null);
const withReason = faultDescription("offline", false, "bank0_unreadable")?.what ?? "";
check("offline açıklamasına neden eklenir", withReason.includes("Armatür bilgileri okunamıyor"), withReason);
check("detail'siz açıklama değişmez", faultDescription("offline", false)?.what === "Armatürden yanıt alınamıyor.");
check("başka kodda detail yok sayılır", faultDescription("lamp_failure", true, "x")?.what.includes("Neden") === false);

// ── Protokol ret etiketleri ─────────────────────────────────
check("FIELD etiketi", binOutcomeLabel("FIELD").startsWith("tanımsız alan"));
check("bilinmeyen sonuç ham", binOutcomeLabel("YENI") === "YENI");
check("LoRa hata değil", isBenignOutcome("LORA") && !isBenignOutcome("CRC"));

// ── Tanılama kuralları ───────────────────────────────────────
const bin = (over: Partial<BinProtoSnapshot> = {}): BinProtoSnapshot => ({
  since: "2026-12-07T00:00:00.000Z",
  counts: { accepted: 10 },
  alarm: null,
  corruptRecent: 0,
  devices: [],
  jsonRejected: [],
  recent: [],
  ...over,
});
const zone = (over: Partial<ZoneSyncSnapshot> = {}): ZoneSyncSnapshot => ({
  mode: "on",
  counts: { synced: 3 },
  inflight: 0,
  waiting: 0,
  devices: [],
  invalidSlugs: [],
  ...over,
});
check("sorun yok", worstLevel(diagnosticsIssues(bin(), zone())) === null);
check("veri yokken sorun yok", diagnosticsIssues(null, null).length === 0);
check(
  "alan tablosu alarmı → alarm",
  worstLevel(
    diagnosticsIssues(
      bin({ alarm: { mac: "A842E3123456", at: "2026-12-07T00:00:00.000Z", outcome: "FIELD", detail: "0xF1", label: "Meven" } }),
      zone(),
    ),
  ) === "alarm",
);
check(
  "JSON gönderen cihaz → alarm",
  worstLevel(
    diagnosticsIssues(
      bin({ jsonRejected: [{ mac: "A1", label: null, firstAt: "", lastAt: "", count: 2, topic: "data" }] }),
      null,
    ),
  ) === "alarm",
);
check("bozuk paket → uyarı", worstLevel(diagnosticsIssues(bin({ corruptRecent: 2 }), null)) === "warn");
check("senkron hatası → uyarı", worstLevel(diagnosticsIssues(null, zone({ counts: { error: 1 } }))) === "warn");
check(
  "yanıtsız cihaz sorun değil (HELLO'da sürer)",
  diagnosticsIssues(null, zone({ counts: { no_response: 4 } })).length === 0,
);
check(
  "kural dışı slug → uyarı",
  worstLevel(diagnosticsIssues(null, zone({ invalidSlugs: [{ slug: "x", kind: "zone", customer: null }] }))) === "warn",
);

console.log(failures ? `\n${failures} kontrol başarısız` : "\nHepsi geçti");
process.exit(failures ? 1 : 0);
