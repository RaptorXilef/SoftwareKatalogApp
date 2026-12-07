/**
 * Reine Viewport-, Zoom-, Pan- und Legenden-Logik fuer den DEV-Abhaengigkeits-Graph.
 * Deterministisch, 0 Node-/DOM-Imports, striktes TypeScript.
 */

export const DEV_GRAPH_MIN_ZOOM = 0.25;
export const DEV_GRAPH_MAX_ZOOM = 6.0;
export const DEV_GRAPH_DEFAULT_READABLE_ZOOM = 1.0;
export const DEV_GRAPH_DEFAULT_FOCUS_ZOOM = 1.25;
export const DEV_GRAPH_DRAG_THRESHOLD_PX = 4;

const DEFAULT_FIT_PADDING = 36;
const DEFAULT_FIT_MAX_ZOOM = 1.25;

export interface DevGraphTransform {
  x: number;
  y: number;
  scale: number;
}

export interface DevGraphBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export interface DevGraphRectLike {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DevGraphZoomAtPointOptions {
  minZoom?: number;
  maxZoom?: number;
}

export interface DevGraphFitOptions {
  padding?: number;
  minZoom?: number;
  maxZoom?: number;
  maxFitZoom?: number;
}

export interface DevGraphCenterNodeOptions {
  targetZoom?: number;
  minReadableZoom?: number;
  currentScale?: number;
  preserveHigherZoom?: boolean;
  minZoom?: number;
  maxZoom?: number;
}

type DevGraphLegendGroup = 'nodes' | 'edges';
type DevGraphLegendKind = 'node' | 'badge' | 'edge';

export interface DevGraphLegendItem {
  readonly id: string;
  readonly group: DevGraphLegendGroup;
  readonly kind: DevGraphLegendKind;
  readonly cssClass: string;
  readonly badgeSymbol?: string;
  readonly labelKey: string;
  readonly descKey: string;
}

const DEV_GRAPH_LEGEND_ITEMS: readonly DevGraphLegendItem[] = Object.freeze([
  Object.freeze({
    id: 'project-root',
    group: 'nodes',
    kind: 'node',
    cssClass: 'dev-graph-node is-project',
    labelKey: 'dev.workspace.graphLegendProjectRoot',
    descKey: 'dev.workspace.graphLegendProjectRootDesc',
  }),
  Object.freeze({
    id: 'direct-prod',
    group: 'nodes',
    kind: 'node',
    cssClass: 'dev-graph-node is-package is-direct',
    labelKey: 'dev.workspace.graphLegendDirect',
    descKey: 'dev.workspace.graphLegendDirectDesc',
  }),
  Object.freeze({
    id: 'direct-dev',
    group: 'nodes',
    kind: 'node',
    cssClass: 'dev-graph-node is-package is-direct is-dev',
    labelKey: 'dev.workspace.graphLegendDev',
    descKey: 'dev.workspace.graphLegendDevDesc',
  }),
  Object.freeze({
    id: 'transitive',
    group: 'nodes',
    kind: 'node',
    cssClass: 'dev-graph-node is-package is-transitive',
    labelKey: 'dev.workspace.graphLegendTransitive',
    descKey: 'dev.workspace.graphLegendTransitiveDesc',
  }),
  Object.freeze({
    id: 'focused-selected',
    group: 'nodes',
    kind: 'node',
    cssClass: 'dev-graph-node is-package is-selected',
    labelKey: 'dev.workspace.graphLegendSelected',
    descKey: 'dev.workspace.graphLegendSelectedDesc',
  }),
  Object.freeze({
    id: 'badge-update',
    group: 'nodes',
    kind: 'badge',
    cssClass: 'dev-graph-badge is-update',
    badgeSymbol: '↑',
    labelKey: 'dev.workspace.graphLegendUpdate',
    descKey: 'dev.workspace.graphLegendUpdateDesc',
  }),
  Object.freeze({
    id: 'badge-security',
    group: 'nodes',
    kind: 'badge',
    cssClass: 'dev-graph-badge is-security',
    badgeSymbol: '!',
    labelKey: 'dev.workspace.graphLegendSecurity',
    descKey: 'dev.workspace.graphLegendSecurityDesc',
  }),
  Object.freeze({
    id: 'badge-cycle',
    group: 'nodes',
    kind: 'badge',
    cssClass: 'dev-graph-badge is-cycle',
    badgeSymbol: '↻',
    labelKey: 'dev.workspace.graphLegendCycleNode',
    descKey: 'dev.workspace.graphLegendCycleNodeDesc',
  }),
  Object.freeze({
    id: 'edge-direct',
    group: 'edges',
    kind: 'edge',
    cssClass: 'dev-graph-edge is-direct-edge',
    labelKey: 'dev.workspace.graphLegendEdgeDirect',
    descKey: 'dev.workspace.graphLegendEdgeDirectDesc',
  }),
  Object.freeze({
    id: 'edge-transitive',
    group: 'edges',
    kind: 'edge',
    cssClass: 'dev-graph-edge is-transitive-edge',
    labelKey: 'dev.workspace.graphLegendEdgeTransitive',
    descKey: 'dev.workspace.graphLegendEdgeTransitiveDesc',
  }),
  Object.freeze({
    id: 'edge-highlighted',
    group: 'edges',
    kind: 'edge',
    cssClass: 'dev-graph-edge is-highlighted',
    labelKey: 'dev.workspace.graphLegendEdgeHighlighted',
    descKey: 'dev.workspace.graphLegendEdgeHighlightedDesc',
  }),
  Object.freeze({
    id: 'edge-cyclic',
    group: 'edges',
    kind: 'edge',
    cssClass: 'dev-graph-edge is-cyclic',
    labelKey: 'dev.workspace.graphLegendEdgeCyclic',
    descKey: 'dev.workspace.graphLegendEdgeCyclicDesc',
  }),
]);

function safeFinite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function normalizeZoomBounds(minZoom: number, maxZoom: number): { min: number; max: number } {
  const safeMin = Math.max(0.05, safeFinite(minZoom, DEV_GRAPH_MIN_ZOOM));
  const safeMax = Math.max(safeMin, safeFinite(maxZoom, DEV_GRAPH_MAX_ZOOM));
  return { min: safeMin, max: safeMax };
}

/**
 * Klemmt einen Zoom-Faktor sicher in den erlaubten Bereich [minZoom, maxZoom].
 */
export function clampGraphZoom(
  zoom: number,
  minZoom: number = DEV_GRAPH_MIN_ZOOM,
  maxZoom: number = DEV_GRAPH_MAX_ZOOM
): number {
  const { min, max } = normalizeZoomBounds(minZoom, maxZoom);
  const candidate = safeFinite(zoom, 1.0);
  if (candidate <= min) return min;
  if (candidate >= max) return max;
  return candidate;
}

/**
 * Formatiert einen Zoom-Faktor als lesbare Prozentanzeige (z. B. "150 %").
 */
export function formatGraphZoomPercent(scale: number): string {
  const clamped = clampGraphZoom(scale);
  return `${Math.round(clamped * 100)} %`;
}

/**
 * Zoomt exakt um den Viewport-Punkt (focalX, focalY), sodass der darunterliegende
 * Welt-Punkt mathematisch exakt an derselben Stelle stehen bleibt.
 */
export function zoomAtPoint(
  transform: DevGraphTransform,
  nextScaleRaw: number,
  focalX: number,
  focalY: number,
  options: DevGraphZoomAtPointOptions = {}
): DevGraphTransform {
  const minZoom = options.minZoom ?? DEV_GRAPH_MIN_ZOOM;
  const maxZoom = options.maxZoom ?? DEV_GRAPH_MAX_ZOOM;

  const oldX = safeFinite(transform?.x, 0);
  const oldY = safeFinite(transform?.y, 0);
  const oldScale = clampGraphZoom(transform?.scale, minZoom, maxZoom);
  const newScale = clampGraphZoom(nextScaleRaw, minZoom, maxZoom);
  const fx = safeFinite(focalX, 0);
  const fy = safeFinite(focalY, 0);

  if (newScale === oldScale) {
    return { x: oldX, y: oldY, scale: oldScale };
  }

  const worldX = (fx - oldX) / oldScale;
  const worldY = (fy - oldY) / oldScale;
  const nextX = fx - worldX * newScale;
  const nextY = fy - worldY * newScale;

  return {
    x: safeFinite(nextX, oldX),
    y: safeFinite(nextY, oldY),
    scale: newScale,
  };
}

/**
 * Berechnet die Bounding-Box ueber alle gueltigen Graph-Knoten.
 */
export function computeGraphNodesBounds(nodes: readonly DevGraphRectLike[] | null | undefined): DevGraphBounds | null {
  if (!Array.isArray(nodes) || nodes.length === 0) return null;

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const node of nodes) {
    if (!node) continue;
    const x = node.x;
    const y = node.y;
    const w = node.w;
    const h = node.h;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h)) {
      continue;
    }
    const safeW = Math.max(0, w);
    const safeH = Math.max(0, h);
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x + safeW > maxX) maxX = x + safeW;
    if (y + safeH > maxY) maxY = y + safeH;
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
    return null;
  }

  return {
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}

function resolveBounds(
  boundsOrNodes: DevGraphBounds | readonly DevGraphRectLike[] | null | undefined
): DevGraphBounds | null {
  if (!boundsOrNodes) return null;
  if (Array.isArray(boundsOrNodes)) {
    return computeGraphNodesBounds(boundsOrNodes);
  }
  const b = boundsOrNodes as DevGraphBounds;
  if (
    !Number.isFinite(b.minX) ||
    !Number.isFinite(b.minY) ||
    !Number.isFinite(b.maxX) ||
    !Number.isFinite(b.maxY) ||
    !Number.isFinite(b.width) ||
    !Number.isFinite(b.height)
  ) {
    return null;
  }
  return {
    minX: b.minX,
    minY: b.minY,
    maxX: b.maxX,
    maxY: b.maxY,
    width: Math.max(0, b.width),
    height: Math.max(0, b.height),
  };
}

/**
 * Berechnet den optimalen Zoom und die Zentrierung, um den gesamten Graph
 * mit angenehmem Randabstand in den Viewport einzupassen.
 */
export function computeFitTransform(
  boundsOrNodes: DevGraphBounds | readonly DevGraphRectLike[] | null | undefined,
  viewportWidth: number,
  viewportHeight: number,
  options: DevGraphFitOptions = {}
): DevGraphTransform {
  const bounds = resolveBounds(boundsOrNodes);
  const vw = safeFinite(viewportWidth, 0);
  const vh = safeFinite(viewportHeight, 0);
  if (!bounds || vw <= 0 || vh <= 0) {
    return { x: 0, y: 0, scale: 1 };
  }

  const padding = Math.max(0, safeFinite(options.padding ?? DEFAULT_FIT_PADDING, DEFAULT_FIT_PADDING));
  const minZoom = options.minZoom ?? DEV_GRAPH_MIN_ZOOM;
  const maxZoom = options.maxZoom ?? DEV_GRAPH_MAX_ZOOM;
  const maxFitZoom = options.maxFitZoom ?? DEFAULT_FIT_MAX_ZOOM;

  const availW = Math.max(1, vw - padding * 2);
  const availH = Math.max(1, vh - padding * 2);
  const contentW = Math.max(1, bounds.width);
  const contentH = Math.max(1, bounds.height);

  const rawScale = Math.min(availW / contentW, availH / contentH);
  const effectiveMax = Math.max(minZoom, Math.min(maxZoom, safeFinite(maxFitZoom, DEFAULT_FIT_MAX_ZOOM)));
  const scale = clampGraphZoom(rawScale, minZoom, effectiveMax);

  const centerX = bounds.minX + bounds.width / 2;
  const centerY = bounds.minY + bounds.height / 2;
  const x = vw / 2 - centerX * scale;
  const y = vh / 2 - centerY * scale;

  return {
    x: safeFinite(x, 0),
    y: safeFinite(y, 0),
    scale,
  };
}

/**
 * Berechnet eine sofort gut lesbare Ansicht (Standard: 100 %), die den Graph
 * bei grossen Layouts links-mittig (ab Projekt-Wurzel) und bei kleinen Layouts zentriert positioniert.
 */
export function computeReadableTransform(
  boundsOrNodes: DevGraphBounds | readonly DevGraphRectLike[] | null | undefined,
  viewportWidth: number,
  viewportHeight: number,
  targetZoom: number = DEV_GRAPH_DEFAULT_READABLE_ZOOM,
  padding: number = DEFAULT_FIT_PADDING
): DevGraphTransform {
  const scale = clampGraphZoom(targetZoom);
  const bounds = resolveBounds(boundsOrNodes);
  const vw = safeFinite(viewportWidth, 0);
  const vh = safeFinite(viewportHeight, 0);
  if (!bounds || vw <= 0 || vh <= 0) {
    return { x: 0, y: 0, scale };
  }

  const pad = Math.max(0, safeFinite(padding, DEFAULT_FIT_PADDING));
  const scaledW = bounds.width * scale;
  const centerX = bounds.minX + bounds.width / 2;
  const centerY = bounds.minY + bounds.height / 2;

  const x = scaledW + pad * 2 <= vw ? vw / 2 - centerX * scale : pad - bounds.minX * scale;
  const y = vh / 2 - centerY * scale;

  return {
    x: safeFinite(x, 0),
    y: safeFinite(y, 0),
    scale,
  };
}

/**
 * Zentriert die Ansicht direkt auf einen Zielknoten bei gut lesbarem Zoom (Standard >= 1.25).
 */
export function computeCenterOnNodeTransform(
  node: DevGraphRectLike | null | undefined,
  viewportWidth: number,
  viewportHeight: number,
  options: DevGraphCenterNodeOptions = {}
): DevGraphTransform {
  const vw = safeFinite(viewportWidth, 0);
  const vh = safeFinite(viewportHeight, 0);
  if (
    !node ||
    !Number.isFinite(node.x) ||
    !Number.isFinite(node.y) ||
    !Number.isFinite(node.w) ||
    !Number.isFinite(node.h) ||
    vw <= 0 ||
    vh <= 0
  ) {
    return { x: 0, y: 0, scale: 1 };
  }

  const minZoom = options.minZoom ?? DEV_GRAPH_MIN_ZOOM;
  const maxZoom = options.maxZoom ?? DEV_GRAPH_MAX_ZOOM;
  const minReadableZoom = clampGraphZoom(options.minReadableZoom ?? DEV_GRAPH_DEFAULT_FOCUS_ZOOM, minZoom, maxZoom);

  let desiredZoom: number;
  if (typeof options.targetZoom === 'number' && Number.isFinite(options.targetZoom)) {
    desiredZoom = options.targetZoom;
  } else if (
    options.preserveHigherZoom !== false &&
    typeof options.currentScale === 'number' &&
    Number.isFinite(options.currentScale)
  ) {
    desiredZoom = Math.max(minReadableZoom, options.currentScale);
  } else {
    desiredZoom = minReadableZoom;
  }

  const scale = clampGraphZoom(desiredZoom, minZoom, maxZoom);
  const nodeCenterX = node.x + Math.max(0, node.w) / 2;
  const nodeCenterY = node.y + Math.max(0, node.h) / 2;

  return {
    x: safeFinite(vw / 2 - nodeCenterX * scale, 0),
    y: safeFinite(vh / 2 - nodeCenterY * scale, 0),
    scale,
  };
}

/**
 * Zentrale, typisierte Legenden-Definition (1:1 synchron zu den gerenderten SVG-/CSS-Klassen).
 */
export function getDevGraphLegendItems(): readonly DevGraphLegendItem[] {
  return DEV_GRAPH_LEGEND_ITEMS;
}
