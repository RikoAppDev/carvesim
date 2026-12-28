import type { LiftType } from '../core/types';

/** 24 px grid, 2 px round strokes, drawn like the pictograms on lift stations. */
const PATHS = {
  back: '<path d="M15 5l-7 7 7 7"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  target: '<circle cx="12" cy="12" r="6"/><path d="M12 2.5V8M12 16v5.5M2.5 12H8M16 12h5.5"/>',
  map: '<path d="M3.5 6.5l5.500-2 6 2 5.500-2v13l-5.500 2-6-2-5.500 2zM9 4.500v13M15 6.500v13"/>',
  sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  keys: '<rect x="8.5" y="4" width="7" height="7" rx="1"/><rect x="1.5" y="13" width="7" height="7" rx="1"/><rect x="8.5" y="13" width="7" height="7" rx="1"/><rect x="15.5" y="13" width="7" height="7" rx="1"/>',
  camera: '<rect x="3" y="6.5" width="13" height="11" rx="1.5"/><path d="M16 11l5-3v8l-5-3z"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.5v.2"/>',
  restart: '<path d="M5.5 9.5A7.3 7.3 0 1 1 4.7 13.5M5 4.5v5h5"/>',
  exit: '<path d="M13 4H5v16h8M10 12h11M17 8l4 4-4 4"/>',
  expand: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  up: '<path d="M12 19V6M6.5 11.5L12 6l5.5 5.5"/>',
  warn: '<path d="M12 4l9 16H3zM12 10v4.5M12 17.2v.1"/>',
  star: '<path fill="currentColor" d="M12 3.5l2.6 5.5 6 .8-4.4 4.2 1.100 6L12 17.100 6.700 20l1.100-6L3.400 9.800l6-.8z"/>',
  peak: '<path fill="currentColor" d="M12 5l8 14H4z"/>',
  hut: '<path d="M3.5 12L12 5l8.500 7M6 10.500V19h12v-8.500M10.500 19v-4.500h3V19"/>',
  flag: '<path d="M6 21V4M6 4.5h12l-3.500 4 3.500 4H6"/>',
  thumb: '<path d="M7.500 21c-1-4-1.500-7-1-10 .5-2.500 2-3.500 3.800-3.500s3.300 1 3.800 3.500c.5 3 0 6-1 10M8 11.500c.3-1.200 1.100-1.800 2.300-1.800s2 .6 2.300 1.800M18.500 13V4M15.800 6.500L18.500 3.800l2.700 2.700"/>',
  pause: '<path stroke-width="3.200" d="M8.500 6v12M15.500 6v12"/>',
  jump: '<circle cx="14.800" cy="4" r="1.900"/><path d="M13 7.800l-3.700 3.400 4.200 1.600-2.300 3.600M13 7.800l2.600 2.700 3.200-.7M5.500 14.200l12.500 3.600M4 21.500q8-3 16 0"/>',
  wedge: '<path stroke-width="2.600" d="M10.300 4.500L4.500 20M13.700 4.500L19.500 20"/>',
  skis: '<path stroke-width="2.600" d="M8.500 20.500V6q0-2.500-1.500-3M15.500 20.500V6q0-2.500 1.500-3"/><path d="M6.500 13h4M13.500 13h4"/>',
  way: '<path d="M5 20.500c0-5 9-3.500 9-8.500 0-3.500-5-3-5-6.500"/><path d="M17.500 21V8.500"/><path stroke-width="3" d="M17.500 8V4"/>',
  fast: '<path d="M5 5.500l7 6.500-7 6.500M12.500 5.500l7 6.500-7 6.500"/>',
  skip: '<path d="M5 5.500l8.500 6.500L5 18.500zM18 5.500v13"/>',
  eye: '<path d="M2.500 12C5 7.700 8.300 5.500 12 5.500s7 2.200 9.500 6.500c-2.500 4.300-5.800 6.500-9.500 6.500S5 16.300 2.500 12z"/><circle cx="12" cy="12" r="2.800"/>',
  skier: '<circle cx="15.5" cy="4.5" r="2"/><path d="M13 8.500l-4 3.500 4.500 2.500-1.500 5M13 8.500l3 3 3.500.5M3 15.500l17 6"/>',
  gondola: '<path d="M3 5.500l18-3M12 4v4.500M5.500 8.500h13v7a4 4 0 0 1-4 4h-5a4 4 0 0 1-4-4zM5.500 14h13M12 8.500V14"/>',
  cable_car: '<path d="M2.500 4.500h19M9 4.500L12 9l3-4.500M4 9h16v9.500H4zM4 14h16M9.300 9v5M14.700 9v5"/>',
  chair_lift: '<path d="M3 4.500l18-2M11 3.700V13h8M11 13v5.500M7 8.500v7.500h11"/>',
  drag_lift: '<path d="M3 5.500l18-3M13 4l-3 12M6 14.500l8 3"/><circle cx="13" cy="4" r="1"/>',
  magic_carpet: '<path d="M2.500 17.500l17-7M4 21l17-7M11 13V6"/><circle cx="3.300" cy="19.200" r="1.700"/><circle cx="20.200" cy="12.200" r="1.700"/><circle cx="11" cy="4" r="1.300"/>',
  funicular: '<path d="M3 21.500l18-7M5 10.500l13-5v8.500l-13 5zM9.300 9v8.200M13.700 7.300v8.200"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.500V5M12 19v2.500M2.500 12H5M19 12h2.500M5.300 5.300L7 7M17 17l1.700 1.700M18.700 5.300L17 7M7 17l-1.700 1.700"/>',
} as const;

export type IconName = keyof typeof PATHS;

export function icon(name: IconName): string {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${PATHS[name]}</svg>`;
}

/** Icons for the canvas map, rendered once per colour. */
const cache = new Map<string, HTMLImageElement>();
export function iconImage(name: IconName, colour: string, ready: () => void): HTMLImageElement {
  const key = name + colour;
  let img = cache.get(key);
  if (!img) {
    img = new Image(64, 64);
    const svg = icon(name).replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" ').replaceAll('currentColor', colour);
    img.src = 'data:image/svg+xml,' + encodeURIComponent(svg);
    cache.set(key, img);
  }
  if (!img.complete) img.addEventListener('load', ready, { once: true });
  return img;
}

export const liftIcon = (t: LiftType): IconName => t;
