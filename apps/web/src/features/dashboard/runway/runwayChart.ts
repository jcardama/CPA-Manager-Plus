import type { EChartsCoreOption } from 'echarts/core';
import { echarts } from '@/components/charts/echartsCore';
import { TOOLTIP_BASE, tooltipHead, tooltipRow } from '../components/timelineChart';
import type { UsageFormatters } from '../usageDashboardFormat';
import type { ProviderRunway } from './runwayModel';

const DAY = 86_400_000;
const AXIS_TEXT = '#7f8aa3';
const GRID = '#171c2a';
const BASE_GRID = '#232a3a';
const EMPTY = '#ff6b6b';

export interface RunwayChartText {
  now: string;
  recorded: string;
  projected: string;
  left: string;
  allEmpty: string;
  emptyAt: (when: string) => string;
}

const alpha = (hex: string, value: number) => {
  const channel = (offset: number) => parseInt(hex.slice(offset, offset + 2), 16);
  return `rgba(${channel(1)},${channel(3)},${channel(5)},${value})`;
};

/** One provider's recorded and projected quota, with the stretches when all of it is gone. */
export function buildRunwayChart({
  runway,
  nowMs,
  color,
  format,
  text,
  formatAmount,
}: {
  runway: ProviderRunway;
  nowMs: number;
  /** The provider's brand color, as #rrggbb. */
  color: string;
  format: UsageFormatters;
  text: RunwayChartText;
  formatAmount: (value: number) => string;
}): EChartsCoreOption {
  const when = (ms: number) => `${format.weekday(ms)} ${format.dayOfMonth(ms)} ${format.time(ms)}`;
  const fill = (top: number) =>
    new echarts.graphic.LinearGradient(0, 0, 0, 1, [
      { offset: 0, color: alpha(color, top) },
      { offset: 1, color: alpha(color, 0) },
    ]);
  const firstEmpty = runway.empty[0];
  const capacity = Math.max(runway.capacity, 1);

  return {
    animation: false,
    grid: { left: 46, right: 14, top: 24, bottom: 26 },
    xAxis: {
      type: 'time',
      min: runway.startMs,
      max: runway.endMs,
      minInterval: DAY,
      maxInterval: DAY,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: AXIS_TEXT,
        fontFamily: 'DM Mono, ui-monospace, monospace',
        fontSize: 10.5,
        hideOverlap: true,
        formatter: (value: number) => `${format.weekday(value)} ${format.dayOfMonth(value)}`,
      },
      splitLine: { show: true, lineStyle: { color: '#141927' } },
    },
    yAxis: {
      type: 'value',
      min: 0,
      max: capacity,
      interval: capacity / 2,
      axisLabel: {
        color: AXIS_TEXT,
        fontFamily: 'DM Mono, ui-monospace, monospace',
        fontSize: 10.5,
        formatter: (value: number) => formatAmount(value),
      },
      splitLine: {
        lineStyle: { color: GRID },
      },
      axisLine: { show: true, lineStyle: { color: BASE_GRID } },
    },
    tooltip: {
      ...TOOLTIP_BASE,
      trigger: 'axis',
      axisPointer: { type: 'line', lineStyle: { color: 'rgba(200,211,255,.5)' } },
      formatter: (params: Array<{ seriesId: string; value: [number, number] }>) => {
        const point = params.find((param) => param.seriesId === 'past' || param.seriesId === 'forecast');
        if (!point) return '';
        const [atMs, left] = point.value;
        const share = Math.round((left / capacity) * 100);
        return (
          tooltipHead(when(atMs)) +
          tooltipRow(text.left, `${formatAmount(left)} · ${share}%`, color) +
          tooltipRow(point.seriesId === 'past' ? text.recorded : text.projected, '') +
          (left <= 0.01 && point.seriesId === 'forecast' ? tooltipRow(text.allEmpty, '', EMPTY) : '')
        );
      },
    },
    series: [
      {
        id: 'past',
        type: 'line',
        data: runway.past.map((point) => [point.atMs, point.left]),
        showSymbol: false,
        lineStyle: { width: 2, color },
        itemStyle: { color },
        areaStyle: { color: fill(0.28) },
        markLine: {
          silent: true,
          symbol: 'none',
          lineStyle: { color: '#55607a', type: 'solid', width: 1 },
          label: {
            formatter: text.now,
            position: 'end',
            color: '#b5bfd6',
            fontFamily: 'DM Mono, ui-monospace, monospace',
            fontSize: 10.5,
          },
          data: [{ xAxis: nowMs }],
        },
      },
      {
        id: 'forecast',
        type: 'line',
        data: runway.forecast.map((point) => [point.atMs, point.left]),
        showSymbol: false,
        lineStyle: { width: 2, color, type: [5, 4], opacity: 0.9 },
        itemStyle: { color },
        areaStyle: { color: fill(0.09) },
        markArea: {
          silent: true,
          itemStyle: { color: 'rgba(255,107,107,.10)' },
          data: runway.empty.map((zone) => [{ xAxis: zone.fromMs }, { xAxis: zone.toMs ?? runway.endMs }]),
        },
      },
      {
        id: 'now',
        type: 'line',
        data: [[nowMs, runway.left]],
        symbol: 'circle',
        symbolSize: 9,
        itemStyle: { color, borderColor: '#0b0e18', borderWidth: 2 },
        tooltip: { show: false },
      },
      ...(firstEmpty
        ? [
            {
              id: 'empty',
              type: 'line',
              data: [[firstEmpty.fromMs, 0]],
              symbol: 'circle',
              symbolSize: 9,
              itemStyle: { color: EMPTY, borderColor: '#0b0e18', borderWidth: 2 },
              tooltip: { show: false },
              label: {
                show: true,
                position: firstEmpty.fromMs > runway.endMs - (runway.endMs - runway.startMs) * 0.25 ? 'left' : 'right',
                distance: 8,
                formatter: text.emptyAt(when(firstEmpty.fromMs)),
                color: EMPTY,
                fontFamily: 'DM Mono, ui-monospace, monospace',
                fontSize: 10.5,
                offset: [0, -10],
              },
            },
          ]
        : []),
    ],
  };
}
