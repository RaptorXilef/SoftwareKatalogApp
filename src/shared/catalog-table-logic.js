import { DEFAULT_UPDATE_SCOPE, normalizeUpdateScope } from './unified-packages.js';

/**
 * @typedef {'select' | 'name' | 'packageId' | 'latestVersion' | 'installedVersion' | 'archiveVersion' | 'source' | 'status' | 'actions'} CatalogTableColumnId
 */

/**
 * @typedef {{
 *   id: CatalogTableColumnId,
 *   labelKey: string,
 *   align?: 'left' | 'center' | 'right',
 *   kind: 'select' | 'name' | 'code' | 'version' | 'source' | 'status' | 'actions',
 * }} CatalogTableColumn
 */

/**
 * @typedef {{
 *   kind: 'archive' | 'provider' | 'webSource' | 'registry',
 *   id: string,
 * }} CatalogTableSourceBadge
 */

/**
 * Liefert die tab-spezifischen Spalten fuer die kompakte Tabellenansicht
 * der Tabs "Updates", "Installiert" und "Archiv".
 * @param {unknown} tab
 * @param {{ updateScope?: unknown }} [options]
 * @returns {CatalogTableColumn[]}
 */
export function getCatalogTableColumns(tab, { updateScope = DEFAULT_UPDATE_SCOPE } = {}) {
  const cleanTab = String(tab || '')
    .trim()
    .toLowerCase();
  const scope = normalizeUpdateScope(updateScope);

  /** @type {CatalogTableColumn[]} */
  const baseStart = [
    { id: 'select', labelKey: 'table.selectAllAria', align: 'center', kind: 'select' },
    { id: 'name', labelKey: 'table.colName', align: 'left', kind: 'name' },
    { id: 'packageId', labelKey: 'table.colPackageId', align: 'left', kind: 'code' },
  ];

  /** @type {CatalogTableColumn[]} */
  const baseEnd = [
    { id: 'source', labelKey: 'table.colSource', align: 'left', kind: 'source' },
    { id: 'status', labelKey: 'table.colStatus', align: 'left', kind: 'status' },
    { id: 'actions', labelKey: 'table.colActions', align: 'right', kind: 'actions' },
  ];

  if (cleanTab === 'updates') {
    /** @type {CatalogTableColumn[]} */
    const versionCols =
      scope === 'archive'
        ? [
            { id: 'latestVersion', labelKey: 'table.colLatestVersion', align: 'left', kind: 'version' },
            { id: 'archiveVersion', labelKey: 'table.colArchiveVersion', align: 'left', kind: 'version' },
          ]
        : [
            { id: 'latestVersion', labelKey: 'table.colLatestVersion', align: 'left', kind: 'version' },
            { id: 'installedVersion', labelKey: 'table.colInstalledVersion', align: 'left', kind: 'version' },
          ];
    return [...baseStart, ...versionCols, ...baseEnd];
  }

  if (cleanTab === 'installed') {
    return [
      ...baseStart,
      { id: 'installedVersion', labelKey: 'table.colInstalledVersion', align: 'left', kind: 'version' },
      ...baseEnd,
    ];
  }

  // Archiv-Tab (Standard-Fallback)
  return [
    ...baseStart,
    { id: 'archiveVersion', labelKey: 'table.colArchiveVersion', align: 'left', kind: 'version' },
    { id: 'installedVersion', labelKey: 'table.colInstalledVersion', align: 'left', kind: 'version' },
    ...baseEnd,
  ];
}

/**
 * Ermittelt die Quellen-Badges (Archiv, Paketmanager, Online-Quelle oder Windows/Registry)
 * fuer die Spalte "Quelle" in der Tabellenansicht.
 * @param {Record<string, any> | null | undefined} item
 * @returns {CatalogTableSourceBadge[]}
 */
export function resolveCatalogTableSources(item) {
  if (!item || typeof item !== 'object') return [];

  /** @type {CatalogTableSourceBadge[]} */
  const sources = [];
  const pm = String(item.packageManager || (item.wingetId ? 'winget' : ''))
    .trim()
    .toLowerCase();
  const webSource = String(item.webSourceType || '')
    .trim()
    .toLowerCase();

  if (item.inArchive) {
    sources.push({ kind: 'archive', id: 'archive' });
  }

  if (pm && pm !== 'archive') {
    sources.push({ kind: 'provider', id: pm });
  } else if (item.inArchive && (webSource === 'github' || webSource === 'web')) {
    sources.push({ kind: 'webSource', id: webSource });
  }

  if (sources.length === 0) {
    sources.push({ kind: 'registry', id: 'registry' });
  }

  return sources;
}

/**
 * Bereitet die anzuzeigenden Zellwerte und Status-Farbtone fuer eine Tabellenzeile auf.
 * @param {Record<string, any>} item
 * @param {Record<string, any>} st
 * @param {{ tab?: unknown, updateScope?: unknown }} [options]
 */
export function buildCatalogTableRowModel(item, st, { tab = 'archive', updateScope = DEFAULT_UPDATE_SCOPE } = {}) {
  const cleanTab = String(tab || 'archive')
    .trim()
    .toLowerCase();
  const scope = normalizeUpdateScope(updateScope);
  const packageId = String(item?.packageId || item?.wingetId || '').trim();

  const localVersion = st?.localVersion ? String(st.localVersion).trim() : '';
  const archiveVersion = st?.archiveVersion ? String(st.archiveVersion).trim() : '';
  const webVersion = st?.webVersion ? String(st.webVersion).trim() : '';
  const latestVersion = st?.targetUpdateVersion
    ? String(st.targetUpdateVersion).trim()
    : webVersion || archiveVersion || '';

  const latestVersionTone = st?.hasWebUpdate ? 'web' : st?.hasArchiveUpdate ? 'archive' : 'neutral';
  const installedVersionTone = st?.isPcNewer
    ? 'newer'
    : localVersion && !st?.hasArchiveUpdate && !(item?.origin === 'pc' && st?.hasWebUpdate)
      ? 'ok'
      : 'neutral';
  const archiveVersionTone = st?.hasArchiveUpdate ? 'archive' : 'neutral';

  // Im Scope "Beides" kann ein reines Archiv-Update ohne PC-Installation auftauchen:
  // dann zeigen wir die Archiv-Version als hilfreichen Hinweis an, falls PC-Version fehlt.
  const showArchiveHintInUpdates =
    cleanTab === 'updates' && scope === 'both' && !localVersion && Boolean(archiveVersion);

  return {
    packageId,
    latestVersion,
    latestVersionTone,
    installedVersion: localVersion,
    installedVersionTone,
    archiveVersion,
    archiveVersionTone,
    webVersion,
    showArchiveHintInUpdates,
    sources: resolveCatalogTableSources(item),
  };
}
