"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CommissionView, DeviceView } from "@/app/_lib/types";
import type { LiveEvent, MaintenanceAction, OtaStatus } from "@/types/lighting";
import { useLiveStatus } from "@/app/_lib/useLiveStatus";
import { useApi, usePanel } from "@/app/_lib/panel";
import { useNow } from "@/app/_lib/useNow";
import { formatDuration } from "@/app/_lib/format";
import { formatAgo } from "@/app/_lib/deviceHealth";
import { lampName } from "@/app/_lib/selection";
import { useReconcile } from "@/app/_lib/useReconcile";
import { binOutcomeLabel } from "@/lib/binproto/outcomes";
import type { BinProtoDeviceView } from "@/lib/binUplink";
import { describeDeviceError, type DeviceErrorInfo } from "@/lib/deviceErrors";
import { Modal } from "./Modal";
import { DeviceZoneSync } from "./DeviceZoneSync";

/**
 * Cihaz bakım komutları (firmware 1.0.9+) — cihaz panelinin "Bakım" sekmesi.
 *
 *  - Lambaları tara (`commission`): admin + manager. DALI hattını tarar,
 *    adressiz yeni lambalara kanal verir; ışık seviyesi değişmez. Bulunan
 *    lambalar ~30 sn içinde d4i_periodic raporlarıyla listeye düşer.
 *  - Güncellemeyi kontrol et (`ota_check`): yalnızca admin. Yeni sürüm varsa
 *    cihaz indirip yeniden başlar. İlerleme `/health` mesajından okunur
 *    (`ota.download_percent / download_bytes / download_total_bytes`, SSE ile canlı).
 *
 * Cihazın `"ok"` yanıtı işin bittiği değil, isteğin KABUL edildiği anlamına
 * gelir. Yanıt, komutla gönderilen `id` (requestId) ile bu butona bağlanır.
 */

/** Cihazdan bu kadar sürede yanıt gelmezse "yanıt vermedi" denir. */
const ACK_TIMEOUT_MS = 20_000;

type Phase =
  | { kind: "idle" }
  | { kind: "waiting"; requestId?: string }
  | { kind: "accepted" }
  | { kind: "rejected"; info: DeviceErrorInfo }
  | { kind: "failed"; message: string };

const OTA_STATE_LABEL: Record<string, string> = {
  idle: "Beklemede",
  waiting_network: "Ağ bekleniyor",
  checking: "Kontrol ediliyor",
  downloading: "İndiriliyor",
  verifying: "Doğrulanıyor",
  updated: "Güncellendi, yeniden başlıyor",
  failed: "Başarısız",
};

const OTA_RESULT_LABEL: Record<string, string> = {
  up_to_date: "Sürüm güncel",
  updated: "Güncellendi",
  blocked: "Engellendi",
  failed: "Başarısız",
};

/**
 * Son yeniden başlama sebebi. Binary protokol enum adını (`power_on`), eski
 * JSON firmware ESP-IDF adını (`ESP_RST_POWERON`) gönderir; ikisi de karşılanır.
 * Tanınmayan değer ham gösterilir.
 */
const RESET_REASON_LABEL: Record<string, string> = {
  unknown: "Bilinmiyor",
  power_on: "Güç verildi",
  external_pin: "Harici reset pini",
  software: "Yazılımla yeniden başlatıldı",
  panic: "Yazılım hatası (panic)",
  int_wdt: "Kesme watchdog'u",
  task_wdt: "Görev watchdog'u",
  wdt: "Watchdog",
  deep_sleep: "Derin uykudan uyandı",
  brownout: "Düşük besleme gerilimi (brownout)",
  sdio: "SDIO reset",
  usb: "USB reset",
  jtag: "JTAG reset",
  efuse: "eFuse hatası",
  power_glitch: "Güç dalgalanması",
  cpu_lockup: "CPU kilitlendi",
  ESP_RST_UNKNOWN: "Bilinmiyor",
  ESP_RST_POWERON: "Güç verildi",
  ESP_RST_EXT: "Harici reset pini",
  ESP_RST_SW: "Yazılımla yeniden başlatıldı",
  ESP_RST_PANIC: "Yazılım hatası (panic)",
  ESP_RST_INT_WDT: "Kesme watchdog'u",
  ESP_RST_TASK_WDT: "Görev watchdog'u",
  ESP_RST_WDT: "Watchdog",
  ESP_RST_DEEPSLEEP: "Derin uykudan uyandı",
  ESP_RST_BROWNOUT: "Düşük besleme gerilimi (brownout)",
};

function stateTone(state: string | null | undefined): string {
  if (state === "updated" || state === "up_to_date") return "bg-ok-soft text-ok";
  if (state === "failed" || state === "blocked") return "bg-danger-soft text-danger";
  if (state === "checking" || state === "downloading" || state === "verifying") {
    return "bg-accent-soft text-accent";
  }
  return "bg-panel text-muted";
}

const kbFmt = new Intl.NumberFormat("tr-TR", { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const kb = (bytes: number) => `${kbFmt.format(bytes / 1024)} KB`;

/** İndirme ilerlemesinin iki ucu: hız / kalan süre bu ikisinden hesaplanır. */
type DownloadSample = { bytes: number; at: number };

/**
 * OTA indirme ilerlemesi: çubuk, yüzde, inen / toplam boyut. Hız ve kalan süre
 * bu indirmede görülen ilk ve son sağlık mesajından tahmin edilir (en az iki
 * ölçüm). Doğrulama aşamasında çubuk dolu gösterilir.
 */
function DownloadProgress({
  ota,
  first,
  last,
}: {
  ota: OtaStatus;
  first: DownloadSample | null;
  last: DownloadSample | null;
}) {
  const total = ota.download_total_bytes ?? null;
  const bytes = ota.download_bytes ?? null;
  const verifying = ota.state === "verifying";
  const rawPct =
    ota.download_percent ?? (bytes !== null && total ? (bytes / total) * 100 : null);
  const pct = verifying ? 100 : rawPct === null ? null : Math.max(0, Math.min(100, rawPct));

  let rate: number | null = null; // bayt/sn
  if (first && last && last.at > first.at && last.bytes > first.bytes) {
    rate = (last.bytes - first.bytes) / ((last.at - first.at) / 1000);
  }
  const remainingMs =
    !verifying && rate && total !== null && bytes !== null && total > bytes
      ? ((total - bytes) / rate) * 1000
      : null;

  return (
    <div className="flex flex-col gap-1.5">
      <div
        role="progressbar"
        aria-label="İndirme ilerlemesi"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct === null ? undefined : Math.round(pct)}
        className="h-2 overflow-hidden rounded-full bg-track"
      >
        <div
          className={`h-full rounded-full transition-[width] duration-700 ${verifying ? "bg-ok" : "bg-accent"} ${
            pct === null ? "w-1/3 animate-pulse" : ""
          }`}
          style={pct === null ? undefined : { width: `${pct}%` }}
        />
      </div>
      <p className="flex flex-wrap items-baseline gap-x-2 text-ink-2">
        {pct !== null ? <span className="font-semibold text-text tabular-nums">%{Math.floor(pct)}</span> : null}
        {bytes !== null && total ? (
          <span className="tabular-nums">
            {kb(bytes)} / {kb(total)}
          </span>
        ) : null}
        {verifying ? <span className="text-xs text-muted">İndirme tamamlandı, doğrulanıyor</span> : null}
        {rate ? <span className="text-xs text-muted tabular-nums">≈ {kb(rate)}/sn</span> : null}
        {remainingMs !== null ? (
          <span className="text-xs text-muted">· yaklaşık {formatDuration(remainingMs)} kaldı</span>
        ) : null}
      </p>
    </div>
  );
}

const COMMISSION_TRIGGER_LABEL: Record<string, { technical: string; plain: string }> = {
  boot: { technical: "cihaz açılışı (boot)", plain: "cihaz açılışında" },
  mqtt: { technical: "panel isteği (mqtt)", plain: "panelden istendi" },
  auto: { technical: "otomatik (auto)", plain: "otomatik" },
  unknown: { technical: "bilinmiyor", plain: "" },
};

/**
 * Son DALI taraması sonucu. Müşteri: kaç armatür bulundu + adları. Admin ek
 * olarak kanal numaraları, tekrar kontrol edilenler, tetikleyici, süre ve RX
 * boşta seviyesi (DALI hattı boşta gerilim seviyesi) görür.
 */
function CommissionSummary({
  result,
  lamps,
  technical,
  now,
}: {
  result: CommissionView;
  lamps: DeviceView["lamps"];
  technical: boolean;
  now: number | null;
}) {
  const addresses = result.addresses ?? [];
  const count = result.count ?? addresses.length;
  const nameOf = (ch: number) => {
    const lamp = lamps.find((l) => l.channel === ch);
    return lamp ? lampName(lamp) : `Armatür ${ch}`;
  };
  const trigger = result.trigger ? COMMISSION_TRIGGER_LABEL[result.trigger] : undefined;
  const triggerText = technical ? (trigger?.technical ?? result.trigger) : trigger?.plain;
  const rechecked = result.rechecked ?? [];

  return (
    <div className="mt-3 rounded-lg border border-border bg-panel px-3 py-2.5 text-sm">
      <p className="flex flex-wrap items-baseline gap-x-2">
        <span className="font-semibold text-text">Son tarama</span>
        <span className="text-xs text-muted">
          {formatAgo(result.at, now)}
          {triggerText ? ` · ${triggerText}` : ""}
        </span>
      </p>
      <p className="mt-1 text-ink-2">
        {count === 0
          ? "Armatür bulunamadı."
          : `${count} armatür bulundu${
              addresses.length > 0 ? `: ${addresses.map((ch) => (technical ? `ch${ch}` : nameOf(ch))).join(", ")}` : "."
            }`}
      </p>
      {technical ? (
        <p className="mt-1 font-mono text-xs text-muted">
          {[
            rechecked.length > 0 ? `tekrar kontrol: ${rechecked.map((ch) => `ch${ch}`).join(", ")}` : null,
            typeof result.duration_ms === "number" ? `süre ${formatDuration(result.duration_ms)}` : null,
            typeof result.rx_idle_level === "number"
              ? `RX boşta seviyesi ${result.rx_idle_level}${result.rx_idle_changed ? " (değişti)" : ""}`
              : null,
          ]
            .filter(Boolean)
            .join(" · ") || "—"}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Cihazın binary protokol durumu (admin): paketleri işleniyor mu, son paket
 * neden reddedildi, eski (JSON) firmware mi. Reddedilen paketin cihazı panelde
 * yalnızca "bağlantısız" görünür; nedeni burada okunur.
 */
function ProtocolStatus({ view, now }: { view: BinProtoDeviceView | null; now: number | null }) {
  if (!view) return <span className="text-muted">—</span>;
  const { device: d, jsonRejected: j } = view;
  if (j) {
    return (
      <span className="text-danger">
        Eski firmware: JSON gönderiyor, işlenmiyor
        <span className="ml-2 text-xs text-muted">
          son mesaj {formatAgo(j.lastAt, now)} · {j.count} mesaj · /{j.topic}
        </span>
      </span>
    );
  }
  if (!d) {
    return (
      <span className="text-muted">Sunucu açılışından ({formatAgo(view.since, now)}) beri paket gelmedi</span>
    );
  }
  const rejectedLast =
    d.lastReject !== null && (d.lastValidAt === null || Date.parse(d.lastReject.at) >= Date.parse(d.lastValidAt));
  if (rejectedLast && d.lastReject) {
    return (
      <span className="flex flex-col gap-0.5">
        <span className="text-danger">
          Son paket reddedildi: {binOutcomeLabel(d.lastReject.outcome)}
          <span className="ml-2 text-xs text-muted">{formatAgo(d.lastReject.at, now)}</span>
        </span>
        <span className="font-mono text-xs break-words text-muted">{d.lastReject.detail}</span>
      </span>
    );
  }
  return (
    <span className="text-ink-2">
      Son geçerli paket {formatAgo(d.lastValidAt, now)}
      <span className="ml-2 text-xs text-muted">
        {d.frames.toLocaleString("tr-TR")} paket
        {d.lastReject
          ? ` · son ret: ${binOutcomeLabel(d.lastReject.outcome)}, ${formatAgo(d.lastReject.at, now)}`
          : ""}
      </span>
    </span>
  );
}

type HealthState = {
  firmwareVersion: string | null;
  resetReason: string | null;
  ota: OtaStatus | null;
  healthAt: string | null;
};

export function DeviceMaintenance({
  device,
  onScanAccepted,
}: {
  device: DeviceView;
  /** Tarama kabul edildi — üst bileşen lamba listesini tazelemeye hazırlanır. */
  onScanAccepted: () => void;
}) {
  const deviceId = device.deviceId;
  const api = useApi();
  const { role, technical } = usePanel();
  const canScan = role === "admin" || role === "manager";
  const canOta = role === "admin";

  const [phases, setPhases] = useState<Record<MaintenanceAction, Phase>>({
    commission: { kind: "idle" },
    ota_check: { kind: "idle" },
  });
  const [confirmOta, setConfirmOta] = useState(false);

  const [health, setHealth] = useState<HealthState>({
    firmwareVersion: device.firmwareVersion,
    resetReason: device.resetReason,
    ota: device.ota,
    healthAt: device.healthAt,
  });
  // Son tarama: sekme açılınca bir kez istenir, sonrası SSE (kind:"commission").
  const [commission, setCommission] = useState<CommissionView | null>(null);
  useEffect(() => {
    if (!canScan) return;
    let cancelled = false;
    fetch(api(`/api/devices/${deviceId}/commission`))
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        // SSE'den daha yeni bir sonuç geldiyse ezme.
        if (!cancelled && j?.data) setCommission((c) => c ?? (j.data as CommissionView));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [api, canScan, deviceId]);
  const [protocol, setProtocol] = useState<BinProtoDeviceView | null>(null);
  // Protokol durumu yalnızca admin'e (uç authorizeAdmin); 30 sn'de bir + sekme öne gelince.
  const loadProtocol = useCallback(() => {
    if (!canOta) return;
    fetch(`/api/admin/devices/${deviceId}/protocol`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (j?.data) setProtocol(j.data as BinProtoDeviceView);
      })
      .catch(() => {});
  }, [canOta, deviceId]);
  useEffect(() => {
    loadProtocol();
  }, [loadProtocol]);
  useReconcile(loadProtocol);
  // OTA isteği kabul edildiğinde cihazın sürümü — değişirse güncelleme bitti.
  const [otaFrom, setOtaFrom] = useState<string | null>(null);
  // Bu indirmenin ilk ve son ölçümü (hız / kalan süre). Bayt geri giderse ya da
  // toplam değişirse yeni indirme sayılır.
  const [dl, setDl] = useState<{ total: number | null; first: DownloadSample; last: DownloadSample } | null>(null);

  const timers = useRef<Map<MaintenanceAction, ReturnType<typeof setTimeout>>>(new Map());
  // POST yanıtı dönmeden gelen cihaz yanıtları (MQTT, HTTP'den hızlı olabilir).
  const early = useRef<Map<string, LiveEvent>>(new Map());

  useEffect(() => {
    const t = timers.current;
    return () => t.forEach(clearTimeout);
  }, []);

  const setPhase = useCallback((action: MaintenanceAction, phase: Phase) => {
    setPhases((p) => ({ ...p, [action]: phase }));
    if (phase.kind !== "waiting") {
      clearTimeout(timers.current.get(action));
      timers.current.delete(action);
    }
  }, []);

  const applyAck = useCallback(
    (action: MaintenanceAction, e: LiveEvent) => {
      if (e.status === "ok") {
        setPhase(action, { kind: "accepted" });
        if (action === "commission") onScanAccepted();
        if (action === "ota_check") setOtaFrom(health.firmwareVersion ?? "");
      } else {
        setPhase(action, {
          kind: "rejected",
          info: describeDeviceError(e.error ?? "", { technical }),
        });
      }
    },
    [setPhase, onScanAccepted, technical, health.firmwareVersion],
  );

  const onLive = useCallback(
    (e: LiveEvent) => {
      if (e.deviceId !== deviceId) return;
      if (e.kind === "commission") {
        if (e.commission) setCommission({ ...e.commission, at: e.at });
        // Sonuç geldi: "tarama başladı" yerine sonuç bloğu görünür.
        if (phases.commission.kind === "accepted") setPhase("commission", { kind: "idle" });
        return;
      }
      if (e.kind === "health") {
        const o = e.ota;
        const bytes = o?.download_bytes ?? null;
        if (o?.state === "downloading" && bytes !== null) {
          const total = o.download_total_bytes ?? null;
          const sample = { bytes, at: Date.parse(e.at) || Date.now() };
          setDl((d) =>
            d && d.total === total && bytes >= d.last.bytes
              ? { ...d, last: sample }
              : { total, first: sample, last: sample },
          );
        } else if (o?.state !== "verifying") {
          setDl(null);
        }
        setHealth((h) => ({
          firmwareVersion: e.firmwareVersion ?? h.firmwareVersion,
          resetReason: h.resetReason,
          ota: e.ota ?? null,
          healthAt: e.at,
        }));
        return;
      }
      if (e.kind !== "maintenance" || !e.maintenanceAction) return;
      const action = e.maintenanceAction;
      const phase = phases[action];
      if (phase.kind !== "waiting") return;
      if (!phase.requestId) {
        // POST henüz dönmedi; id'yi öğrenince eşleştirilecek.
        if (e.requestId) early.current.set(e.requestId, e);
        return;
      }
      // id'siz yanıt (eski davranış) bekleyen isteğe sayılır.
      if (e.requestId && e.requestId !== phase.requestId) return;
      applyAck(action, e);
    },
    [deviceId, phases, applyAck, setPhase],
  );
  useLiveStatus(onLive);

  async function send(action: MaintenanceAction) {
    setPhase(action, { kind: "waiting" });
    try {
      const res = await fetch(api(`/api/devices/${deviceId}/maintenance`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const j = await res.json().catch(() => null);
      if (!res.ok) {
        setPhase(action, {
          kind: "failed",
          message: j?.error ?? (technical ? `Hata (${res.status})` : "İstek gönderilemedi; yeniden deneyin."),
        });
        return;
      }
      const requestId: string | undefined = j?.data?.requestId;
      const buffered = requestId ? early.current.get(requestId) : undefined;
      if (buffered && requestId) {
        early.current.delete(requestId);
        applyAck(action, buffered);
        return;
      }
      setPhase(action, { kind: "waiting", requestId });
      timers.current.set(
        action,
        setTimeout(() => {
          setPhase(action, {
            kind: "failed",
            message: technical
              ? "Cihaz 20 sn içinde yanıt vermedi (çevrimdışı ya da Thread ağı yavaş olabilir)."
              : "Cihazdan yanıt alınamadı. Cihaz kapalı ya da bağlantı kalitesi düşük olabilir.",
          });
        }, ACK_TIMEOUT_MS),
      );
    } catch {
      setPhase(action, { kind: "failed", message: "İstek gönderilemedi; internet bağlantınızı kontrol edin." });
    }
  }

  const now = useNow(5000);
  const healthAge =
    health.healthAt && now !== null ? Math.max(0, now - Date.parse(health.healthAt)) : null;
  const updatedTo =
    otaFrom !== null && health.firmwareVersion && health.firmwareVersion !== otaFrom
      ? health.firmwareVersion
      : null;

  return (
    <div className="space-y-4">
      {canScan ? (
        <section className="rounded-xl border border-border bg-panel-2 p-3.5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h3 className="text-base font-semibold text-text">Armatürleri tara</h3>
              <p className="mt-1 text-sm text-muted">
                {technical
                  ? "DALI commissioning: hattaki armatürleri bulur, adressiz yeni armatürlere boş kanal (0–4) verir. Mevcut kanallar korunur, ışık seviyesi değişmez."
                  : "Yeni armatür montajından sonra kullanın. Cihaz bağlı armatürleri tespit edip listeye ekler; ışık seviyesi değişmez."}
              </p>
            </div>
            <button
              type="button"
              onClick={() => send("commission")}
              disabled={phases.commission.kind === "waiting"}
              className="btn-glow h-10 shrink-0 px-4 text-sm"
            >
              {phases.commission.kind === "waiting" ? "Gönderiliyor…" : "Armatürleri tara"}
            </button>
          </div>
          <Result
            phase={phases.commission}
            accepted={
              technical
                ? "Tarama başladı. Bulunan her armatür ~30 sn içinde d4i_periodic raporuyla listeye düşer."
                : "Tarama başladı. Bulunan armatürler yaklaşık 30 saniye içinde Kontrol sekmesinde görünecek."
            }
          />
          {commission && phases.commission.kind !== "waiting" ? (
            <CommissionSummary result={commission} lamps={device.lamps} technical={technical} now={now} />
          ) : null}
        </section>
      ) : null}

      {canScan ? <DeviceZoneSync device={device} /> : null}

      {canOta ? (
        <section className="rounded-xl border border-border bg-panel-2 p-3.5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h3 className="text-base font-semibold text-text">Güncellemeyi kontrol et</h3>
              <p className="mt-1 text-sm text-muted">
                OTA kontrolünü hemen başlatır. Yeni sürüm varsa cihaz indirir, SHA256 ile doğrular ve
                yeniden başlar. Cihaz zaten ~5 dakikada bir kendisi kontrol ediyor; buton beklemeyi
                atlamak içindir.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setConfirmOta(true)}
              disabled={phases.ota_check.kind === "waiting"}
              className="btn-line h-10 shrink-0 px-4 text-sm"
            >
              {phases.ota_check.kind === "waiting" ? "Gönderiliyor…" : "Güncellemeyi kontrol et"}
            </button>
          </div>
          <Result
            phase={phases.ota_check}
            accepted="Kontrol başlatıldı. İlerleme aşağıda, cihazın sağlık mesajlarıyla (~30 sn) güncellenir."
          />
          {updatedTo ? (
            <p className="mt-3 rounded-lg bg-ok-soft px-3 py-2 text-sm font-medium text-ok">
              Güncellendi: {otaFrom || "?"} → {updatedTo}
            </p>
          ) : null}

          <dl className="mt-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted">Firmware</dt>
            <dd className="font-mono text-text">{health.firmwareVersion ?? "—"}</dd>

            <dt className="text-muted">OTA durumu</dt>
            <dd>
              {health.ota?.state ? (
                <span
                  className={`rounded-md px-2 py-0.5 text-xs font-semibold ${stateTone(health.ota.state)}`}
                >
                  {OTA_STATE_LABEL[health.ota.state] ?? health.ota.state}
                </span>
              ) : (
                <span className="text-muted">—</span>
              )}
              {health.ota?.state ? (
                <span className="ml-2 font-mono text-xs text-muted">{health.ota.state}</span>
              ) : null}
            </dd>

            <dt className="text-muted">Son sonuç</dt>
            <dd>
              {health.ota?.last_result ? (
                <span
                  className={`rounded-md px-2 py-0.5 text-xs font-semibold ${stateTone(health.ota.last_result)}`}
                >
                  {OTA_RESULT_LABEL[health.ota.last_result] ?? health.ota.last_result}
                </span>
              ) : (
                <span className="text-muted">—</span>
              )}
            </dd>

            {health.ota &&
            (health.ota.state === "downloading" || health.ota.state === "verifying") &&
            (health.ota.download_percent != null || health.ota.download_bytes != null) ? (
              <>
                <dt className="text-muted">İndirme</dt>
                <dd className="min-w-0">
                  <DownloadProgress ota={health.ota} first={dl?.first ?? null} last={dl?.last ?? null} />
                </dd>
              </>
            ) : null}

            {health.ota?.last_target_version ? (
              <>
                <dt className="text-muted">Hedef sürüm</dt>
                <dd className="font-mono text-text">{health.ota.last_target_version}</dd>
              </>
            ) : null}

            {health.ota?.last_message ? (
              <>
                <dt className="text-muted">Mesaj</dt>
                <dd className="font-mono text-xs break-words text-ink-2">{health.ota.last_message}</dd>
              </>
            ) : null}

            {health.resetReason ? (
              <>
                <dt className="text-muted">Son yeniden başlama</dt>
                <dd className="text-ink-2">
                  {RESET_REASON_LABEL[health.resetReason] ?? health.resetReason}
                  {RESET_REASON_LABEL[health.resetReason] ? (
                    <span className="ml-2 font-mono text-xs text-muted">{health.resetReason}</span>
                  ) : null}
                </dd>
              </>
            ) : null}

            <dt className="text-muted">Protokol</dt>
            <dd className="min-w-0">
              <ProtocolStatus view={protocol} now={now} />
            </dd>

            <dt className="text-muted">Sağlık mesajı</dt>
            <dd className="text-ink-2">
              {health.healthAt === null
                ? "Henüz gelmedi (firmware 1.0.9 öncesi olabilir)"
                : healthAge === null
                  ? "—"
                  : `${formatDuration(healthAge)} önce`}
            </dd>

            {/* Firmware ilk kayıtta bildirir; "bağlantı yok" penceresi buna göre. */}
            <dt className="text-muted">Rapor aralığı</dt>
            <dd className="text-ink-2">
              {device.reportIntervalS === null && device.healthIntervalS === null ? (
                <>
                  Bildirilmedi
                  <span className="ml-2 text-xs text-muted">(~30 sn varsayılıyor)</span>
                </>
              ) : (
                <>
                  Ölçüm {device.reportIntervalS === null ? "—" : formatDuration(device.reportIntervalS * 1000)}
                  {" · "}Sağlık {device.healthIntervalS === null ? "—" : formatDuration(device.healthIntervalS * 1000)}
                </>
              )}
              <span className="ml-2 text-xs text-muted">
                {formatDuration(device.onlineWindowMs)} sessizlikte bağlantı yok sayılır
              </span>
            </dd>
          </dl>
        </section>
      ) : null}

      {/* OTA onayı: cihaz yeniden başlayabilir. */}
      <Modal
        open={confirmOta}
        onClose={() => setConfirmOta(false)}
        title="Güncelleme kontrolü"
        footer={
          <>
            <button
              type="button"
              onClick={() => setConfirmOta(false)}
              className="btn-line h-10 px-[18px] text-sm"
            >
              İptal
            </button>
            <button
              type="button"
              onClick={() => {
                setConfirmOta(false);
                void send("ota_check");
              }}
              className="btn-glow h-10 px-5 text-sm"
            >
              Kontrolü başlat
            </button>
          </>
        }
      >
        <div className="space-y-2 text-sm leading-relaxed text-ink-2">
          <p>
            Yeni sürüm varsa cihaz indirip <strong className="text-text">yeniden başlar</strong>; bu
            sırada birkaç dakika çevrimdışı görünebilir.
          </p>
          <p className="text-muted">
            Aynı bölgede birden çok cihazı güncellerken aralarda birkaç dakika bırakın: aynı anda
            indiren cihazlar Thread ağını tıkıyor.
          </p>
        </div>
      </Modal>
    </div>
  );
}

function Result({ phase, accepted }: { phase: Phase; accepted: string }) {
  if (phase.kind === "accepted") {
    return <p className="mt-3 rounded-lg bg-ok-soft px-3 py-2 text-sm text-ok">{accepted}</p>;
  }
  if (phase.kind === "rejected") {
    return (
      <div className="mt-3 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
        <p className="font-semibold">{phase.info.title}</p>
        <p className="mt-0.5">{phase.info.cause}</p>
      </div>
    );
  }
  if (phase.kind === "failed") {
    return (
      <p className="mt-3 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
        {phase.message}
      </p>
    );
  }
  return null;
}
