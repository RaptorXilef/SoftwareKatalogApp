export type InstallMode = 'interactive' | 'silent' | 'interactive-required';
type InstallerType = 'msi' | 'inno' | 'nsis' | 'wix' | 'installshield' | 'unknown';
export type TranslateFn = (key: string, params?: Record<string, unknown>) => string;

interface InstallerTypePreset {
  readonly type: InstallerType;
  readonly label: string;
  readonly suggestedArgs: string;
  readonly supportsInf: boolean;
  readonly hint: string;
}

export interface DetectedInstaller extends InstallerTypePreset {
  matchedSignature: string | null;
}

export interface DetectInstallerOptions {
  t?: TranslateFn;
}

export interface DetectAdwareOptions {
  name?: string;
  fileName?: string;
  packageId?: string;
  publisher?: string;
  buffer?: unknown;
  t?: TranslateFn;
}

export interface AdwareDetectionResult {
  flagged: boolean;
  matchedLabel: string | null;
  reason: string;
  recommendedMode: 'interactive-required' | null;
}

export interface DetailInstallModeResolution {
  selected: 'interactive' | 'silent';
  silent: boolean;
  silentLocked: boolean;
  lockTooltip: string;
}

export interface InstallExecutionPlanOptions {
  installMode?: unknown;
  silentArgs?: unknown;
  innoInfPath?: unknown;
  ext?: unknown;
  allowSilent?: boolean;
  forceSilent?: boolean;
  recordInfPath?: unknown;
}

export interface InstallExecutionPlan {
  mode: InstallMode;
  effectiveSilent: boolean;
  adwareProtected: boolean;
  isRecordingInf: boolean;
  usedInf: boolean;
  extraArgs: string;
  bannerHint: string;
}

export interface InstallModeBadgeItem {
  installMode?: unknown;
  silentArgs?: unknown;
}

export interface InstallModeBadge {
  type: 'protected' | 'silent';
  label: string;
  title: string;
}

type InstallerExitStatus =
  | 'success'
  | 'reboot-required'
  | 'reboot-initiated'
  | 'canceled'
  | 'already-up-to-date'
  | 'error';

export interface InstallerExitCodeClassification {
  ok: boolean;
  status: InstallerExitStatus;
  exitCode: number;
  rebootRequired: boolean;
  rebootInitiated: boolean;
  canceled: boolean;
  alreadyUpToDate: boolean;
  rebootHint: string;
}

interface SearchableStrings {
  rawLower: string;
  collapsedLower: string;
}

interface InstallerSignature {
  readonly type: Exclude<InstallerType, 'msi' | 'unknown'>;
  readonly markers: readonly string[];
}

interface AdwareTextPattern {
  readonly label: string;
  readonly pattern: RegExp;
}

const INSTALL_MODES: readonly InstallMode[] = Object.freeze(['interactive', 'silent', 'interactive-required'] as const);
const ARCHIVE_PACKAGE_EXTENSIONS: readonly string[] = Object.freeze(['.zip', '.7z', '.rar', '.tar.gz', '.tar.xz']);

/**
 * Prueft, ob ein Dateiname oder eine Dateiendung ein komprimiertes Archiv (.zip, .7z, .rar, ...) ist.
 */
export function isArchivePackageExtension(fileNameOrExt: unknown): boolean {
  const clean = String(fileNameOrExt || '')
    .trim()
    .toLowerCase();
  if (!clean) return false;
  return ARCHIVE_PACKAGE_EXTENSIONS.some((ext) => clean === ext || clean.endsWith(ext));
}

const INSTALLER_TYPE_PRESETS: Readonly<Record<InstallerType, InstallerTypePreset>> = Object.freeze({
  msi: Object.freeze({
    type: 'msi',
    label: 'Windows Installer (MSI)',
    suggestedArgs: '/qn /norestart',
    supportsInf: false,
    hint: 'Standard-MSI-Parameter für stille Installation ohne Neustart.',
  }),
  inno: Object.freeze({
    type: 'inno',
    label: 'Inno Setup',
    suggestedArgs: '/VERYSILENT /NORESTART /SP-',
    supportsInf: true,
    hint: 'Hinweis: Unterstützt eine .inf-Antwortdatei (/LOADINF), um deine Setup-Häkchen einmalig sauber aufzuzeichnen.',
  }),
  nsis: Object.freeze({
    type: 'nsis',
    label: 'NSIS (Nullsoft)',
    suggestedArgs: '/S',
    supportsInf: false,
    hint: 'Bei NSIS ist Groß-/Kleinschreibung wichtig (/S muss großgeschrieben werden).',
  }),
  wix: Object.freeze({
    type: 'wix',
    label: 'WiX Burn',
    suggestedArgs: '/quiet /norestart',
    supportsInf: false,
    hint: 'WiX Burn Bootstrapper-Parameter für stille Installation ohne Neustart.',
  }),
  installshield: Object.freeze({
    type: 'installshield',
    label: 'InstallShield',
    suggestedArgs: '',
    supportsInf: false,
    hint: 'InstallShield erfordert meist eine herstellerspezifische .iss-Antwortdatei - Parameter bitte manuell prüfen.',
  }),
  unknown: Object.freeze({
    type: 'unknown',
    label: 'Unbekannt',
    suggestedArgs: '',
    supportsInf: false,
    hint: 'Installer-Typ nicht eindeutig erkannt - Parameter bitte manuell prüfen oder interaktiv lassen.',
  }),
});

const INSTALLER_SIGNATURES: readonly InstallerSignature[] = [
  {
    type: 'inno',
    markers: [
      'Inno Setup Setup Data',
      'Inno Setup Messages',
      'InnoSetupLdrWindow',
      'JR.Inno.Setup',
      '<description>Inno Setup</description>',
      'Inno Setup',
    ],
  },
  {
    type: 'nsis',
    markers: ['Nullsoft.NSIS.exehead', 'Nullsoft Install System', 'NullsoftInst', 'NSIS Error'],
  },
  {
    type: 'wix',
    markers: ['.wixburn', 'WixStandardBootstrapperApplication', 'WixBundle', 'WiX Toolset'],
  },
  {
    type: 'installshield',
    markers: ['InstallShield Wizard', 'ISSetupStream', 'InstallShield'],
  },
];

const ADWARE_TEXT_PATTERNS: readonly AdwareTextPattern[] = [
  { label: 'IObit', pattern: /\biobit\b/i },
  { label: 'Driver Booster', pattern: /\bdriver\s*booster\b/i },
  { label: 'Advanced SystemCare', pattern: /\badvanced\s*systemcare\b/i },
  { label: 'Smart Defrag', pattern: /\bsmart\s*defrag\b/i },
  { label: 'CCleaner', pattern: /\bccleaner\b/i },
  { label: 'Piriform-Suite', pattern: /\b(?:recuva|defraggler|speccy|piriform)\b/i },
  { label: 'µTorrent / BitTorrent', pattern: /(?:^|[^a-z0-9])(?:utorrent|[µμ]torrent|bittorrent)(?:$|[^a-z0-9])/i },
  { label: 'DAEMON Tools', pattern: /\bdaemon\s*tools\b/i },
  { label: 'Driver-Updater-Wrapper', pattern: /\bdriver\s*(?:easy|pack|updater|fix)\b/i },
  { label: 'ImgBurn', pattern: /\bimgburn\b/i },
  { label: 'CDBurnerXP', pattern: /\bcdburnerxp\b/i },
  { label: 'Cheat Engine', pattern: /\bcheat\s*engine\b/i },
  { label: 'PDFCreator', pattern: /\bpdfcreator\b/i },
  { label: 'Download-Portal-Wrapper', pattern: /\b(?:softonic|chip[-_\s]*installer|cnet[-_\s]*download)\b/i },
  { label: 'FileZilla Sponsored', pattern: /\bfilezilla\b.*\bsponsor/i },
];

const ADWARE_PE_MARKERS: readonly string[] = [
  'OpenCandy',
  'InstallCore',
  'InstallIQ',
  'FusionInstaller',
  'InstallMonetizer',
];

function isInstallMode(value: unknown): value is InstallMode {
  return typeof value === 'string' && (INSTALL_MODES as readonly string[]).includes(value);
}

/**
 * Normalisiert den Installationsmodus auf einen der drei erlaubten Werte.
 */
export function normalizeInstallMode(mode: unknown): InstallMode {
  return isInstallMode(mode) ? mode : 'interactive';
}

/**
 * Bereinigt benutzerdefinierte Silent-Parameter einzeilig.
 */
export function sanitizeSilentArgs(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  return String(raw)
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Bereinigt den Dateinamen einer .inf-Antwortdatei im _metadata/-Ordner.
 */
export function sanitizeInnoInfFileName(raw: unknown): string {
  if (!raw) return '';
  const trimmed = String(raw).trim();
  if (!trimmed || trimmed.includes('..')) return '';
  const base = (trimmed.split('\\').pop() ?? '').split('/').pop()?.trim() ?? '';
  if (!base || base.includes('..') || !/\.inf$/i.test(base)) return '';
  return base;
}

interface NodeBufferInstance extends Uint8Array {
  toString(encoding?: 'latin1'): string;
}

interface NodeBufferConstructor {
  isBuffer(value: unknown): value is NodeBufferInstance;
  from(arrayBuffer: ArrayBufferLike, byteOffset?: number, length?: number): NodeBufferInstance;
}

function getNodeBufferConstructor(): NodeBufferConstructor | null {
  const candidate = (globalThis as { Buffer?: NodeBufferConstructor }).Buffer;
  return candidate && typeof candidate.from === 'function' ? candidate : null;
}

function isNodeBuffer(value: unknown): value is NodeBufferInstance {
  const nodeBuffer = getNodeBufferConstructor();
  return Boolean(nodeBuffer && typeof nodeBuffer.isBuffer === 'function' && nodeBuffer.isBuffer(value));
}

function decodeUint8ArrayLatin1(bytes: Uint8Array): string {
  const nodeBuffer = getNodeBufferConstructor();
  if (nodeBuffer) {
    return nodeBuffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
  }
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

function toSearchableStrings(buffer: unknown): SearchableStrings | null {
  if (!buffer) return null;
  let rawLatin1: string;
  if (typeof buffer === 'string') {
    rawLatin1 = buffer;
  } else if (isNodeBuffer(buffer)) {
    rawLatin1 = buffer.toString('latin1');
  } else if (buffer instanceof Uint8Array) {
    rawLatin1 = decodeUint8ArrayLatin1(buffer);
  } else {
    return null;
  }

  const collapsed = rawLatin1.replace(/\0/g, '');
  return {
    rawLower: rawLatin1.toLowerCase(),
    collapsedLower: collapsed.toLowerCase(),
  };
}

function tr(
  translateFn: TranslateFn | undefined,
  key: string,
  params: Record<string, unknown>,
  fallback: string
): string {
  if (typeof translateFn === 'function') {
    const translated = translateFn(key, params);
    if (typeof translated === 'string' && translated && translated !== key) {
      return translated;
    }
  }
  return fallback;
}

/**
 * Erkennt den Installer-Typ anhand Dateiendung und PE-Strings/Metadaten-Markern ohne Ausführung.
 */
export function detectInstallerFromBuffer(
  fileName = '',
  buffer: unknown = null,
  { t = undefined }: DetectInstallerOptions = {}
): DetectedInstaller {
  const lowerName = String(fileName || '')
    .trim()
    .toLowerCase();

  const localizePreset = (preset: InstallerTypePreset, matchedSignature: string | null): DetectedInstaller => ({
    ...preset,
    label: preset.type === 'unknown' ? tr(t, 'installer.types.unknown.label', {}, preset.label) : preset.label,
    hint: tr(t, `installer.types.${preset.type}.hint`, {}, preset.hint),
    matchedSignature,
  });

  if (lowerName.endsWith('.msi')) {
    return localizePreset(INSTALLER_TYPE_PRESETS.msi, 'extension:.msi');
  }

  const searchable = toSearchableStrings(buffer);
  if (searchable) {
    for (const sig of INSTALLER_SIGNATURES) {
      for (const marker of sig.markers) {
        const needle = marker.toLowerCase();
        if (searchable.rawLower.includes(needle) || searchable.collapsedLower.includes(needle)) {
          return localizePreset(INSTALLER_TYPE_PRESETS[sig.type], marker);
        }
      }
    }
  }

  return localizePreset(INSTALLER_TYPE_PRESETS.unknown, null);
}

/**
 * Prüft Name, Dateiname, Paket-ID, Herausgeber und optional PE-Strings auf bekannte Adware-Wrapper.
 */
export function detectAdwareSignals({
  name = '',
  fileName = '',
  packageId = '',
  publisher = '',
  buffer = null,
  t = undefined,
}: DetectAdwareOptions = {}): AdwareDetectionResult {
  const combinedText = [name, fileName, packageId, publisher].filter(Boolean).join(' ');

  if (combinedText) {
    for (const entry of ADWARE_TEXT_PATTERNS) {
      if (entry.pattern.test(combinedText)) {
        return {
          flagged: true,
          matchedLabel: entry.label,
          reason: tr(
            t,
            'installer.adwareTextReason',
            { label: entry.label },
            `Bekannter Adware-/Bundle-Kandidat erkannt (${entry.label}). Empfohlen wird "Immer Interaktiv (Adware-Schutz)", damit Zusatzangebote im Setup sicher abgewählt werden können.`
          ),
          recommendedMode: 'interactive-required',
        };
      }
    }
  }

  const searchable = toSearchableStrings(buffer);
  if (searchable) {
    for (const marker of ADWARE_PE_MARKERS) {
      const needle = marker.toLowerCase();
      if (searchable.rawLower.includes(needle) || searchable.collapsedLower.includes(needle)) {
        return {
          flagged: true,
          matchedLabel: marker,
          reason: tr(
            t,
            'installer.adwarePeReason',
            { marker },
            `Verdächtiger Adware-Wrapper-Marker in Setup-Datei erkannt (${marker}). Empfohlen wird "Immer Interaktiv (Adware-Schutz)".`
          ),
          recommendedMode: 'interactive-required',
        };
      }
    }
  }

  return {
    flagged: false,
    matchedLabel: null,
    reason: '',
    recommendedMode: null,
  };
}

export const DETAIL_SILENT_LOCK_TOOLTIP = '🛡️ Gesperrt wegen Adware-/Klick-Schutz (in Bearbeiten änderbar)';

/**
 * Bestimmt die Vorauswahl und Sperre für den Silent-/Interaktiv-Schalter im Detail-Modal.
 */
export function resolveDetailInstallMode(
  installMode: unknown,
  requestedMode: unknown = null,
  { t = undefined }: DetectInstallerOptions = {}
): DetailInstallModeResolution {
  const mode = normalizeInstallMode(installMode);
  if (mode === 'interactive-required') {
    return {
      selected: 'interactive',
      silent: false,
      silentLocked: true,
      lockTooltip: `🛡️ ${tr(
        t,
        'installer.detailSilentLockTooltip',
        {},
        'Gesperrt wegen Adware-/Klick-Schutz (in Bearbeiten änderbar)'
      )}`,
    };
  }

  const defaultSelected: 'interactive' | 'silent' = mode === 'silent' ? 'silent' : 'interactive';
  const selected: 'interactive' | 'silent' =
    requestedMode === 'silent' || requestedMode === 'interactive' ? requestedMode : defaultSelected;
  return {
    selected,
    silent: selected === 'silent',
    silentLocked: false,
    lockTooltip: '',
  };
}

/**
 * Ermittelt den sicheren Ausführungsplan für ein Setup.
 * `interactive-required` erzwingt immer interaktive Ausführung und ignoriert sämtliche Silent-Parameter.
 */
export function resolveInstallExecutionPlan({
  installMode = 'interactive',
  silentArgs = '',
  innoInfPath = '',
  ext = '.exe',
  allowSilent = false,
  forceSilent = false,
  recordInfPath = '',
}: InstallExecutionPlanOptions = {}): InstallExecutionPlan {
  const mode = normalizeInstallMode(installMode);
  const cleanArgs = sanitizeSilentArgs(silentArgs);
  const cleanInfPath = String(innoInfPath || '').trim();
  const cleanRecordPath = String(recordInfPath || '').trim();
  const lowerExt = String(ext || '').toLowerCase();

  if (cleanRecordPath) {
    return {
      mode,
      effectiveSilent: false,
      adwareProtected: mode === 'interactive-required',
      isRecordingInf: true,
      usedInf: false,
      extraArgs: `/SAVEINF="${cleanRecordPath}"`,
      bannerHint: '📝 Zeichne Inno-Antwortdatei (.inf) auf - bitte Optionen im Setup wählen...',
    };
  }

  if (mode === 'interactive-required') {
    return {
      mode,
      effectiveSilent: false,
      adwareProtected: true,
      isRecordingInf: false,
      usedInf: false,
      extraArgs: '',
      bannerHint: '🛡️ Interaktiv (Adware-Schutz) - Silent-Parameter ignoriert, Setup bitte manuell prüfen...',
    };
  }

  const effectiveArgs = cleanArgs || (forceSilent && lowerExt === '.msi' ? '/qn /norestart' : '');
  const silentRequested = (mode === 'silent' && allowSilent === true) || forceSilent === true;

  if (silentRequested && effectiveArgs.length > 0) {
    let extraArgs = effectiveArgs;
    let usedInf = false;

    if (cleanInfPath && !/\/LOADINF=/i.test(extraArgs)) {
      extraArgs = `${extraArgs} /LOADINF="${cleanInfPath}"`;
      usedInf = true;
    }

    return {
      mode,
      effectiveSilent: true,
      adwareProtected: false,
      isRecordingInf: false,
      usedInf,
      extraArgs,
      bannerHint: usedInf
        ? '⚡ Stille Installation läuft (mit .inf-Antwortdatei)...'
        : '⚡ Stille Installation läuft...',
    };
  }

  return {
    mode,
    effectiveSilent: false,
    adwareProtected: false,
    isRecordingInf: false,
    usedInf: false,
    extraArgs: '',
    bannerHint: 'Installer läuft - bitte Setup-Assistent abschließen...',
  };
}

/**
 * Liefert ein UI-Badge für Detail-Modal und Massen-Updates, falls Silent oder Adware-Schutz konfiguriert ist.
 */
export function getInstallModeBadge(
  item: InstallModeBadgeItem | null | undefined,
  { t = undefined }: DetectInstallerOptions = {}
): InstallModeBadge | null {
  if (!item) return null;
  if (item.installMode === 'interactive-required') {
    return {
      type: 'protected',
      label: `🛡️ ${tr(t, 'cards.chipInstallProtected', {}, 'Interaktiv-Schutz')}`,
      title: tr(
        t,
        'cards.chipInstallProtectedTitle',
        {},
        'Immer interaktiv (Adware-Schutz) - Silent-Parameter werden immer ignoriert'
      ),
    };
  }
  const cleanArgs = sanitizeSilentArgs(item.silentArgs);
  if (item.installMode === 'silent' && cleanArgs) {
    return {
      type: 'silent',
      label: `⚡ ${tr(t, 'cards.chipInstallSilent', {}, 'Silent')}`,
      title: tr(
        t,
        'cards.chipInstallSilentTitle',
        { args: cleanArgs },
        `Stille Installation konfiguriert: ${cleanArgs}`
      ),
    };
  }
  return null;
}

/**
 * Klassifiziert Windows-Installer- und Paketmanager-Exit-Codes einheitlich:
 * - 0: Erfolg
 * - 3010 (ERROR_SUCCESS_REBOOT_REQUIRED): Erfolg, Neustart erforderlich
 * - 1641 (ERROR_SUCCESS_REBOOT_INITIATED): Erfolg, Neustart eingeleitet
 * - 1602 / 1223: Durch Benutzer abgebrochen
 * - -1978335189 (0x8A15002B): Winget "bereits aktuell / kein Update anwendbar"
 */
export function classifyInstallerExitCode(
  rawExitCode: number | string | null | undefined
): InstallerExitCodeClassification {
  const code = typeof rawExitCode === 'number' ? rawExitCode : Number(rawExitCode);
  const exitCode = Number.isFinite(code) ? Math.trunc(code) : -1;

  if (exitCode === 0) {
    return {
      ok: true,
      status: 'success',
      exitCode,
      rebootRequired: false,
      rebootInitiated: false,
      canceled: false,
      alreadyUpToDate: false,
      rebootHint: '',
    };
  }

  if (exitCode === 3010) {
    return {
      ok: true,
      status: 'reboot-required',
      exitCode,
      rebootRequired: true,
      rebootInitiated: false,
      canceled: false,
      alreadyUpToDate: false,
      rebootHint: 'Neustart erforderlich (Code 3010)',
    };
  }

  if (exitCode === 1641) {
    return {
      ok: true,
      status: 'reboot-initiated',
      exitCode,
      rebootRequired: true,
      rebootInitiated: true,
      canceled: false,
      alreadyUpToDate: false,
      rebootHint: 'Neustart eingeleitet (Code 1641)',
    };
  }

  if (exitCode === 1602 || exitCode === 1223) {
    return {
      ok: false,
      status: 'canceled',
      exitCode,
      rebootRequired: false,
      rebootInitiated: false,
      canceled: true,
      alreadyUpToDate: false,
      rebootHint: '',
    };
  }

  if (exitCode === -1978335189) {
    return {
      ok: true,
      status: 'already-up-to-date',
      exitCode,
      rebootRequired: false,
      rebootInitiated: false,
      canceled: false,
      alreadyUpToDate: true,
      rebootHint: '',
    };
  }

  return {
    ok: false,
    status: 'error',
    exitCode,
    rebootRequired: false,
    rebootInitiated: false,
    canceled: false,
    alreadyUpToDate: false,
    rebootHint: '',
  };
}
