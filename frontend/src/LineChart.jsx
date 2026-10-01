import React, { useMemo, useRef } from 'react';
import { PADDING, epochTicks, formatValue, indexForStep, latestValue, nearestIndex, scalePoints, trend } from './chart-data.js';

const TREND_ARROWS = { down: '↓', up: '↑', flat: '→' };

// Hand-rolled SVG line chart: polyline, hover crosshair, latest-value badge
// and min/max markers. The hero chart and metric grid panels share one
// component; `hoverStep` syncs the crosshair across charts on the page.
export default function LineChart({ name, points, width = 600, height = 220, large = false, hoverStep, onHoverStep }) {
  const svgRef = useRef(null);
  const scaled = useMemo(() => scalePoints(points, width, height), [points, width, height]);
  const ticks = useMemo(() => (large ? epochTicks(scaled) : []), [scaled, large]);

  const last = latestValue(points);
  const arrow = TREND_ARROWS[trend(points)];
  const path = scaled.map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(' ');
  const area = scaled.length > 1
    ? `${path} L${scaled[scaled.length - 1].x.toFixed(2)},${height - PADDING.bottom} L${scaled[0].x.toFixed(2)},${height - PADDING.bottom} Z`
    : null;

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
    if (!onHoverStep || !scaled.length || !svgRef.current) return;
    const bounds = svgRef.current.getBoundingClientRect();
    const x = ((event.clientX - bounds.left) / bounds.width) * width;
    onHoverStep(scaled[nearestIndex(scaled, x)].step);
  }

  if (!points.length) {
    return (
      <figure className={`chart-card${large ? ' chart-hero' : ''}`}>
        <figcaption className="chart-title">{name}</figcaption>
        <div className="chart-empty">No data yet</div>
      </figure>
    );
  }

  return (
    <figure className={`chart-card${large ? ' chart-hero' : ''}`}>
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
        onMouseLeave={() => onHoverStep?.(null)}
      >
        {area && <path className="chart-area" d={area} />}
        <path className="chart-line" d={path} />
        {minIndex !== maxIndex && (
          <>
            <circle className="chart-marker chart-marker-min" cx={scaled[minIndex].x} cy={scaled[minIndex].y} r={large ? 3.5 : 2.5} />
            <circle className="chart-marker chart-marker-max" cx={scaled[maxIndex].x} cy={scaled[maxIndex].y} r={large ? 3.5 : 2.5} />
          </>
        )}
        {ticks.map((tick) => (
          <g key={tick.epoch}>
            <line className="chart-tick-line" x1={tick.x} y1={PADDING.top} x2={tick.x} y2={height - PADDING.bottom} />
            <text className="chart-tick-label" x={tick.x} y={height - 6}>{`e${tick.epoch}`}</text>
          </g>
        ))}
        {hoverPoint && (
          <g>
            <line className="chart-crosshair" x1={hoverPoint.x} y1={PADDING.top} x2={hoverPoint.x} y2={height - PADDING.bottom} />
            <circle className="chart-hover-dot" cx={hoverPoint.x} cy={hoverPoint.y} r={large ? 4 : 3} />
          </g>
        )}
      </svg>
      <div className="chart-axis-note">
        {hoverPoint
          ? `${name} ${formatValue(hoverPoint.value)} — step ${hoverPoint.step}${hoverPoint.epoch ? `, epoch ${hoverPoint.epoch}` : ''}`
          : `step ${last.step} — min ${formatValue(points[minIndex].value)} / max ${formatValue(points[maxIndex].value)}`}
      </div>
    </figure>
  );
}
