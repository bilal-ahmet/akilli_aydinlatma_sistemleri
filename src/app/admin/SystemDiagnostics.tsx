"use client";

import { useCallback, useEffect, useState } from "react";
import { useReconcile } from "@/app/_lib/useReconcile";
import { formatAgo } from "@/app/_lib/deviceHealth";
import { formatMac } from "@/lib/mac";
import { binOutcomeLabel, isBenignOutcome } from "@/lib/binproto/outcomes";
import { ZONE_SYNC_STATUS_TEXT as ZONE_STATUS_TEXT } from "@/app/_lib/zoneSyncText";
import { ZONE_SYNC_STATUSES } from "@/lib/zoneSync/plan";
import type { BinProtoSnapshot } from "@/lib/binUplink";
import type { ZoneSyncSnapshot } from "@/lib/zoneSync/engine";
import {
  protocolIssues,
  worstLevel,
  zoneSyncIssues,
  type DiagnosticIssue,
  type DiagnosticLevel,
} from "./diagnostics";

/**
 * Admin "Sistem tanılama": cihaz protokolü (GET /api/admin/binproto) ve bölge
 * senkronu (GET /api/admin/zone-sync) özetleri. İkisi de sunucu belleğindedir
 * (açılıştan beri). Veri `useSystemDiagnostics` ile tek yerden çekilir; sayfa
 * üstündeki bant (`DiagnosticsBanner`) ve kartlar aynı veriyi paylaşır.
 * Uç hatası kartları gizler, sayfayı bozmaz.
 */

export interface SystemDiagnosticsData {
  bin: BinProtoSnapshot | null;
  zone: ZoneSyncSnapshot | null;
}

async function getData<T>(url: string): Promise<T | null> {
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    const j = await r.json();
    return (j?.data as T) ?? null;
  } catch {
    return null;
  }
}

export function useSystemDiagnostics(): SystemDiagnosticsData {
  const [data, setData] = useState<SystemDiagnosticsData>({ bin: null, zone: null });
  const load = useCallback(() => {
    void Promise.all([
      getData<BinProtoSnapshot>("/api/admin/binproto"),
      getData<ZoneSyncSnapshot>("/api/admin/zone-sync"),
    ]).then(([bin, zone]) => setData({ bin, zone }));
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  useReconcile(load);
  return data;
}

const LEVEL_STYLE: Record<DiagnosticLevel, string> = {
  alarm: "border-danger/40 bg-danger/10 text-danger",
  warn: "border-warn/40 bg-warn/10 text-warn",
};

/** Sayfa üstünde, yalnızca sorun varken: ilk sorun + kalan sayısı + bölüme bağlantı. */
export function DiagnosticsBanner({ data }: { data: SystemDiagnosticsData }) {
  const issues = [...protocolIssues(data.bin), ...zoneSyncIssues(data.zone)];
  const level = worstLevel(issues);
  if (!level) return null;
  const first = issues.find((i) => i.level === level) ?? issues[0];
  return (
    <a
      href="#tanilama"
      className={`flex flex-wrap items-baseline gap-x-2 gap-y-1 rounded-xl border px-4 py-2.5 text-sm transition-colors hover:brightness-95 ${LEVEL_STYLE[level]}`}
    >
      <span className="font-semibold">{level === "alarm" ? "Sistem alarmı" : "Sistem uyarısı"}</span>
      <span className="min-w-0 flex-1 text-text">
        {first.text}
        {issues.length > 1 ? <span className="text-muted"> · ve {issues.length - 1} sorun daha</span> : null}
      </span>
      <span className="font-medium">Ayrıntılar ›</span>
    </a>
  );
}

function StatusPill({ issues }: { issues: DiagnosticIssue[] }) {
  const level = worstLevel(issues);
  const [text, cls] =
    level === "alarm"
      ? ["Alarm", "bg-danger/15 text-danger"]
      : level === "warn"
        ? ["Uyarı", "bg-warn/15 text-warn"]
        : ["Sorun yok", "bg-ok-soft text-ok"];
  return <span className={`shrink-0 rounded-md px-2 py-0.5 text-xs font-semibold ${cls}`}>{text}</span>;
}

function IssueList({ issues }: { issues: DiagnosticIssue[] }) {
  if (issues.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1.5">
      {issues.map((i) => (
        <li key={i.text} className={`rounded-lg border px-3 py-2 text-[13px] ${LEVEL_STYLE[i.level]}`}>
          <span className="text-text">{i.text}</span>
        </li>
      ))}
    </ul>
  );
}

function Card({
  title,
  issues,
  children,
}: {
  title: string;
  issues: DiagnosticIssue[];
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-2xl border border-border bg-panel p-5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-display text-base font-semibold text-text">{title}</h3>
        <StatusPill issues={issues} />
      </div>
      {children}
    </div>
  );
}

function Details({ summary, children }: { summary: string; children: React.ReactNode }) {
  return (
    <details className="group rounded-lg border border-border bg-panel-2/50">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2 text-[13px] font-medium text-ink-2 hover:text-text">
        <span aria-hidden className="inline-block transition-transform group-open:rotate-90">
          ›
        </span>
        {summary}
      </summary>
      <div className="border-t border-border px-3 py-2.5 text-xs">{children}</div>
    </details>
  );
}

function ProtocolCard({ bin, now }: { bin: BinProtoSnapshot; now: number | null }) {
  const issues = protocolIssues(bin);
  const accepted = bin.counts.accepted ?? 0;
  const rejectCounts = Object.entries(bin.counts)
    .filter(([outcome, n]) => outcome !== "accepted" && (n ?? 0) > 0)
    .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0));
  // `recent` en yeniden eskiye sıralı (binUplink unshift eder).
  const rejects = bin.recent.filter((r) => !isBenignOutcome(r.outcome)).slice(0, 10);

  return (
    <Card title="Cihaz protokolü" issues={issues}>
      <p className="text-sm text-ink-2">
        {bin.devices.length} cihaz binary veri gönderiyor · {accepted.toLocaleString("tr-TR")} paket işlendi
      </p>
      <IssueList issues={issues} />

      {bin.alarm ? (
        <p className="font-mono text-xs break-words text-muted">
          {formatAgo(bin.alarm.at, now)} · {bin.alarm.detail}
        </p>
      ) : null}

      {bin.jsonRejected.length > 0 ? (
        <ul className="flex flex-col gap-1 text-xs">
          {bin.jsonRejected.map((j) => (
            <li key={j.mac} className="flex flex-wrap gap-x-2 text-text">
              <span className="font-mono">{formatMac(j.mac)}</span>
              <span className="text-muted">{j.label ?? "kayıtsız"}</span>
              <span className="text-muted">
                son mesaj {formatAgo(j.lastAt, now)} · {j.count.toLocaleString("tr-TR")} mesaj · /{j.topic}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {rejectCounts.length > 0 || rejects.length > 0 ? (
        <Details summary="Ayrıntılar">
          {rejectCounts.length > 0 ? (
            <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1">
              {rejectCounts.map(([outcome, n]) => (
                <div key={outcome} className="contents">
                  <dt className="text-muted">{binOutcomeLabel(outcome)}</dt>
                  <dd className="text-right font-mono tabular-nums text-text">{(n ?? 0).toLocaleString("tr-TR")}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          {rejects.length > 0 ? (
            <>
              <p className="mt-3 mb-1 font-semibold text-ink-2">Son reddedilen paketler</p>
              <ul className="flex flex-col gap-1.5">
                {rejects.map((r) => (
                  <li key={`${r.mac}-${r.at}`} className="flex flex-col">
                    <span className="text-text">
                      <span className="font-mono">{formatMac(r.mac)}</span>
                      {r.label ? <span className="text-muted"> · {r.label}</span> : null} ·{" "}
                      {binOutcomeLabel(r.outcome)} · <span className="text-muted">{formatAgo(r.at, now)}</span>
                    </span>
                    <span className="font-mono break-words text-muted">{r.detail}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </Details>
      ) : null}
    </Card>
  );
}

const MODE_LABEL: Record<ZoneSyncSnapshot["mode"], string> = {
  on: "Açık",
  observe: "Yalnızca izleme (observe)",
  off: "Kapalı (off)",
};

function ZoneSyncCard({ zone }: { zone: ZoneSyncSnapshot }) {
  const issues = zoneSyncIssues(zone);
  const errorDevices = zone.devices.filter((d) => d.status === "error");
  const outOfSync = zone.devices.filter((d) => d.status !== "error");

  return (
    <Card title="Bölge senkronu" issues={issues}>
      <p className="text-sm text-ink-2">
        Mod: {MODE_LABEL[zone.mode]}
        <span className="ml-2 text-xs text-muted">
          uçuşta {zone.inflight} · sırada {zone.waiting}
        </span>
      </p>
      <div className="flex flex-wrap gap-1.5">
        {ZONE_SYNC_STATUSES.filter((s) => (zone.counts[s] ?? 0) > 0).map((s) => (
          <span key={s} className={`rounded-md px-2 py-0.5 text-xs ${ZONE_STATUS_TEXT[s].tone}`}>
            {ZONE_STATUS_TEXT[s].technical}: <span className="font-semibold tabular-nums">{zone.counts[s]}</span>
          </span>
        ))}
      </div>
      <IssueList issues={issues} />

      {errorDevices.length > 0 ? (
        <ul className="flex flex-col gap-1 text-xs">
          {errorDevices.map((d) => (
            <li key={d.mac} className="flex flex-wrap gap-x-2 text-text">
              <span className="font-mono">{formatMac(d.mac)}</span>
              <span className="text-muted">{d.customer ?? "kayıtsız"}</span>
              {d.error ? <span className="font-mono break-words text-danger">{d.error}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}

      {zone.invalidSlugs.length > 0 ? (
        <ul className="flex flex-col gap-1 text-xs">
          {zone.invalidSlugs.map((s) => (
            <li key={`${s.kind}-${s.slug}`} className="flex flex-wrap gap-x-2 text-text">
              <span className="font-mono">{s.slug}</span>
              <span className="text-muted">
                {s.kind === "zone" ? "bölge" : "alt grup"} · {s.customer ?? "—"}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {outOfSync.length > 0 ? (
        <Details summary={`Senkron dışı cihazlar · ${outOfSync.length}`}>
          <ul className="flex flex-col gap-1.5">
            {outOfSync.map((d) => (
              <li key={d.mac} className="flex flex-col">
                <span className="text-text">
                  <span className="font-mono">{formatMac(d.mac)}</span>
                  <span className="text-muted"> · {d.customer ?? "kayıtsız"}</span> ·{" "}
                  {ZONE_STATUS_TEXT[d.status].technical}
                  {d.inflightOp ? <span className="text-muted"> · uçuşta: {d.inflightOp}</span> : null}
                </span>
                <span className="font-mono break-words text-muted">
                  istenen: {d.desired?.length ? d.desired.join(", ") : "∅"} · cihazdaki:{" "}
                  {d.reported === null || d.reported === undefined
                    ? "bilinmiyor"
                    : d.reported.length
                      ? d.reported.join(", ")
                      : "∅"}
                </span>
              </li>
            ))}
          </ul>
        </Details>
      ) : null}
    </Card>
  );
}

/** "Sistem tanılama" bölümü (`#tanilama`). Veri henüz gelmediyse hiç çizilmez. */
export function SystemDiagnostics({ data, now }: { data: SystemDiagnosticsData; now: number | null }) {
  if (!data.bin && !data.zone) return null;
  return (
    <section id="tanilama" aria-label="Sistem tanılama" className="@container flex scroll-mt-6 flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-display text-base font-semibold text-text">Sistem tanılama</h2>
        {data.bin ? (
          <span className="text-xs text-muted">Sunucu açılışından beri · {formatAgo(data.bin.since, now)}</span>
        ) : null}
      </div>
      <div className="grid gap-4 @3xl:grid-cols-2">
        {data.bin ? <ProtocolCard bin={data.bin} now={now} /> : null}
        {data.zone ? <ZoneSyncCard zone={data.zone} /> : null}
      </div>
    </section>
  );
}
