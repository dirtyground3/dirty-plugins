// The shapes and colours the suite's icons are drawn with: the header buttons and DirtyUI's menu pages.
import type { SVGProps } from "react";
import { React } from "./host";

export function Art({ view = "0 0 24 24", children, ...svg }: { view?: string } & SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox={view} {...svg}>
      {children}
    </svg>
  );
}

/** A dash of "0 4" makes dots four apart. */
export function line(d: string, color: string, width = 2, dash?: string) {
  return (
    <path
      d={d}
      fill="none"
      stroke={color}
      strokeWidth={width}
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeDasharray={dash}
    />
  );
}

export function solid(d: string, color: string) {
  return <path d={d} fill={color} />;
}

export function dot(x: number, y: number, r: number, color: string) {
  return <circle cx={x} cy={y} r={r} fill={color} />;
}

export function block(x: number, y: number, width: number, height: number, color: string, rx?: number) {
  return <rect x={x} y={y} width={width} height={height} rx={rx} fill={color} />;
}

export function sparkle(x: number, y: number, r: number, color: string) {
  const k = r * 0.15;
  return solid(
    `M${x} ${y - r}Q${x + k} ${y - k} ${x + r} ${y}Q${x + k} ${y + k} ${x} ${y + r}` +
      `Q${x - k} ${y + k} ${x - r} ${y}Q${x - k} ${y - k} ${x} ${y - r}Z`,
    color,
  );
}

/** The colours of Midnight's and Tropical Punch's outlines, and of the one detail that is filled. */
export const LINE_COLORS = {
  classic: ["#54d5ca", "#54d5ca", "#54d5ca", "#f3c779"],
  tropical: ["#65e8ca", "#5fbdea", "#ff7f6e", "#ffd166"],
} as const;

export const PINK = "#ff82cb",
  AQUA = "#7ee7e7",
  LEMON = "#ffd166",
  LILAC = "#b894ff",
  SUGAR = "#fff5fc";

export function glossy(x: number, y: number, r: number, color: string) {
  return (
    <g>
      {dot(x, y, r, color)}
      {dot(x - r * 0.34, y - r * 0.36, r * 0.24, "#fff")}
    </g>
  );
}

const SPRITE_COLORS: Record<string, string> = {
  C: "#2de2e6",
  Y: "#f9f871",
  R: "#ff3864",
  W: "#f7f0ff",
  K: "#171128",
};

/** Sixteen rows of sixteen colour letters. Each colour becomes one path of whole-pixel runs. */
export function sprite(rows: string[], className?: string) {
  const runs: Record<string, string> = {};
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; ) {
      const color = row[x];
      let width = 1;
      while (row[x + width] === color) width++;
      if (color !== ".") runs[color] = (runs[color] || "") + `M${x} ${y}h${width}v1h-${width}z`;
      x += width;
    }
  });
  return (
    <svg className={className} viewBox="0 0 16 16" shapeRendering="crispEdges">
      {Object.keys(runs).map(color => (
        <path key={color} d={runs[color]} fill={SPRITE_COLORS[color]} />
      ))}
    </svg>
  );
}

export const INK = "#3b3440",
  CREAM = "#fffaf0",
  TEAL = "#0b7274",
  AMBER = "#f2b134",
  CORAL = "#e76f51",
  DENIM = "#5c7cba";

export function inked(d: string, color: string, width = 1.1) {
  return <path d={d} fill={color} stroke={INK} strokeWidth={width} strokeLinejoin="round" />;
}

export const STIJL_RED = "#dc5e5f",
  STIJL_BLUE = "#5b9acf",
  STIJL_GREY = "#dcdcdc",
  STIJL_CHARCOAL = "#282828",
  /** The ground of a picture or a film strip's holes, and the grey block among the red and blue ones. */
  STIJL_PAPER = "#f2f2f2",
  STIJL_NEUTRAL = "#c8c8c8";
