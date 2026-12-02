import { detectAdwareSignals } from './installer-logic.js';
import { canDownloadOnline } from './unified-packages.js';

const FILTER_OPTIONS_BY_TAB = Object.freeze({
  updates: new Set(['all', 'webupdate', 'archiveupdate', 'installed', 'missing-path', 'missing-web']),
  installed: new Set(['all', 'any-update', 'webupdate', 'archiveupdate', 'missing-path', 'missing-web']),
  archive: new Set(['all', 'any-update', 'webupdate', 'archiveupdate', 'installed', 'missing-path', 'missing-web']),
});

/**
 * Prueft, ob eine Filter-Option fuer den angegebenen Katalog-Tab relevant ist.
 * @param {string} tab
 * @param {string} filterMode
 * @returns {boolean}
 */
export function isCatalogFilterOptionAvailable(tab, filterMode) {
  const allowed = FILTER_OPTIONS_BY_TAB[tab] || FILTER_OPTIONS_BY_TAB.archive;
  return allowed.has(String(filterMode || '').trim());
}

/**
 * Normalisiert einen Filtermodus fuer den jeweiligen Tab auf eine gueltige Option.
 * @param {string} tab
 * @param {unknown} filterMode
 * @returns {string}
 */
export function normalizeCatalogFilterMode(tab, filterMode) {
  const clean = String(filterMode || '')
    .trim()
    .toLowerCase();
  return isCatalogFilterOptionAvailable(tab, clean) ? clean : 'all';
}

/**
 * Prueft, ob ein Paket eine Online-Quelle besitzt.
 * @param {Record<string, any> | null | undefined} item
 * @returns {boolean}
 */
function hasItemOnlineSource(item) {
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
 * @param {Record<string, any> | null | undefined} item
 * @returns {boolean}
 */
function hasItemLocalPath(item) {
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
 * @param {Record<string, any>} item
 * @param {Record<string, any>} st
 * @param {string} filterMode
 * @returns {boolean}
 */
export function matchesCatalogStatusFilter(item, st, filterMode) {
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
 * @param {Array<{ item: Record<string, any>, st: Record<string, any> }>} visibleEntries
 * @param {Set<string> | Iterable<string>} selectedIds
 * @returns {Array<Record<string, any>>}
 */
export function getSelectedDownloadableArchiveItems(visibleEntries, selectedIds) {
  const selectedSet = selectedIds instanceof Set ? selectedIds : new Set(selectedIds || []);
  if (selectedSet.size === 0) return [];

  const result = [];
  for (const entry of visibleEntries || []) {
    const item = entry?.item;
    const st = entry?.st;
    if (!item || !selectedSet.has(item.id)) continue;
    if (!item.inArchive) continue;
    if (!st?.hasWebUpdate || st?.isIgnoredUpdate) continue;
    if (!canDownloadOnline(item)) continue;
    result.push(item);
  }
  return result;
}

/**
 * Ermittelt fuer den "Interaktiv vs. Silent"-Bestätigungsdialog, welche Modi erlaubt
 * bzw. durch Adware-Schutz oder Zugriffsrichtlinien eingeschraenkt sind.
 * @param {Array<Record<string, any>>} items
 * @param {(item: Record<string, any>) => { allowed?: boolean, silentOnly?: boolean, adwareConflict?: boolean, error?: string }} [evaluatePolicyFn]
 */
export function summarizeUpdateExecutionOptions(items, evaluatePolicyFn = null) {
  const list = Array.isArray(items) ? items.filter(Boolean) : [];
  let protectedCount = 0;
  let silentOnlyCount = 0;
  let adwareConflictCount = 0;
  let blockedCount = 0;

  for (const item of list) {
    const policy = typeof evaluatePolicyFn === 'function' ? evaluatePolicyFn(item) || {} : {};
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
