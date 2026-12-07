/**
 * Interaktive DEV-Abhaengigkeits-Graph-Ansicht mit gestochen scharfem SVG-Zoom (25 %-600 %),
 * Cursor-zentriertem Mausrad-Zoom, Drag-Panning, Vollbild-Overlay und 1:1-Legende.
 */

import type { DevDryRunAuditHint } from '../../shared/dev-dryrun-logic.ts';
import {
  clampGraphZoom,
  computeCenterOnNodeTransform,
  computeFitTransform,
  computeGraphNodesBounds,
  computeReadableTransform,
  DEV_GRAPH_DEFAULT_FOCUS_ZOOM,
  DEV_GRAPH_DEFAULT_READABLE_ZOOM,
  DEV_GRAPH_DRAG_THRESHOLD_PX,
  DEV_GRAPH_MAX_ZOOM,
  DEV_GRAPH_MIN_ZOOM,
  type DevGraphBounds,
  type DevGraphLegendItem,
  type DevGraphTransform,
  formatGraphZoomPercent,
  getDevGraphLegendItems,
  zoomAtPoint,
} from '../../shared/dev-graph-viewport-logic.ts';
import {
  buildDevDependencyGraph,
  buildDevManagerFilterOptions,
  type DevDependencyEntry,
  type DevDependencyGraphEdge,
  type DevDependencyGraphNode,
  type DevProjectScan,
  type DevUpdateEntry,
  getDevManagerMeta,
} from '../../shared/dev-ui-logic.ts';
import type { DevProjectListEntry } from '../../shared/ipc-contract.ts';
import { setDevManagerFilter, state } from '../state.ts';
import { t } from '../utils/i18n.ts';
import { escapeHTML } from '../utils/sanitize.ts';

interface GraphRenderSnapshot {
  nodesById: Map<string, DevDependencyGraphNode>;
  edges: DevDependencyGraphEdge[];
  bounds: DevGraphBounds | null;
  updateByNodeId: Map<string, DevUpdateEntry>;
  auditByNodeId: Map<string, DevDryRunAuditHint[]>;
  cyclicNodeIds: Set<string>;
}

interface GraphDragState {
  viewport: HTMLElement;
  startX: number;
  startY: number;
  origX: number;
  origY: number;
  moved: boolean;
}

export interface DevGraphCallbacks {
  onRerenderGraphOnly: () => void;
  onRerenderWorkspace: () => void;
}

const ZOOM_BUTTON_STEP = 1.25;
const FULLSCREEN_BODY_CLASS = 'has-dev-graph-fullscreen';

let activeGraphSnapshot: GraphRenderSnapshot | null = null;
let suppressNextGraphClick = false;
let graphResizeObserver: ResizeObserver | null = null;
let observedViewportEl: HTMLElement | null = null;
let lastObservedSize = { width: 0, height: 0 };
let interactionsInitialized = false;
let globalEscapeCallback: (() => void) | null = null;

function buildPackageNodeKey(manager: unknown, name: unknown): string {
  return `${String(manager || '')
    .trim()
    .toLowerCase()}:${String(name || '')
    .trim()
    .toLowerCase()}`;
}

function truncateGraphText(text: unknown, maxLen = 22): string {
  const s = String(text || '');
  return s.length > maxLen ? `${s.slice(0, Math.max(1, maxLen - 3))}...` : s;
}

function isLegendOpen(): boolean {
  const ws = state.devWorkspace;
  return ws.depsGraphFullscreen ? Boolean(ws.depsGraphLegendFullscreenOpen) : Boolean(ws.depsGraphLegendInlineOpen);
}

function setLegendOpen(open: boolean): void {
  const ws = state.devWorkspace;
  if (ws.depsGraphFullscreen) {
    ws.depsGraphLegendFullscreenOpen = open;
  } else {
    ws.depsGraphLegendInlineOpen = open;
  }
}

function syncBodyFullscreenClass(): void {
  const active = Boolean(
    state.devWorkspace.depsGraphFullscreen && document.getElementById('devGraphFullscreenBackdrop')
  );
  document.body.classList.toggle(FULLSCREEN_BODY_CLASS, active);
}

function isOtherOverlayOpen(): boolean {
  const modal = document.getElementById('modalOverlay');
  if (modal && !modal.hidden) return true;
  const dialog = document.getElementById('dialogOverlay');
  if (dialog && !dialog.hidden) return true;
  const lightbox = document.getElementById('lightboxOverlay');
  if (lightbox && !lightbox.hidden) return true;
  return false;
}

function getEdgeDefaultMarkerUrl(edgeKind: string): string {
  if (edgeKind === 'cyclic') return 'url(#devGraphArrowCyclic)';
  if (edgeKind === 'direct') return 'url(#devGraphArrowDirect)';
  return 'url(#devGraphArrow)';
}

function getViewportSize(viewport: HTMLElement | null): { width: number; height: number } {
  if (!viewport) return { width: 0, height: 0 };
  const rect = viewport.getBoundingClientRect();
  return {
    width: Math.round(rect.width || viewport.clientWidth || 0),
    height: Math.round(rect.height || viewport.clientHeight || 0),
  };
}

function updateGraphZoomControlsDom(): void {
  const tr = state.devWorkspace.depsGraphTransform || { x: 0, y: 0, scale: 1 };
  const percentEl = document.getElementById('devGraphZoomPercent');
  if (percentEl) {
    percentEl.textContent = formatGraphZoomPercent(tr.scale);
  }
  const zoomOutBtn = document.querySelector<HTMLButtonElement>('[data-dev-graph-action="zoom-out"]');
  if (zoomOutBtn) {
    zoomOutBtn.disabled = tr.scale <= DEV_GRAPH_MIN_ZOOM + 0.001;
  }
  const zoomInBtn = document.querySelector<HTMLButtonElement>('[data-dev-graph-action="zoom-in"]');
  if (zoomInBtn) {
    zoomInBtn.disabled = tr.scale >= DEV_GRAPH_MAX_ZOOM - 0.001;
  }
}

function updateCenterSelectedButtonDom(): void {
  const btn = document.getElementById('btnDevGraphCenterSelected');
  if (!(btn instanceof HTMLButtonElement)) return;
  const targetId = getCenterTargetNodeId();
  btn.disabled = !targetId;
}

function getCenterTargetNodeId(): string {
  if (!activeGraphSnapshot) return '';
  const ws = state.devWorkspace;
  if (ws.depsGraphSelectedId && activeGraphSnapshot.nodesById.has(ws.depsGraphSelectedId)) {
    return ws.depsGraphSelectedId;
  }
  if (ws.depsGraphFocusKey && activeGraphSnapshot.nodesById.has(ws.depsGraphFocusKey)) {
    return ws.depsGraphFocusKey;
  }
  return '';
}

function applyGraphTransformDom(): void {
  const g = document.getElementById('devGraphTransformGroup');
  const tr = state.devWorkspace.depsGraphTransform || { x: 0, y: 0, scale: 1 };
  if (g) {
    g.setAttribute('transform', `translate(${tr.x.toFixed(2)} ${tr.y.toFixed(2)}) scale(${tr.scale.toFixed(4)})`);
  }
  updateGraphZoomControlsDom();
}

function fitGraphToViewportDom(): boolean {
  const viewport = document.getElementById('devGraphViewport');
  const bounds = activeGraphSnapshot?.bounds || null;
  if (!viewport || !bounds) return false;
  const { width, height } = getViewportSize(viewport);
  if (width <= 0 || height <= 0) return false;

  state.devWorkspace.depsGraphTransform = computeFitTransform(bounds, width, height);
  state.devWorkspace.depsGraphNeedsAutoFit = false;
  applyGraphTransformDom();
  return true;
}

function setReadableZoomDom(): void {
  const viewport = document.getElementById('devGraphViewport');
  const snapshot = activeGraphSnapshot;
  if (!viewport || !snapshot) return;
  const { width, height } = getViewportSize(viewport);
  if (width <= 0 || height <= 0) return;

  const targetId = getCenterTargetNodeId();
  const targetNode = targetId ? snapshot.nodesById.get(targetId) : null;
  if (targetNode) {
    state.devWorkspace.depsGraphTransform = computeCenterOnNodeTransform(targetNode, width, height, {
      targetZoom: DEV_GRAPH_DEFAULT_READABLE_ZOOM,
    });
  } else {
    state.devWorkspace.depsGraphTransform = computeReadableTransform(
      snapshot.bounds,
      width,
      height,
      DEV_GRAPH_DEFAULT_READABLE_ZOOM
    );
  }
  state.devWorkspace.depsGraphNeedsAutoFit = false;
  applyGraphTransformDom();
}

function centerOnNodeDom(nodeId: string): void {
  const viewport = document.getElementById('devGraphViewport');
  const node = activeGraphSnapshot?.nodesById.get(nodeId) || null;
  if (!viewport || !node) return;
  const { width, height } = getViewportSize(viewport);
  if (width <= 0 || height <= 0) return;

  const currentScale = state.devWorkspace.depsGraphTransform?.scale ?? 1;
  state.devWorkspace.depsGraphTransform = computeCenterOnNodeTransform(node, width, height, {
    minReadableZoom: DEV_GRAPH_DEFAULT_FOCUS_ZOOM,
    currentScale,
    preserveHigherZoom: true,
  });
  state.devWorkspace.depsGraphNeedsAutoFit = false;
  applyGraphTransformDom();
}

function zoomByStepAtCenterDom(factor: number): void {
  const viewport = document.getElementById('devGraphViewport');
  if (!viewport) return;
  const { width, height } = getViewportSize(viewport);
  const focalX = width > 0 ? width / 2 : 0;
  const focalY = height > 0 ? height / 2 : 0;
  const prev = state.devWorkspace.depsGraphTransform || { x: 0, y: 0, scale: 1 };
  const nextScale = clampGraphZoom(prev.scale * factor, DEV_GRAPH_MIN_ZOOM, DEV_GRAPH_MAX_ZOOM);
  state.devWorkspace.depsGraphTransform = zoomAtPoint(prev, nextScale, focalX, focalY);
  state.devWorkspace.depsGraphNeedsAutoFit = false;
  applyGraphTransformDom();
}

function buildGraphNodeInfoHtml(nodeId: string): string {
  const snapshot = activeGraphSnapshot;
  const node = nodeId && snapshot ? snapshot.nodesById.get(nodeId) || null : null;
  if (!node || !snapshot) {
    return `<span class="muted">${escapeHTML(t('dev.workspace.graphInfoHint'))}</span>`;
  }

  const mgrMeta = node.manager ? getDevManagerMeta(node.manager) : null;
  const updateInfo = snapshot.updateByNodeId.get(node.id) || null;
  const auditItems = snapshot.auditByNodeId.get(node.id) || [];
  const hasCycle = snapshot.cyclicNodeIds.has(node.id);
  const isDev = String(node.scope || '').toLowerCase() === 'dev';

  const statusPills: string[] = [];
  if (node.kind === 'package') {
    if (node.direct) {
      statusPills.push(`<span class="dev-direct-badge is-direct">${escapeHTML(t('dev.workspace.badgeDirect'))}</span>`);
    } else {
      statusPills.push(
        `<span class="dev-direct-badge is-transitive">${escapeHTML(t('dev.workspace.badgeTransitive'))}</span>`
      );
    }
    if (isDev) {
      statusPills.push(`<span class="dev-scope-badge is-dev">dev</span>`);
    }
  }
  if (updateInfo) {
    const targetVer = updateInfo.latest || updateInfo.wanted || '';
    statusPills.push(
      `<span class="dev-graph-info-pill is-update">↑ ${escapeHTML(
        targetVer ? t('dev.workspace.graphInfoUpdateTo', { version: targetVer }) : t('dev.workspace.graphLegendUpdate')
      )}</span>`
    );
  }
  if (auditItems.length > 0) {
    statusPills.push(
      `<span class="dev-graph-info-pill is-security">! ${escapeHTML(
        t('dev.workspace.graphInfoSecurityCount', { count: auditItems.length })
      )}</span>`
    );
  }
  if (hasCycle) {
    statusPills.push(
      `<span class="dev-graph-info-pill is-cycle">↻ ${escapeHTML(t('dev.workspace.cyclicLabel'))}</span>`
    );
  }

  return `
    <div class="dev-graph-info-meta">
      <strong>${escapeHTML(node.name)}</strong>
      ${node.version ? `<span class="card-chip">v${escapeHTML(node.version)}</span>` : ''}
      ${mgrMeta ? `<span class="provider-badge ${escapeHTML(mgrMeta.badgeClass)}">${escapeHTML(mgrMeta.label)}</span>` : ''}
      ${node.license ? `<span class="dev-license-badge">${escapeHTML(node.license)}</span>` : ''}
      ${statusPills.join('')}
    </div>
    <span class="muted">
      ${
        node.kind === 'project'
          ? escapeHTML(t('dev.workspace.graphProjectRoot'))
          : escapeHTML(
              t('dev.workspace.graphNodeRelations', {
                requiredBy: node.requiredBy.length,
                requires: node.requires.length,
              })
            )
      }
    </span>
  `;
}

function applyGraphNodeHighlightDom(activeId: string): void {
  const svg = document.getElementById('devGraphSvg');
  if (!svg) return;
  const cleanId = String(activeId || '').trim();
  const pinnedId = state.devWorkspace.depsGraphSelectedId || '';
  const related = new Set<string>();

  if (cleanId) {
    related.add(cleanId);
    for (const edge of svg.querySelectorAll('.dev-graph-edge')) {
      const from = edge.getAttribute('data-from') || '';
      const to = edge.getAttribute('data-to') || '';
      if (from === cleanId) related.add(to);
      if (to === cleanId) related.add(from);
    }
  }

  for (const edge of svg.querySelectorAll('.dev-graph-edge')) {
    const from = edge.getAttribute('data-from') || '';
    const to = edge.getAttribute('data-to') || '';
    const edgeKind = edge.getAttribute('data-edge-kind') || 'transitive';
    const active = Boolean(cleanId && (from === cleanId || to === cleanId));
    edge.classList.toggle('is-highlighted', active);
    edge.classList.toggle('is-dimmed', Boolean(cleanId && !active));
    if (active) {
      edge.setAttribute(
        'marker-end',
        edgeKind === 'cyclic' ? 'url(#devGraphArrowCyclic)' : 'url(#devGraphArrowActive)'
      );
    } else {
      edge.setAttribute('marker-end', getEdgeDefaultMarkerUrl(edgeKind));
    }
  }

  for (const nodeEl of svg.querySelectorAll('.dev-graph-node')) {
    const nid = nodeEl.getAttribute('data-graph-node-id') || '';
    nodeEl.classList.toggle('is-selected', Boolean(pinnedId && nid === pinnedId));
    nodeEl.classList.toggle('is-highlighted', Boolean(cleanId && related.has(nid)));
    nodeEl.classList.toggle('is-dimmed', Boolean(cleanId && !related.has(nid)));
  }

  const infoBar = document.getElementById('devGraphInfoBar');
  if (infoBar) {
    infoBar.innerHTML = buildGraphNodeInfoHtml(cleanId);
  }
  updateCenterSelectedButtonDom();
}

function renderLegendSwatchHtml(item: DevGraphLegendItem): string {
  if (item.kind === 'node') {
    return `
      <svg class="dev-graph-legend-swatch is-node" viewBox="0 0 38 22" width="38" height="22" aria-hidden="true">
        <g class="${escapeHTML(item.cssClass)}">
          <rect class="dev-graph-node-box" x="2" y="2" width="34" height="18" rx="5"></rect>
          <line class="dev-graph-legend-swatch-line" x1="8" y1="9" x2="26" y2="9"></line>
          <line class="dev-graph-legend-swatch-subline" x1="8" y1="14" x2="20" y2="14"></line>
        </g>
      </svg>
    `;
  }

  if (item.kind === 'badge') {
    return `
      <svg class="dev-graph-legend-swatch is-badge" viewBox="0 0 38 22" width="38" height="22" aria-hidden="true">
        <g class="${escapeHTML(item.cssClass)}" transform="translate(11, 3)">
          <rect class="dev-graph-badge-box" width="16" height="16" rx="4"></rect>
          <text class="dev-graph-badge-text" x="8" y="12" text-anchor="middle">${escapeHTML(item.badgeSymbol || '')}</text>
        </g>
      </svg>
    `;
  }

  const markerId = `devGraphLegendArrow-${item.id}`;
  const markerClass =
    item.id === 'edge-highlighted'
      ? 'is-active'
      : item.id === 'edge-cyclic'
        ? 'is-cyclic'
        : item.id === 'edge-direct'
          ? 'is-direct'
          : 'is-transitive';

  return `
    <svg class="dev-graph-legend-swatch is-edge" viewBox="0 0 42 18" width="42" height="18" aria-hidden="true">
      <defs>
        <marker id="${escapeHTML(markerId)}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
          <path class="dev-graph-marker-path ${markerClass}" d="M 0 1 L 10 5 L 0 9 z"></path>
        </marker>
      </defs>
      <path class="${escapeHTML(item.cssClass)}" d="M 3 9 L 33 9" marker-end="url(#${escapeHTML(markerId)})"></path>
    </svg>
  `;
}

function renderGraphLegendHtml(): string {
  const items = getDevGraphLegendItems();
  const nodeItems = items.filter((item) => item.group === 'nodes');
  const edgeItems = items.filter((item) => item.group === 'edges');

  const renderGroup = (titleKey: string, groupItems: readonly DevGraphLegendItem[]): string => `
    <div class="dev-graph-legend-section">
      <h4 class="dev-graph-legend-heading">${escapeHTML(t(titleKey))}</h4>
      <ul class="dev-graph-legend-list">
        ${groupItems
          .map(
            (item) => `
              <li class="dev-graph-legend-item">
                ${renderLegendSwatchHtml(item)}
                <div class="dev-graph-legend-copy">
                  <strong>${escapeHTML(t(item.labelKey))}</strong>
                  <span class="muted">${escapeHTML(t(item.descKey))}</span>
                </div>
              </li>
            `
          )
          .join('')}
      </ul>
    </div>
  `;

  return `
    <aside class="dev-graph-legend" id="devGraphLegendPanel" aria-label="${escapeHTML(t('dev.workspace.graphLegendAria'))}">
      <div class="dev-graph-legend-header">
        <strong>${escapeHTML(t('dev.workspace.graphLegendTitle'))}</strong>
        <button
          type="button"
          class="btn btn-ghost btn-xs"
          data-dev-graph-action="toggle-legend"
          title="${escapeHTML(t('dev.workspace.graphLegendHideTitle'))}"
          aria-label="${escapeHTML(t('dev.workspace.graphLegendHideTitle'))}"
        >✕</button>
      </div>
      <div class="dev-graph-legend-body">
        ${renderGroup('dev.workspace.graphLegendNodesTitle', nodeItems)}
        ${renderGroup('dev.workspace.graphLegendEdgesTitle', edgeItems)}
      </div>
    </aside>
  `;
}

function renderFullscreenHeaderControlsHtml(
  project: DevProjectListEntry,
  scan: DevProjectScan | null | undefined,
  activeManagerFilter: string
): string {
  const ws = state.devWorkspace;
  const filterOptions = buildDevManagerFilterOptions(scan);
  const directChips = [
    { id: 'all', label: t('dev.workspace.depsAll') },
    { id: 'direct', label: t('dev.workspace.depsDirectOnly') },
    { id: 'transitive', label: t('dev.workspace.depsTransitiveOnly') },
  ];

  const managerChipsHtml =
    filterOptions.length > 1
      ? `
        <div class="dev-graph-fs-managers" role="group" aria-label="${escapeHTML(t('dev.workspace.managerFilterLabel'))}">
          ${filterOptions
            .map((opt) => {
              const label = opt.isAll ? t('dev.workspace.allManagers') : opt.label;
              return `
                <button
                  type="button"
                  class="origin-chip ${activeManagerFilter === opt.id ? 'active' : ''}"
                  data-dev-graph-manager="${escapeHTML(opt.id)}"
                ><span>${escapeHTML(label)}</span> <span class="dev-mgr-chip-count">${opt.depsCount}</span></button>
              `;
            })
            .join('')}
        </div>
      `
      : '';

  return `
    <div class="dev-graph-fs-header">
      <div class="dev-graph-fs-title">
        <span class="dev-graph-fs-icon" aria-hidden="true">${escapeHTML(project.icon || '🕸️')}</span>
        <strong>${escapeHTML(project.name)}</strong>
        <span class="muted">- ${escapeHTML(t('dev.workspace.depsViewGraph'))}</span>
      </div>
      <div class="dev-graph-fs-filters">
        <div class="dev-search-box dev-graph-fs-search">
          <input
            type="text"
            id="devGraphFullscreenSearchInput"
            value="${escapeHTML(ws.depsQuery)}"
            placeholder="${escapeHTML(t('dev.workspace.depsSearchPlaceholder'))}"
            autocomplete="off"
          >
          <button
            type="button"
            id="clearDevGraphFsSearchBtn"
            class="clear-btn"
            data-dev-graph-action="clear-search"
            title="${escapeHTML(t('toolbar.clearSearch'))}"
            ${ws.depsQuery ? '' : 'hidden'}
          >✕</button>
        </div>
        <div class="dev-filter-chips">
          ${directChips
            .map(
              (chip) => `
                <button
                  type="button"
                  class="origin-chip ${ws.depsDirectFilter === chip.id ? 'active' : ''}"
                  data-dev-graph-direct="${escapeHTML(chip.id)}"
                >${escapeHTML(chip.label)}</button>
              `
            )
            .join('')}
        </div>
        ${managerChipsHtml}
      </div>
      <button
        type="button"
        class="btn btn-ghost btn-xs dev-graph-fs-close"
        data-dev-graph-action="close-fullscreen"
        title="${escapeHTML(t('dev.workspace.graphFullscreenCloseTitle'))}"
      >✕ ${escapeHTML(t('dev.workspace.graphFullscreenClose'))}</button>
    </div>
  `;
}

/**
 * Rendert den vollstaendigen Abhaengigkeits-Graph (Inline oder Vollbild-Overlay) inkl. Steuerleiste & Legende.
 */
export function renderDevGraphHtml(
  project: DevProjectListEntry,
  scan: DevProjectScan | null | undefined,
  managerFilter: string
): string {
  const ws = state.devWorkspace;
  const allDeps: DevDependencyEntry[] = Array.isArray(scan?.dependencies) ? scan.dependencies : [];
  const isFullscreen = Boolean(ws.depsGraphFullscreen);

  if (allDeps.length === 0) {
    activeGraphSnapshot = null;
    if (isFullscreen) {
      ws.depsGraphFullscreen = false;
    }
    return `
      <div class="dev-empty">
        <h3>${escapeHTML(t('dev.workspace.depsEmptyTitle'))}</h3>
        <p class="muted">${escapeHTML(t('dev.workspace.depsEmptyDesc'))}</p>
      </div>
    `;
  }

  const graph = buildDevDependencyGraph(allDeps, {
    projectName: project.name,
    managerFilter,
    directFilter: ws.depsDirectFilter,
    query: ws.depsQuery,
    focusNodeKey: ws.depsGraphFocusKey,
    maxNodes: 80,
  });

  const nodeMap = new Map<string, DevDependencyGraphNode>(graph.nodes.map((n) => [n.id, n]));
  const updateByNodeId = new Map<string, DevUpdateEntry>();
  for (const upd of Array.isArray(scan?.updates) ? scan.updates : []) {
    const key = buildPackageNodeKey(upd?.manager, upd?.name);
    if (key !== ':' && !updateByNodeId.has(key)) {
      updateByNodeId.set(key, upd);
    }
  }

  const auditByNodeId = new Map<string, DevDryRunAuditHint[]>();
  const rawAuditHints = state.devAuditHintsByProjectId[project.id] || [];
  for (const hint of rawAuditHints) {
    const key = buildPackageNodeKey(hint?.manager, hint?.packageName);
    if (key === ':') continue;
    const list = auditByNodeId.get(key) || [];
    list.push(hint);
    auditByNodeId.set(key, list);
  }

  const cyclicNodeIds = new Set<string>();
  for (const edge of graph.edges) {
    if (edge.cyclic) {
      cyclicNodeIds.add(edge.from);
      cyclicNodeIds.add(edge.to);
    }
  }

  const hasGraphNodes = graph.nodes.length > 1;
  activeGraphSnapshot = hasGraphNodes
    ? {
        nodesById: nodeMap,
        edges: graph.edges,
        bounds: computeGraphNodesBounds(graph.nodes),
        updateByNodeId,
        auditByNodeId,
        cyclicNodeIds,
      }
    : null;

  const selectedId =
    hasGraphNodes && ws.depsGraphSelectedId && nodeMap.has(ws.depsGraphSelectedId) ? ws.depsGraphSelectedId : '';
  const centerTargetId =
    selectedId || (graph.focusNodeKey && nodeMap.has(graph.focusNodeKey) ? graph.focusNodeKey : '');

  const relatedIds = new Set<string>();
  if (selectedId) {
    relatedIds.add(selectedId);
    for (const edge of graph.edges) {
      if (edge.from === selectedId) relatedIds.add(edge.to);
      if (edge.to === selectedId) relatedIds.add(edge.from);
    }
  }

  const tr: DevGraphTransform = ws.depsGraphTransform || { x: 0, y: 0, scale: 1 };
  const legendOpen = isLegendOpen();

  let viewportContentHtml = '';
  if (!hasGraphNodes) {
    viewportContentHtml = `
      <div class="dev-graph-empty-state">
        <p class="muted">${escapeHTML(t('dev.workspace.depsNoMatches'))}</p>
      </div>
    `;
  } else {
    const edgesSvg = graph.edges
      .map((edge) => {
        const fromNode = nodeMap.get(edge.from);
        const toNode = nodeMap.get(edge.to);
        if (!fromNode || !toNode) return '';

        const x1 = fromNode.x + fromNode.w;
        const y1 = fromNode.y + Math.round(fromNode.h / 2);
        const x2 = toNode.x;
        const y2 = toNode.y + Math.round(toNode.h / 2);
        const dx = Math.max(40, Math.abs(x2 - x1) * 0.5);
        const pathD = edge.cyclic
          ? `M ${x1} ${y1} C ${x1 + 52} ${y1 - 62}, ${x2 - 52} ${y2 - 62}, ${x2} ${y2}`
          : `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;

        const edgeKind = edge.cyclic ? 'cyclic' : edge.from === '__project__' ? 'direct' : 'transitive';
        const isEdgeActive = Boolean(selectedId && (edge.from === selectedId || edge.to === selectedId));
        const cls = [
          'dev-graph-edge',
          edgeKind === 'cyclic' ? 'is-cyclic' : edgeKind === 'direct' ? 'is-direct-edge' : 'is-transitive-edge',
        ];
        if (selectedId) {
          cls.push(isEdgeActive ? 'is-highlighted' : 'is-dimmed');
        }
        const markerEnd = isEdgeActive
          ? edgeKind === 'cyclic'
            ? 'url(#devGraphArrowCyclic)'
            : 'url(#devGraphArrowActive)'
          : getEdgeDefaultMarkerUrl(edgeKind);

        return `<path class="${cls.join(' ')}" data-edge-kind="${edgeKind}" data-from="${escapeHTML(edge.from)}" data-to="${escapeHTML(edge.to)}" d="${pathD}" marker-end="${markerEnd}"></path>`;
      })
      .join('');

    const nodesSvg = graph.nodes
      .map((node) => {
        const isDev = node.kind === 'package' && String(node.scope || '').toLowerCase() === 'dev';
        const cls = ['dev-graph-node', `is-${node.kind}`];
        if (node.kind === 'package') {
          cls.push(node.direct ? 'is-direct' : 'is-transitive');
          if (isDev) cls.push('is-dev');
        }
        if (graph.focusNodeKey && node.id === graph.focusNodeKey) {
          cls.push('is-focused');
        }
        if (selectedId) {
          if (node.id === selectedId) cls.push('is-selected', 'is-highlighted');
          else if (relatedIds.has(node.id)) cls.push('is-highlighted');
          else cls.push('is-dimmed');
        }

        const hasUpdate = node.kind === 'package' && updateByNodeId.has(node.id);
        const hasSecurity = node.kind === 'package' && auditByNodeId.has(node.id);
        const hasCycle = node.kind === 'package' && cyclicNodeIds.has(node.id);

        const badges: { cls: string; symbol: string; title: string }[] = [];
        if (hasSecurity) {
          const count = auditByNodeId.get(node.id)?.length || 1;
          badges.push({
            cls: 'dev-graph-badge is-security',
            symbol: '!',
            title: t('dev.workspace.graphInfoSecurityCount', { count }),
          });
        }
        if (hasUpdate) {
          const upd = updateByNodeId.get(node.id);
          const targetVer = upd?.latest || upd?.wanted || '';
          badges.push({
            cls: 'dev-graph-badge is-update',
            symbol: '↑',
            title: targetVer
              ? t('dev.workspace.graphInfoUpdateTo', { version: targetVer })
              : t('dev.workspace.graphLegendUpdate'),
          });
        }
        if (hasCycle) {
          badges.push({
            cls: 'dev-graph-badge is-cycle',
            symbol: '↻',
            title: t('dev.workspace.graphLegendCycleNode'),
          });
        }

        const badgesSvg = badges
          .map((badge, idx) => {
            const bx = node.w - 22 - idx * 19;
            return `
              <g class="${badge.cls}" transform="translate(${bx}, 6)">
                <title>${escapeHTML(badge.title)}</title>
                <rect class="dev-graph-badge-box" width="16" height="16" rx="4"></rect>
                <text class="dev-graph-badge-text" x="8" y="12" text-anchor="middle">${escapeHTML(badge.symbol)}</text>
              </g>
            `;
          })
          .join('');

        const titleMaxLen = badges.length === 0 ? 23 : Math.max(12, 22 - badges.length * 3);
        const subtitle =
          node.kind === 'project'
            ? t('dev.workspace.graphProjectRoot')
            : `${node.version ? `v${node.version}` : ''}${node.manager ? ` · ${node.manager}` : ''}${isDev ? ' · dev' : ''}`;

        const tooltipParts = [node.name];
        if (node.version) tooltipParts.push(`v${node.version}`);
        if (node.license) tooltipParts.push(`(${node.license})`);
        if (isDev) tooltipParts.push('[dev]');
        if (hasUpdate) tooltipParts.push(`[${t('dev.workspace.graphLegendUpdate')}]`);
        if (hasSecurity) tooltipParts.push(`[${t('dev.workspace.graphLegendSecurity')}]`);
        if (hasCycle) tooltipParts.push(`[${t('dev.workspace.cyclicLabel')}]`);

        return `
          <g
            class="${cls.join(' ')}"
            data-graph-node-id="${escapeHTML(node.id)}"
            transform="translate(${node.x}, ${node.y})"
          >
            <title>${escapeHTML(tooltipParts.join(' '))}</title>
            <rect class="dev-graph-node-box" width="${node.w}" height="${node.h}" rx="8"></rect>
            <text class="dev-graph-node-title" x="10" y="20">${escapeHTML(truncateGraphText(node.name, titleMaxLen))}</text>
            <text class="dev-graph-node-sub" x="10" y="36">${escapeHTML(truncateGraphText(subtitle, 27))}</text>
            ${badgesSvg}
          </g>
        `;
      })
      .join('');

    viewportContentHtml = `
      <svg
        class="dev-graph-svg"
        id="devGraphSvg"
        width="100%"
        height="100%"
        shape-rendering="geometricPrecision"
        text-rendering="geometricPrecision"
        role="img"
        aria-label="${escapeHTML(t('dev.workspace.graphAriaLabel'))}"
      >
        <defs>
          <marker id="devGraphArrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path class="dev-graph-marker-path is-transitive" d="M 0 1 L 10 5 L 0 9 z"></path>
          </marker>
          <marker id="devGraphArrowDirect" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
            <path class="dev-graph-marker-path is-direct" d="M 0 1 L 10 5 L 0 9 z"></path>
          </marker>
          <marker id="devGraphArrowCyclic" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
            <path class="dev-graph-marker-path is-cyclic" d="M 0 1 L 10 5 L 0 9 z"></path>
          </marker>
          <marker id="devGraphArrowActive" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path class="dev-graph-marker-path is-active" d="M 0 1 L 10 5 L 0 9 z"></path>
          </marker>
        </defs>
        <g id="devGraphTransformGroup" transform="translate(${tr.x.toFixed(2)} ${tr.y.toFixed(2)}) scale(${tr.scale.toFixed(4)})">
          <g class="dev-graph-edges">${edgesSvg}</g>
          <g class="dev-graph-nodes">${nodesSvg}</g>
        </g>
      </svg>
    `;
  }

  const focusOptionsHtml = [
    `<option value="">${escapeHTML(t('dev.workspace.graphFocusAll'))}</option>`,
    ...graph.focusOptions.map(
      (opt) =>
        `<option value="${escapeHTML(opt.nodeKey)}" ${graph.focusNodeKey === opt.nodeKey ? 'selected' : ''}>${escapeHTML(opt.name)}${opt.version ? ` (v${escapeHTML(opt.version)})` : ''}</option>`
    ),
  ].join('');

  const wrapHtml = `
    <div class="dev-graph-wrap ${isFullscreen ? 'is-fullscreen' : ''}">
      ${isFullscreen ? renderFullscreenHeaderControlsHtml(project, scan, managerFilter) : ''}
      <div class="dev-graph-toolbar">
        <div class="dev-graph-focus-group">
          <label for="devGraphFocusSelect">${escapeHTML(t('dev.workspace.graphFocusLabel'))}:</label>
          <select id="devGraphFocusSelect" class="dev-graph-focus-select">${focusOptionsHtml}</select>
          ${
            graph.truncated
              ? `<span class="muted">${escapeHTML(t('dev.workspace.graphTruncatedHint', { shown: graph.nodes.length - 1, total: graph.totalFilteredCount }))}</span>`
              : ''
          }
        </div>
        <div class="dev-graph-controls-group">
          <div class="dev-graph-zoom-group" role="group" aria-label="${escapeHTML(t('dev.workspace.graphZoomControlsAria'))}">
            <button
              type="button"
              class="btn btn-ghost btn-xs"
              data-dev-graph-action="zoom-out"
              title="${escapeHTML(t('dev.workspace.graphZoomOut'))}"
              aria-label="${escapeHTML(t('dev.workspace.graphZoomOut'))}"
              ${!hasGraphNodes ? 'disabled' : ''}
            >-</button>
            <span
              class="dev-graph-zoom-readout"
              id="devGraphZoomPercent"
              title="${escapeHTML(t('dev.workspace.graphZoomReadoutTitle'))}"
            >${escapeHTML(formatGraphZoomPercent(tr.scale))}</span>
            <button
              type="button"
              class="btn btn-ghost btn-xs"
              data-dev-graph-action="zoom-in"
              title="${escapeHTML(t('dev.workspace.graphZoomIn'))}"
              aria-label="${escapeHTML(t('dev.workspace.graphZoomIn'))}"
              ${!hasGraphNodes ? 'disabled' : ''}
            >+</button>
          </div>
          <button
            type="button"
            class="btn btn-ghost btn-xs"
            data-dev-graph-action="fit"
            title="${escapeHTML(t('dev.workspace.graphFitTitle'))}"
            ${!hasGraphNodes ? 'disabled' : ''}
          >⊡ ${escapeHTML(t('dev.workspace.graphFit'))}</button>
          <button
            type="button"
            class="btn btn-ghost btn-xs"
            data-dev-graph-action="readable"
            title="${escapeHTML(t('dev.workspace.graphReadable100Title'))}"
            ${!hasGraphNodes ? 'disabled' : ''}
          >1:1 ${escapeHTML(t('dev.workspace.graphReadable100'))}</button>
          <button
            type="button"
            class="btn btn-ghost btn-xs"
            id="btnDevGraphCenterSelected"
            data-dev-graph-action="center-selected"
            title="${escapeHTML(t('dev.workspace.graphCenterSelectedTitle'))}"
            ${!centerTargetId ? 'disabled' : ''}
          >🎯 ${escapeHTML(t('dev.workspace.graphCenterSelected'))}</button>
          <button
            type="button"
            class="btn btn-ghost btn-xs dev-graph-toggle-btn ${legendOpen ? 'active' : ''}"
            data-dev-graph-action="toggle-legend"
            aria-pressed="${legendOpen ? 'true' : 'false'}"
            title="${escapeHTML(t('dev.workspace.graphLegendToggleTitle'))}"
          >ⓘ ${escapeHTML(t('dev.workspace.graphLegendToggle'))}</button>
          <button
            type="button"
            class="btn btn-ghost btn-xs dev-graph-toggle-btn ${isFullscreen ? 'active' : ''}"
            data-dev-graph-action="toggle-fullscreen"
            aria-pressed="${isFullscreen ? 'true' : 'false'}"
            title="${escapeHTML(isFullscreen ? t('dev.workspace.graphFullscreenCloseTitle') : t('dev.workspace.graphFullscreenOpenTitle'))}"
          >${isFullscreen ? '✕' : '⛶'} ${escapeHTML(isFullscreen ? t('dev.workspace.graphFullscreenClose') : t('dev.workspace.graphFullscreenOpen'))}</button>
        </div>
      </div>
      <div class="dev-graph-stage ${legendOpen ? 'has-legend' : ''}">
        <div class="dev-graph-viewport" id="devGraphViewport">
          ${viewportContentHtml}
        </div>
        ${legendOpen ? renderGraphLegendHtml() : ''}
      </div>
      <div class="dev-graph-info-bar" id="devGraphInfoBar">${buildGraphNodeInfoHtml(selectedId)}</div>
    </div>
  `;

  if (!isFullscreen) {
    return wrapHtml;
  }

  return `
    <div
      class="dev-graph-fullscreen-backdrop"
      id="devGraphFullscreenBackdrop"
      role="dialog"
      aria-modal="true"
      aria-label="${escapeHTML(t('dev.workspace.graphFullscreenAria'))}"
    >
      ${wrapHtml}
    </div>
  `;
}

/**
 * Bindet ResizeObserver nach jedem DOM-Render, passt den Viewport bei Bedarf automatisch ein
 * und synchronisiert den Vollbild-Scroll-Lock.
 */
export function syncDevGraphAfterRender(): void {
  syncBodyFullscreenClass();

  const viewport = document.getElementById('devGraphViewport');
  if (!viewport) {
    if (graphResizeObserver) {
      graphResizeObserver.disconnect();
      observedViewportEl = null;
    }
    lastObservedSize = { width: 0, height: 0 };
    return;
  }

  if (typeof ResizeObserver === 'function') {
    if (!graphResizeObserver) {
      graphResizeObserver = new ResizeObserver(() => {
        const currentVp = document.getElementById('devGraphViewport');
        if (!currentVp) return;
        const nextSize = getViewportSize(currentVp);
        if (nextSize.width <= 0 || nextSize.height <= 0) return;

        const prevSize = lastObservedSize;
        lastObservedSize = nextSize;

        if (state.devWorkspace.depsGraphNeedsAutoFit) {
          fitGraphToViewportDom();
          return;
        }

        if (
          prevSize.width > 0 &&
          prevSize.height > 0 &&
          (Math.abs(nextSize.width - prevSize.width) > 2 || Math.abs(nextSize.height - prevSize.height) > 2)
        ) {
          // Bei Fenstergroessen-Aenderung den aktuellen Mittelpunkt stabil im Viewport halten
          const tr = state.devWorkspace.depsGraphTransform || { x: 0, y: 0, scale: 1 };
          state.devWorkspace.depsGraphTransform = {
            ...tr,
            x: tr.x + (nextSize.width - prevSize.width) / 2,
            y: tr.y + (nextSize.height - prevSize.height) / 2,
          };
          applyGraphTransformDom();
        }
      });
    }

    if (observedViewportEl !== viewport) {
      graphResizeObserver.disconnect();
      observedViewportEl = viewport;
      lastObservedSize = getViewportSize(viewport);
      graphResizeObserver.observe(viewport);
    }
  }

  if (state.devWorkspace.depsGraphNeedsAutoFit) {
    if (!fitGraphToViewportDom()) {
      requestAnimationFrame(() => {
        if (state.devWorkspace.depsGraphNeedsAutoFit) {
          fitGraphToViewportDom();
        }
      });
    }
  } else {
    applyGraphTransformDom();
  }
  updateCenterSelectedButtonDom();
}

/**
 * Markiert den Graph fuer erneutes automatisches Einpassen nach Filter-/Fokus-Wechsel.
 */
export function markDevGraphNeedsAutoFit(): void {
  state.devWorkspace.depsGraphNeedsAutoFit = true;
}

/**
 * Schliesst das Graph-Vollbild-Overlay sauber (z. B. beim Tab- oder Projektwechsel).
 */
export function closeDevGraphFullscreenIfOpen(): void {
  if (state.devWorkspace.depsGraphFullscreen) {
    state.devWorkspace.depsGraphFullscreen = false;
    state.devWorkspace.depsGraphNeedsAutoFit = true;
  }
  syncBodyFullscreenClass();
}

/**
 * Verarbeitet Eingaben im Vollbild-Suchfeld des Graphs.
 */
export function handleDevGraphInput(target: EventTarget | null, callbacks: DevGraphCallbacks): boolean {
  if (!(target instanceof HTMLInputElement) || target.id !== 'devGraphFullscreenSearchInput') {
    return false;
  }
  const selStart = target.selectionStart;
  const selEnd = target.selectionEnd;

  state.devWorkspace.depsQuery = target.value;
  state.devWorkspace.depsRenderLimit = 150;
  state.devWorkspace.depsGraphNeedsAutoFit = true;

  const mainSearch = document.getElementById('devDepsSearchInput');
  if (mainSearch instanceof HTMLInputElement && mainSearch.value !== target.value) {
    mainSearch.value = target.value;
  }
  const mainClear = document.getElementById('clearDevDepsSearchBtn');
  if (mainClear instanceof HTMLElement) {
    mainClear.hidden = target.value.length === 0;
  }

  callbacks.onRerenderGraphOnly();

  const restored = document.getElementById('devGraphFullscreenSearchInput');
  if (restored instanceof HTMLInputElement) {
    restored.focus();
    if (typeof selStart === 'number' && typeof selEnd === 'number') {
      restored.setSelectionRange(selStart, selEnd);
    }
  }
  return true;
}

/**
 * Verarbeitet Select-Aenderungen im Graph (Fokus-Paket).
 */
export function handleDevGraphChange(target: EventTarget | null, callbacks: DevGraphCallbacks): boolean {
  if (!(target instanceof HTMLSelectElement) || target.id !== 'devGraphFocusSelect') {
    return false;
  }
  const ws = state.devWorkspace;
  ws.depsGraphFocusKey = target.value || '';
  ws.depsGraphSelectedId = ws.depsGraphFocusKey;
  ws.depsGraphNeedsAutoFit = true;
  callbacks.onRerenderGraphOnly();
  return true;
}

/**
 * Verarbeitet alle Klick-Aktionen im Graph (Zoom, Einpassen, 100 %, Zentrieren, Legende, Vollbild, Knoten-Auswahl).
 */
export function handleDevGraphClick(
  target: Element,
  project: DevProjectListEntry,
  callbacks: DevGraphCallbacks
): boolean {
  const ws = state.devWorkspace;

  // Klick auf dunklen Backdrop ausserhalb des Vollbild-Panels schliesst Vollbild
  if (target.id === 'devGraphFullscreenBackdrop' && ws.depsGraphFullscreen) {
    ws.depsGraphFullscreen = false;
    ws.depsGraphNeedsAutoFit = true;
    callbacks.onRerenderGraphOnly();
    return true;
  }

  const fsMgrBtn = target.closest<HTMLElement>('[data-dev-graph-manager]');
  if (fsMgrBtn) {
    const nextMgr = fsMgrBtn.dataset.devGraphManager || 'all';
    setDevManagerFilter(project.id, nextMgr);
    if (nextMgr !== 'all') {
      state.devActionManagerByProjectId[project.id] = nextMgr;
    }
    if (ws.depsGraphFocusKey && nextMgr !== 'all' && !ws.depsGraphFocusKey.startsWith(`${nextMgr}:`)) {
      ws.depsGraphFocusKey = '';
      ws.depsGraphSelectedId = '';
    }
    ws.depsGraphNeedsAutoFit = true;
    callbacks.onRerenderWorkspace();
    return true;
  }

  const fsDirectBtn = target.closest<HTMLElement>('[data-dev-graph-direct]');
  if (fsDirectBtn) {
    ws.depsDirectFilter = fsDirectBtn.dataset.devGraphDirect || 'all';
    ws.depsRenderLimit = 150;
    ws.depsGraphNeedsAutoFit = true;
    callbacks.onRerenderWorkspace();
    return true;
  }

  const actionBtn = target.closest<HTMLElement>('[data-dev-graph-action]');
  if (actionBtn) {
    const action = actionBtn.dataset.devGraphAction || '';
    if (action === 'zoom-in') {
      zoomByStepAtCenterDom(ZOOM_BUTTON_STEP);
      return true;
    }
    if (action === 'zoom-out') {
      zoomByStepAtCenterDom(1 / ZOOM_BUTTON_STEP);
      return true;
    }
    if (action === 'fit') {
      fitGraphToViewportDom();
      return true;
    }
    if (action === 'readable') {
      setReadableZoomDom();
      return true;
    }
    if (action === 'center-selected') {
      const targetId = getCenterTargetNodeId();
      if (targetId) centerOnNodeDom(targetId);
      return true;
    }
    if (action === 'toggle-legend') {
      setLegendOpen(!isLegendOpen());
      callbacks.onRerenderGraphOnly();
      return true;
    }
    if (action === 'toggle-fullscreen') {
      ws.depsGraphFullscreen = !ws.depsGraphFullscreen;
      ws.depsGraphNeedsAutoFit = true;
      callbacks.onRerenderGraphOnly();
      return true;
    }
    if (action === 'close-fullscreen') {
      ws.depsGraphFullscreen = false;
      ws.depsGraphNeedsAutoFit = true;
      callbacks.onRerenderGraphOnly();
      return true;
    }
    if (action === 'clear-search') {
      ws.depsQuery = '';
      ws.depsRenderLimit = 150;
      ws.depsGraphNeedsAutoFit = true;
      const mainSearch = document.getElementById('devDepsSearchInput');
      if (mainSearch instanceof HTMLInputElement) mainSearch.value = '';
      const mainClear = document.getElementById('clearDevDepsSearchBtn');
      if (mainClear instanceof HTMLElement) mainClear.hidden = true;
      callbacks.onRerenderGraphOnly();
      const fsInput = document.getElementById('devGraphFullscreenSearchInput');
      if (fsInput instanceof HTMLInputElement) fsInput.focus();
      return true;
    }
  }

  if (target.closest('.dev-graph-viewport')) {
    if (suppressNextGraphClick) {
      suppressNextGraphClick = false;
      return true;
    }
    const graphNodeEl = target.closest('[data-graph-node-id]');
    const nextSelectedId = graphNodeEl instanceof Element ? graphNodeEl.getAttribute('data-graph-node-id') || '' : '';
    ws.depsGraphSelectedId = nextSelectedId === ws.depsGraphSelectedId ? '' : nextSelectedId;
    applyGraphNodeHighlightDom(ws.depsGraphSelectedId);
    return true;
  }

  return false;
}

/**
 * Registriert einmalig alle Mausrad-, Drag-Panning-, Doppelklick-, Hover- und ESC-Interaktionen fuer den Graph.
 */
export function setupDevGraphInteractions(container: HTMLElement | null, onExitFullscreen?: () => void): void {
  globalEscapeCallback = onExitFullscreen || null;
  if (!(container instanceof HTMLElement) || interactionsInitialized) return;
  interactionsInitialized = true;

  let dragState: GraphDragState | null = null;

  container.addEventListener('mousedown', (e: MouseEvent) => {
    if (e.button !== 0 || !(e.target instanceof Element)) return;
    const viewport = e.target.closest('.dev-graph-viewport');
    if (!(viewport instanceof HTMLElement)) return;
    const tr = state.devWorkspace.depsGraphTransform || { x: 0, y: 0, scale: 1 };
    dragState = {
      viewport,
      startX: e.clientX,
      startY: e.clientY,
      origX: tr.x,
      origY: tr.y,
      moved: false,
    };
  });

  window.addEventListener('mousemove', (e: MouseEvent) => {
    if (!dragState) return;
    const dx = e.clientX - dragState.startX;
    const dy = e.clientY - dragState.startY;
    if (!dragState.moved && Math.hypot(dx, dy) >= DEV_GRAPH_DRAG_THRESHOLD_PX) {
      dragState.moved = true;
      dragState.viewport.classList.add('is-panning');
    }
    if (!dragState.moved) return;

    const prev = state.devWorkspace.depsGraphTransform || { x: 0, y: 0, scale: 1 };
    state.devWorkspace.depsGraphTransform = {
      ...prev,
      x: dragState.origX + dx,
      y: dragState.origY + dy,
    };
    state.devWorkspace.depsGraphNeedsAutoFit = false;
    applyGraphTransformDom();
  });

  window.addEventListener('mouseup', () => {
    if (!dragState) return;
    dragState.viewport.classList.remove('is-panning');
    if (dragState.moved) {
      suppressNextGraphClick = true;
      setTimeout(() => {
        suppressNextGraphClick = false;
      }, 0);
    }
    dragState = null;
  });

  container.addEventListener(
    'wheel',
    (e: WheelEvent) => {
      if (!(e.target instanceof Element)) return;
      const viewport = e.target.closest('.dev-graph-viewport');
      if (!(viewport instanceof HTMLElement)) return;
      if (!activeGraphSnapshot) return;

      e.preventDefault();
      e.stopPropagation();

      const rect = viewport.getBoundingClientRect();
      const focalX = e.clientX - rect.left;
      const focalY = e.clientY - rect.top;
      const clampedDelta = Math.max(-180, Math.min(180, e.deltaY));
      const factor = 1.0018 ** -clampedDelta;
      const prev = state.devWorkspace.depsGraphTransform || { x: 0, y: 0, scale: 1 };
      const nextScale = clampGraphZoom(prev.scale * factor, DEV_GRAPH_MIN_ZOOM, DEV_GRAPH_MAX_ZOOM);

      state.devWorkspace.depsGraphTransform = zoomAtPoint(prev, nextScale, focalX, focalY);
      state.devWorkspace.depsGraphNeedsAutoFit = false;
      applyGraphTransformDom();
    },
    { passive: false }
  );

  container.addEventListener('dblclick', (e: MouseEvent) => {
    if (!(e.target instanceof Element)) return;
    const nodeEl = e.target.closest('[data-graph-node-id]');
    if (!nodeEl || !e.target.closest('.dev-graph-viewport')) return;
    const nid = nodeEl.getAttribute('data-graph-node-id') || '';
    if (!nid) return;
    state.devWorkspace.depsGraphSelectedId = nid;
    applyGraphNodeHighlightDom(nid);
    centerOnNodeDom(nid);
  });

  container.addEventListener('mouseover', (e: MouseEvent) => {
    if (dragState?.moved || !(e.target instanceof Element)) return;
    const nodeEl = e.target.closest('[data-graph-node-id]');
    if (!nodeEl || !e.target.closest('.dev-graph-viewport')) return;
    const nid = nodeEl.getAttribute('data-graph-node-id') || '';
    if (nid) applyGraphNodeHighlightDom(nid);
  });

  container.addEventListener('mouseout', (e: MouseEvent) => {
    if (dragState?.moved || !(e.target instanceof Element)) return;
    const nodeEl = e.target.closest('[data-graph-node-id]');
    if (!nodeEl || !e.target.closest('.dev-graph-viewport')) return;
    const related = e.relatedTarget instanceof Element ? e.relatedTarget.closest('[data-graph-node-id]') : null;
    if (related === nodeEl) return;
    applyGraphNodeHighlightDom(state.devWorkspace.depsGraphSelectedId || '');
  });

  window.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    if (!state.devWorkspace.depsGraphFullscreen) return;
    if (isOtherOverlayOpen()) return;
    if (!document.getElementById('devGraphFullscreenBackdrop')) return;

    e.preventDefault();
    e.stopPropagation();
    state.devWorkspace.depsGraphFullscreen = false;
    state.devWorkspace.depsGraphNeedsAutoFit = true;
    syncBodyFullscreenClass();
    globalEscapeCallback?.();
  });
}
