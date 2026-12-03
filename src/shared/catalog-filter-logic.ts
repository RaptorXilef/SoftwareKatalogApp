import { detectAdwareSignals } from './installer-logic.ts';
import { canDownloadOnline, type OnlineDownloadSubject } from './unified-packages.ts';

type CatalogFilterTab = 'updates' | 'installed' | 'archive';

export type CatalogFilterMode =
  | 'all'
  | 'any-update'
  | 'webupdate'
  | 'archiveupdate'
  | 'installed'
  | 'missing-path'
  | 'missing-web';

export interface CatalogFilterItemLike {
  packageManager?: string | null;
  packageId?: string | null;
  webSourceType?: string | null;
  wingetId?: string | null;
  webVersionUrl?: string | null;
  validInstallPath?: string | null;
  installLocation?: string | null;
  autoPaths?: readonly unknown[] | null;
  installPaths?: readonly unknown[] | null;
  isInstalled?: boolean | null;
  softwareType?: string | null;
}

export interface CatalogFilterStatusLike {
  hasWebUpdate?: boolean | null;
  hasInstalledWebUpdate?: boolean | null;
  hasArchiveWebUpdate?: boolean | null;
  hasArchiveUpdate?: boolean | null;
  isIgnoredUpdate?: boolean | null;
}

export interface DownloadableArchiveItemLike extends OnlineDownloadSubject {
  id?: string | null;
}

export interface VisibleCatalogEntry<
  TItem extends DownloadableArchiveItemLike = DownloadableArchiveItemLike,
  TStatus extends CatalogFilterStatusLike = CatalogFilterStatusLike,
> {
  item?: TItem | null;
  st?: TStatus | null;
}

export interface UpdateExecutionItemLike {
  name?: string | null;
  packageId?: string | null;
  wingetId?: string | null;
  publisher?: string | null;
  installMode?: string | null;
  interactiveRequired?: boolean | null;
}

interface UpdateExecutionPolicyDecision {
  allowed?: boolean;
  silentOnly?: boolean;
  adwareConflict?: boolean;
  error?: string;
}

export type EvaluateUpdatePolicyFn<TItem extends UpdateExecutionItemLike = UpdateExecutionItemLike> = (
  item: TItem
) => UpdateExecutionPolicyDecision | null | undefined;

export interface UpdateExecutionOptionsSummary {
  total: number;
  protectedCount: number;
  silentOnlyCount: number;
  adwareConflictCount: number;
  blockedCount: number;
  allSilentOnly: boolean;
  allProtected: boolean;
  allBlocked: boolean;
  allowInteractive: boolean;
  allowSilent: boolean;
}

const FILTER_OPTIONS_BY_TAB: Readonly<Record<CatalogFilterTab, ReadonlySet<string>>> = Object.freeze({
  updates: new Set(['all', 'webupdate', 'archiveupdate', 'installed', 'missing-path', 'missing-web']),
  installed: new Set(['all', 'any-update', 'webupdate', 'archiveupdate', 'missing-path', 'missing-web']),
  archive: new Set(['all', 'any-update', 'webupdate', 'archiveupdate', 'installed', 'missing-path', 'missing-web']),
});

function getAllowedFilterOptions(tab: string): ReadonlySet<string> {
  if (Object.hasOwn(FILTER_OPTIONS_BY_TAB, tab)) {
    return FILTER_OPTIONS_BY_TAB[tab as CatalogFilterTab];
  }
  return FILTER_OPTIONS_BY_TAB.archive;
}

/**
 * Prueft, ob eine Filter-Option fuer den angegebenen Katalog-Tab relevant ist.
 */
export function isCatalogFilterOptionAvailable(tab: string, filterMode: unknown): boolean {
  const allowed = getAllowedFilterOptions(tab);
  return allowed.has(String(filterMode || '').trim());
}

/**
 * Normalisiert einen Filtermodus fuer den jeweiligen Tab auf eine gueltige Option.
 */
export function normalizeCatalogFilterMode(tab: string, filterMode: unknown): CatalogFilterMode {
  const clean = String(filterMode || '')
    .trim()
    .toLowerCase();
  return isCatalogFilterOptionAvailable(tab, clean) ? (clean as CatalogFilterMode) : 'all';
}

/**
 * Prueft, ob ein Paket eine Online-Quelle besitzt.
 */
function hasItemOnlineSource(item: CatalogFilterItemLike | null | undefined): boolean {
  if (!item || typeof item !== 'object') return false;
  const pm = String(item.packageManager || '')
    .trim()
    .toLowerCase();
  const hasProviderLink = Boolean(pm && pm !== 'archive' && item.packageId);
  return Boolean(
    (item.webSourceType && item.webSourceType !== 'none') || item.wingetId || item.webVersionUrl || hasProviderLink
  );
}

/**
 * Prueft, ob ein Paket einen bekannten lokalen Installationspfad besitzt.
 */
function hasItemLocalPath(item: CatalogFilterItemLike | null | undefined): boolean {
  if (!item || typeof item !== 'object') return false;
  return Boolean(
    item.validInstallPath ||
      item.installLocation ||
      (Array.isArray(item.autoPaths) && item.autoPaths.length > 0) ||
      (Array.isArray(item.installPaths) && item.installPaths.length > 0)
  );
}

/**
 * Wendet den Status- und Wartungsfilter (aus #filterSelect) tab-uebergreifend auf ein Paket an.
 */
export function matchesCatalogStatusFilter(
  item: CatalogFilterItemLike | null | undefined,
  st: CatalogFilterStatusLike | null | undefined,
  filterMode: unknown
): boolean {
  const mode = String(filterMode || 'all')
    .trim()
    .toLowerCase();
  if (!mode || mode === 'all') return true;

  const hasWeb = Boolean(st?.hasWebUpdate || st?.hasInstalledWebUpdate || st?.hasArchiveWebUpdate);
  const hasArchive = Boolean(st?.hasArchiveUpdate);

  if (mode === 'any-update') return hasWeb || hasArchive;
  if (mode === 'webupdate') return hasWeb;
  if (mode === 'archiveupdate') return hasArchive;
  if (mode === 'installed') return Boolean(item?.isInstalled);
  if (mode === 'missing-path') {
    const isStandard = !item?.softwareType || item.softwareType === 'default';
    return isStandard && !hasItemLocalPath(item);
  }
  if (mode === 'missing-web') {
    return !hasItemOnlineSource(item);
  }
  return true;
}

/**
 * Filtert die ausgewaehlten sichtbaren Update-Eintraege auf Pakete, deren Online-Update
 * direkt in das Archiv heruntergeladen werden kann.
 */
export function getSelectedDownloadableArchiveItems<
  TEntry extends VisibleCatalogEntry<DownloadableArchiveItemLike> = VisibleCatalogEntry<DownloadableArchiveItemLike>,
>(
  visibleEntries: readonly (TEntry | null | undefined)[] | null | undefined,
  selectedIds: ReadonlySet<string> | Iterable<string> | null | undefined
): NonNullable<TEntry['item']>[] {
  const selectedSet = selectedIds instanceof Set ? selectedIds : new Set(selectedIds || []);
  if (selectedSet.size === 0) return [];

  const result: NonNullable<TEntry['item']>[] = [];
  for (const entry of visibleEntries || []) {
    const item = entry?.item;
    const st = entry?.st;
    if (!item || typeof item.id !== 'string' || !selectedSet.has(item.id)) continue;
    if (!item.inArchive) continue;
    if (!st?.hasWebUpdate || st?.isIgnoredUpdate) continue;
    if (!canDownloadOnline(item)) continue;
    result.push(item as NonNullable<TEntry['item']>);
  }
  return result;
}

/**
 * Ermittelt fuer den "Interaktiv vs. Silent"-Bestätigungsdialog, welche Modi erlaubt
 * bzw. durch Adware-Schutz oder Zugriffsrichtlinien eingeschraenkt sind.
 */
export function summarizeUpdateExecutionOptions<TItem extends UpdateExecutionItemLike>(
  items: readonly (TItem | null | undefined)[] | null | undefined,
  evaluatePolicyFn: EvaluateUpdatePolicyFn<TItem> | null = null
): UpdateExecutionOptionsSummary {
  const list: TItem[] = Array.isArray(items) ? items.filter((item): item is TItem => Boolean(item)) : [];
  let protectedCount = 0;
  let silentOnlyCount = 0;
  let adwareConflictCount = 0;
  let blockedCount = 0;

  for (const item of list) {
    const policy: UpdateExecutionPolicyDecision =
      typeof evaluatePolicyFn === 'function' ? evaluatePolicyFn(item) || {} : {};
    const adwareSignal = detectAdwareSignals({
      name: item.name || '',
      packageId: item.packageId || item.wingetId || '',
      publisher: item.publisher || '',
    });
    const isProtected =
      item.installMode === 'interactive-required' ||
      Boolean(item.interactiveRequired) ||
      (item.installMode !== 'silent' && adwareSignal.flagged);

    if (isProtected) protectedCount++;
    if (policy.silentOnly) silentOnlyCount++;
    if (policy.adwareConflict) adwareConflictCount++;
    if (policy.allowed === false) blockedCount++;
  }

  const total = list.length;
  const allSilentOnly = total > 0 && silentOnlyCount === total;
  const allProtected = total > 0 && protectedCount === total;
  const allBlocked = total > 0 && blockedCount === total;

  return {
    total,
    protectedCount,
    silentOnlyCount,
    adwareConflictCount,
    blockedCount,
    allSilentOnly,
    allProtected,
    allBlocked,
    allowInteractive: total > 0 && !allSilentOnly && !allBlocked,
    allowSilent: total > 0 && !allProtected && !allBlocked && adwareConflictCount < total,
  };
}
