import { getLocale, t } from './i18n';
import { timelineRates, type TimelineWindow } from './timeline';

export function showTimeline(parent: HTMLElement, windows: TimelineWindow[], duration: (ms: number) => string, review: (sequence: number) => void): void {
  if (!windows.length) return;
  const locale = getLocale();
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' });
  const { rates, samples } = timelineRates(windows);
  const total = windows[windows.length - 1].last.elapsed;
  const x = (elapsed: number) => 4 + 992 * (elapsed / (total || 1));
  const y = (value: number, max: number, min = 0) => 96 - 92 * ((value - min) / (max - min));
  const figure = parent.createEl('section', { cls: 'human-proof-timeline', attr: { 'aria-label': t('timelineTitle') } });
  figure.createEl('h3', { text: t('timelineTitle') });
  const svgNode = <K extends keyof SVGElementTagNameMap>(svg: SVGSVGElement, tag: K, attrs: Record<string, string | number>) => {
    const node = svg.ownerDocument.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
    svg.appendChild(node);
    return node;
  };
  const plot = (title: string, kind: string, min: number, max: number, path: string) => {
    figure.createEl('h4', { text: title });
    const row = figure.createDiv({ cls: `human-proof-timeline-plot ${kind}` });
    const scale = row.createDiv({ cls: 'human-proof-timeline-scale', attr: { 'aria-hidden': 'true' } });
    scale.createSpan({ text: number.format(max) });
    scale.createSpan({ text: number.format(min) });
    const svg = row.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 1000 100');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    row.appendChild(svg);
    svgNode(svg, 'path', { d: 'M4 4H996 M4 96H996', class: 'human-proof-timeline-grid' });
    svgNode(svg, 'path', { d: path, class: 'human-proof-timeline-data' });
    const guide = svgNode(svg, 'line', { y1: 4, y2: 96, class: 'human-proof-timeline-guide' });
    const dot = svgNode(svg, 'ellipse', { rx: 4, ry: 3, class: 'human-proof-timeline-dot' });
    return { svg, guide, dot, min, max };
  };

  const signsMax = Math.max(1, ...windows.map(window => window.high.characters));
  const signsMin = Math.min(signsMax - 1, ...windows.map(window => window.low.characters));
  const positions: { point: TimelineWindow['last']; rate: number | null }[] = [];
  let signsPath = '';
  for (const [index, window] of windows.entries()) {
    const { first, low, high, last } = window;
    const points = [...new Set([first, low, high, last])].sort((a, b) => a.elapsed - b.elapsed || a.sequence - b.sequence);
    for (const point of points) {
      positions.push({ point, rate: rates[index] });
      const position = x(point.elapsed), level = y(point.characters, signsMax, signsMin);
      signsPath += signsPath ? `H${position}V${level}` : `M${position} ${level}h0`;
    }
  }
  const signs = plot(t('timelineCharacters'), 'human-proof-timeline-length', signsMin, signsMax, signsPath);

  const measuredRates = samples.sort((a, b) => a - b);
  const count = measuredRates.length;
  const rateMax = Math.max(1, Math.ceil(measuredRates[count - 1] ?? 0));
  let prior = 0;
  const ratePath = windows.map((window, index) => {
    const start = x(window.cutAt ?? prior), end = x(window.last.elapsed);
    prior = window.last.elapsed;
    const measured = rates[index];
    if (measured === null) return '';
    const level = y(measured, rateMax);
    return window.cutAt === undefined && index > 0 && rates[index - 1] !== null ? `V${level}H${end}` : `M${start} ${level}H${end}`;
  }).join('');
  const speed = count ? plot(t('timelineSpeed'), 'human-proof-timeline-speed', 0, rateMax, ratePath) : null;
  const axis = figure.createDiv({ cls: 'human-proof-timeline-time' });
  axis.createSpan({ text: duration(0) });
  axis.createSpan({ text: t('timelineAxis') });
  axis.createSpan({ text: duration(total) });
  if (speed) {
    const references = [
      ['max', 'timelineMaximum', measuredRates[count - 1]],
      ['mean', 'timelineMean', measuredRates.reduce((sum, value) => sum + value, 0) / count],
      ['median', 'timelineMedian', (measuredRates[Math.floor((count - 1) / 2)] + measuredRates[Math.floor(count / 2)]) / 2]
    ] as const;
    const legend = figure.createDiv({ cls: 'human-proof-timeline-legend' });
    for (const [kind, label, value] of references) {
      const cls = `human-proof-timeline-reference is-${kind}`;
      const level = y(value, rateMax);
      svgNode(speed.svg, 'path', { d: `M4 ${level}H996`, class: cls });
      legend.createSpan({ cls, text: t(label, { rate: number.format(value) }) });
    }
  }
  figure.createEl('p', { cls: 'human-proof-timeline-caption', text: t('timelineHelp') });
  const slider = figure.createEl('input', { type: 'range', attr: { min: '0', max: String(positions.length - 1), 'aria-label': t('timelinePosition') } });
  slider.disabled = positions.length === 1;
  const readout = figure.createEl('output');
  const replay = figure.createEl('button', { text: t('reviewInReplay'), attr: { type: 'button' } });
  replay.addEventListener('click', () => review(positions[slider.valueAsNumber].point.sequence));
  const select = (index: number) => {
    slider.value = String(index);
    const { point, rate: measured } = positions[index];
    const position = x(point.elapsed);
    for (const [plot, value] of [[signs, point.characters], [speed, measured]] as const) {
      if (!plot) continue;
      plot.guide.setAttribute('x1', String(position));
      plot.guide.setAttribute('x2', String(position));
      plot.dot.setAttribute('visibility', value === null ? 'hidden' : 'visible');
      plot.dot.setAttribute('cx', String(position));
      plot.dot.setAttribute('cy', String(y(value ?? 0, plot.max, plot.min)));
    }
    const reading = { date: date.format(point.time), count: number.format(point.characters) };
    const summary = measured === null ? t('timelineReading', reading)
      : t('timelineReadingWithSpeed', { ...reading, rate: number.format(measured) });
    readout.setText(summary);
    slider.setAttribute('aria-valuetext', summary);
  };
  slider.addEventListener('input', () => select(slider.valueAsNumber));
  for (const { svg } of speed ? [signs, speed] : [signs]) {
    svg.addEventListener('click', event => {
      const bounds = svg.getBoundingClientRect();
      const position = (event.clientX - bounds.left) * 1000 / bounds.width;
      let nearest = 0, distance = Infinity;
      positions.forEach(({ point }, index) => {
        const candidate = Math.abs(x(point.elapsed) - position);
        if (candidate <= distance) { nearest = index; distance = candidate; }
      });
      select(nearest);
    });
  }
  select(positions.length - 1);
}
