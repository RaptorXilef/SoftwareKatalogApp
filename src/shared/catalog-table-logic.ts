import { DEFAULT_UPDATE_SCOPE, normalizeUpdateScope } from './unified-packages.ts';

type CatalogTableColumnId =
  | 'select'
  | 'name'
  | 'packageId'
  | 'latestVersion'
  | 'installedVersion'
  | 'archiveVersion'
  | 'source'
  | 'status'
  | 'actions';

type CatalogTableColumnAlign = 'left' | 'center' | 'right';

type CatalogTableColumnKind = 'select' | 'name' | 'code' | 'version' | 'source' | 'status' | 'actions';

export interface CatalogTableColumn {
  id: CatalogTableColumnId;
  labelKey: string;
  align?: CatalogTableColumnAlign;
  kind: CatalogTableColumnKind;
}

type CatalogTableSourceBadgeKind = 'archive' | 'provider' | 'webSource' | 'registry';

export interface CatalogTableSourceBadge {
  kind: CatalogTableSourceBadgeKind;
  id: string;
}

export interface GetCatalogTableColumnsOptions {
  updateScope?: unknown;
}

export interface CatalogTableSourceItemLike {
  packageManager?: string | null;
  packageId?: string | null;
  origin?: string | null;
  pcSource?: string | null;
  wingetId?: string | null;
  webSourceType?: string | null;
  inArchive?: boolean | null;
}

export interface CatalogTableItemLike extends CatalogTableSourceItemLike {}

export interface CatalogTableStatusLike {
  localVersion?: string | null;
  archiveVersion?: string | null;
  webVersion?: string | null;
  targetUpdateVersion?: string | null;
  hasWebUpdate?: boolean | null;
  hasArchiveUpdate?: boolean | null;
  isPcNewer?: boolean | null;
}

export interface BuildCatalogTableRowModelOptions {
  tab?: unknown;
  updateScope?: unknown;
}

type LatestVersionTone = 'web' | 'archive' | 'neutral';
type InstalledVersionTone = 'newer' | 'ok' | 'neutral';
type ArchiveVersionTone = 'archive' | 'neutral';

export interface CatalogTableRowModel {
  packageId: string;
  latestVersion: string;
  latestVersionTone: LatestVersionTone;
  installedVersion: string;
  installedVersionTone: InstalledVersionTone;
  archiveVersion: string;
  archiveVersionTone: ArchiveVersionTone;
  webVersion: string;
  showArchiveHintInUpdates: boolean;
  sources: CatalogTableSourceBadge[];
}

/**
 * Liefert die tab-spezifischen Spalten fuer die kompakte Tabellenansicht
 * der Tabs "Updates", "Installiert" und "Archiv".
 */
export function getCatalogTableColumns(
  tab: unknown,
  { updateScope = DEFAULT_UPDATE_SCOPE }: GetCatalogTableColumnsOptions = {}
): CatalogTableColumn[] {
  const cleanTab = String(tab || '')
    .trim()
    .toLowerCase();
  const scope = normalizeUpdateScope(updateScope);

  const baseStart: CatalogTableColumn[] = [
    { id: 'select', labelKey: 'table.selectAllAria', align: 'center', kind: 'select' },
    { id: 'name', labelKey: 'table.colName', align: 'left', kind: 'name' },
    { id: 'packageId', labelKey: 'table.colPackageId', align: 'left', kind: 'code' },
  ];

  const baseEnd: CatalogTableColumn[] = [
    { id: 'source', labelKey: 'table.colSource', align: 'left', kind: 'source' },
    { id: 'status', labelKey: 'table.colStatus', align: 'left', kind: 'status' },
    { id: 'actions', labelKey: 'table.colActions', align: 'right', kind: 'actions' },
  ];

  if (cleanTab === 'updates') {
    const versionCols: CatalogTableColumn[] =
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
 */
export function resolveCatalogTableSources(
  item: CatalogTableSourceItemLike | null | undefined
): CatalogTableSourceBadge[] {
  if (!item || typeof item !== 'object') return [];

  const sources: CatalogTableSourceBadge[] = [];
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
 */
export function buildCatalogTableRowModel(
  item: CatalogTableItemLike | null | undefined,
  st: CatalogTableStatusLike | null | undefined,
  { tab = 'archive', updateScope = DEFAULT_UPDATE_SCOPE }: BuildCatalogTableRowModelOptions = {}
): CatalogTableRowModel {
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

  const latestVersionTone: LatestVersionTone = st?.hasWebUpdate ? 'web' : st?.hasArchiveUpdate ? 'archive' : 'neutral';
  const installedVersionTone: InstalledVersionTone = st?.isPcNewer
    ? 'newer'
    : localVersion && !st?.hasArchiveUpdate && !(item?.origin === 'pc' && st?.hasWebUpdate)
      ? 'ok'
      : 'neutral';
  const archiveVersionTone: ArchiveVersionTone = st?.hasArchiveUpdate ? 'archive' : 'neutral';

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
