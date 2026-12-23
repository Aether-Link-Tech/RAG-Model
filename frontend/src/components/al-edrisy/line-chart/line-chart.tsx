import * as React from 'react'
import {
  CartesianGrid,
  Legend,
  Line as RechartsLine,
  LineChart as RechartsLineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'

import { cn } from '@/lib/utils'
import type { ChartDatum } from '../area-chart'

export interface LineSeriesConfig {
  label: string
  color?: string
  dashed?: boolean
}

export type LineChartConfig = Record<string, LineSeriesConfig>

export interface LineChartProps extends Omit<React.HTMLAttributes<HTMLElement>, 'title'> {
  data: ChartDatum[]
  index: string
  config: LineChartConfig
  label: string
  description?: string
  curve?: 'monotone' | 'linear' | 'step'
  showGrid?: boolean
  showLegend?: boolean
  valueFormat?: (value: number) => string
  loading?: boolean
  error?: React.ReactNode
  onRetry?: () => void
  empty?: React.ReactNode
}

const DEFAULT_COLORS = [
  'var(--chart-1)',
  'var(--chart-2)',
  'var(--chart-3)',
  'var(--chart-4)',
  'var(--chart-5)',
]

function LineChart({
  data,
  index,
  config,
  label,
  description,
  curve = 'monotone',
  showGrid = true,
  showLegend = true,
  valueFormat = (v) => v.toLocaleString(),
  loading = false,
  error,
  onRetry,
  empty,
  className,
  ...props
}: LineChartProps) {
  const keys = Object.keys(config)

  if (loading) {
    return (
      <figure
        aria-label={label}
        aria-busy="true"
        className={cn('h-64 w-full animate-pulse rounded-lg border border-border bg-muted/30', className)}
        {...props}
      />
    )
  }

  if (error) {
    return (
      <figure
        aria-label={label}
        className={cn('flex h-64 w-full flex-col items-center justify-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-center text-sm', className)}
        {...props}
      >
        <p className="text-destructive">{typeof error === 'boolean' ? 'Failed to load chart data.' : error}</p>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="rounded-md border border-border bg-background px-3 py-1 text-xs font-medium hover:bg-muted"
          >
            Try again
          </button>
        )}
      </figure>
    )
  }

  if (!data.length || !keys.length) {
    return (
      <figure
        aria-label={label}
        className={cn('flex h-64 w-full items-center justify-center rounded-lg border border-dashed border-border text-sm text-muted-foreground', className)}
        {...props}
      >
        {empty ?? 'No data available.'}
      </figure>
    )
  }

  return (
    <figure aria-label={label} className={cn('w-full', className)} {...props}>
      {description && <figcaption className="sr-only">{description}</figcaption>}
      <div dir="ltr" className="h-full min-h-[240px] w-full">
        <ResponsiveContainer width="100%" height="100%">
          <RechartsLineChart data={data} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
            {showGrid && <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />}
            <XAxis
              dataKey={index}
              tick={{ fontSize: 12, fill: 'var(--muted-foreground)' }}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              tick={{ fontSize: 12, fill: 'var(--muted-foreground)' }}
              axisLine={false}
              tickLine={false}
              tickFormatter={(v) => valueFormat(Number(v))}
            />
            <Tooltip
              formatter={(val) => valueFormat(Number(val))}
              contentStyle={{
                backgroundColor: 'var(--popover)',
                borderColor: 'var(--border)',
                borderRadius: 'var(--radius)',
                color: 'var(--popover-foreground)',
                fontSize: '12px',
              }}
            />
            {showLegend && <Legend wrapperStyle={{ fontSize: '12px' }} />}
            {keys.map((key, idx) => (
              <RechartsLine
                key={key}
                type={curve}
                dataKey={key}
                name={config[key].label}
                stroke={config[key].color ?? DEFAULT_COLORS[idx % DEFAULT_COLORS.length]}
                strokeWidth={2}
                strokeDasharray={config[key].dashed ? '5 5' : undefined}
                dot={false}
                activeDot={{ r: 4 }}
              />
            ))}
          </RechartsLineChart>
        </ResponsiveContainer>
      </div>
    </figure>
  )
}

export { LineChart }
