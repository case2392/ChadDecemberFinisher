// The framing on the crop screen, as plain numbers. A frame is the square of the photo
// that the circle shows: the photo is `width` × `height` pixels, the square is centred
// on (`cx`, `cy`) and `zoom` decides its size, from the whole short side of the photo at
// zoom 1 down to a quarter of it. The square never leaves the photo, so the circle can
// never show an empty area. Every function returns a new frame.
//
// Positions on screen are in "stage pixels": 0 to `stage` across the square on screen.

const MAX_ZOOM = 4;
/** However far it is zoomed, the square keeps at least this many pixels of the photo. */
const MIN_SIDE = 64;

/** How far a photo of this size can be zoomed in. */
export function maxZoom(width, height) {
  return Math.max(1, Math.min(MAX_ZOOM, Math.min(width, height) / MIN_SIDE));
}

/** The side of the square, in pixels of the photo. */
export function frameSide(frame) {
  return Math.min(frame.width, frame.height) / frame.zoom;
}

const between = (value, low, high) => Math.min(Math.max(value, low), high);

/** Puts a frame back inside its limits: zoom in range, the square wholly on the photo. */
function clamp(frame) {
  const zoom = between(frame.zoom, 1, maxZoom(frame.width, frame.height));
  const half = Math.min(frame.width, frame.height) / zoom / 2;
  return {
    ...frame,
    zoom,
    cx: between(frame.cx, half, frame.width - half),
    cy: between(frame.cy, half, frame.height - half),
  };
}

/** The whole photo fitted to the circle: zoom 1, centred. */
export function startFrame(width, height) {
  return { width, height, zoom: 1, cx: width / 2, cy: height / 2 };
}

/**
 * The one move every gesture is made of: the point of the photo that was under stage
 * point `from` ends up under stage point `to`, at `zoom`. A drag keeps the zoom; a zoom
 * with the slider or the keys has `from` and `to` both at the centre; a pinch does both
 * at once, from the old midpoint of the two fingers to the new one.
 */
export function moveFrame(frame, { from, to, zoom = frame.zoom, stage }) {
  const side = frameSide(frame);
  const pointX = frame.cx - side / 2 + (from.x / stage) * side;
  const pointY = frame.cy - side / 2 + (from.y / stage) * side;
  const zoomed = clamp({ ...frame, zoom });
  const newSide = frameSide(zoomed);
  return clamp({
    ...zoomed,
    cx: pointX - (to.x / stage) * newSide + newSide / 2,
    cy: pointY - (to.y / stage) * newSide + newSide / 2,
  });
}

/** The square to cut out of the photo, in its pixels. */
export function frameRect(frame) {
  const side = frameSide(frame);
  return { x: frame.cx - side / 2, y: frame.cy - side / 2, side };
}
