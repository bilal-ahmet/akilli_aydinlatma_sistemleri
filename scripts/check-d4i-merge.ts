/**
 * Kısmi d4i_periodic birleştirmesinin (lib/d4iMerge.ts) saf kontrolü.
 * Sunucu/DB gerekmez:  npm run check:d4imerge
 *
 * Paketler sahadaki cihazın (D4:05:92:A8:3D:3C, 10/12/2026) gerçek
 * raporlarından kısaltıldı: tam rapor → arıza başı (durum 5 + driver) →
 * arıza sonu (yalnızca durum 12).
 */
import {
  carriedFaultFilter,
  foldRows,
  isFullReport,
  mergeD4i,
  statusClearsFaults,
} from "../src/lib/d4iMerge";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures += 1;
}

type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const nullStatus = (status: number) => ({
  status,
  max_level: null,
  min_level: null,
  actual_level: null,
  lamp_failure: null,
  lamp_power_on: null,
  physical_min_level: null,
  control_gear_present: null,
});

const driver = (gf: number, pl: number, temp: number) => ({
  bank_version: 1,
  temperature_c: temp,
  input_voltage_v: 234,
  operating_time_s: 420227,
  general_failure: gf,
  general_failure_count: 253,
  general_failure_count_text: "253+",
  general_failure_count_saturated: true,
  power_limitation: pl,
  power_limitation_count: 253,
  thermal_derating: 0,
  thermal_shutdown: 0,
  overvoltage_failure: 0,
  undervoltage_failure: 0,
});

const FULL: J = {
  type: "d4i_periodic",
  address: 1,
  online: true,
  d4i_supported: true,
  status: {
    status: 4,
    max_level: 254,
    min_level: 170,
    actual_level: 254,
    lamp_failure: 0,
    lamp_power_on: 255,
    physical_min_level: 170,
    control_gear_present: 255,
  },
  d4i: {
    energy: { unit: "Wh", value: 3397.484 },
    power: { unit: "W", value: 49.26 },
    load_power: { unit: "W", value: 48.41 },
    driver: driver(0, 0, 51),
    led: { voltage_v: 68.9, current_a: 0.624, general_failure: 0, open_circuit: 0 },
    sample_state: "on",
    sample_coherent: true,
    bank_206_length: 33,
  },
};

const FAULT_START: J = {
  type: "d4i_periodic",
  address: 1,
  online: true,
  d4i_supported: true,
  status: nullStatus(5),
  d4i: { driver: driver(1, 1, 52), sample_state: "on", sample_coherent: true },
};

const statusOnly = (status: number): J => ({
  type: "d4i_periodic",
  address: 1,
  online: true,
  d4i_supported: true,
  status: nullStatus(status),
  d4i: { sample_state: "unknown", sample_coherent: null },
});

const at = (hms: string) => new Date(`2026-12-10T${hms}Z`);

// ── Temel yardımcılar ────────────────────────────────────────
check("tam rapor tanınır", isFullReport(FULL));
check("arıza başı tam değil", !isFullReport(FAULT_START));
check("durum 12 arıza bitlerini temizler", statusClearsFaults(statusOnly(12)));
check("durum 5 arıza bitini taşır", !statusClearsFaults(FAULT_START));
check("durum baytsız paket temizlemez", !statusClearsFaults({ online: true, status: { status: null } }));

// ── Tam → arıza başı → arıza sonu ────────────────────────────
{
  const f = foldRows([
    { raw: statusOnly(12), recordedAt: at("10:46:15") },
    { raw: FAULT_START, recordedAt: at("10:41:53") },
    { raw: FULL, recordedAt: at("10:41:19") },
  ]);
  const r = f.raw as J;
  check("arıza sonu: tam rapora ulaşıldı", f.complete);
  check("arıza sonu: filledFrom = tam rapor", f.filledFrom?.toISOString() === at("10:41:19").toISOString());
  check("arıza sonu: durum baytı yeni paketten", r.status.status === 12);
  check("arıza sonu: enerji tam rapordan", r.d4i.energy?.value === 3397.484);
  check("arıza sonu: yük gücü tam rapordan", r.d4i.load_power?.value === 48.41);
  check("arıza sonu: led tam rapordan", r.d4i.led?.voltage_v === 68.9);
  check("arıza sonu: driver arıza başından", r.d4i.driver?.temperature_c === 52);
  check("arıza sonu: driver bayrakları sıfırlandı", r.d4i.driver.general_failure === 0 && r.d4i.driver.power_limitation === 0);
  check("arıza sonu: sayaçlar korundu", r.d4i.driver.general_failure_count === 253 && r.d4i.driver.general_failure_count_text === "253+");
  check("arıza sonu: seviye taşındı (0x04 açık)", r.status.actual_level === 254);
  check("arıza sonu: lamp_power_on bayttan", r.status.lamp_power_on === 255);
  check("arıza sonu: lamp_failure bayttan", r.status.lamp_failure === 0);
  check("arıza sonu: min/max taşındı", r.status.min_level === 170 && r.status.max_level === 254);
  check("arıza sonu: örnekleme grubu tam rapordan", r.d4i.sample_state === "on" && r.d4i.sample_coherent === true);
}

// ── Arıza başı (kendisi) ─────────────────────────────────────
{
  const f = foldRows([
    { raw: FAULT_START, recordedAt: at("10:41:53") },
    { raw: FULL, recordedAt: at("10:41:19") },
  ]);
  const r = f.raw as J;
  check("arıza başı: driver bayrakları açık", r.d4i.driver.general_failure === 1);
  check("arıza başı: enerji tam rapordan", r.d4i.energy?.value === 3397.484);
}

// ── Arıza sürerken yalnızca durum 5 ──────────────────────────
{
  const f = foldRows([
    { raw: statusOnly(5), recordedAt: at("10:43:00") },
    { raw: FAULT_START, recordedAt: at("10:41:53") },
    { raw: FULL, recordedAt: at("10:41:19") },
  ]);
  const r = f.raw as J;
  check("durum 5: driver bayrakları taşındı", r.d4i.driver.general_failure === 1 && r.d4i.driver.power_limitation === 1);
  const keep = carriedFaultFilter(statusOnly(5));
  check("durum 5: driver.general_failure açık kalır", keep("driver.general_failure"));
  check("durum 5: led.* da korunur (blok yok)", keep("led.open_circuit"));
  check("durum 5: gear_failure korunmaz (bayttan hesaplanır)", !keep("gear_failure"));
}

// ── Lamba söndü: yalnızca durum 0 ────────────────────────────
{
  const f = foldRows([
    { raw: statusOnly(0), recordedAt: at("10:50:00") },
    { raw: FULL, recordedAt: at("10:41:19") },
  ]);
  const r = f.raw as J;
  check("durum 0: seviye 0", r.status.actual_level === 0);
  check("durum 0: lamp_power_on 0", r.status.lamp_power_on === 0);
  check("durum 0: güç tam rapordan", r.d4i.power?.value === 49.26);
}

// ── Seviyesi 0 iken yanma biti açık → seviye bilinmiyor ─────
{
  const off = { ...FULL, status: { ...FULL.status, status: 0, actual_level: 0, lamp_power_on: 0 } };
  const f = foldRows([
    { raw: statusOnly(4), recordedAt: at("10:50:00") },
    { raw: off, recordedAt: at("10:41:19") },
  ]);
  check("durum 4, önceki seviye 0: seviye null", (f.raw as J).status.actual_level === null);
}

// ── Arıza sonu filtresi ──────────────────────────────────────
{
  const keep = carriedFaultFilter(statusOnly(12));
  check("durum 12: driver.* kapanır", !keep("driver.general_failure"));
  check("durum 12: lamp_failure kapanır", !keep("lamp_failure"));
  const keepFull = carriedFaultFilter(FULL);
  check("tam rapor: hiçbir şey korunmaz", !keepFull("driver.general_failure") && !keepFull("led.open_circuit"));
  const keepNoByte = carriedFaultFilter({ online: true, status: nullStatus(0) as J, d4i: {} } as J);
  check("durum baytı 0 olan paket korumaz", !keepNoByte("driver.general_failure"));
  const noByte: J = { online: true, d4i_supported: true, status: { ...nullStatus(0), status: null }, d4i: {} };
  const keepAbsent = carriedFaultFilter(noByte);
  check("durum baytsız paket: driver.* ve lamp_failure korunur", keepAbsent("driver.general_failure") && keepAbsent("lamp_failure"));
  const keepOffline = carriedFaultFilter({ online: false, error: "no_response" });
  check("çevrimdışı: hiçbir şey korunmaz", !keepOffline("driver.general_failure") && !keepOffline("lamp_failure"));
}

// ── Çevrimdışı ───────────────────────────────────────────────
{
  const offline: J = { type: "d4i_periodic", address: 1, online: false, error: "no_response" };
  const f = foldRows([
    { raw: offline, recordedAt: at("10:50:00") },
    { raw: FULL, recordedAt: at("10:41:19") },
  ]);
  check("çevrimdışı en yeni: birleştirme yok", f.filledFrom === null && (f.raw as J).d4i === undefined);
  const g = foldRows([
    { raw: statusOnly(12), recordedAt: at("10:55:00") },
    { raw: offline, recordedAt: at("10:50:00") },
    { raw: FULL, recordedAt: at("10:41:19") },
  ]);
  check("aradaki çevrimdışı satır atlanır", (g.raw as J).d4i.energy?.value === 3397.484);
}

// ── Tam rapor en yeniyse dokunulmaz ─────────────────────────
{
  const f = foldRows([{ raw: FULL, recordedAt: at("10:41:19") }, { raw: FAULT_START, recordedAt: at("10:40:00") }]);
  check("tam rapor: filledFrom null", f.filledFrom === null && f.raw === FULL);
  const m = mergeD4i(FULL, FAULT_START) as J;
  check("mergeD4i: yeni tam rapor kazanır", m.d4i.driver.general_failure === 0 && m.status.actual_level === 254);
}

// ── Tam rapora ulaşılamayan zincir ──────────────────────────
{
  const f = foldRows([
    { raw: statusOnly(12), recordedAt: at("10:46:15") },
    { raw: FAULT_START, recordedAt: at("10:41:53") },
  ]);
  check("tam rapor yok: complete false", !f.complete);
  check("tam rapor yok: driver yine de taşındı", (f.raw as J).d4i.driver?.temperature_c === 52);
}

if (failures > 0) {
  console.error(`\n${failures} kontrol başarısız`);
  process.exit(1);
}
console.log("\nTüm kontroller geçti");
