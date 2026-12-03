const GUID_REGEX = /\{?([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\}?/;

interface RawMsiRegistryEntry {
  productCode?: unknown;
  registryKey?: unknown;
  PSChildName?: unknown;
  uninstallString?: unknown;
  UninstallString?: unknown;
  quietUninstallString?: unknown;
  QuietUninstallString?: unknown;
  windowsInstaller?: unknown;
  WindowsInstaller?: unknown;
  displayName?: unknown;
  DisplayName?: unknown;
  systemComponent?: unknown;
  SystemComponent?: unknown;
  parentKeyName?: unknown;
  ParentKeyName?: unknown;
  displayVersion?: unknown;
  DisplayVersion?: unknown;
  publisher?: unknown;
  Publisher?: unknown;
  installLocation?: unknown;
  InstallLocation?: unknown;
  displayIcon?: unknown;
  DisplayIcon?: unknown;
}

export type MsiRegistryEntryInput = RawMsiRegistryEntry | Record<string, unknown>;

export interface ParsedMsiPackage {
  packageManager: 'msi';
  packageId: string;
  id: string;
  productCode: string;
  name: string;
  version: string;
  installedVersion: string;
  publisher: string;
  installLocation: string;
  displayIcon: string;
  uninstallString: string;
  quietUninstallString: string;
  registryKey: string;
  windowsInstaller: 1;
  source: 'msi';
  canUninstall: true;
}

export interface ParseMsiRegistryEntriesOptions {
  includeSystemComponents?: boolean;
}

export interface MsiExecArgsOptions {
  silent?: boolean;
}

/**
 * Normalisiert einen MSI-ProductCode auf das kanonische `{GUID}`-Format in Grossbuchstaben.
 */
export function normalizeMsiProductCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const match = raw.match(GUID_REGEX);
  if (!match?.[1]) return '';
  return `{${match[1].toUpperCase()}}`;
}

/**
 * Prueft, ob ein Wert einen gueltigen MSI-ProductCode darstellt.
 */
export function isMsiProductCode(raw: unknown): boolean {
  return Boolean(normalizeMsiProductCode(raw));
}

/**
 * Extrahiert den MSI-ProductCode aus einem Registry-Uninstall-Eintrag.
 */
export function extractMsiProductCodeFromEntry(entry: MsiRegistryEntryInput | null | undefined): string {
  if (!entry || typeof entry !== 'object') return '';
  const candidates: unknown[] = [
    entry.productCode,
    entry.registryKey,
    entry.PSChildName,
    entry.uninstallString,
    entry.UninstallString,
    entry.quietUninstallString,
    entry.QuietUninstallString,
  ];
  for (const candidate of candidates) {
    const normalized = normalizeMsiProductCode(candidate);
    if (normalized) return normalized;
  }
  return '';
}

function msiEntryRichnessScore(entry: ParsedMsiPackage): number {
  let score = 0;
  if (entry.quietUninstallString) score += 4;
  if (entry.uninstallString) score += 3;
  if (entry.displayIcon) score += 2;
  if (entry.installLocation) score += 2;
  if (entry.publisher) score += 1;
  return score;
}

/**
 * Filtert und normalisiert Registry-Uninstall-Eintraege auf echte MSI-Pakete (`WindowsInstaller == 1`).
 */
export function parseMsiRegistryEntries(
  entries: ReadonlyArray<MsiRegistryEntryInput | null | undefined> | null | undefined,
  { includeSystemComponents = false }: ParseMsiRegistryEntriesOptions = {}
): ParsedMsiPackage[] {
  const byCode = new Map<string, ParsedMsiPackage>();

  for (const raw of entries || []) {
    if (!raw || typeof raw !== 'object') continue;
    const wiFlag = Number(raw.windowsInstaller ?? raw.WindowsInstaller ?? 0);
    if (wiFlag !== 1) continue;

    const name = String(raw.displayName ?? raw.DisplayName ?? '').trim();
    if (!name) continue;

    const systemComponent = Number(raw.systemComponent ?? raw.SystemComponent ?? 0);
    const parentKeyName = String(raw.parentKeyName ?? raw.ParentKeyName ?? '').trim();
    if (!includeSystemComponents && (systemComponent === 1 || parentKeyName)) {
      continue;
    }

    const productCode = extractMsiProductCodeFromEntry(raw);
    if (!productCode) continue;

    const version = String(raw.displayVersion ?? raw.DisplayVersion ?? '').trim();
    const publisher = String(raw.publisher ?? raw.Publisher ?? '').trim();
    const installLocation = String(raw.installLocation ?? raw.InstallLocation ?? '').trim();
    const displayIcon = String(raw.displayIcon ?? raw.DisplayIcon ?? '').trim();
    const uninstallString =
      String(raw.uninstallString ?? raw.UninstallString ?? '').trim() || `msiexec.exe /X${productCode}`;
    const quietUninstallString =
      String(raw.quietUninstallString ?? raw.QuietUninstallString ?? '').trim() ||
      `msiexec.exe /X${productCode} /qn /norestart`;
    const registryKey = String(raw.registryKey ?? raw.PSChildName ?? productCode).trim();

    const item: ParsedMsiPackage = {
      packageManager: 'msi',
      packageId: productCode,
      id: productCode,
      productCode,
      name,
      version,
      installedVersion: version,
      publisher,
      installLocation,
      displayIcon,
      uninstallString,
      quietUninstallString,
      registryKey,
      windowsInstaller: 1,
      source: 'msi',
      canUninstall: true,
    };

    const existing = byCode.get(productCode);
    if (!existing || msiEntryRichnessScore(item) > msiEntryRichnessScore(existing)) {
      byCode.set(productCode, item);
    }
  }

  return [...byCode.values()];
}

/**
 * Erzeugt sichere `msiexec.exe`-Argumente zur Deinstallation anhand einer MSI-GUID.
 */
export function buildMsiUninstallArgs(
  productCode: string | null | undefined,
  { silent = false }: MsiExecArgsOptions = {}
): string[] | null {
  const normalized = normalizeMsiProductCode(productCode);
  if (!normalized) return null;
  return silent ? ['/x', normalized, '/qn', '/norestart'] : ['/x', normalized];
}

/**
 * Erzeugt sichere `msiexec.exe`-Argumente zur Installation einer lokalen `.msi`-Datei.
 */
export function buildMsiInstallArgs(
  msiFilePath: string | null | undefined,
  { silent = false }: MsiExecArgsOptions = {}
): string[] | null {
  const cleanPath = String(msiFilePath || '').trim();
  if (!cleanPath || !/\.msi$/i.test(cleanPath)) return null;
  return silent ? ['/i', cleanPath, '/qn', '/norestart'] : ['/i', cleanPath];
}
