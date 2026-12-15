import {
  ColorType,
  CrosshairMode,
  LineStyle,
  createChart,
  type AutoscaleInfo,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type LineData,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { Dir, LevelSpec } from './types';

const LINE_STYLE: Record<LevelSpec['style'], LineStyle> = {
  solid: LineStyle.Solid,
  dashed: LineStyle.Dashed,
  dotted: LineStyle.Dotted,
};

function taipeiStamp(time: Time, withSeconds: boolean): string {
  if (typeof time !== 'number') return '';
  return new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei',
    hour: '2-digit',
    minute: '2-digit',
    second: withSeconds ? '2-digit' : undefined,
    hourCycle: 'h23',
  }).format(new Date(time * 1000));
}

const COLORS: Record<Exclude<Dir, 'none' | 'flat'> | 'flat', { line: string; top: string; bottom: string }> = {
  up: { line: '#ff4b5c', top: 'rgba(255, 75, 92, 0.32)', bottom: 'rgba(255, 75, 92, 0.02)' },
  down: { line: '#16c784', top: 'rgba(22, 199, 132, 0.32)', bottom: 'rgba(22, 199, 132, 0.02)' },
  flat: { line: '#c5d0de', top: 'rgba(197, 208, 222, 0.2)', bottom: 'rgba(197, 208, 222, 0.02)' },
};

export class ChartPane {
  private chart: IChartApi;
  private series: ISeriesApi<'Area'>;
  private lines: IPriceLine[] = [];
  private lineSig = '';
  private dataSig = '';
  private dir: Dir = 'none';
  private levels: number[] = [];
  private first = true;
  private points = 0;
  private ro: ResizeObserver;

  constructor(private container: HTMLElement) {
    this.chart = createChart(container, {
      width: Math.max(10, container.clientWidth),
      height: Math.max(10, container.clientHeight),
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: '#93a0b5',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: 'rgba(36, 48, 68, 0.55)' },
        horzLines: { color: 'rgba(36, 48, 68, 0.55)' },
      },
      rightPriceScale: { borderColor: '#243044' },
      timeScale: {
        borderColor: '#243044',
        timeVisible: true,
        secondsVisible: false,
        tickMarkFormatter: (time: Time) => taipeiStamp(time, false),
      },
      localization: {
        locale: 'zh-TW',
        timeFormatter: (time: Time) => taipeiStamp(time, true),
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: '#5c6b80', labelBackgroundColor: '#1c2433' },
        horzLine: { color: '#5c6b80', labelBackgroundColor: '#1c2433' },
      },
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: false,
      },
      handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: true },
    });
    this.series = this.chart.addAreaSeries({
      lineWidth: 2,
      priceLineVisible: true,
      lastValueVisible: true,
      crosshairMarkerVisible: true,
      priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
      autoscaleInfoProvider: (original: () => AutoscaleInfo | null) => this.autoscale(original),
    });
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
    requestAnimationFrame(() => this.resize());
  }

  private resize(): void {
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    if (width < 2 || height < 2) return;
    this.chart.applyOptions({ width, height });
  }

  private autoscale(original: () => AutoscaleInfo | null): AutoscaleInfo | null {
    const info = original();
    if (!info || !this.levels.length) return info;
    const minValue = Math.min(info.priceRange.minValue, ...this.levels);
    const maxValue = Math.max(info.priceRange.maxValue, ...this.levels);
    const pad = (maxValue - minValue) * 0.08 || 1;
    return {
      priceRange: { minValue: minValue - pad, maxValue: maxValue + pad },
      margins: info.margins,
    };
  }

  update(data: { time: number; value: number }[], levels: LevelSpec[], dir: Dir): void {
    const tone = dir === 'up' || dir === 'down' ? dir : 'flat';
    if (tone !== this.dir) {
      this.dir = tone;
      const color = COLORS[tone];
      this.series.applyOptions({
        lineColor: color.line,
        topColor: color.top,
        bottomColor: color.bottom,
        priceLineColor: color.line,
      });
    }
    const dataSig = `${data.length}:${data.at(-1)?.time ?? ''}:${data.at(-1)?.value ?? ''}`;
    const lineSig = levels.map((level) => `${level.title}@${level.price}`).join('|');
    if (dataSig === this.dataSig && lineSig === this.lineSig) return;
    const linesChanged = lineSig !== this.lineSig;
    const stick = !this.first && Math.abs(this.chart.timeScale().scrollPosition()) < 2;
    this.dataSig = dataSig;
    this.lineSig = lineSig;
    this.levels = levels.map((level) => level.price);
    const seriesData: LineData[] = data.map((point) => ({
      time: point.time as UTCTimestamp,
      value: point.value,
    }));
    this.series.setData(seriesData);
    if (linesChanged) {
      for (const line of this.lines) this.series.removePriceLine(line);
      this.lines = levels.map((level) =>
        this.series.createPriceLine({
          price: level.price,
          color: level.color,
          lineWidth: 1,
          lineStyle: LINE_STYLE[level.style],
          axisLabelVisible: false,
          title: level.title,
        }),
      );
    }
    const grewFromEmpty = this.points === 0 && seriesData.length > 0;
    this.points = seriesData.length;
    if (grewFromEmpty || this.first) {
      this.chart.timeScale().fitContent();
      this.first = false;
    } else if (stick) {
      this.chart.timeScale().scrollToRealTime();
    }
  }

  destroy(): void {
    this.ro.disconnect();
    this.chart.remove();
  }
}
