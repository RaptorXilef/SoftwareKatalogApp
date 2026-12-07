import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  clampGraphZoom,
  computeCenterOnNodeTransform,
  computeFitTransform,
  computeGraphNodesBounds,
  computeReadableTransform,
  DEV_GRAPH_DEFAULT_FOCUS_ZOOM,
  DEV_GRAPH_DEFAULT_READABLE_ZOOM,
  DEV_GRAPH_MAX_ZOOM,
  DEV_GRAPH_MIN_ZOOM,
  formatGraphZoomPercent,
  getDevGraphLegendItems,
  zoomAtPoint,
} from '../src/shared/dev-graph-viewport-logic.ts';
import { flattenMessages } from '../src/shared/i18n.ts';

const ROOT_DIR = process.cwd();

function loadFlatLocale(fileName: string): Record<string, string> {
  const raw = fs.readFileSync(path.join(ROOT_DIR, 'src', 'locales', fileName), 'utf-8');
  return flattenMessages(JSON.parse(raw));
}

describe('dev-graph-viewport-logic: zoom, fit, center, and legend', () => {
  it('zoomAtPoint keeps the world point under the cursor exact and clamps to [0.25, 6.0]', () => {
    const start = { x: 140, y: -65, scale: 1.2 };
    const focalX = 480;
    const focalY = 260;

    const worldBeforeX = (focalX - start.x) / start.scale;
    const worldBeforeY = (focalY - start.y) / start.scale;

    const zoomedIn = zoomAtPoint(start, 4.5, focalX, focalY);
    assert.equal(zoomedIn.scale, 4.5);
    const worldAfterInX = (focalX - zoomedIn.x) / zoomedIn.scale;
    const worldAfterInY = (focalY - zoomedIn.y) / zoomedIn.scale;
    assert.ok(Math.abs(worldAfterInX - worldBeforeX) < 1e-9);
    assert.ok(Math.abs(worldAfterInY - worldBeforeY) < 1e-9);

    const clampedMax = zoomAtPoint(zoomedIn, 12.0, focalX, focalY);
    assert.equal(clampedMax.scale, DEV_GRAPH_MAX_ZOOM);
    const worldAtMaxX = (focalX - clampedMax.x) / clampedMax.scale;
    const worldAtMaxY = (focalY - clampedMax.y) / clampedMax.scale;
    assert.ok(Math.abs(worldAtMaxX - worldBeforeX) < 1e-9);
    assert.ok(Math.abs(worldAtMaxY - worldBeforeY) < 1e-9);

    const clampedMin = zoomAtPoint(clampedMax, 0.05, focalX, focalY);
    assert.equal(clampedMin.scale, DEV_GRAPH_MIN_ZOOM);
    const worldAtMinX = (focalX - clampedMin.x) / clampedMin.scale;
    const worldAtMinY = (focalY - clampedMin.y) / clampedMin.scale;
    assert.ok(Math.abs(worldAtMinX - worldBeforeX) < 1e-9);
    assert.ok(Math.abs(worldAtMinY - worldBeforeY) < 1e-9);

    const safeNonFinite = zoomAtPoint(
      { x: Number.NaN, y: Number.POSITIVE_INFINITY, scale: Number.NaN },
      Number.NaN,
      Number.NaN,
      Number.NEGATIVE_INFINITY
    );
    assert.equal(Number.isFinite(safeNonFinite.x), true);
    assert.equal(Number.isFinite(safeNonFinite.y), true);
    assert.equal(safeNonFinite.scale, 1);
  });

  it('computeFitTransform centers arbitrary bounding boxes, single nodes, and empty graphs safely', () => {
    const nodes = [
      { x: 36, y: 120, w: 192, h: 48 },
      { x: 536, y: 36, w: 192, h: 48 },
      { x: 536, y: 260, w: 192, h: 48 },
    ];
    const bounds = computeGraphNodesBounds(nodes);
    assert.ok(bounds);
    assert.equal(bounds.minX, 36);
    assert.equal(bounds.minY, 36);
    assert.equal(bounds.maxX, 728);
    assert.equal(bounds.maxY, 308);
    assert.equal(bounds.width, 692);
    assert.equal(bounds.height, 272);

    const fitted = computeFitTransform(bounds, 1000, 600, { padding: 40 });
    assert.ok(fitted.scale >= DEV_GRAPH_MIN_ZOOM && fitted.scale <= 1.25);
    const renderedCenterX = (bounds.minX + bounds.width / 2) * fitted.scale + fitted.x;
    const renderedCenterY = (bounds.minY + bounds.height / 2) * fitted.scale + fitted.y;
    assert.ok(Math.abs(renderedCenterX - 500) < 1e-9);
    assert.ok(Math.abs(renderedCenterY - 300) < 1e-9);

    // Einzelknoten sauber zentriert, nicht extrem aufgeblasen
    const single = computeFitTransform([{ x: 100, y: 80, w: 192, h: 48 }], 800, 500);
    assert.equal(single.scale, 1.25);
    const singleCenterX = (100 + 96) * single.scale + single.x;
    const singleCenterY = (80 + 24) * single.scale + single.y;
    assert.ok(Math.abs(singleCenterX - 400) < 1e-9);
    assert.ok(Math.abs(singleCenterY - 250) < 1e-9);

    // Sehr grosser Graph wird auf MIN_ZOOM begrenzt
    const huge = computeFitTransform([{ x: 0, y: 0, w: 9000, h: 9000 }], 800, 500);
    assert.equal(huge.scale, DEV_GRAPH_MIN_ZOOM);

    // Leere oder ungueltige Eingaben liefern endliche Fallback-Werte ohne NaN/Infinity
    const emptyFit = computeFitTransform([], 800, 500);
    assert.deepEqual(emptyFit, { x: 0, y: 0, scale: 1 });

    const zeroViewportFit = computeFitTransform(bounds, 0, 0);
    assert.deepEqual(zeroViewportFit, { x: 0, y: 0, scale: 1 });

    const nanViewportFit = computeFitTransform(null, Number.NaN, Number.POSITIVE_INFINITY);
    assert.deepEqual(nanViewportFit, { x: 0, y: 0, scale: 1 });
  });

  it('computeReadableTransform switches to readable 100 % zoom and aligns wide graphs from left', () => {
    const small = computeReadableTransform([{ x: 40, y: 40, w: 200, h: 60 }], 1000, 600);
    assert.equal(small.scale, DEV_GRAPH_DEFAULT_READABLE_ZOOM);
    assert.ok(Math.abs((40 + 100) * small.scale + small.x - 500) < 1e-9);

    const wide = computeReadableTransform([{ x: 36, y: 100, w: 2400, h: 400 }], 900, 600, 1.0, 36);
    assert.equal(wide.scale, 1.0);
    assert.equal(wide.x, 0);
  });

  it('computeCenterOnNodeTransform centers the target node at a readable zoom level', () => {
    const node = { x: 786, y: 420, w: 192, h: 48 };
    const centered = computeCenterOnNodeTransform(node, 1200, 700);
    assert.equal(centered.scale, DEV_GRAPH_DEFAULT_FOCUS_ZOOM);
    const screenX = (node.x + node.w / 2) * centered.scale + centered.x;
    const screenY = (node.y + node.h / 2) * centered.scale + centered.y;
    assert.ok(Math.abs(screenX - 600) < 1e-9);
    assert.ok(Math.abs(screenY - 350) < 1e-9);

    // Hoeheren aktuellen Zoom beibehalten, wenn bereits weiter hineingezoomt
    const keepZoom = computeCenterOnNodeTransform(node, 1200, 700, { currentScale: 3.0 });
    assert.equal(keepZoom.scale, 3.0);
    const keepX = (node.x + node.w / 2) * keepZoom.scale + keepZoom.x;
    const keepY = (node.y + node.h / 2) * keepZoom.scale + keepZoom.y;
    assert.ok(Math.abs(keepX - 600) < 1e-9);
    assert.ok(Math.abs(keepY - 350) < 1e-9);

    // Expliziter targetZoom ueberschreibt Default und wird geklemmt
    const explicit = computeCenterOnNodeTransform(node, 1200, 700, { targetZoom: 9.0 });
    assert.equal(explicit.scale, DEV_GRAPH_MAX_ZOOM);

    // Ungueltiger Knoten faellt sicher auf Default zurueck
    assert.deepEqual(computeCenterOnNodeTransform(null, 1200, 700), { x: 0, y: 0, scale: 1 });
  });

  it('clampGraphZoom and formatGraphZoomPercent handle edge values cleanly', () => {
    assert.equal(clampGraphZoom(0.1), DEV_GRAPH_MIN_ZOOM);
    assert.equal(clampGraphZoom(10), DEV_GRAPH_MAX_ZOOM);
    assert.equal(clampGraphZoom(2.5), 2.5);
    assert.equal(formatGraphZoomPercent(0.25), '25 %');
    assert.equal(formatGraphZoomPercent(1), '100 %');
    assert.equal(formatGraphZoomPercent(1.5), '150 %');
    assert.equal(formatGraphZoomPercent(6), '600 %');
    assert.equal(formatGraphZoomPercent(9.9), '600 %');
  });

  it('getDevGraphLegendItems exposes valid node and edge entries with complete DE/EN i18n keys', () => {
    const items = getDevGraphLegendItems();
    const deFlat = loadFlatLocale('de.json');
    const enFlat = loadFlatLocale('en.json');

    assert.ok(items.length >= 10);
    const nodeItems = items.filter((item) => item.group === 'nodes');
    const edgeItems = items.filter((item) => item.group === 'edges');
    assert.ok(nodeItems.length >= 6);
    assert.ok(edgeItems.length >= 4);

    const ids = new Set<string>();
    for (const item of items) {
      assert.equal(ids.has(item.id), false, `Duplicate legend item id: ${item.id}`);
      ids.add(item.id);
      assert.ok(item.cssClass.trim().length > 0, `Missing cssClass on ${item.id}`);
      assert.ok(Object.hasOwn(deFlat, item.labelKey), `Missing DE key: ${item.labelKey}`);
      assert.ok(Object.hasOwn(enFlat, item.labelKey), `Missing EN key: ${item.labelKey}`);
      assert.ok(Object.hasOwn(deFlat, item.descKey), `Missing DE key: ${item.descKey}`);
      assert.ok(Object.hasOwn(enFlat, item.descKey), `Missing EN key: ${item.descKey}`);
      assert.ok(deFlat[item.labelKey].trim().length > 0);
      assert.ok(enFlat[item.labelKey].trim().length > 0);
    }
  });
});
