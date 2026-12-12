export const DOCUMENT_ZOOM_MIN = 25;
export const DOCUMENT_ZOOM_MAX = 400;

/** Paper dimensions are native layout pixels, never the already-zoomed rectangle. */
export function calculateDocumentFitZoom({pageWidth,pageHeight,viewportWidth,viewportHeight,insetX=0,insetY=0}, mode='fit-page') {
  if (![pageWidth,pageHeight,viewportWidth,viewportHeight].every(value=>Number.isFinite(value)&&value>0)) return null;
  const width=viewportWidth-insetX,height=viewportHeight-insetY;
  if (!(width>0&&height>0)) return null;
  const scale=mode==='auto'?Math.min(1,width/pageWidth):mode==='fit-width'?width/pageWidth:Math.min(width/pageWidth,height/pageHeight);
  return Math.max(DOCUMENT_ZOOM_MIN,Math.min(DOCUMENT_ZOOM_MAX,Math.floor(scale*1000)/10));
}

/** Change document zoom, keeping the Electron/browser UI at its own scale. */
export function attachDocumentZoom(viewport, getEngine, isBusy) {
  let frame = 0, delta = 0;
  const win = viewport.ownerDocument.defaultView;
  const wheel = event => {
    if (!(event.ctrlKey || event.metaKey)) return;
    event.preventDefault(); event.stopPropagation();
    if (!event.deltaY || isBusy() || !getEngine()) return;
    delta += event.deltaY;
    if (!frame) frame = win.requestAnimationFrame(() => {
      frame = 0;
      const engine = getEngine();
      if (engine && !isBusy() && delta) engine.setZoom(Math.max(25, Math.min(400, engine.getZoom() + (delta < 0 ? 10 : -10))));
      delta = 0;
    });
  };
  viewport.addEventListener('wheel', wheel, { passive: false });
  return () => { viewport.removeEventListener('wheel', wheel); if (frame) win.cancelAnimationFrame(frame); };
}
