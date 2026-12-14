import { getLocale, t } from './i18n';
import { type timelineRates, typingSpeedBand, type TimelineWindow } from './timeline';

export function showTimeline(parent: HTMLElement, windows: TimelineWindow[], speedData: ReturnType<typeof timelineRates>,
  duration: (ms: number) => string, review: (sequence: number) => void) {
  if (!windows.length) return;
  const locale = getLocale();
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' });
  const { rates, samples, median, bands } = speedData;
  const total = windows[windows.length - 1].last.elapsed;
  const x = (elapsed: number) => 4 + 992 * (elapsed / (total || 1));
  const y = (value: number, max: number, min = 0) => max === min ? 50 : 96 - 92 * ((value - min) / (max - min));
  const figure = parent.createEl('section', { cls: 'human-proof-timeline', attr: { 'aria-label': t('timelineTitle') } });
  const plot = (title: string, kind: string, min: number, max: number, path: string) => {
    const heading = figure.createEl('h3', { text: title });
    const row = figure.createDiv({ cls: ['human-proof-timeline-plot', kind] });
    const scale = row.createDiv({ cls: 'human-proof-timeline-scale', attr: { 'aria-hidden': 'true' } });
    if (kind === 'human-proof-timeline-length') {
      if (max === min) {
        scale.addClass('is-constant');
        scale.createSpan({ text: number.format(max) });
      } else {
        scale.createSpan({ text: t('timelineScaleMax', { count: number.format(max) }) });
        scale.createSpan({ text: t('timelineScaleMin', { count: number.format(min) }) });
      }
    } else {
      scale.createSpan({ text: number.format(max) });
      scale.createSpan({ text: number.format(min) });
    }
    const frame = row.createDiv({ cls: 'human-proof-timeline-frame', attr: { role: 'slider', tabindex: '0',
      'aria-label': title, 'aria-valuemin': '0', 'aria-valuemax': String(positions.length - 1) } });
    const svg = frame.createSvg('svg', { attr: { viewBox: '0 0 1000 100', preserveAspectRatio: 'none', 'aria-hidden': 'true' } });
    svg.createSvg('path', { cls: 'human-proof-timeline-grid', attr: { d: 'M4 4H996 M4 96H996' } });
    svg.createSvg('path', { cls: 'human-proof-timeline-data', attr: { d: path } });
    const guide = svg.createSvg('line', { cls: 'human-proof-timeline-guide', attr: { y1: 4, y2: 96 } });
    const dot = svg.createSvg('ellipse', { cls: 'human-proof-timeline-dot', attr: { rx: 4, ry: 3 } });
    return { heading, frame, svg, guide, dot, min, max };
  };

  const signsMax = Math.max(...windows.map(window => window.high.characters));
  const signsMin = Math.min(...windows.map(window => window.low.characters));
  const positions: { point: TimelineWindow['last']; rate: number | null }[] = [];
  let signsPath = '';
  for (const [index, window] of windows.entries()) {
    const { first, low, high, last } = window;
    const points = [...new Set([first, low, high, window.firstTimed, window.lastTimed, last].filter(point => point !== undefined))]
      .sort((a, b) => a.elapsed - b.elapsed || a.sequence - b.sequence);
    for (const point of points) {
      positions.push({ point, rate: point.typingSince === undefined ? null : rates[index] });
      const position = x(point.elapsed), level = y(point.characters, signsMax, signsMin);
      signsPath += signsPath ? `H${position}V${level}` : `M${position} ${level}h0`;
    }
  }
  const signs = plot(t('timelineCharacters'), 'human-proof-timeline-length', signsMin, signsMax, signsPath);

  const maximum = Math.max(0, ...samples);
  const rateMax = Math.max(1, Math.ceil(maximum));
  const ratePath = positions.map(({ point, rate }, index) => {
    if (rate === null || point.typingSince === undefined) return '';
    const previous = positions[index - 1];
    const start = x(Math.max(point.typingSince, previous?.point.elapsed ?? 0));
    const end = x(point.elapsed), level = y(rate, rateMax);
    return previous?.point.typingSince === point.typingSince && previous.rate !== null
      ? `V${level}H${end}` : `M${start} ${level}H${end}`;
  }).join('');
  const speed = median !== null ? plot(t('timelineSpeed'), 'human-proof-timeline-speed', 0, rateMax, ratePath) : null;
  const axis = figure.createDiv({ cls: 'human-proof-timeline-time' });
  axis.createSpan({ text: duration(0) });
  axis.createSpan({ text: t('timelineAxis') });
  axis.createSpan({ text: duration(total) });
  const readout = figure.createEl('p', { cls: 'human-proof-timeline-readout' });
  let typingLevelLabel: HTMLElement | undefined;
  if (speed && median !== null) {
    const references = [
      ['max', 'timelineMaximum', maximum],
      ['mean', 'timelineMean', samples.reduce((sum, value) => sum + value, 0) / samples.length],
      ['median', 'timelineMedian', median],
      ['min', 'timelineMinimum', Math.min(...samples)]
    ] as const;
    const legend = figure.createDiv({ cls: 'human-proof-timeline-legend' });
    const typingLevel = t(typingSpeedBand(median).level).toLocaleLowerCase(locale);
    for (const [kind, label, value] of references) {
      const cls = ['human-proof-timeline-reference', `is-${kind}`];
      const level = y(value, rateMax);
      speed.svg.createSvg('path', { attr: { class: cls.join(' '), d: `M4 ${level}H996` } });
      const entry = legend.createSpan({ cls, text: t(label, { rate: number.format(value), level: typingLevel }) });
      if (kind === 'median') typingLevelLabel = entry;
    }
    const activeMs = bands.reduce((sum, band) => sum + band.activeMs, 0);
    const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });
    const table = figure.createEl('table');
    table.createEl('caption', { text: t('timeByTypingLevel', { total: duration(activeMs) }) });
    const headings = table.createEl('thead').createEl('tr');
    for (const label of [t('copyTestLevel'), t('bandRateUnit'), t('bandDuration'), '%']) {
      headings.createEl('th', { text: label, attr: { scope: 'col' } });
    }
    const body = table.createEl('tbody');
    for (const band of bands) {
      const row = body.createEl('tr');
      row.createEl('th', { text: t(band.level), attr: { scope: 'row' } });
      const min = number.format(band.min);
      row.createEl('td', { text: band.max === undefined ? t('bandFrom', { min }) : t('bandRange', { min, max: number.format(band.max) }) });
      row.createEl('td', { text: duration(band.activeMs) });
      row.createEl('td', { text: percent.format(band.activeMs / activeMs) });
    }
  }
  const replay = figure.createEl('button', { text: t('reviewInReplay'), attr: { type: 'button' } });
  const plots = speed ? [signs, speed] : [signs];
  let selected = positions.length - 1;
  let displayed = -1;
  replay.addEventListener('click', () => review(positions[selected].point.sequence));
  const select = (index: number) => {
    if (displayed === index) return;
    displayed = index;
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
    for (const { frame } of plots) {
      frame.setAttribute('aria-valuenow', String(index));
      frame.setAttribute('aria-valuetext', summary);
    }
  };
  for (const { frame, svg } of plots) {
    const inspect = (event: PointerEvent) => {
      const bounds = svg.getBoundingClientRect();
      if (!bounds.width) return;
      const position = (event.clientX - bounds.left) * 1000 / bounds.width;
      let low = 0, high = positions.length;
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (x(positions[mid].point.elapsed) <= position) low = mid + 1;
        else high = mid;
      }
      const left = Math.max(0, low - 1), right = Math.min(low, positions.length - 1);
      const nearest = position - x(positions[left].point.elapsed) < x(positions[right].point.elapsed) - position ? left : right;
      select(nearest);
    };
    const leave = () => select(selected);
    frame.addEventListener('pointermove', inspect);
    frame.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      frame.setPointerCapture(event.pointerId);
      inspect(event);
    });
    frame.addEventListener('pointerup', event => {
      if (event.button !== 0) return;
      inspect(event);
      selected = displayed;
    });
    frame.addEventListener('pointercancel', leave);
    frame.addEventListener('pointerleave', leave);
    frame.addEventListener('keydown', event => {
      switch (event.key) {
        case 'ArrowLeft': case 'ArrowDown': selected = Math.max(0, selected - 1); break;
        case 'ArrowRight': case 'ArrowUp': selected = Math.min(positions.length - 1, selected + 1); break;
        case 'Home': selected = 0; break;
        case 'End': selected = positions.length - 1; break;
        case 'Enter': review(positions[selected].point.sequence); break;
        default: return;
      }
      event.preventDefault();
      select(selected);
    });
    frame.addEventListener('blur', leave);
  }
  select(selected);
  return { helpLabel: (speed ?? signs).heading, typingLevelLabel };
}
