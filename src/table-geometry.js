// Screen distances include editor zoom. DOCX geometry uses unscaled CSS pixels.
export function drawDimensions(start, end, { zoom, maxWidth, rows, cols }) {
  if (![start.x, start.y, end.x, end.y, zoom, maxWidth].every(Number.isFinite) || zoom <= 0 || maxWidth < 24
      || !Number.isInteger(rows) || rows < 1 || rows > 10 || !Number.isInteger(cols) || cols < 1 || cols > 10) {
    throw new Error('表格尺寸无效');
  }
  const width = Math.min(maxWidth, Math.max(Math.min(cols * 24, maxWidth), Math.abs(end.x - start.x) / zoom));
  const height = Math.min(1200, Math.max(rows * 24, Math.abs(end.y - start.y) / zoom));
  return { rows, cols, width, height, columnWidths: Array(cols).fill(width / cols), rowHeight: height / rows };
}

// One coordinate system for the painted box, limited pointer and DOCX anchor.
export function drawPlacement(start, end, { zoom, rows, cols, bounds, origin }) {
  if (![bounds.left, bounds.top, bounds.right, bounds.bottom, origin.x, origin.y, zoom].every(Number.isFinite) || zoom <= 0) throw new Error('绘表边界无效');
  const minWidth = cols * 24 * zoom, minHeight = rows * 24 * zoom;
  if (bounds.right - bounds.left < minWidth || bounds.bottom - bounds.top < minHeight) throw new Error('当前页面放不下这些行列，请减少行列数');
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const left = clamp(start.x, bounds.left, bounds.right - minWidth);
  const top = clamp(start.y, bounds.top, bounds.bottom - minHeight);
  const right = clamp(end.x, left + minWidth, bounds.right);
  const bottom = clamp(end.y, top + minHeight, Math.min(bounds.bottom, top + 1200 * zoom));
  const size = drawDimensions({ x: left, y: top }, { x: right, y: bottom }, { zoom, rows, cols, maxWidth: (bounds.right - left) / zoom });
  return { ...size, position: { x: (left - origin.x) / zoom, y: (top - origin.y) / zoom },
    box: { left, top, right, bottom }, limited: left !== start.x || top !== start.y || right !== end.x || bottom !== end.y };
}

// Keep the virtual drawing cursor inside its bounds on EVERY input event.
// Remembering an out-of-bounds raw endpoint creates dead travel on reversal.
// Rendering may be frame-batched; pointer state must never wait for that frame.
export function advanceDrawingPointer(previous, raw, start, options) {
  const requested = previous ? {
    x: previous.end.x + raw.x - previous.raw.x,
    y: previous.end.y + raw.y - previous.raw.y,
  } : raw;
  const placement = drawPlacement(start, requested, options);
  return { raw: { ...raw }, end: { x: placement.box.right, y: placement.box.bottom },
    limited: placement.limited || Boolean(previous?.limited && raw.x === previous.raw.x && raw.y === previous.raw.y) };
}
