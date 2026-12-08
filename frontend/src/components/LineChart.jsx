import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  PADDING,
  epochAxisTicks,
  formatTick,
  formatValue,
  indexForStep,
  latestValue,
  nearestIndex,
  scalePoints,
  trend,
  xTicks,
  yTicks,
} from '../lib/chart-data.js';

const TREND_ARROWS = { down: '↓', up: '↑', flat: '→' };

// Hover tooltip geometry (in SVG viewBox units): a small box drawn to the
// right of the hovered point, flipped to the left near the right edge.
const TOOLTIP = { width: 118, rowHeight: 18, padY: 8, gap: 10 };

function tooltipLayout(hoverPoint, plotRight, baseline, metricName) {
  const rows = [
    String(hoverPoint.step),
    ...(hoverPoint.epoch != null ? [String(hoverPoint.epoch)] : []),
    metricName,
  ];

  const width = TOOLTIP.width;
  const height = TOOLTIP.padY * 2 + TOOLTIP.rowHeight * rows.length;
  const flip = hoverPoint.x + TOOLTIP.gap + width > plotRight;
  const x = flip ? hoverPoint.x - TOOLTIP.gap - width : hoverPoint.x + TOOLTIP.gap;
  const y = Math.max(PADDING.top + 2, Math.min(hoverPoint.y - height / 2, baseline - height - 2));

  return { rows, width, height, x, y };
}

const TOOLTIP_COLUMN_GAP = 8;

// Tooltip rows laid out as two left-aligned columns — all labels share an x
// (first letters line up) and all values share an x (first digits line up).
// Column x positions are derived from measured text widths so the whole
// block sits centred horizontally inside the tooltip box.
function TooltipRows({ width, rows }) {
  const labelRefs = useRef([]);
  const valueRefs = useRef([]);
  const [layout, setLayout] = useState({ labelX: 9, valueX: 62 });

  useLayoutEffect(() => {
    const textLength = (el) => (el ? el.getComputedTextLength() : 0);
    const labelWidth = Math.max(0, ...labelRefs.current.map(textLength));
    const valueWidth = Math.max(0, ...valueRefs.current.map(textLength));
    if (!labelWidth && !valueWidth) return;

    const blockWidth = labelWidth + TOOLTIP_COLUMN_GAP + valueWidth;
    const labelX = Math.max(6, (width - blockWidth) / 2);
    const valueX = labelX + labelWidth + TOOLTIP_COLUMN_GAP;

    setLayout((prev) =>
      prev.labelX === labelX && prev.valueX === valueX ? prev : { labelX, valueX },
    );
  }, [rows, width]);

  return rows.map((row, rowIndex) => {
    const y = TOOLTIP.padY + rowIndex * TOOLTIP.rowHeight + TOOLTIP.rowHeight / 2 + 3.5;

    return (
      <g key={row.label}>
        <text
          ref={(el) => {
            labelRefs.current[rowIndex] = el;
          }}
          className={
            row.metric ? 'chart-tooltip-label chart-tooltip-metric' : 'chart-tooltip-label'
          }
          x={layout.labelX}
          y={y}
        >
          {row.label}
        </text>
        <text
          ref={(el) => {
            valueRefs.current[rowIndex] = el;
          }}
          className="chart-tooltip-value"
          x={layout.valueX}
          y={y}
        >
          {row.value}
        </text>
      </g>
    );
  });
}

// Tooltip box drawn beside the hovered point: step, epoch (when tracked) and
// the metric value, with the metric row accented.
function ChartTooltip({ hoverPoint, plotRight, baseline, name }) {
  const tip = tooltipLayout(hoverPoint, plotRight, baseline, name);
  const rows = [
    { label: 'step', value: tip.rows[0] },
    ...(hoverPoint.epoch != null ? [{ label: 'epoch', value: tip.rows[1] }] : []),
    { label: name, value: formatValue(hoverPoint.value), metric: true },
  ];

  return (
    <g className="chart-tooltip" transform={`translate(${tip.x} ${tip.y})`}>
      <rect className="chart-tooltip-box" width={tip.width} height={tip.height} rx={4} />
      <TooltipRows width={tip.width} rows={rows} />
    </g>
  );
}

// Hand-rolled SVG line chart with proper axes: y gridlines with value labels
// on the left, x tick labels along the bottom and axis lines framing the
// plot area. X ticks are standardised to nice round epoch numbers when the
// series is epoch-tracked, otherwise nice round step values. Charts render
// in a uniform 2-per-row grid; each chart tracks its own hover state so the
// tooltip appears only on the chart under the cursor.
export default function LineChart({ name, points, width = 600, height = 220 }) {
  const svgRef = useRef(null);
  const [hoverStep, setHoverStep] = useState(null);

  const scaled = useMemo(() => scalePoints(points, width, height), [points, width, height]);
  const yTickList = useMemo(() => yTicks(points, height), [points, height]);
  const epochAxis = useMemo(() => epochAxisTicks(scaled), [scaled]);
  const xTickList = useMemo(() => epochAxis ?? xTicks(scaled), [scaled, epochAxis]);
  const xUnit = epochAxis ? 'epoch' : 'step';

  const last = latestValue(points);
  const arrow = TREND_ARROWS[trend(points)];
  const path = scaled
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(2)},${point.y.toFixed(2)}`)
    .join(' ');

  const plotRight = width - PADDING.right;
  const baseline = height - PADDING.bottom;

  // Area under the line: the line path closed down to the baseline.
  let area = null;
  if (scaled.length > 1) {
    const firstX = scaled[0].x.toFixed(2);
    const lastX = scaled[scaled.length - 1].x.toFixed(2);
    const floor = baseline.toFixed(2);
    area = `${path} L${lastX},${floor} L${firstX},${floor} Z`;
  }

  const { minIndex, maxIndex } = useMemo(() => {
    if (!points.length) return { minIndex: 0, maxIndex: 0 };

    let low = 0;
    let high = 0;
    points.forEach((entry, index) => {
      if (entry.value < points[low].value) low = index;
      if (entry.value > points[high].value) high = index;
    });

    return { minIndex: low, maxIndex: high };
  }, [points]);

  const hovered = hoverStep != null ? indexForStep(points, hoverStep) : null;
  const hoverPoint = hovered != null ? scaled[hovered] : null;

  function handleMove(event) {
    if (!scaled.length || !svgRef.current) return;

    const bounds = svgRef.current.getBoundingClientRect();
    const x = ((event.clientX - bounds.left) / bounds.width) * width;
    setHoverStep(scaled[nearestIndex(scaled, x)].step);
  }

  if (!points.length) {
    return (
      <figure className="chart-card">
        <figcaption className="chart-title">{name}</figcaption>
        <div className="chart-empty">No data yet</div>
      </figure>
    );
  }

  return (
    <figure className="chart-card">
      <figcaption className="chart-title">
        <span>{name}</span>
        <span className={`chart-badge${trend(points) === 'down' ? ' badge-down' : ''}`}>
          {formatValue(last.value)} {arrow}
        </span>
      </figcaption>
      <svg
        ref={svgRef}
        className="chart-svg"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`${name} chart with ${points.length} points`}
        onMouseMove={handleMove}
        onMouseLeave={() => setHoverStep(null)}
      >
        {/* Y gridlines and value labels */}
        {yTickList.map((tick) => (
          <g key={`y-${tick.value}`}>
            <line
              className="chart-gridline"
              x1={PADDING.left}
              y1={tick.y}
              x2={plotRight}
              y2={tick.y}
            />
            <text className="chart-y-label" x={PADDING.left - 8} y={tick.y + 3.5} textAnchor="end">
              {formatTick(tick.value)}
            </text>
          </g>
        ))}

        {/* Axes, series area, line and min/max markers */}
        <line
          className="chart-axis"
          x1={PADDING.left}
          y1={PADDING.top}
          x2={PADDING.left}
          y2={baseline}
        />
        <line className="chart-axis" x1={PADDING.left} y1={baseline} x2={plotRight} y2={baseline} />
        {area && <path className="chart-area" d={area} />}
        <path className="chart-line" d={path} />
        {minIndex !== maxIndex && (
          <>
            <circle
              className="chart-marker chart-marker-min"
              cx={scaled[minIndex].x}
              cy={scaled[minIndex].y}
              r={2.5}
            />
            <circle
              className="chart-marker chart-marker-max"
              cx={scaled[maxIndex].x}
              cy={scaled[maxIndex].y}
              r={2.5}
            />
          </>
        )}

        {/* X ticks */}
        {xTickList.map((tick, tickIndex) => (
          <g key={`x-${tickIndex}`}>
            <line
              className="chart-tick-line"
              x1={tick.x}
              y1={baseline}
              x2={tick.x}
              y2={baseline + 4}
            />
            <text className="chart-tick-label" x={tick.x} y={height - 8}>
              {tick.epoch != null ? tick.epoch : formatTick(tick.value)}
            </text>
          </g>
        ))}

        {/* Hover crosshair and tooltip */}
        {hoverPoint && (
          <g>
            <line
              className="chart-crosshair"
              x1={hoverPoint.x}
              y1={PADDING.top}
              x2={hoverPoint.x}
              y2={baseline}
            />
            <circle className="chart-hover-dot" cx={hoverPoint.x} cy={hoverPoint.y} r={3} />
          </g>
        )}
        {hoverPoint && (
          <ChartTooltip
            hoverPoint={hoverPoint}
            plotRight={plotRight}
            baseline={baseline}
            name={name}
          />
        )}
      </svg>
      <div className="chart-axis-note">
        x-axis: {xUnit} · y-axis: {name}
      </div>
    </figure>
  );
}
