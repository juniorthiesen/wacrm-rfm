"use client"

import { useCallback, useEffect, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { useTranslation } from '@/hooks/use-translation'
import {
  MessageSquare,
  UserPlus,
  DollarSign,
  Send,
} from 'lucide-react'

import {
  loadActivity,
  loadConversationsSeries,
  loadMetrics,
  loadPipelineDonut,
  loadRepurchaseMetrics,
  loadResponseTime,
} from '@/lib/dashboard/queries'
import type {
  ActivityItem,
  ConversationsSeriesPoint,
  MetricsBundle,
  PipelineDonutData,
  RepurchaseMetrics,
  ResponseTimeSummary,
} from '@/lib/dashboard/types'

import { MetricCard } from '@/components/dashboard/metric-card'
import { SkeletonCard } from '@/components/dashboard/skeleton'
import { QuickActions } from '@/components/dashboard/quick-actions'
import { RepurchaseSection } from '@/components/dashboard/repurchase-section'
import { ConversationsChart } from '@/components/dashboard/conversations-chart'
import { PipelineDonut } from '@/components/dashboard/pipeline-donut'
import { ResponseTimeChart } from '@/components/dashboard/response-time-chart'
import { ActivityFeed } from '@/components/dashboard/activity-feed'

type RangeDays = 7 | 30 | 90

export default function DashboardPage() {
  const [metrics, setMetrics] = useState<MetricsBundle | null>(null)
  const [metricsLoading, setMetricsLoading] = useState(true)
  const { locale, t } = useTranslation()

  const [range, setRange] = useState<RangeDays>(30)
  // Keep a cache per range so switching tabs doesn't re-fetch what we
  // already have. Ranges the user hasn't opened yet stay null and
  // trigger a fetch on first view.
  const [series, setSeries] = useState<Record<RangeDays, ConversationsSeriesPoint[] | null>>({
    7: null,
    30: null,
    90: null,
  })
  const [seriesLoading, setSeriesLoading] = useState(true)

  const [pipeline, setPipeline] = useState<PipelineDonutData | null>(null)
  const [pipelineLoading, setPipelineLoading] = useState(true)

  const [responseTime, setResponseTime] = useState<ResponseTimeSummary | null>(null)
  const [responseTimeLoading, setResponseTimeLoading] = useState(true)

  const [activity, setActivity] = useState<ActivityItem[] | null>(null)
  const [activityLoading, setActivityLoading] = useState(true)

  const [repurchase, setRepurchase] = useState<RepurchaseMetrics | null>(null)
  const [repurchaseLoading, setRepurchaseLoading] = useState(true)

  // Lean view by default (F8): KPIs + repurchase + quick actions first;
  // charts/response-time/activity collapse behind one toggle. Nothing
  // is removed and data still loads — choice persists per device.
  const [lean, setLean] = useState(true)
  useEffect(() => {
    try {
      const saved = localStorage.getItem('wacrm-dashboard-lean')
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (saved !== null) setLean(saved === '1')
    } catch {
      // keep lean default
    }
  }, [])
  const toggleLean = useCallback(() => {
    setLean((prev) => {
      try {
        localStorage.setItem('wacrm-dashboard-lean', prev ? '0' : '1')
      } catch {
        // non-persistent is fine
      }
      return !prev
    })
  }, [])

  const loadAll = useCallback(() => {
    const db = createClient()

    // Kick everything off in parallel. Each block has its own
    // setState + finally so a slow query doesn't hold up faster
    // sections — each widget shows its own skeleton independently.
    void loadMetrics(db)
      .then((m) => setMetrics(m))
      .catch((err) => console.error('[dashboard] metrics failed:', err))
      .finally(() => setMetricsLoading(false))

    void loadConversationsSeries(db, 30)
      .then((s) => setSeries((prev) => ({ ...prev, 30: s })))
      .catch((err) => console.error('[dashboard] series failed:', err))
      .finally(() => setSeriesLoading(false))

    void loadPipelineDonut(db)
      .then((p) => setPipeline(p))
      .catch((err) => console.error('[dashboard] pipeline failed:', err))
      .finally(() => setPipelineLoading(false))

    void loadResponseTime(db)
      .then((r) => setResponseTime(r))
      .catch((err) => console.error('[dashboard] response time failed:', err))
      .finally(() => setResponseTimeLoading(false))

    // Fetch up to 50 so the biggest page-size option in the feed
    // (50 rows) is already in memory — switching sizes then becomes
    // a pure client-side slice with no extra round trip.
    void loadActivity(db, 50)
      .then((a) => setActivity(a))
      .catch((err) => console.error('[dashboard] activity failed:', err))
      .finally(() => setActivityLoading(false))

    void loadRepurchaseMetrics(db)
      .then((r) => setRepurchase(r))
      .catch((err) => console.error('[dashboard] repurchase failed:', err))
      .finally(() => setRepurchaseLoading(false))
  }, [])

  useEffect(() => {
    loadAll()
  }, [loadAll])

  // Range switch handler — kept in an event callback (not an effect)
  // so the setState calls stay out of the react-hooks/set-state-in-effect
  // rule's way. The cached bucket check means switching back to a
  // previously-viewed range is instant and doesn't re-fetch.
  const handleRangeChange = useCallback(
    (r: RangeDays) => {
      setRange(r)
      if (series[r] !== null) return
      setSeriesLoading(true)
      const db = createClient()
      loadConversationsSeries(db, r)
        .then((s) => setSeries((prev) => ({ ...prev, [r]: s })))
        .catch((err) => console.error('[dashboard] series failed:', err))
        .finally(() => setSeriesLoading(false))
    },
    [series],
  )

  const getDeltaLabel = useCallback((delta: number, suffix: string): string => {
    if (delta === 0) return `${t('dashboard.noChange')} ${suffix}`
    const sign = delta > 0 ? '+' : ''
    return `${sign}${delta.toLocaleString()} ${suffix}`
  }, [t])

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white">{t('nav.dashboard')}</h1>
          <p className="mt-1 text-sm text-slate-400">
            {t('dashboard.subtitle')}
          </p>
        </div>
        <button
          type="button"
          onClick={toggleLean}
          aria-pressed={lean}
          className="min-h-11 rounded-lg border border-slate-800 bg-slate-900 px-3 text-sm font-medium text-slate-300 transition-colors hover:border-slate-700 hover:text-white lg:min-h-9"
        >
          {lean ? t('dashboard.leanMode') : t('dashboard.fullMode')}
        </button>
      </div>

      {/* Metric cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {metricsLoading || !metrics ? (
          Array.from({ length: 4 }).map((_, i) => <SkeletonCard key={i} />)
        ) : (
          <>
            <MetricCard
              title={t('dashboard.activeConversations')}
              value={metrics.activeConversations.current.toLocaleString()}
              icon={MessageSquare}
              delta={{
                sign: metrics.activeConversations.previous,
                label: getDeltaLabel(metrics.activeConversations.previous, t('dashboard.newTodayVsYesterday')),
              }}
            />
            <MetricCard
              title={t('dashboard.newContactsToday')}
              value={metrics.newContactsToday.current.toLocaleString()}
              icon={UserPlus}
              delta={{
                sign:
                  metrics.newContactsToday.current - metrics.newContactsToday.previous,
                label: getDeltaLabel(
                  metrics.newContactsToday.current - metrics.newContactsToday.previous,
                  t('dashboard.vsYesterday'),
                ),
              }}
            />
            <MetricCard
              title={t('dashboard.openDealsValue')}
              value={formatCurrency(metrics.openDealsValue, locale)}
              icon={DollarSign}
              subtitle={`${metrics.openDealsCount} ${t(metrics.openDealsCount === 1 ? 'dashboard.openDealsCount' : 'dashboard.openDealsCountPlural')}`}
            />
            <MetricCard
              title={t('dashboard.messagesSentToday')}
              value={metrics.messagesSentToday.current.toLocaleString()}
              icon={Send}
              delta={{
                sign:
                  metrics.messagesSentToday.current - metrics.messagesSentToday.previous,
                label: getDeltaLabel(
                  metrics.messagesSentToday.current - metrics.messagesSentToday.previous,
                  t('dashboard.vsYesterday'),
                ),
              }}
            />
          </>
        )}
      </div>

      {/* Repurchase KPIs — the strategy's north-star section */}
      <RepurchaseSection
        data={repurchase}
        loading={repurchaseLoading}
        locale={locale}
      />

      {/* Quick actions */}
      <QuickActions />

      {lean && (
        <button
          type="button"
          onClick={toggleLean}
          aria-expanded={false}
          className="flex min-h-11 w-full items-center justify-between rounded-xl border border-slate-800 bg-slate-900 px-4 text-left text-sm font-medium text-slate-300 transition-colors hover:border-slate-700 hover:text-white"
        >
          {t('dashboard.moreSections')}
          <ChevronDown className="size-4 shrink-0" aria-hidden />
        </button>
      )}

      {!lean && (
        <>
      {/* Charts row */}
      {/* items-stretch (the grid default) stretches the two columns to
          match the tallest sibling; adding h-full on each wrapper and
          on the inner panels makes both cards actually fill that
          stretched height so their rounded borders line up. Without
          this, the pipeline card rendered at its natural (shorter)
          height while the line chart drove the row height. */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
        <div className="h-full lg:col-span-3">
          <ConversationsChart
            series={series}
            loading={seriesLoading}
            range={range}
            onRangeChange={handleRangeChange}
          />
        </div>
        <div className="h-full lg:col-span-2">
          <PipelineDonut data={pipeline} loading={pipelineLoading} />
        </div>
      </div>

      {/* Response time */}
      <ResponseTimeChart data={responseTime} loading={responseTimeLoading} />

      {/* Activity feed */}
      <ActivityFeed items={activity} loading={activityLoading} />
        </>
      )}
    </div>
  )
}

// ------------------------------------------------------------

function formatCurrency(v: number, locale: string): string {
  const isPt = locale.startsWith('pt')
  return new Intl.NumberFormat(isPt ? 'pt-BR' : locale, {
    style: 'currency',
    currency: 'BRL', // amounts are BRL regardless of UI language
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(v)
}
