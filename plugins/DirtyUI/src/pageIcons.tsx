import type { ReactNode } from "react";
import {
  AMBER,
  AQUA,
  Art,
  block,
  CORAL,
  CREAM,
  DENIM,
  dot,
  glossy,
  INK,
  inked,
  LEMON,
  LILAC,
  line,
  LINE_COLORS,
  PINK,
  solid,
  sparkle,
  sprite,
  STIJL_BLUE,
  STIJL_CHARCOAL,
  STIJL_GREY,
  STIJL_NEUTRAL,
  STIJL_PAPER,
  STIJL_RED,
  SUGAR,
  TEAL,
} from "../../DirtyPlugins/src/shared/iconArt";
import { React } from "./runtime";

/** Stash's menu pages by their address. */
export const PAGES = {
  "/scenes": "scenes",
  "/images": "images",
  "/groups": "groups",
  "/scenes/markers": "markers",
  "/galleries": "galleries",
  "/performers": "performers",
  "/studios": "studios",
  "/tags": "tags",
} as const;
type PageName = (typeof PAGES)[keyof typeof PAGES];
type PageIcons = Record<PageName, () => JSX.Element> & {
  /** While Stash works on a task, the part that is a `gear` turns. */
  settings(turning: boolean): JSX.Element;
};

const ring = (x: number, y: number, r: number, color: string) => (
  <circle cx={x} cy={y} r={r} fill="none" stroke={color} strokeWidth={2} />
);
const outline = (x: number, y: number, width: number, height: number, color: string, rx: number) => (
  <rect x={x} y={y} width={width} height={height} rx={rx} fill="none" stroke={color} strokeWidth={2} />
);

/** The outline of a gear around the middle, each tooth wider at its foot. */
function teeth(outer: number, inner: number, count = 8) {
  const points = Array.from({ length: count * 4 }, (_, index) => {
    const [radius, angle] = [
      [inner, -14],
      [outer, -9.5],
      [outer, 9.5],
      [inner, 14],
    ][index % 4];
    const turn = ((Math.floor(index / 4) * 45 + angle) * Math.PI) / (22.5 * count);
    return `${(12 + radius * Math.sin(turn)).toFixed(2)} ${(12 - radius * Math.cos(turn)).toFixed(2)}`;
  });
  return `M${points.join("L")}Z`;
}
const gear = (shape: ReactNode) => <g className="dui-gear">{shape}</g>;

/** Midnight and Tropical Punch: outlines with one filled detail. */
function lineIcons([first, second, third, star]: readonly string[]): PageIcons {
  return {
    scenes: () => (
      <Art>
        {outline(2.5, 4, 19, 16, first, 3)}
        {solid("M9.8 8.4v7.2a.7.7 0 0 0 1.1.6l5.5-3.6a.7.7 0 0 0 0-1.2l-5.5-3.6a.7.7 0 0 0-1.1.6z", star)}
      </Art>
    ),
    images: () => (
      <Art>
        {outline(2.5, 4, 19, 16, first, 3)}
        {line("M5.5 16.8l4.3-5 3.4 3.6 2-2 3.3 3.4", third)}
        {sparkle(16.2, 8.8, 2.9, star)}
      </Art>
    ),
    groups: () => (
      <Art>
        {ring(11.5, 11.5, 9, first)}
        {line("M11.5 20.5h10", first)}
        {dot(11.5, 6.8, 2, second)}
        {dot(7.4, 13.9, 2, third)}
        {dot(15.6, 13.9, 2, second)}
        {dot(11.5, 11.5, 1.5, star)}
      </Art>
    ),
    markers: () => (
      <Art>
        {line("M12 21.8S4.8 15.6 4.8 9.7a7.2 7.2 0 0 1 14.4 0c0 5.9-7.2 12.1-7.2 12.1z", third)}
        {sparkle(12, 9.8, 3.9, star)}
      </Art>
    ),
    galleries: () => (
      <Art>
        {line("M7.5 3h11A2.5 2.5 0 0 1 21 5.5V15", second)}
        {outline(3, 7, 14, 13.5, first, 2.5)}
        {line("M5.6 17.6l3-3.4 2.4 2.4 1.2-1.2 2.2 2.2", third, 1.8)}
        {dot(12.6, 11.2, 1.6, star)}
      </Art>
    ),
    performers: () => (
      <Art>
        {ring(11, 8, 4.3, first)}
        {line("M3 20.8a8 8 0 0 1 16 0", third)}
        {sparkle(19.4, 5, 3.9, star)}
      </Art>
    ),
    studios: () => (
      <Art>
        {outline(2.5, 10.5, 12.5, 10, first, 2.5)}
        {line("M15 14.2l6-3v8.6l-6-3", third)}
        {ring(5.6, 5.6, 2.3, second)}
        {dot(12, 5.6, 3, star)}
      </Art>
    ),
    tags: () => (
      <Art>
        {line(
          "M4.5 3.5h6.6a2 2 0 0 1 1.4.6l8 8a2 2 0 0 1 0 2.8l-5.6 5.6a2 2 0 0 1-2.8 0l-8-8a2 2 0 0 1-.6-1.4V4.5a1 1 0 0 1 1-1z",
          first,
        )}
        {dot(8.4, 8.4, 2, star)}
      </Art>
    ),
    settings: () => (
      <Art>
        {gear(
          <React.Fragment>
            {ring(12, 12, 5.8, first)}
            {line(
              "M12 4V1.8M12 20v2.2M4 12H1.8M20 12h2.2M6.3 6.3 4.8 4.8M17.7 17.7l1.5 1.5M6.3 17.7l-1.5 1.5M17.7 6.3l1.5-1.5",
              second,
              2.4,
            )}
          </React.Fragment>,
        )}
        {dot(12, 12, 2.1, star)}
      </Art>
    ),
  };
}

const [MINT, , REEF] = LINE_COLORS.tropical;
const tropicalIcons: PageIcons = {
  ...lineIcons(LINE_COLORS.tropical),
  performers: () => (
    <Art>
      {ring(12, 8, 4.3, MINT)}
      {line("M4 20.8a8 8 0 0 1 16 0", REEF)}
    </Art>
  ),
};

const GRAPE = "#432c50";
const shine = (x: number, y: number, width: number) => block(x, y, width, 1.4, "#fff", 0.7);
const candyIcons: PageIcons = {
  scenes: () => (
    <Art>
      {dot(12, 12, 10.2, PINK)}
      {line("M6 8.4a7 7 0 0 1 4-3.2", "#fff", 1.6)}
      {solid("M9.4 7.9v8.2a.9.9 0 0 0 1.4.7l6.2-4.1a.9.9 0 0 0 0-1.4l-6.2-4.1a.9.9 0 0 0-1.4.7z", SUGAR)}
    </Art>
  ),
  images: () => (
    <Art>
      {block(1.8, 3.4, 20.4, 17.2, AQUA, 4.6)}
      {solid(
        "M1.8 16.2c2.6-5.4 6.4-5.6 9-1.2 2.6-3 7.6-3.4 11.4.6v.4a4.6 4.6 0 0 1-4.6 4.6H6.4a4.6 4.6 0 0 1-4.6-4.4z",
        PINK,
      )}
      {glossy(16.6, 8.4, 2.8, LEMON)}
      {shine(4.6, 5.4, 4.4)}
    </Art>
  ),
  groups: () => (
    <Art>
      {block(1.5, 4.5, 21, 15, SUGAR, 3.2)}
      {line("M4.2 6.6h16M4.2 17.4h16", GRAPE, 1.7, "0 3.9")}
      {block(2.9, 8.6, 5.3, 6.8, PINK, 1.7)}
      {block(9.35, 8.6, 5.3, 6.8, AQUA, 1.7)}
      {block(15.8, 8.6, 5.3, 6.8, LEMON, 1.7)}
    </Art>
  ),
  markers: () => (
    <Art>
      {solid("M12 23S3.8 16 3.8 9.6a8.2 8.2 0 0 1 16.4 0C20.2 16 12 23 12 23z", PINK)}
      {dot(12, 9.8, 4, SUGAR)}
      {dot(12, 9.8, 2.5, LEMON)}
      {dot(7.3, 6.5, 1.1, "#fff")}
    </Art>
  ),
  galleries: () => (
    <Art>
      {block(7.6, 2, 14.6, 14.6, LILAC, 4.2)}
      {block(1.8, 7.4, 14.6, 14.6, GRAPE, 4.4)}
      {block(2.4, 8, 14, 14, AQUA, 4)}
      {solid("M2.4 18.4c1.8-3.4 4.4-3.5 6.2-.8 1.9-1.9 5.2-2 7.8.6A4 4 0 0 1 12.4 22h-6a4 4 0 0 1-4-3.6z", PINK)}
      {dot(12.2, 12, 1.8, LEMON)}
      {shine(4.4, 9.6, 3)}
    </Art>
  ),
  performers: () => (
    <Art>
      {solid("M3.6 20.7c.4-4.3 3.9-6.7 8.4-6.7s8 2.4 8.4 6.7a1.7 1.7 0 0 1-1.7 1.8H5.3a1.7 1.7 0 0 1-1.7-1.8z", PINK)}
      {line("M6.7 18.7c.5-1.2 1.3-1.9 2.4-2.4", "#fff", 1.4)}
      {glossy(12, 7.2, 5, LEMON)}
    </Art>
  ),
  studios: () => (
    <Art>
      {solid("M15 15l5.6-3.4a1 1 0 0 1 1.6.9v7a1 1 0 0 1-1.6.9L15 17z", AQUA)}
      {block(1.8, 10.6, 14.4, 11.4, PINK, 3.8)}
      {glossy(5.6, 6.6, 3.8, LEMON)}
      {glossy(13, 5.8, 4.5, LILAC)}
      {shine(4, 12.6, 4)}
    </Art>
  ),
  tags: () => (
    <Art>
      <path
        d="M4.8 2.6h6.5a3.6 3.6 0 0 1 2.5 1l7.4 7.4a3.6 3.6 0 0 1 0 5l-5.2 5.2a3.6 3.6 0 0 1-5 0L3.6 13.8a3.6 3.6 0 0 1-1-2.5V4.8a2.2 2.2 0 0 1 2.2-2.2zM7.9 5.6a2.3 2.3 0 1 0 0 4.6 2.3 2.3 0 0 0 0-4.6z"
        fill={LEMON}
        fillRule="evenodd"
      />
      {line("M13.4 7.2l3.2 3.2", "#fff", 1.5)}
      {solid("M13.2 18.2l-2.9-2.9a1.7 1.7 0 0 1 2.4-2.4l.5.5.5-.5a1.7 1.7 0 0 1 2.4 2.4z", PINK)}
    </Art>
  ),
  settings: () => (
    <Art>
      {gear(
        <path
          d={teeth(9.6, 7.2) + "M8.1 12a3.9 3.9 0 1 0 7.8 0a3.9 3.9 0 1 0-7.8 0z"}
          fill={PINK}
          fillRule="evenodd"
          stroke={PINK}
          strokeWidth={1.8}
          strokeLinejoin="round"
        />,
      )}
      {line("M6.9 9.2a5.8 5.8 0 0 1 2.2-2.4", "#fff", 1.3)}
    </Art>
  ),
};

const arcadeIcons: PageIcons = {
  scenes: () =>
    sprite([
      "...CC......CC...",
      "....CC....CC....",
      ".....CC..CC.....",
      "CCCCCCCCCCCCCCCC",
      "CKKKKKKKKKKKKKKC",
      "CKKKKYYKKKKKKKKC",
      "CKKKKYYYYKKKKKKC",
      "CKKKKYYYYYYKKKKC",
      "CKKKKYYYYYYKKKKC",
      "CKKKKYYYYKKKKKKC",
      "CKKKKYYKKKKKKKKC",
      "CKKKKKKKKKKKKKKC",
      "CCCCCCCCCCCCCCCC",
      "..RR........RR..",
      "..RR........RR..",
      "................",
    ]),
  images: () =>
    sprite([
      "................",
      "CCCCCCCCCCCCCCCC",
      "CKKKKKKKKKKKKKKC",
      "CKKKKKKKKKYYKKKC",
      "CKKKKKKKKYYYYKKC",
      "CKKKRRKKKYYYYKKC",
      "CKKRRRRKKKYYKKKC",
      "CKRRRRRRKKKKKKKC",
      "CRRRRRRRRKKWWKKC",
      "CRRRRRRRRRWWWWKC",
      "CRRRRRRRRWWWWWWC",
      "CRRRRRRRWWWWWWWC",
      "CRRRRRRWWWWWWWWC",
      "CCCCCCCCCCCCCCCC",
      "................",
      "................",
    ]),
  groups: () =>
    sprite([
      "................",
      "................",
      "RRRRRRRRRRRRRRRR",
      "RWWWWWWWWWWWWWWR",
      "RWYYYYYYYYYYYYWR",
      "RWWWWWWWWWWWWWWR",
      "RRRRRRRRRRRRRRRR",
      "RRKKKKKKKKKKKKRR",
      "RRKWWWKKKKWWWKRR",
      "RRKWKWKKKKWKWKRR",
      "RRKWWWKKKKWWWKRR",
      "RRKKKKKKKKKKKKRR",
      "RRRRRRRRRRRRRRRR",
      "RRR.RRRRRRRR.RRR",
      "................",
      "................",
    ]),
  markers: () =>
    sprite([
      "..WW............",
      "..WWRRRR........",
      "..WWRRRRRRR.....",
      "..WWRRRRRRRRRR..",
      "..WWRRRRRRRRRRRR",
      "..WWRRRRRRRRRRRR",
      "..WWRRRRRRRRRR..",
      "..WWRRRRRRR.....",
      "..WWRRRR........",
      "..WW............",
      "..WW............",
      "..WW............",
      "..WW............",
      "CCCCCC..........",
      "CCCCCC..........",
      "................",
    ]),
  galleries: () =>
    sprite([
      "................",
      "....CCCCCCCCCCCC",
      "....CKKKKKKKKKKC",
      "....CKKKKKKKKKKC",
      "....CKKKKKKKKKKC",
      "RRRRRRRRRRRRKKKC",
      "RKKKKKKKKKKRKKKC",
      "RKKKKKKKYYKRKKKC",
      "RKKKKKKKYYKRKKKC",
      "RKKWWKKKKKKRKKKC",
      "RKWWWWKKKKKRKKKC",
      "RWWWWWWKWWKRCCCC",
      "RWWWWWWWWWWR....",
      "RWWWWWWWWWWR....",
      "RRRRRRRRRRRR....",
      "................",
    ]),
  performers: () =>
    sprite([
      "................",
      "CCCCCCCCCCCCCCCC",
      "CKKKKKKKKKKKKKKC",
      "CKKKKKYYYYKKKKKC",
      "CKKKKYYYYYYKKKKC",
      "CKKKKYYYYYYKKKKC",
      "CKKKKYYYYYYKKKKC",
      "CKKKKKYYYYKKKKKC",
      "CKKKKKKKKKKKKKKC",
      "CKKKKRRRRRRKKKKC",
      "CKKRRRRRRRRRRKKC",
      "CKRRRRRRRRRRRRKC",
      "CKRRRRRRRRRRRRKC",
      "CCCCCCCCCCCCCCCC",
      "................",
      "................",
    ]),
  studios: () =>
    sprite([
      "..YYY...RRRR....",
      ".YYYYY.RRRRRR...",
      ".YYKYY.RRKKRR...",
      ".YYYYY.RRKKRR...",
      "..YYY..RRRRRR...",
      "........RRRR....",
      "CCCCCCCCCCCC..WW",
      "CCCCCCCCCCCC.WWW",
      "CKKKCCCCCCCCWWWW",
      "CKKKCCCCCCCCWWWW",
      "CCCCCCCCCCCCWWWW",
      "CCCCCCCCCCCCWWWW",
      "CCCCCCCCCCCC.WWW",
      "CCCCCCCCCCCC..WW",
      "..CC....CC......",
      "................",
    ]),
  tags: () =>
    sprite([
      "YYYYYYYY........",
      "YYYYYYYYY.......",
      "YYKKYYYYYY......",
      "YYKKYYYYYYY.....",
      "YYYYYYYYYYYY....",
      "YYYYYYYYYYYYY...",
      "YYYYYYYYYYYYYY..",
      "YYYYYYYYYYYYYYY.",
      ".YYYYYYYYYYYYYYY",
      "..YYYYYYYYYYYYY.",
      "...YYYYYYYYYYY..",
      "....YYYYYYYYY...",
      ".....YYYYYYY....",
      "......YYYYY.....",
      ".......YYY......",
      "........Y.......",
    ]),
  settings: () =>
    sprite(
      [
        "..........WWW...",
        ".........WWW....",
        "........WWW....W",
        "........WWW...WW",
        "........WWWW.WWW",
        "........WWWWWWWW",
        ".......WWWWWWWW.",
        "......CCCWWWWW..",
        ".....CCCC.......",
        "....CCCC........",
        "...CCCC.........",
        "..CCCC..........",
        ".CCCC...........",
        "CCCC............",
        "CCC.............",
        ".C..............",
      ],
      "dirty-ui-nav-sprite dui-gear",
    ),
};

const SKY = "#bfe0df",
  KRAFT = "#e9c98d";
const turned = (angle: number, x: number, y: number, children: ReactNode) => (
  <g transform={`rotate(${angle} ${x} ${y})`}>{children}</g>
);
const paperRect = (x: number, y: number, width: number, height: number, color: string) => (
  <rect x={x} y={y} width={width} height={height} fill={color} stroke={INK} strokeWidth={1.1} />
);
const reel = (x: number, y: number, r: number) => (
  <circle cx={x} cy={y} r={r} fill={CREAM} stroke={INK} strokeWidth={1.1} />
);

/** An instant photo of hills under a sun. */
const photo = (x: number, y: number, width: number, height: number, sun: string) => (
  <React.Fragment>
    {paperRect(x, y, width, height, CREAM)}
    {block(x + 1.7, y + 1.7, width - 3.4, height - 5.4, SKY)}
    {dot(x + width - 5, y + 4.7, 1.7, sun)}
    {solid(`M${x + 1.7} ${y + height - 3.7}v-2.6l3.4-3.6 3 3 2-1.8 ${width - 11.8} 2.8v2.2z`, TEAL)}
  </React.Fragment>
);

const paperIcons: PageIcons = {
  scenes: () => (
    <Art>
      {paperRect(2.6, 9.6, 18.8, 12, CREAM)}
      {turned(
        -9,
        2.6,
        9.2,
        <React.Fragment>
          {paperRect(2.6, 5.2, 18.8, 4, INK)}
          {solid("M6 5.6h2.6l-1.8 3.2H4.2zM11 5.6h2.6l-1.8 3.2H9.2zM16 5.6h2.6l-1.8 3.2h-2.6z", CREAM)}
        </React.Fragment>,
      )}
      {inked("M9.4 12.2v6.8l5.9-3.4z", CORAL, 0.9)}
    </Art>
  ),
  images: () => <Art>{turned(-4, 12, 12, photo(3, 1.8, 18, 20.4, AMBER))}</Art>,
  groups: () => (
    <Art>
      {turned(
        -7,
        12,
        12,
        <React.Fragment>
          {block(0.8, 5, 22.4, 14, INK, 0.8)}
          {line("M3.3 6.9h18M3.3 17.1h18", CREAM, 1.6, "0 3.5")}
          {block(2, 9, 6.1, 6, AMBER)}
          {block(8.95, 9, 6.1, 6, CORAL)}
          {block(15.9, 9, 6.1, 6, SKY)}
        </React.Fragment>,
      )}
    </Art>
  ),
  markers: () => (
    <Art>
      {turned(
        28,
        12,
        12,
        <React.Fragment>
          {line("M12 14.5V23", INK, 1.5)}
          {inked("M7.6 1.6h8.8v2.4l-1.6 1v4.2l3 2.6v2.6H6.2v-2.6l3-2.6V5L7.6 4z", CORAL)}
          {solid("M10.4 5.4h1.3v4.2h-1.3z", "#f6b3a1")}
        </React.Fragment>,
      )}
    </Art>
  ),
  galleries: () => (
    <Art>
      {turned(11, 14, 10, paperRect(8, 2, 13, 15, AMBER))}
      {turned(-6, 9, 14, photo(2.4, 5.6, 14.4, 16, CORAL))}
    </Art>
  ),
  performers: () => (
    <Art>
      {turned(
        -4,
        12,
        12,
        <React.Fragment>
          {paperRect(3.4, 1.8, 17.2, 20.4, CREAM)}
          {block(5.1, 3.5, 13.8, 14.8, SKY)}
          {dot(12, 9, 3, TEAL)}
          {solid("M6.4 18.3c0-3.6 2.3-5.4 5.6-5.4s5.6 1.8 5.6 5.4z", TEAL)}
        </React.Fragment>,
      )}
    </Art>
  ),
  studios: () => (
    <Art>
      {inked("M15.4 14.2l6.6-3.4v10l-6.6-3.4z", CORAL)}
      {paperRect(2, 10.6, 13.6, 11, DENIM)}
      {reel(5.7, 6.4, 3.5)}
      {reel(12.6, 5.8, 4.2)}
      {dot(5.7, 6.4, 1.1, INK)}
      {dot(12.6, 5.8, 1.3, INK)}
      {block(4, 12.8, 4.4, 2.4, "#f7e7c1")}
    </Art>
  ),
  tags: () => (
    <Art>
      {line("M7.6 7.6C4.6 6 2.4 3.8 3.4 2.2s4 .6 4.6 4.4", CORAL, 1.3)}
      {inked("M5.6 5.4h6.2l9.8 9.8-6.6 6.6-9.4-9.6z", KRAFT)}
      {reel(8.4, 8.2, 1.5)}
      {line("M12.6 11.6l4.8 4.8M10.8 13.6l3.6 3.6", INK, 1)}
    </Art>
  ),
  settings: () => (
    <Art>
      {gear(inked(teeth(10.6, 7.9), DENIM))}
      <circle cx={12} cy={12} r={3.4} fill={CORAL} stroke={INK} strokeWidth={1.1} />
    </Art>
  ),
};

interface StijlColors {
  /** The dark or light lines between the blocks. */
  lines: string;
  ground: string;
  /** The grey block among the red and blue ones, and one right between lines, where the lines' own grey would vanish. */
  neutral: string;
  between: string;
  tag: string;
  hole: string;
}

/** Both De Stijl themes: as few blocks and lines as the page needs, on the bar itself. */
function stijlIcons({ lines, ground, neutral, between, tag, hole }: StijlColors): PageIcons {
  const view = "2 2 20 20";
  return {
    scenes: () => (
      <Art view={view}>
        {solid("M6.4 2.4v12.8l11.2-6.4z", STIJL_RED)}
        {block(2, 18.4, 20, 1.2, lines)}
        {block(2, 17.2, 9, 3.6, STIJL_BLUE)}
      </Art>
    ),
    images: () => (
      <Art view={view}>
        {dot(16.8, 6.4, 3.8, STIJL_RED)}
        {block(14, 12, 8, 9, neutral)}
        {block(2, 12, 12, 9, STIJL_BLUE)}
        {block(2, 11.6, 20, 1.1, lines)}
        {block(13.6, 12, 1.1, 9, lines)}
      </Art>
    ),
    groups: () => (
      <Art view={view}>
        {block(3, 2, 18, 20, lines)}
        {[3.2, 8.5, 13.8, 19.1].map(y => (
          <React.Fragment key={y}>
            {block(4.1, y, 1.8, 1.8, ground)}
            {block(18.1, y, 1.8, 1.8, ground)}
          </React.Fragment>
        ))}
        {block(7, 3.1, 10, 5.2, STIJL_RED)}
        {block(7, 9.4, 10, 5.2, between)}
        {block(7, 15.7, 10, 5.2, STIJL_BLUE)}
      </Art>
    ),
    markers: () => (
      <Art view={view}>
        {solid("M6 2.6h12L12 12.4z", STIJL_RED)}
        {block(2, 14.4, 20, 1, lines)}
        {block(2, 15.4, 10, 4, STIJL_BLUE)}
        {block(12, 15.4, 10, 4, between)}
        {block(2, 19.4, 20, 1, lines)}
      </Art>
    ),
    galleries: () => (
      <Art view={view}>
        {block(9.4, 2.4, 12.2, 12.2, STIJL_BLUE)}
        {block(2.4, 8.4, 13.2, 13.2, lines)}
        {block(3.5, 9.5, 11, 7.3, ground)}
        {dot(10.8, 13, 2, STIJL_RED)}
        {block(3.5, 16.6, 11, 3.9, neutral)}
      </Art>
    ),
    performers: () => (
      <Art view={view}>
        {dot(12, 7, 4.7, STIJL_RED)}
        {solid("M2.8 21.6a9.2 9.2 0 0 1 18.4 0z", STIJL_BLUE)}
      </Art>
    ),
    studios: () => (
      <Art view={view}>
        {block(2, 8.6, 12.6, 10.6, STIJL_BLUE)}
        {solid("M14.6 13.9l7.4-5.8v11.6z", STIJL_RED)}
        {block(2, 4.8, 5.4, 2.8, neutral)}
      </Art>
    ),
    tags: () => (
      <Art view={view}>
        {solid("M2.8 2.8h9.8l8.8 8.8-9.8 9.8-8.8-8.8z", tag)}
        {dot(7.6, 7.6, 2.1, hole)}
      </Art>
    ),
    // Half a gear would cut each tooth at its flat side as it turns, so a turning one is whole.
    settings: turning => {
      const wheel = turned(15, 12, 12, solid(teeth(10, 7.5, 12), STIJL_BLUE));
      return turning ? (
        <Art view={view}>
          {gear(wheel)}
          {dot(12, 12, 3.9, STIJL_RED)}
        </Art>
      ) : (
        <Art view="2 -3 20 20">
          <g clipPath="inset(0 0 50%)">{wheel}</g>
          {solid("M8.1 12a3.9 3.9 0 0 1 7.8 0z", STIJL_RED)}
        </Art>
      );
    },
  };
}

/** By suite theme. StockStash has none: it is Stash's own look, so Stash's own icons stay. */
export const PAGE_ICONS: Partial<Record<string, PageIcons>> = {
  classic: lineIcons(LINE_COLORS.classic),
  candy: candyIcons,
  tropical: tropicalIcons,
  arcade: arcadeIcons,
  paper: paperIcons,
  destijl: stijlIcons({
    lines: STIJL_CHARCOAL,
    ground: STIJL_PAPER,
    neutral: STIJL_NEUTRAL,
    between: STIJL_NEUTRAL,
    tag: STIJL_BLUE,
    hole: STIJL_RED,
  }),
  "destijl-dark": stijlIcons({
    lines: STIJL_GREY,
    ground: STIJL_CHARCOAL,
    neutral: STIJL_GREY,
    between: STIJL_CHARCOAL,
    tag: STIJL_RED,
    hole: STIJL_CHARCOAL,
  }),
};
