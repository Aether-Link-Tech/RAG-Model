'use client'

import * as React from 'react'
import {
  Area as RechartsArea,
  AreaChart as RechartsAreaChart,
  CartesianGrid,
  Legend,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'

import { cn } from '@/lib/utils'

export type ChartStack = 'none' | 'stacked' | 'expand'

export interface ChartSeriesConfig {
  label: string
  color?: string
}

export type ChartConfig = Record<string, ChartSeriesConfig>
export type ChartDatum = Record<string, unknown>

export interface AreaChartProps extends Omit<React.HTMLAttributes<HTMLElement>, 'title'> {
  data: ChartDatum[]
  index: string
  config: ChartConfig
  label: string
  description?: string
  stack?: ChartStack
  loading?: boolean
  error?: React.ReactNode
  onRetry?: () => void
  empty?: React.ReactNode
  categoryFormat?: (value: unknown) => string
  valueFormat?: (value: number) => string
  referenceLine?: { value: number; label?: string }
  referenceArea?: { from: number; to: number; label?: string }
  showLegend?: boolean
  showGrid?: boolean
}

const DEFAULT_COLORS = [
  'var(--chart-1)',
  'var(--chart-2)',
  'var(--chart-3)',
  'var(--chart-4)',
  'var(--chart-5)',
]

function AreaChart({
  data,
  index,
  config,
  label,
  description,
  stack = 'none',
  loading = false,
  error,
  onRetry,
  empty,
  categoryFormat,
  valueFormat,
  referenceLine,
  referenceArea,
  showLegend = true,
  showGrid = true,
  className,
  ...props
}: AreaChartProps) {
  const keys = React.useMemo(() => Object.keys(config), [config])
  const [hidden, setHidden] = React.useState<Record<string, boolean>>({})

  const toggleSeries = (key: string) => {
    setHidden((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  if (error) {
    return (
      <figure
        aria-label={label}
        className={cn(
          'flex h-64 w-full flex-col items-center justify-center gap-3 rounded-lg border border-border bg-card p-6 text-center',
          className
        )}
        {...props}
      >
        <p className="text-sm text-destructive">
          {typeof error === 'boolean' ? 'Failed to load chart data.' : error}
        </p>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-muted"
          >
            Try again
          </button>
        )}
      </figure>
    )
  }

  if (loading) {
    return (
      <figure
        aria-label={label}
        aria-busy="true"
        className={cn(
          'flex h-64 w-full items-center justify-center rounded-lg border border-border bg-muted/30 p-6',
          className
        )}
        {...props}
      >
        <div className="h-full w-full animate-pulse rounded-md bg-muted/60" />
      </figure>
    )
  }

  if (!data || data.length === 0) {
    return (
      <figure
        aria-label={label}
        className={cn(
          'flex h-64 w-full items-center justify-center rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground',
          className
        )}
        {...props}
      >
        {empty ?? 'No data available.'}
      </figure>
    )
  }

  const stackId = stack === 'stacked' || stack === 'expand' ? 'a' : undefined
  const stackOffset = stack === 'expand' ? 'expand' : undefined

  return (
    <figure
      data-slot="area-chart"
      aria-label={label}
      dir="ltr"
      className={cn('w-full', className)}
      {...props}
    >
      {description && <figcaption className="sr-only">{description}</figcaption>}
      <ResponsiveContainer width="100%" height="100%">
        <RechartsAreaChart
          data={data}
          stackOffset={stackOffset}
          margin={{ top: 10, right: 12, left: 0, bottom: 0 }}
        >
          <defs>
            {keys.map((key, i) => {
              const color = config[key]?.color ?? DEFAULT_COLORS[i % DEFAULT_COLORS.length]
              return (
                <linearGradient key={key} id={`area-grad-${key}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={color} stopOpacity={0.32} />
                  <stop offset="95%" stopColor={color} stopOpacity={0.04} />
                </linearGradient>
              )
            })}
          </defs>
          {showGrid && (
            <CartesianGrid
              strokeDasharray="3 3"
              vertical={false}
              stroke="var(--border)"
            />
          )}
          <XAxis
            dataKey={index}
            tickFormatter={categoryFormat}
            tick={{ fontSize: 12, fill: 'var(--muted-foreground)' }}
            axisLine={false}
            tickLine={false}
          />
          <YAxis
            tickFormatter={
              stack === 'expand'
                ? (v: number) => `${Math.round(v * 100)}%`
                : valueFormat
            }
            tick={{ fontSize: 12, fill: 'var(--muted-foreground)' }}
            axisLine={false}
            tickLine={false}
            width={44}
          />
          <Tooltip
            contentStyle={{
              backgroundColor: 'var(--popover)',
              borderColor: 'var(--border)',
              borderRadius: 'var(--radius)',
              color: 'var(--popover-foreground)',
              fontSize: '12px',
            }}
            labelFormatter={categoryFormat}
            formatter={(value: unknown, name: unknown) => {
              const num = Number(value)
              const formatted =
                stack === 'expand'
                  ? `${Math.round(num * 100)}%`
                  : valueFormat
                    ? valueFormat(num)
                    : num.toLocaleString()
              const labelText = config[String(name)]?.label ?? String(name)
              return [formatted, labelText]
            }}
          />
          {showLegend && keys.length > 1 && (
            <Legend
              onClick={(e) => {
                if (e.dataKey) toggleSeries(String(e.dataKey))
              }}
              wrapperStyle={{ fontSize: '12px', cursor: 'pointer' }}
              formatter={(value) => config[String(value)]?.label ?? String(value)}
            />
          )}
          {referenceArea && (
            <ReferenceArea
              y1={referenceArea.from}
              y2={referenceArea.to}
              fill="var(--muted)"
              fillOpacity={0.35}
              label={referenceArea.label}
            />
          )}
          {referenceLine && (
            <ReferenceLine
              y={referenceLine.value}
              stroke="var(--muted-foreground)"
              strokeDasharray="4 4"
              label={{
                value: referenceLine.label,
                position: 'insideTopRight',
                fill: 'var(--muted-foreground)',
                fontSize: 11,
              }}
            />
          )}
          {keys.map((key, i) => {
            const color = config[key]?.color ?? DEFAULT_COLORS[i % DEFAULT_COLORS.length]
            return (
              <RechartsArea
                key={key}
                type="monotone"
                dataKey={key}
                stackId={stackId}
                stroke={color}
                strokeWidth={2}
                fill={`url(#area-grad-${key})`}
                hide={Boolean(hidden[key])}
                isAnimationActive={false}
              />
            )
          })}
        </RechartsAreaChart>
      </ResponsiveContainer>
    </figure>
  )
}

export { AreaChart }
