/**
 * Screenshot, in the menu, saves one picture of the whole grid: each screen's current frame where and as the screen
 * shows it, with its crop, zoom, turn and flips, but without controls, captions or other overlays. It reads the
 * geometry the browser has laid out rather than the screens' settings, so it matches what is on screen.
 */

/** A 2D transform as CSS writes it: x' = a·x + c·y + e and y' = b·x + d·y + f. */
export type Matrix = [a: number, b: number, c: number, d: number, e: number, f: number];
export type Size = { width: number; height: number };
export type Box = Size & { x: number; y: number };
/** One axis of object-position: a length plus a share of the space the picture leaves free. */
export type Offset = { px: number; share: number };

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const CENTER: Offset = { px: 0, share: 0.5 };
const KEYWORDS: Record<string, number> = { left: 0, top: 0, center: 0.5, right: 1, bottom: 1 };
/** The longest side of the picture: enough for 8K, small enough for every browser's canvas. */
export const MAX_SIDE = 7680;
const QUALITY = 0.92;
/** HTMLMediaElement.HAVE_CURRENT_DATA: the screen has a frame to draw. */
const HAS_FRAME = 2;

/** A computed transform: none, matrix() or matrix3d(). */
export function parseMatrix(value: string): Matrix {
  const match = /^matrix(3d)?\(([^)]*)\)$/.exec(value.trim());
  const n = match ? match[2].split(",").map(Number) : [];
  if (!match || n.length !== (match[1] ? 16 : 6) || !n.every(Number.isFinite)) return IDENTITY;
  return match[1] ? [n[0], n[1], n[4], n[5], n[12], n[13]] : [n[0], n[1], n[2], n[3], n[4], n[5]];
}

/** A computed transform-origin, in pixels from the element's corner. */
export function parseOrigin(value: string, size: Size): [number, number] {
  const [x, y] = value.trim().split(/\s+/).map(parseFloat);
  return [Number.isFinite(x) ? x : size.width / 2, Number.isFinite(y) ? y : size.height / 2];
}

function offset(token: string | undefined): Offset {
  if (token === undefined) return CENTER;
  if (token in KEYWORDS) return { px: 0, share: KEYWORDS[token] };
  const match = /^(-?\d*\.?\d+(?:e-?\d+)?)(%|px)$/.exec(token);
  if (!match) return CENTER;
  const value = Number(match[1]);
  return match[2] === "%" ? { px: 0, share: value / 100 } : { px: value, share: 0 };
}

/** A computed object-position; anything other than two plain offsets falls back to the middle. */
export function parsePosition(value: string): [Offset, Offset] {
  const tokens = value.trim().split(/\s+/);
  return tokens.length === 2 ? [offset(tokens[0]), offset(tokens[1])] : [CENTER, CENTER];
}

/** Where object-fit and object-position put a picture inside its element's box. */
export function pictureBox(box: Size, picture: Size, fit: string, position: [Offset, Offset]): Box {
  if (fit === "fill") return { x: 0, y: 0, ...box };
  const contain = Math.min(box.width / picture.width, box.height / picture.height);
  const scale =
    fit === "cover"
      ? Math.max(box.width / picture.width, box.height / picture.height)
      : fit === "none"
        ? 1
        : fit === "scale-down"
          ? Math.min(1, contain)
          : contain;
  const width = picture.width * scale;
  const height = picture.height * scale;
  const [x, y] = position;
  return { x: x.px + x.share * (box.width - width), y: y.px + y.share * (box.height - height), width, height };
}

/**
 * The transform from an element's own coordinates to the page. A point p shows at L + o + M(p - o) + t, where L is
 * the element's corner before the transform: the transformed corners' smallest x and y sit at the bounds' corner.
 */
export function placement(
  size: Size,
  transform: Matrix,
  origin: [number, number],
  bounds: { left: number; top: number },
): Matrix {
  const [a, b, c, d, e, f] = transform;
  const [ox, oy] = origin;
  const corners = [
    [0, 0],
    [size.width, 0],
    [0, size.height],
    [size.width, size.height],
  ].map(([x, y]) => [ox + a * (x - ox) + c * (y - oy) + e, oy + b * (x - ox) + d * (y - oy) + f]);
  const left = bounds.left - Math.min(...corners.map(([x]) => x));
  const top = bounds.top - Math.min(...corners.map(([, y]) => y));
  return [a, b, c, d, left + ox - a * ox - c * oy + e, top + oy - b * ox - d * oy + f];
}

/**
 * Pixels in the picture for each pixel of the grid: enough to keep the sharpest screen's own detail, never less than
 * the display shows, and never past MAX_SIDE.
 */
export function outputScale(grid: Size, densities: number[], deviceRatio: number): number {
  const wanted = Math.max(deviceRatio > 0 ? deviceRatio : 1, ...densities);
  return Math.min(wanted, MAX_SIDE / Math.max(grid.width, grid.height, 1));
}

const pad = (value: number) => String(value).padStart(2, "0");
export function fileName(date: Date): string {
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `multiscreen-${day}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}.jpg`;
}

type Shot = {
  video: HTMLVideoElement;
  /** The screen, which crops its picture, in page coordinates. */
  cell: DOMRect;
  size: Size;
  picture: Box;
  /** From the video's own coordinates to the page. */
  matrix: Matrix;
  filter: string;
  /** Video pixels per page pixel. */
  density: number;
};

/** One screen's frame as the browser shows it, or null while it has none. */
function readShot(cell: HTMLElement): Shot | null {
  const video = cell.querySelector("video");
  if (!video || video.readyState < HAS_FRAME || !video.videoWidth || !video.videoHeight) return null;
  const style = getComputedStyle(video);
  // The used size, unrounded and before the transform.
  const size = {
    width: parseFloat(style.width) || video.clientWidth,
    height: parseFloat(style.height) || video.clientHeight,
  };
  if (!size.width || !size.height) return null;
  const source = { width: video.videoWidth, height: video.videoHeight };
  const picture = pictureBox(size, source, style.objectFit, parsePosition(style.objectPosition));
  const transform = parseMatrix(style.transform);
  const matrix = placement(size, transform, parseOrigin(style.transformOrigin, size), video.getBoundingClientRect());
  const magnified = picture.width * Math.hypot(transform[0], transform[1]);
  return {
    video,
    cell: cell.getBoundingClientRect(),
    size,
    picture,
    matrix,
    filter: style.filter,
    density: magnified > 0 ? source.width / magnified : 1,
  };
}

/** The screens that have a frame to draw; one still loading stays black. */
const shots = (grid: HTMLElement) =>
  Array.from(grid.querySelectorAll<HTMLElement>("[data-ms-screen]"), readShot).filter(shot => shot !== null);

/** Draws a screen on a canvas whose corner is at `corner` in the page. */
function drawShot(
  context: CanvasRenderingContext2D,
  { video, cell, size, picture, matrix, filter }: Shot,
  corner: { left: number; top: number },
  scale: number,
) {
  const [a, b, c, d, e, f] = matrix;
  context.save();
  context.beginPath();
  context.rect(
    (cell.left - corner.left) * scale,
    (cell.top - corner.top) * scale,
    cell.width * scale,
    cell.height * scale,
  );
  context.clip();
  context.setTransform(a * scale, b * scale, c * scale, d * scale, (e - corner.left) * scale, (f - corner.top) * scale);
  // A video also crops its own picture to its box.
  context.beginPath();
  context.rect(0, 0, size.width, size.height);
  context.clip();
  if (filter && filter !== "none") context.filter = filter;
  context.drawImage(video, picture.x, picture.y, picture.width, picture.height);
  context.restore();
}

/** The part of the page a screen's picture fills, without the black bars beside it. */
export function visibleBox(
  picture: Box,
  [a, b, c, d, e, f]: Matrix,
  cell: { left: number; top: number; right: number; bottom: number },
): { left: number; top: number } & Size {
  const corners = [picture.x, picture.x + picture.width].flatMap(x =>
    [picture.y, picture.y + picture.height].map(y => [a * x + c * y + e, b * x + d * y + f]),
  );
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  const left = Math.max(cell.left, Math.min(...xs));
  const top = Math.max(cell.top, Math.min(...ys));
  return {
    left,
    top,
    width: Math.min(cell.right, Math.max(...xs)) - left,
    height: Math.min(cell.bottom, Math.max(...ys)) - top,
  };
}

/** A small picture of what one screen shows, `longest` pixels on its longest side; null while it has no frame. */
export function screenPicture(cell: HTMLElement, longest: number): HTMLCanvasElement | null {
  const shot = readShot(cell);
  if (!shot) return null;
  const box = visibleBox(shot.picture, shot.matrix, shot.cell);
  if (box.width <= 0 || box.height <= 0) return null;
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) return null;
  const shrink = longest / Math.max(box.width, box.height);
  const scale = shrink * (window.devicePixelRatio || 1);
  canvas.width = Math.max(1, Math.round(box.width * scale));
  canvas.height = Math.max(1, Math.round(box.height * scale));
  canvas.style.width = `${box.width * shrink}px`;
  context.imageSmoothingQuality = "high";
  drawShot(context, shot, box, scale);
  return canvas;
}

/** The grid as a JPEG, or null while no screen has a frame. */
export function captureGrid(grid: HTMLElement): Promise<Blob | null> {
  const bounds = grid.getBoundingClientRect();
  const screens = shots(grid);
  if (!screens.length) return Promise.resolve(null);
  const scale = outputScale(
    bounds,
    screens.map(shot => shot.density),
    window.devicePixelRatio,
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bounds.width * scale));
  canvas.height = Math.max(1, Math.round(bounds.height * scale));
  const context = canvas.getContext("2d");
  if (!context) return Promise.reject(new Error("the browser could not make a picture this large"));
  context.fillStyle = "#000";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingQuality = "high";
  for (const shot of screens) drawShot(context, shot, bounds, scale);
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob(
        blob => (blob ? resolve(blob) : reject(new Error("the browser could not make a picture this large"))),
        "image/jpeg",
        QUALITY,
      );
    } catch {
      // A video from another address taints the canvas.
      reject(new Error("the browser does not allow a picture of these videos"));
    }
  });
}

/** Downloads the grid's picture; false while no screen has a frame. */
export async function saveScreenshot(grid: HTMLElement, now = new Date()): Promise<boolean> {
  const blob = await captureGrid(grid);
  if (!blob) return false;
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName(now);
  document.body.appendChild(link);
  link.click();
  link.remove();
  // The download has started from the link; the address is no longer needed after it.
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return true;
}
