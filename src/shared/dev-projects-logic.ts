import { isValidCargoCrateName } from './cargo-parser.ts';
import { extractComposerJson, isValidComposerPackageName } from './composer-parser.ts';
import { isValidDotnetToolId } from './dotnet-parser.ts';
import { isValidNpmPackageName } from './npm-parser.ts';
import { isValidPythonPackageName, normalizePythonPackageName } from './python-parser.ts';
import { isValidVcpkgPortName } from './vcpkg-parser.ts';
import { compareVersions } from './version.ts';
import { cleanCliLines } from './winget-parser.ts';

type DevPackageManager = 'npm' | 'pnpm' | 'bun' | 'yarn' | 'composer' | 'uv' | 'pip' | 'cargo' | 'dotnet' | 'vcpkg';

export const SUPPORTED_DEV_MANAGERS: readonly string[] = Object.freeze([
  'npm',
  'pnpm',
  'bun',
  'yarn',
  'composer',
  'uv',
  'pip',
  'cargo',
  'dotnet',
  'vcpkg',
]);
type DevEcosystemName = 'node' | 'php' | 'python' | 'rust' | 'dotnet' | 'cpp';
type DevDependencyScope = 'prod' | 'dev' | 'optional';
type DevBatchPackageAction = 'install' | 'update';

export type DevProjectIcon = { kind: 'preset'; value: string } | { kind: 'file'; fileName: string };

export interface DevProjectIconPreset {
  readonly id: string;
  readonly glyph: string;
  readonly labelKey: string;
}

export const DEV_PROJECT_ICON_PRESETS: readonly DevProjectIconPreset[] = Object.freeze([
  { id: 'tool', glyph: '🛠️', labelKey: 'dev.meta.iconPresetTool' },
  { id: 'web', glyph: '🌐', labelKey: 'dev.meta.iconPresetWeb' },
  { id: 'electron', glyph: '⚡', labelKey: 'dev.meta.iconPresetElectron' },
  { id: 'php', glyph: '🐘', labelKey: 'dev.meta.iconPresetPhp' },
  { id: 'terminal', glyph: '💻', labelKey: 'dev.meta.iconPresetTerminal' },
  { id: 'database', glyph: '🗄️', labelKey: 'dev.meta.iconPresetDatabase' },
  { id: 'package', glyph: '📦', labelKey: 'dev.meta.iconPresetPackage' },
  { id: 'mobile', glyph: '📱', labelKey: 'dev.meta.iconPresetMobile' },
  { id: 'cloud', glyph: '☁️', labelKey: 'dev.meta.iconPresetCloud' },
  { id: 'code', glyph: '🧩', labelKey: 'dev.meta.iconPresetCode' },
  { id: 'rocket', glyph: '🚀', labelKey: 'dev.meta.iconPresetRocket' },
  { id: 'python', glyph: '🐍', labelKey: 'dev.meta.iconPresetPython' },
  { id: 'rust', glyph: '🦀', labelKey: 'dev.meta.iconPresetRust' },
  { id: 'target', glyph: '🎯', labelKey: 'dev.meta.iconPresetTarget' },
] as const);

const ALLOWED_DEV_PROJECT_ICON_EXTENSIONS: readonly string[] = Object.freeze([
  '.png',
  '.svg',
  '.ico',
  '.webp',
] as const);

export const MAX_DEV_PROJECT_ICON_BYTES = 2 * 1024 * 1024;
const MAX_DEV_PROJECT_TYPE_LENGTH = 60;
export const DEV_PROJECTS_STORE_SCHEMA_VERSION = 1;

export const DEFAULT_DEV_PROJECT_TYPES: readonly string[] = Object.freeze([
  'Webseite',
  'Web-App',
  'Electron-Projekt',
  'PHP Anwendung',
  'Node.js-Tool',
  'API / Backend',
  'Bibliothek / Paket',
] as const);

export interface DevProjectInput {
  name?: unknown;
  path?: unknown;
  projectType?: unknown;
  icon?: unknown;
  notes?: unknown;
}

export type DevProjectValidationResult =
  | {
      valid: true;
      path: string;
      name: string;
      projectType: string;
      icon: DevProjectIcon | null;
      notes: string;
    }
  | {
      valid: false;
      error: string;
    };

export interface DevProjectRecord {
  id: string;
  name: string;
  path: string;
  projectType?: string;
  icon?: DevProjectIcon | null;
  notes: string;
  createdAt: number;
  updatedAt: number;
  lastScannedAt: number | null;
}

export interface DevProjectsStoreData {
  schemaVersion: number;
  projectTypes: string[];
  projects: DevProjectRecord[];
}

export type DevProjectIconValidationResult =
  | {
      valid: true;
      icon: DevProjectIcon | null;
    }
  | {
      valid: false;
      error: string;
    };

export interface NormalizeDevProjectOptions {
  now?: number;
  fallbackId?: string;
}

interface DetectedEcosystem {
  manager: DevPackageManager;
  ecosystem: DevEcosystemName;
  manifestFile: string;
  manifestFiles: string[];
  lockfile: string | null;
}

export interface DetectProjectManagersOptions {
  hasUvToolConfig?: boolean;
}

export interface DetectProjectManagersResult {
  managers: DevPackageManager[];
  ecosystems: DetectedEcosystem[];
}

export interface DirectDependencyRef {
  name: string;
  scope?: string;
}

export interface DevDirectPackage {
  manager: string;
  name: string;
  declaredRange: string;
  installedVersion: string;
  scope: DevDependencyScope;
  description: string;
}

interface DevLockDependency {
  manager: string;
  name: string;
  version: string;
  direct: boolean;
  scope: DevDependencyScope;
  requiredBy: string[];
  requires: string[];
  license: string;
  homepage: string;
}

interface DevLockPackageMeta {
  version: string;
  description: string;
  license: string;
  homepage: string;
}

export interface DevLockParseResult {
  dependencies: DevLockDependency[];
  versionByName: Record<string, string>;
  metaByName: Record<string, DevLockPackageMeta>;
}

export interface PyprojectParseResult {
  packages: DevDirectPackage[];
  hasUvToolConfig: boolean;
}

export interface CargoTomlParseResult {
  packages: DevDirectPackage[];
  rootPackageName: string;
}

export interface DevInstalledPackageLike {
  manager: string;
  name: string;
  declaredRange: string;
  installedVersion: string;
  scope: string;
  description: string;
}

export interface DevLockMetaLike {
  version?: string;
  description?: string;
}

export interface SemverUpdateClassification {
  patch: string;
  minor: string;
  major: string;
}

export interface DevOutdatedPackage {
  manager: string;
  name: string;
  current: string;
  wanted: string;
  latest: string;
  scope: string;
  isMajor: boolean;
  hasWantedUpdate: boolean;
  hasLatestUpdate: boolean;
  description: string;
}

export interface DevOutdatedParseOptions {
  directScopeMap?: ReadonlyMap<string, string> | null;
}

export interface NpmOutdatedParseOptions extends DevOutdatedParseOptions {
  manager?: string;
}

export interface PipOutdatedParseOptions extends DevOutdatedParseOptions {
  manager?: string;
  allowedNamesSet?: ReadonlySet<string> | null;
}

export interface DevCommandResult {
  args: string[];
  description: string;
}

export interface DevInstallCommandParams {
  manager: string;
  packageName: string;
  version?: string;
  isDev?: boolean;
}

export interface DevUpdateCommandParams {
  manager: string;
  packageName: string;
  targetVersion?: string;
  allowMajor?: boolean;
  exactTarget?: boolean;
  isDev?: boolean;
}

export interface DevUninstallCommandParams {
  manager: string;
  packageName: string;
  isDev?: boolean;
}

export interface DevSyncCommandOptions {
  hasRequirementsTxt?: boolean;
  hasPyprojectToml?: boolean;
}

export interface DevToggleScopeParams {
  manager: string;
  packageName: string;
  currentRange?: string;
  targetScope?: 'prod' | 'dev';
}

export type DevToggleScopeResult =
  | {
      supported: true;
      steps: string[][];
    }
  | {
      supported: false;
      error: string;
    };

interface DevBatchPackageInput {
  name: string;
  version?: string;
  isDev?: boolean;
  action?: DevBatchPackageAction;
}

export interface DevBatchInstallParams {
  manager: string;
  packages?: readonly DevBatchPackageInput[];
}

export interface DevBatchInstallResult {
  steps: string[][];
  prodCount: number;
  devCount: number;
}

export interface DevAuditCommandResult {
  supported: boolean;
  args: string[];
  canAutoFix: boolean;
}

export interface DevAuditFixCommandResult {
  supported: boolean;
  args: string[];
}

export type DevProjectActionType = 'install' | 'update-all' | 'audit' | 'audit-fix';

export interface DevProjectCommandOptions {
  hasRequirementsTxt?: boolean;
  hasPyprojectToml?: boolean;
  force?: boolean;
  packages?: readonly string[];
}

export interface DevProjectCommandResult {
  supported: boolean;
  action: DevProjectActionType;
  manager: string;
  args: string[];
  description: string;
  mutates: boolean;
  supportsForce: boolean;
  noteKey: string;
  note: string;
}

interface NodeLockEntry {
  name: string;
  version: string;
  scope: DevDependencyScope;
}

interface PackageLockEntry extends NodeLockEntry {
  direct: boolean;
  license: string;
  homepage: string;
  description: string;
  isNested: boolean;
}

interface SemverDetail {
  raw: string;
  major: number;
  minor: number;
  patch: number;
  suffix: string;
  isPrerelease: boolean;
}

interface NormalizedBatchPackage {
  name: string;
  version: string;
  isDev: boolean;
  action: DevBatchPackageAction;
}

const SUPPORTED_MANAGER_SET: ReadonlySet<string> = new Set(SUPPORTED_DEV_MANAGERS);
const CONTROL_CHAR_RE = /[\r\n\0]/;
const SAFE_VERSION_SPEC_RE = /^[A-Za-z0-9._^~><=+-]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function addToSetMap(map: Map<string, Set<string>>, key: string, value: string): void {
  let set = map.get(key);
  if (!set) {
    set = new Set<string>();
    map.set(key, set);
  }
  set.add(value);
}

function normalizeCrossPlatformPath(rawPath: unknown): string {
  const value = String(rawPath || '');
  if (!value) return '.';

  const isWinStyle = value.includes('\\') || /^[A-Za-z]:/.test(value) || value.startsWith('//');
  const sep = isWinStyle ? '\\' : '/';
  const unified = isWinStyle ? value.replace(/\//g, '\\') : value;

  let root = '';
  let rest = unified;

  if (isWinStyle) {
    if (unified.startsWith('\\\\')) {
      const uncMatch = unified.match(/^\\\\([^\\]+)\\([^\\]+)(?:\\(.*))?$/);
      if (uncMatch) {
        root = `\\\\${uncMatch[1]}\\${uncMatch[2]}\\`;
        rest = uncMatch[3] || '';
      } else {
        root = '\\\\';
        rest = unified.replace(/^\\+/, '');
      }
    } else if (/^[A-Za-z]:/.test(unified)) {
      const drive = unified.slice(0, 2);
      if (unified[2] === '\\') {
        root = `${drive}\\`;
        rest = unified.slice(3);
      } else {
        root = drive;
        rest = unified.slice(2);
      }
    } else if (unified.startsWith('\\')) {
      root = '\\';
      rest = unified.replace(/^\\+/, '');
    }
  } else if (unified.startsWith('/')) {
    root = '/';
    rest = unified.replace(/^\/+/, '');
  }

  const isAbsolute = root.endsWith(sep);
  const stack: string[] = [];
  for (const part of rest.split(sep)) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop();
      } else if (!isAbsolute) {
        stack.push('..');
      }
    } else {
      stack.push(part);
    }
  }

  const joined = stack.join(sep);
  if (!root && !joined) return '.';
  return `${root}${joined}`;
}

function getPathBasename(filePath: unknown): string {
  const trimmed = String(filePath || '').replace(/[\\/]+$/, '');
  if (!trimmed || /^[A-Za-z]:$/.test(trimmed)) return '';
  const idx = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

function hasControlChars(str: string): boolean {
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

/**
 * Normalisiert einen Projektordner-Pfad und entfernt abschliessende Slashes (ausser Root).
 */
function normalizeProjectPath(rawPath: unknown): string {
  if (typeof rawPath !== 'string') return '';
  const cleaned = rawPath.replace(/[\r\n\0]/g, '').trim();
  if (!cleaned) return '';
  const normalized = normalizeCrossPlatformPath(cleaned);
  if (/^[A-Za-z]:[\\/]?$/.test(normalized)) {
    return `${normalized[0].toUpperCase()}:\\`;
  }
  if (normalized === '/' || normalized === '\\') {
    return normalized;
  }
  return normalized.replace(/[\\/]+$/, '');
}

function getDefaultPlatform(): string {
  const proc = (globalThis as { process?: { platform?: string } }).process;
  return typeof proc?.platform === 'string' ? proc.platform : 'win32';
}

/**
 * Vergleicht zwei Projektpfade plattformgerecht.
 */
export function isSameProjectPath(pathA: unknown, pathB: unknown, platform: string = getDefaultPlatform()): boolean {
  const normA = normalizeProjectPath(pathA);
  const normB = normalizeProjectPath(pathB);
  if (!normA || !normB) return false;
  if (platform === 'win32') {
    return normA.toLowerCase() === normB.toLowerCase();
  }
  return normA === normB;
}

const ICON_PRESET_BY_ID: ReadonlyMap<string, DevProjectIconPreset> = new Map(
  DEV_PROJECT_ICON_PRESETS.map((preset) => [preset.id.toLowerCase(), preset])
);
const ICON_PRESET_BY_GLYPH: ReadonlyMap<string, DevProjectIconPreset> = new Map(
  DEV_PROJECT_ICON_PRESETS.map((preset) => [preset.glyph, preset])
);
const SAFE_ICON_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.(png|svg|ico|webp)$/i;

/**
 * Prueft, ob eine Dateiendung fuer eigene Projekt-Icons zugelassen ist (.png, .svg, .ico, .webp).
 */
export function isAllowedDevProjectIconExtension(fileNameOrPath: unknown): boolean {
  const clean = String(fileNameOrPath || '')
    .trim()
    .toLowerCase();
  if (!clean) return false;
  return ALLOWED_DEV_PROJECT_ICON_EXTENSIONS.some((ext) => clean.endsWith(ext));
}

/**
 * Prueft, ob ein relativer Icon-Dateiname frei von Pfad-Traversal ist und eine erlaubte Endung besitzt.
 */
export function isValidDevProjectIconFileName(fileName: unknown): boolean {
  if (typeof fileName !== 'string') return false;
  const clean = fileName.trim();
  if (!clean || clean !== fileName) return false;
  if (clean.includes('/') || clean.includes('\\') || clean.includes('..') || clean.includes('\0')) {
    return false;
  }
  return SAFE_ICON_FILENAME_RE.test(clean);
}

/**
 * Liefert ein kuratiertes Projekt-Icon-Preset anhand seiner ID (case-insensitiv) oder seines Symbols.
 */
export function getDevProjectIconPreset(idOrGlyph: unknown): DevProjectIconPreset | null {
  if (typeof idOrGlyph !== 'string') return null;
  const clean = idOrGlyph.replace(/[\r\n\0]/g, '').trim();
  if (!clean) return null;
  return ICON_PRESET_BY_ID.get(clean.toLowerCase()) ?? ICON_PRESET_BY_GLYPH.get(clean) ?? null;
}

/**
 * Normalisiert beliebige (auch Legacy-String-)Icon-Werte fehlertolerant auf `DevProjectIcon | null`.
 */
export function normalizeDevProjectIcon(raw: unknown): DevProjectIcon | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'string') {
    const preset = getDevProjectIconPreset(raw);
    return preset ? { kind: 'preset', value: preset.id } : null;
  }
  if (!isRecord(raw)) return null;
  if (raw.kind === 'preset') {
    const preset = getDevProjectIconPreset(raw.value);
    return preset ? { kind: 'preset', value: preset.id } : null;
  }
  if (raw.kind === 'file') {
    const fileName = typeof raw.fileName === 'string' ? raw.fileName.trim() : '';
    return isValidDevProjectIconFileName(fileName) ? { kind: 'file', fileName } : null;
  }
  return null;
}

/**
 * Validiert Benutzereingaben fuer ein Projekt-Icon strikt (lehnt Traversal, ungueltige Endungen & unbekannte Presets ab).
 */
export function validateDevProjectIconInput(raw: unknown): DevProjectIconValidationResult {
  if (raw === null || raw === undefined || raw === '') {
    return { valid: true, icon: null };
  }
  if (typeof raw === 'string') {
    const clean = raw.replace(/[\r\n\0]/g, '').trim();
    if (!clean) return { valid: true, icon: null };
    const preset = getDevProjectIconPreset(clean);
    if (preset) {
      return { valid: true, icon: { kind: 'preset', value: preset.id } };
    }
    return { valid: false, error: 'Ungueltiges Projekt-Icon-Preset angegeben.' };
  }
  if (!isRecord(raw)) {
    return { valid: false, error: 'Ungueltiges Projekt-Icon-Format.' };
  }
  if (raw.kind === 'preset') {
    const preset = getDevProjectIconPreset(raw.value);
    if (!preset) {
      return { valid: false, error: 'Unbekanntes Projekt-Icon-Preset.' };
    }
    return { valid: true, icon: { kind: 'preset', value: preset.id } };
  }
  if (raw.kind === 'file') {
    if (typeof raw.fileName !== 'string' || !isValidDevProjectIconFileName(raw.fileName)) {
      return { valid: false, error: 'Ungueltiger Dateiname oder nicht erlaubtes Bildformat fuer Projekt-Icon.' };
    }
    return { valid: true, icon: { kind: 'file', fileName: raw.fileName } };
  }
  return { valid: false, error: 'Unbekannter Icon-Typ.' };
}

/**
 * Normalisiert eine Projektart-Bezeichnung (Trim, Mehrfach-Leerzeichen zusammenfassen, max. Laenge).
 */
export function normalizeDevProjectType(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw
    .replace(/[\r\n\0]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || hasControlChars(cleaned)) return '';
  return cleaned.slice(0, MAX_DEV_PROJECT_TYPE_LENGTH).trim();
}

/**
 * Fuehrt Projektart-Listen case-insensitiv dedupliziert zusammen.
 */
export function mergeDevProjectTypes(
  baseTypes: readonly unknown[] = [],
  extraTypes: readonly unknown[] = []
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const list of [baseTypes, extraTypes]) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const normalized = normalizeDevProjectType(raw);
      if (!normalized) continue;
      const key = normalized.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(normalized);
    }
  }
  return result;
}

/**
 * Fuegt eine neue Projektart case-insensitiv dedupliziert hinzu.
 */
export function addDevProjectTypeToList(
  types: readonly string[] = [],
  rawName: unknown = ''
): { types: string[]; added: boolean; normalized: string; error?: string } {
  const normalized = normalizeDevProjectType(rawName);
  if (!normalized) {
    return {
      types: mergeDevProjectTypes(types),
      added: false,
      normalized: '',
      error: 'Projektart darf nicht leer sein.',
    };
  }
  const cleanTypes = mergeDevProjectTypes(types);
  const exists = cleanTypes.some((entry) => entry.toLowerCase() === normalized.toLowerCase());
  if (exists) {
    const existing = cleanTypes.find((entry) => entry.toLowerCase() === normalized.toLowerCase()) || normalized;
    return { types: cleanTypes, added: false, normalized: existing };
  }
  return { types: [...cleanTypes, normalized], added: true, normalized };
}

/**
 * Benennt eine Projektart in der Vorlagenliste um und aktualisiert optional alle zugeordneten Projekte.
 */
export function renameDevProjectTypeInStore<T extends { projectType?: string }>(
  types: readonly string[] = [],
  projects: readonly T[] = [],
  oldName: unknown = '',
  newName: unknown = '',
  { updateProjects = true }: { updateProjects?: boolean } = {}
): {
  types: string[];
  projects: T[];
  renamed: boolean;
  normalizedOld: string;
  normalizedNew: string;
  updatedProjectsCount: number;
  error?: string;
} {
  const normalizedOld = normalizeDevProjectType(oldName);
  const normalizedNew = normalizeDevProjectType(newName);
  const cleanTypes = mergeDevProjectTypes(types);
  if (!normalizedOld || !normalizedNew) {
    return {
      types: cleanTypes,
      projects: [...projects],
      renamed: false,
      normalizedOld,
      normalizedNew,
      updatedProjectsCount: 0,
      error: 'Alter und neuer Name fuer die Projektart sind erforderlich.',
    };
  }

  const oldKey = normalizedOld.toLowerCase();
  const nextRawTypes = cleanTypes.map((entry) => (entry.toLowerCase() === oldKey ? normalizedNew : entry));
  const nextTypes = mergeDevProjectTypes(nextRawTypes, [normalizedNew]);

  let updatedProjectsCount = 0;
  const nextProjects = updateProjects
    ? projects.map((proj) => {
        const currentType = normalizeDevProjectType(proj.projectType);
        if (currentType && currentType.toLowerCase() === oldKey) {
          updatedProjectsCount += 1;
          return { ...proj, projectType: normalizedNew };
        }
        return proj;
      })
    : [...projects];

  return {
    types: nextTypes,
    projects: nextProjects,
    renamed: true,
    normalizedOld,
    normalizedNew,
    updatedProjectsCount,
  };
}

/**
 * Entfernt eine Projektart aus der wiederverwendbaren Vorlagenliste, ohne bestehende Projekte zu veraendern.
 */
export function removeDevProjectTypeFromList(
  types: readonly string[] = [],
  rawName: unknown = ''
): { types: string[]; removed: boolean } {
  const normalized = normalizeDevProjectType(rawName);
  const cleanTypes = mergeDevProjectTypes(types);
  if (!normalized) return { types: cleanTypes, removed: false };
  const targetKey = normalized.toLowerCase();
  const next = cleanTypes.filter((entry) => entry.toLowerCase() !== targetKey);
  return { types: next, removed: next.length !== cleanTypes.length };
}

/**
 * Validiert Eingaben zum Anlegen/Aktualisieren eines Entwicklungsprojekts.
 */
export function validateDevProjectInput(input: DevProjectInput = {}): DevProjectValidationResult {
  const rawPath = typeof input?.path === 'string' ? input.path : '';
  if (!rawPath.trim()) {
    return { valid: false, error: 'Projektpfad darf nicht leer sein.' };
  }
  if (CONTROL_CHAR_RE.test(rawPath) || hasControlChars(rawPath)) {
    return { valid: false, error: 'Projektpfad enthaelt unzulaessige Steuerzeichen.' };
  }
  const normalizedPath = normalizeProjectPath(rawPath);
  if (!normalizedPath) {
    return { valid: false, error: 'Ungueltiger Projektpfad angegeben.' };
  }

  const iconCheck = validateDevProjectIconInput(input?.icon);
  if (!iconCheck.valid) {
    return {
      valid: false,
      error: 'error' in iconCheck ? iconCheck.error : 'Ungueltiges Projekt-Icon.',
    };
  }

  const rawName = typeof input?.name === 'string' ? input.name.replace(/[\r\n\0]/g, '').trim() : '';
  const fallbackName = getPathBasename(normalizedPath) || normalizedPath;
  const name = rawName || fallbackName;
  const projectType = normalizeDevProjectType(input?.projectType);
  const notes = typeof input?.notes === 'string' ? input.notes.replace(/\0/g, '').trim() : '';

  return {
    valid: true,
    path: normalizedPath,
    name,
    projectType,
    icon: 'icon' in iconCheck ? iconCheck.icon : null,
    notes,
  };
}

/**
 * Normalisiert einen gespeicherten Projekt-Datensatz auf das feste Schema (100 % abwaertskompatibel).
 */
export function normalizeDevProjectRecord(
  raw: unknown,
  { now = Date.now(), fallbackId = '' }: NormalizeDevProjectOptions = {}
): DevProjectRecord {
  const src: Record<string, unknown> = isRecord(raw) ? raw : {};
  const id = String(src.id || fallbackId || '').trim();
  const projectPath = normalizeProjectPath(src.path);
  const fallbackName = projectPath ? getPathBasename(projectPath) || projectPath : 'Projekt';
  const name =
    typeof src.name === 'string' && src.name.trim() ? src.name.replace(/[\r\n\0]/g, '').trim() : fallbackName;
  const projectType = normalizeDevProjectType(src.projectType);
  const icon = normalizeDevProjectIcon(src.icon);
  const notes = typeof src.notes === 'string' ? src.notes.replace(/\0/g, '') : '';
  const createdAt = Number.isFinite(src.createdAt) ? Number(src.createdAt) : now;
  const updatedAt = Number.isFinite(src.updatedAt) ? Number(src.updatedAt) : createdAt;
  const lastScannedAt = Number.isFinite(src.lastScannedAt) ? Number(src.lastScannedAt) : null;

  return {
    id,
    name,
    path: projectPath,
    ...(projectType ? { projectType } : {}),
    ...(icon ? { icon } : {}),
    notes,
    createdAt,
    updatedAt,
    lastScannedAt,
  };
}

/**
 * Liest und normalisiert das `dev-projects.json`-Dateiformat abwaertskompatibel:
 * - Altes Array-Format `[project, ...]` -> migriert nahtlos inkl. Standard-Projektarten
 * - Neues Objekt-Format `{ schemaVersion, projectTypes, projects }` -> uebernimmt gespeicherte Projektarten
 */
export function normalizeDevProjectsStoreData(
  raw: unknown,
  opts: NormalizeDevProjectOptions = {}
): DevProjectsStoreData {
  if (Array.isArray(raw)) {
    const projects = raw
      .map((entry) => normalizeDevProjectRecord(entry, opts))
      .filter((entry) => Boolean(entry.id && entry.path));
    const usedTypes = projects.map((p) => p.projectType).filter((t): t is string => Boolean(t));
    return {
      schemaVersion: DEV_PROJECTS_STORE_SCHEMA_VERSION,
      projectTypes: mergeDevProjectTypes(DEFAULT_DEV_PROJECT_TYPES, usedTypes),
      projects,
    };
  }

  if (isRecord(raw)) {
    const rawProjects = Array.isArray(raw.projects) ? raw.projects : [];
    const projects = rawProjects
      .map((entry) => normalizeDevProjectRecord(entry, opts))
      .filter((entry) => Boolean(entry.id && entry.path));
    const hasExplicitTypes = Array.isArray(raw.projectTypes);
    const projectTypes = hasExplicitTypes
      ? mergeDevProjectTypes(raw.projectTypes as unknown[])
      : mergeDevProjectTypes(
          DEFAULT_DEV_PROJECT_TYPES,
          projects.map((p) => p.projectType).filter((t): t is string => Boolean(t))
        );
    return {
      schemaVersion: DEV_PROJECTS_STORE_SCHEMA_VERSION,
      projectTypes,
      projects,
    };
  }

  return {
    schemaVersion: DEV_PROJECTS_STORE_SCHEMA_VERSION,
    projectTypes: [...DEFAULT_DEV_PROJECT_TYPES],
    projects: [],
  };
}

/**
 * Erkennt anhand der Dateinamen im Projektordner alle aktiven Paketmanager & Oekosysteme.
 */
export function detectProjectManagersFromFiles(
  fileNames: readonly string[] = [],
  { hasUvToolConfig = false }: DetectProjectManagersOptions = {}
): DetectProjectManagersResult {
  const byLower = new Map<string, string>();
  for (const rawName of Array.isArray(fileNames) ? fileNames : []) {
    const clean = String(rawName || '').trim();
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (!byLower.has(lower)) {
      byLower.set(lower, clean);
    }
  }

  const ecosystems: DetectedEcosystem[] = [];

  // 1. JavaScript / Node
  const packageJsonFile = byLower.get('package.json');
  if (packageJsonFile) {
    let manager: DevPackageManager = 'npm';
    let lockfile: string | null = byLower.get('package-lock.json') || null;
    const pnpmLock = byLower.get('pnpm-lock.yaml');
    const bunLock = byLower.get('bun.lock');
    const bunLockb = byLower.get('bun.lockb');
    const yarnLock = byLower.get('yarn.lock');
    if (pnpmLock) {
      manager = 'pnpm';
      lockfile = pnpmLock;
    } else if (bunLock) {
      manager = 'bun';
      lockfile = bunLock;
    } else if (bunLockb) {
      manager = 'bun';
      lockfile = bunLockb;
    } else if (yarnLock) {
      manager = 'yarn';
      lockfile = yarnLock;
    }
    ecosystems.push({
      manager,
      ecosystem: 'node',
      manifestFile: packageJsonFile,
      manifestFiles: [packageJsonFile],
      lockfile,
    });
  }

  // 2. PHP / Composer
  const composerJsonFile = byLower.get('composer.json');
  if (composerJsonFile) {
    ecosystems.push({
      manager: 'composer',
      ecosystem: 'php',
      manifestFile: composerJsonFile,
      manifestFiles: [composerJsonFile],
      lockfile: byLower.get('composer.lock') || null,
    });
  }

  // 3. Python (uv / pip)
  const pyManifests: string[] = [];
  const pyprojectFile = byLower.get('pyproject.toml');
  const requirementsFile = byLower.get('requirements.txt');
  if (pyprojectFile) pyManifests.push(pyprojectFile);
  if (requirementsFile) pyManifests.push(requirementsFile);
  const uvLock = byLower.get('uv.lock') || null;
  if (pyManifests.length > 0 || uvLock) {
    const manager: DevPackageManager = uvLock || hasUvToolConfig ? 'uv' : 'pip';
    ecosystems.push({
      manager,
      ecosystem: 'python',
      manifestFile: pyManifests[0] || uvLock || 'pyproject.toml',
      manifestFiles: pyManifests.length > 0 ? pyManifests : uvLock ? [uvLock] : [],
      lockfile: uvLock,
    });
  }

  // 4. Rust / Cargo
  const cargoTomlFile = byLower.get('cargo.toml');
  if (cargoTomlFile) {
    ecosystems.push({
      manager: 'cargo',
      ecosystem: 'rust',
      manifestFile: cargoTomlFile,
      manifestFiles: [cargoTomlFile],
      lockfile: byLower.get('cargo.lock') || null,
    });
  }

  // 5. .NET / NuGet
  const csprojFiles = [...byLower.entries()]
    .filter(([lower]) => lower.endsWith('.csproj'))
    .map(([, original]) => original)
    .sort((a, b) => a.localeCompare(b));
  if (csprojFiles.length > 0) {
    ecosystems.push({
      manager: 'dotnet',
      ecosystem: 'dotnet',
      manifestFile: csprojFiles[0],
      manifestFiles: csprojFiles,
      lockfile: byLower.get('packages.lock.json') || null,
    });
  }

  // 6. C/C++ / vcpkg
  const vcpkgJsonFile = byLower.get('vcpkg.json');
  if (vcpkgJsonFile) {
    ecosystems.push({
      manager: 'vcpkg',
      ecosystem: 'cpp',
      manifestFile: vcpkgJsonFile,
      manifestFiles: [vcpkgJsonFile],
      lockfile: byLower.get('vcpkg-configuration.json') || null,
    });
  }

  const managers = [...new Set(ecosystems.map((e) => e.manager))];
  return { managers, ecosystems };
}

function stripBom(rawText: unknown): string {
  return typeof rawText === 'string' ? rawText.replace(/^\uFEFF/, '') : '';
}

function safeJsonParse(rawText: unknown): unknown {
  const clean = stripBom(rawText).trim();
  if (!clean) return null;
  try {
    return JSON.parse(clean);
  } catch {
    return null;
  }
}

function extractJsonPayload(rawText: unknown): unknown {
  const cleaned = cleanCliLines(stripBom(rawText)).join('\n').trim();
  if (!cleaned) return null;
  try {
    return JSON.parse(cleaned);
  } catch {
    const firstObj = cleaned.indexOf('{');
    const firstArr = cleaned.indexOf('[');
    let start = -1;
    let end = -1;
    if (firstArr !== -1 && (firstObj === -1 || firstArr < firstObj)) {
      start = firstArr;
      end = cleaned.lastIndexOf(']');
    } else if (firstObj !== -1) {
      start = firstObj;
      end = cleaned.lastIndexOf('}');
    }
    if (start === -1 || end <= start) return null;
    try {
      return JSON.parse(cleaned.slice(start, end + 1));
    } catch {
      return null;
    }
  }
}

function cleanVersion(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  return String(raw)
    .trim()
    .replace(/^v(?=\d)/i, '')
    .trim();
}

function normalizeHttpUrl(rawUrl: unknown): string {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  try {
    const parsed = new URL(clean);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href.replace(/\/+$/, '');
    }
  } catch {
    return '';
  }
  return '';
}

function normalizeLicense(rawLicense: unknown): string {
  if (!rawLicense) return '';
  if (typeof rawLicense === 'string') return rawLicense.trim();
  if (Array.isArray(rawLicense)) {
    return rawLicense
      .map((item) => (typeof item === 'string' ? item.trim() : isRecord(item) ? String(item.type || '').trim() : ''))
      .filter(Boolean)
      .join(', ');
  }
  if (isRecord(rawLicense) && 'type' in rawLicense) {
    return String(rawLicense.type || '').trim();
  }
  return '';
}

function buildDirectScopeMap(
  directList: readonly DirectDependencyRef[] = [],
  normalizeFn: (name: string) => string = (name) => String(name || '').toLowerCase()
): Map<string, DevDependencyScope> {
  const map = new Map<string, DevDependencyScope>();
  for (const item of Array.isArray(directList) ? directList : []) {
    const name = String(item?.name || '').trim();
    if (!name) continue;
    const key = normalizeFn(name);
    if (!map.has(key)) {
      map.set(key, item.scope === 'dev' || item.scope === 'optional' ? item.scope : 'prod');
    }
  }
  return map;
}

function extractNodeModulesPkgName(pkgPath: unknown): string {
  if (typeof pkgPath !== 'string' || !pkgPath) return '';
  const idx = pkgPath.lastIndexOf('node_modules/');
  if (idx === -1) return '';
  return pkgPath.slice(idx + 'node_modules/'.length).trim();
}

/**
 * Parst direkte Abhaengigkeiten aus `package.json`.
 */
export function parsePackageJsonDirect(rawText: string | null | undefined, manager = 'npm'): DevDirectPackage[] {
  const parsed = safeJsonParse(rawText);
  if (!isPlainObject(parsed)) return [];

  const groups: readonly { field: string; scope: DevDependencyScope }[] = [
    { field: 'dependencies', scope: 'prod' },
    { field: 'devDependencies', scope: 'dev' },
    { field: 'optionalDependencies', scope: 'optional' },
  ];

  const results: DevDirectPackage[] = [];
  const seen = new Set<string>();

  for (const { field, scope } of groups) {
    const map = parsed[field];
    if (!isPlainObject(map)) continue;
    for (const [name, range] of Object.entries(map)) {
      const cleanName = String(name || '').trim();
      if (!cleanName) continue;
      const key = cleanName.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      results.push({
        manager,
        name: cleanName,
        declaredRange: String(range ?? '').trim(),
        installedVersion: '',
        scope,
        description: '',
      });
    }
  }

  return results;
}

/**
 * Parst `package-lock.json` (v2/v3 sowie v1-Fallback) in vollstaendige Abhaengigkeiten inkl. `requiredBy`.
 */
export function parsePackageLockJson(
  rawText: string | null | undefined,
  directList: readonly DirectDependencyRef[] = [],
  manager = 'npm'
): DevLockParseResult {
  const parsed = safeJsonParse(rawText);
  if (!isPlainObject(parsed)) {
    return { dependencies: [], versionByName: {}, metaByName: {} };
  }

  const directScopeMap = buildDirectScopeMap(directList);
  const requiredByMap = new Map<string, Set<string>>();
  const requiresMap = new Map<string, Set<string>>();
  const packageByKey = new Map<string, PackageLockEntry>();
  const versionByName: Record<string, string> = {};
  const metaByName: Record<string, DevLockPackageMeta> = {};

  const addRequiredBy = (depName: unknown, parentName: unknown): void => {
    const cleanDep = String(depName || '').trim();
    const cleanParent = String(parentName || '').trim();
    if (!cleanDep) return;
    const key = cleanDep.toLowerCase();
    let reqBySet = requiredByMap.get(key);
    if (!reqBySet) {
      reqBySet = new Set<string>();
      requiredByMap.set(key, reqBySet);
    }
    if (cleanParent && cleanParent.toLowerCase() !== key) {
      reqBySet.add(cleanParent);
      const parentKey = cleanParent.toLowerCase();
      addToSetMap(requiresMap, parentKey, cleanDep);
    }
  };

  if (isRecord(parsed.packages)) {
    const rootPkg = isRecord(parsed.packages['']) ? parsed.packages[''] : {};
    const rootFields: readonly [string, DevDependencyScope][] = [
      ['dependencies', 'prod'],
      ['devDependencies', 'dev'],
      ['optionalDependencies', 'optional'],
    ];
    for (const [field, scope] of rootFields) {
      const rootDeps = rootPkg[field];
      if (isRecord(rootDeps)) {
        for (const depName of Object.keys(rootDeps)) {
          const key = String(depName).trim().toLowerCase();
          if (key && !directScopeMap.has(key)) {
            directScopeMap.set(key, scope);
          }
        }
      }
    }

    for (const [pkgPath, info] of Object.entries(parsed.packages)) {
      if (!isRecord(info) || pkgPath === '') continue;
      const pkgName = String(info.name || extractNodeModulesPkgName(pkgPath)).trim();
      if (!pkgName) continue;

      for (const depField of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
        const depMap = info[depField];
        if (isRecord(depMap)) {
          for (const childName of Object.keys(depMap)) {
            addRequiredBy(childName, pkgName);
          }
        }
      }

      const key = pkgName.toLowerCase();
      const version = cleanVersion(info.version);
      const isNested = pkgPath.indexOf('node_modules/', pkgPath.indexOf('node_modules/') + 1) !== -1;
      const existing = packageByKey.get(key);
      // Top-level node_modules/<pkg> gewinnt gegen verschachtelte Duplikate
      if (!existing || (!isNested && existing.isNested)) {
        const directScope = directScopeMap.get(key);
        const scope: DevDependencyScope = directScope
          ? directScope
          : info.devOptional || info.optional
            ? 'optional'
            : info.dev
              ? 'dev'
              : 'prod';
        const license = normalizeLicense(info.license || info.licenses);
        const homepage = normalizeHttpUrl(info.homepage) || `https://www.npmjs.com/package/${pkgName}`;
        packageByKey.set(key, {
          name: pkgName,
          version,
          direct: directScopeMap.has(key),
          scope,
          license,
          homepage,
          description: String(info.description || '').trim(),
          isNested,
        });
      }
    }
  } else if (isRecord(parsed.dependencies)) {
    const visitV1 = (depsObj: Record<string, unknown>, parentName = ''): void => {
      for (const [pkgName, info] of Object.entries(depsObj)) {
        if (!isRecord(info)) continue;
        const cleanName = String(pkgName || '').trim();
        if (!cleanName) continue;
        if (parentName) {
          addRequiredBy(cleanName, parentName);
        } else if (!directScopeMap.has(cleanName.toLowerCase())) {
          directScopeMap.set(cleanName.toLowerCase(), info.dev ? 'dev' : info.optional ? 'optional' : 'prod');
        }

        const key = cleanName.toLowerCase();
        if (!packageByKey.has(key) || !parentName) {
          packageByKey.set(key, {
            name: cleanName,
            version: cleanVersion(info.version),
            direct: directScopeMap.has(key),
            scope: directScopeMap.get(key) || (info.dev ? 'dev' : info.optional ? 'optional' : 'prod'),
            license: '',
            homepage: `https://www.npmjs.com/package/${cleanName}`,
            description: '',
            isNested: Boolean(parentName),
          });
        }
        if (isRecord(info.requires)) {
          for (const reqName of Object.keys(info.requires)) {
            addRequiredBy(reqName, cleanName);
          }
        }
        if (isRecord(info.dependencies)) {
          visitV1(info.dependencies, cleanName);
        }
      }
    };
    visitV1(parsed.dependencies, '');
  }

  const dependencies: DevLockDependency[] = [];
  for (const [key, entry] of packageByKey.entries()) {
    const requiredBy = [...(requiredByMap.get(key) || [])].sort((a, b) => a.localeCompare(b));
    const requires = [...(requiresMap.get(key) || [])].sort((a, b) => a.localeCompare(b));
    dependencies.push({
      manager,
      name: entry.name,
      version: entry.version,
      direct: Boolean(entry.direct),
      scope: entry.scope,
      requiredBy,
      requires,
      license: entry.license,
      homepage: entry.homepage,
    });
    if (entry.version) {
      versionByName[key] = entry.version;
    }
    metaByName[key] = {
      version: entry.version,
      description: entry.description || '',
      license: entry.license,
      homepage: entry.homepage,
    };
  }

  dependencies.sort((a, b) => Number(b.direct) - Number(a.direct) || a.name.localeCompare(b.name));
  return { dependencies, versionByName, metaByName };
}

function unquoteYamlScalar(raw: unknown): string {
  const trimmed = String(raw || '').trim();
  if ((trimmed.startsWith("'") && trimmed.endsWith("'")) || (trimmed.startsWith('"') && trimmed.endsWith('"'))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function splitPnpmPkgVersionKey(rawKey: unknown): { name: string; version: string } | null {
  const clean = unquoteYamlScalar(rawKey).replace(/^\//, '');
  // v6: /@scope/pkg@1.2.3 oder pkg@1.2.3(peer) ; v9: '@scope/pkg@1.2.3'
  const withoutPeers = clean.split('(')[0];
  const atIdx = withoutPeers.lastIndexOf('@');
  if (atIdx > 0) {
    const name = withoutPeers.slice(0, atIdx).trim();
    const version = cleanVersion(withoutPeers.slice(atIdx + 1).trim());
    if (name && version) return { name, version };
  }
  // Aelteres v5 Format: /name/1.2.3
  const lastSlash = withoutPeers.lastIndexOf('/');
  if (lastSlash > 0) {
    const name = withoutPeers.slice(0, lastSlash).trim();
    const version = cleanVersion(withoutPeers.slice(lastSlash + 1).trim());
    if (name && /^\d/.test(version)) return { name, version };
  }
  return null;
}

/**
 * Parst `pnpm-lock.yaml` (v6 & v9) ohne externe YAML-Abhaengigkeit.
 */
export function parsePnpmLockYaml(
  rawText: string | null | undefined,
  directList: readonly DirectDependencyRef[] = []
): DevLockParseResult {
  const text = stripBom(rawText);
  if (!text.trim()) return { dependencies: [], versionByName: {}, metaByName: {} };

  const directScopeMap = buildDirectScopeMap(directList);
  const requiredByMap = new Map<string, Set<string>>();
  const requiresMap = new Map<string, Set<string>>();
  const pkgMap = new Map<string, NodeLockEntry>();

  const lines = text.split(/\r?\n/);
  let topSection = '';
  let importerScope: DevDependencyScope | '' = '';
  let importerPkg = '';
  let currentPkgName = '';
  let inPkgDeps = false;

  for (const rawLine of lines) {
    if (!rawLine.trim() || rawLine.trim().startsWith('#')) continue;
    const indent = rawLine.search(/\S/);
    const trimmed = rawLine.trim();

    if (indent === 0) {
      topSection = trimmed.replace(/:$/, '');
      importerScope = '';
      importerPkg = '';
      currentPkgName = '';
      inPkgDeps = false;
      continue;
    }

    if (topSection === 'importers') {
      if (indent === 2 && trimmed.endsWith(':')) {
        importerScope = '';
        importerPkg = '';
        continue;
      }
      if (indent === 4 && trimmed.endsWith(':')) {
        const sec = trimmed.slice(0, -1);
        importerScope = sec === 'devDependencies' ? 'dev' : sec === 'optionalDependencies' ? 'optional' : 'prod';
        importerPkg = '';
        continue;
      }
      if (indent === 6 && importerScope && trimmed.endsWith(':')) {
        importerPkg = unquoteYamlScalar(trimmed.slice(0, -1));
        const key = importerPkg.toLowerCase();
        if (key && !directScopeMap.has(key)) {
          directScopeMap.set(key, importerScope);
        }
        continue;
      }
      if (indent === 8 && importerPkg && trimmed.startsWith('version:')) {
        const rawVer = unquoteYamlScalar(trimmed.slice('version:'.length)).split('(')[0];
        const ver = cleanVersion(rawVer);
        const key = importerPkg.toLowerCase();
        if (ver && !pkgMap.has(key)) {
          pkgMap.set(key, {
            name: importerPkg,
            version: ver,
            scope: directScopeMap.get(key) || importerScope || 'prod',
          });
        }
      }
      continue;
    }

    if (topSection === 'packages' || topSection === 'snapshots') {
      if (indent === 2) {
        const headerMatch = trimmed.match(/^(.+?):(?:\s*\{\s*\})?$/);
        if (headerMatch) {
          const parsedKey = splitPnpmPkgVersionKey(headerMatch[1]);
          inPkgDeps = false;
          if (parsedKey) {
            currentPkgName = parsedKey.name;
            const key = parsedKey.name.toLowerCase();
            if (!pkgMap.has(key)) {
              pkgMap.set(key, {
                name: parsedKey.name,
                version: parsedKey.version,
                scope: directScopeMap.get(key) || 'prod',
              });
            }
          } else {
            currentPkgName = '';
          }
          continue;
        }
      }
      if (currentPkgName && indent === 4) {
        if (trimmed === 'dependencies:' || trimmed === 'optionalDependencies:') {
          inPkgDeps = true;
          continue;
        }
        inPkgDeps = false;
        if (trimmed === 'dev: true') {
          const key = currentPkgName.toLowerCase();
          const entry = pkgMap.get(key);
          if (entry && !directScopeMap.has(key)) {
            entry.scope = 'dev';
          }
        } else if (trimmed === 'optional: true') {
          const key = currentPkgName.toLowerCase();
          const entry = pkgMap.get(key);
          if (entry && !directScopeMap.has(key)) {
            entry.scope = 'optional';
          }
        }
        continue;
      }
      if (currentPkgName && inPkgDeps && indent === 6) {
        const colonIdx = trimmed.indexOf(':');
        if (colonIdx > 0) {
          const depName = unquoteYamlScalar(trimmed.slice(0, colonIdx)).trim();
          if (depName) {
            const depKey = depName.toLowerCase();
            const parentKey = currentPkgName.toLowerCase();
            if (depKey !== parentKey) {
              addToSetMap(requiredByMap, depKey, currentPkgName);
              addToSetMap(requiresMap, parentKey, depName);
            }
          }
        }
      }
    }
  }

  return finalizeNodeLockMap(pkgMap, directScopeMap, requiredByMap, 'pnpm', requiresMap);
}

function finalizeNodeLockMap(
  pkgMap: Map<string, NodeLockEntry>,
  directScopeMap: Map<string, DevDependencyScope>,
  requiredByMap: Map<string, Set<string>>,
  manager: string,
  requiresMap: Map<string, Set<string>> = new Map()
): DevLockParseResult {
  const dependencies: DevLockDependency[] = [];
  const versionByName: Record<string, string> = {};
  const metaByName: Record<string, DevLockPackageMeta> = {};

  for (const [key, entry] of pkgMap.entries()) {
    const requiredBy = [...(requiredByMap.get(key) || [])].sort((a, b) => a.localeCompare(b));
    const requires = [...(requiresMap.get(key) || [])].sort((a, b) => a.localeCompare(b));
    const homepage = `https://www.npmjs.com/package/${entry.name}`;
    dependencies.push({
      manager,
      name: entry.name,
      version: entry.version,
      direct: directScopeMap.has(key),
      scope: directScopeMap.get(key) || entry.scope || 'prod',
      requiredBy,
      requires,
      license: '',
      homepage,
    });
    if (entry.version) {
      versionByName[key] = entry.version;
    }
    metaByName[key] = {
      version: entry.version,
      description: '',
      license: '',
      homepage,
    };
  }

  dependencies.sort((a, b) => Number(b.direct) - Number(a.direct) || a.name.localeCompare(b.name));
  return { dependencies, versionByName, metaByName };
}

function extractPkgNameFromYarnHeader(headerText: string): string {
  const firstSpec = headerText
    .split(',')[0]
    .trim()
    .replace(/^["']|["']$/g, '');
  // Bei Berry/v2+: "pkg@npm:^1.0.0" oder "@scope/pkg@npm:^1.0.0"
  const atIdx = firstSpec.startsWith('@') ? firstSpec.indexOf('@', 1) : firstSpec.indexOf('@');
  if (atIdx <= 0) return '';
  return firstSpec.slice(0, atIdx).trim();
}

/**
 * Parst `yarn.lock` (v1 & Berry v2+).
 */
export function parseYarnLock(
  rawText: string | null | undefined,
  directList: readonly DirectDependencyRef[] = []
): DevLockParseResult {
  const text = stripBom(rawText);
  if (!text.trim()) return { dependencies: [], versionByName: {}, metaByName: {} };

  const directScopeMap = buildDirectScopeMap(directList);
  const requiredByMap = new Map<string, Set<string>>();
  const requiresMap = new Map<string, Set<string>>();
  const pkgMap = new Map<string, NodeLockEntry>();

  const lines = text.split(/\r?\n/);
  let currentName = '';
  let inDeps = false;

  for (const rawLine of lines) {
    if (!rawLine.trim() || rawLine.trim().startsWith('#')) continue;
    const indent = rawLine.search(/\S/);
    const trimmed = rawLine.trim();

    if (indent === 0 && trimmed.endsWith(':')) {
      if (trimmed === '__metadata:') {
        currentName = '';
        inDeps = false;
        continue;
      }
      currentName = extractPkgNameFromYarnHeader(trimmed.slice(0, -1));
      inDeps = false;
      continue;
    }

    if (!currentName) continue;

    if (indent === 2) {
      if (trimmed === 'dependencies:' || trimmed === 'optionalDependencies:') {
        inDeps = true;
        continue;
      }
      inDeps = false;
      const verMatch = trimmed.match(/^version(?::|\s+)\s*["']?([^"'\s]+)["']?/);
      if (verMatch) {
        const ver = cleanVersion(verMatch[1]);
        const key = currentName.toLowerCase();
        if (ver && !pkgMap.has(key)) {
          pkgMap.set(key, {
            name: currentName,
            version: ver,
            scope: directScopeMap.get(key) || 'prod',
          });
        }
      }
      continue;
    }

    if (inDeps && indent >= 4) {
      const depMatch = trimmed.match(/^["']?(@?[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)?)["']?(?::|\s+)/);
      if (depMatch) {
        const depName = depMatch[1];
        const depKey = depName.toLowerCase();
        const parentKey = currentName.toLowerCase();
        if (depKey !== parentKey) {
          addToSetMap(requiredByMap, depKey, currentName);
          addToSetMap(requiresMap, parentKey, depName);
        }
      }
    }
  }

  return finalizeNodeLockMap(pkgMap, directScopeMap, requiredByMap, 'yarn', requiresMap);
}

function stripJsoncCommentsAndTrailingCommas(rawText: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < rawText.length; i++) {
    const ch = rawText[i];
    const next = rawText[i + 1];

    if (inLineComment) {
      if (ch === '\n' || ch === '\r') {
        inLineComment = false;
        out += ch;
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i++;
      continue;
    }
    out += ch;
  }

  // Trailing commas ausserhalb Strings entfernen (iterativ fuer verschachtelte Strukturen)
  let cleaned = out;
  let prev: string;
  do {
    prev = cleaned;
    cleaned = cleaned.replace(/,\s*([}\]])/g, '$1');
  } while (cleaned !== prev);
  return cleaned;
}

/**
 * Parst textbasiertes `bun.lock` (JSONC).
 */
export function parseBunLock(
  rawText: string | null | undefined,
  directList: readonly DirectDependencyRef[] = []
): DevLockParseResult {
  const cleanText = stripBom(rawText).trim();
  if (!cleanText) return { dependencies: [], versionByName: {}, metaByName: {} };

  let parsed: unknown = null;
  try {
    parsed = JSON.parse(stripJsoncCommentsAndTrailingCommas(cleanText));
  } catch {
    return { dependencies: [], versionByName: {}, metaByName: {} };
  }
  if (!isRecord(parsed) || !isRecord(parsed.packages)) {
    return { dependencies: [], versionByName: {}, metaByName: {} };
  }

  const directScopeMap = buildDirectScopeMap(directList);
  const requiredByMap = new Map<string, Set<string>>();
  const requiresMap = new Map<string, Set<string>>();
  const pkgMap = new Map<string, NodeLockEntry>();

  for (const [pkgPath, tuple] of Object.entries(parsed.packages)) {
    if (!Array.isArray(tuple) || tuple.length === 0) continue;
    const spec = String(tuple[0] || '').trim();
    const atIdx = spec.lastIndexOf('@');
    const pkgName = atIdx > 0 ? spec.slice(0, atIdx).trim() : String(pkgPath).split('/').pop() || '';
    const version = atIdx > 0 ? cleanVersion(spec.slice(atIdx + 1)) : '';
    if (!pkgName) continue;

    const meta = isRecord(tuple[2]) ? tuple[2] : {};
    const parentKey = pkgName.toLowerCase();
    for (const depField of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
      const depsObj = meta[depField];
      if (isRecord(depsObj)) {
        for (const depName of Object.keys(depsObj)) {
          const cleanDep = String(depName).trim();
          const depKey = cleanDep.toLowerCase();
          if (cleanDep && depKey !== parentKey) {
            addToSetMap(requiredByMap, depKey, pkgName);
            addToSetMap(requiresMap, parentKey, cleanDep);
          }
        }
      }
    }

    const key = pkgName.toLowerCase();
    if (!pkgMap.has(key)) {
      pkgMap.set(key, {
        name: pkgName,
        version,
        scope: directScopeMap.get(key) || 'prod',
      });
    }
  }

  return finalizeNodeLockMap(pkgMap, directScopeMap, requiredByMap, 'bun', requiresMap);
}

/**
 * Parst direkte Composer-Pakete aus `composer.json` (filtert PHP-Plattform-Constraints wie `php`, `ext-*`).
 */
export function parseComposerJsonDirect(rawText: string | null | undefined): DevDirectPackage[] {
  const parsed = safeJsonParse(rawText);
  if (!isPlainObject(parsed)) return [];

  const groups: readonly { field: string; scope: 'prod' | 'dev' }[] = [
    { field: 'require', scope: 'prod' },
    { field: 'require-dev', scope: 'dev' },
  ];

  const results: DevDirectPackage[] = [];
  const seen = new Set<string>();

  for (const { field, scope } of groups) {
    const map = parsed[field];
    if (!isPlainObject(map)) continue;
    for (const [name, constraint] of Object.entries(map)) {
      const cleanName = String(name || '').trim();
      // Plattform-Pakete (php, ext-json, lib-openssl, composer-plugin-api) enthalten keinen Slash
      if (!cleanName.includes('/')) continue;
      const key = cleanName.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);

      results.push({
        manager: 'composer',
        name: cleanName,
        declaredRange: String(constraint ?? '').trim(),
        installedVersion: '',
        scope,
        description: '',
      });
    }
  }

  return results;
}

/**
 * Parst `composer.lock` in direkte + transitive Abhaengigkeiten inkl. `requiredBy`.
 */
export function parseComposerLock(
  rawText: string | null | undefined,
  directList: readonly DirectDependencyRef[] = []
): DevLockParseResult {
  const parsed = safeJsonParse(rawText);
  if (!isPlainObject(parsed)) {
    return { dependencies: [], versionByName: {}, metaByName: {} };
  }

  const directScopeMap = buildDirectScopeMap(directList);
  const requiredByMap = new Map<string, Set<string>>();
  const requiresMap = new Map<string, Set<string>>();
  const rawEntries: { pkg: unknown; defaultScope: 'prod' | 'dev' }[] = [];

  for (const pkg of Array.isArray(parsed.packages) ? parsed.packages : []) {
    rawEntries.push({ pkg, defaultScope: 'prod' });
  }
  for (const pkg of Array.isArray(parsed['packages-dev']) ? parsed['packages-dev'] : []) {
    rawEntries.push({ pkg, defaultScope: 'dev' });
  }

  const dependencies: DevLockDependency[] = [];
  const seen = new Set<string>();
  const versionByName: Record<string, string> = {};
  const metaByName: Record<string, DevLockPackageMeta> = {};

  // 1. Graph fuer requiredBy und requires aufbauen
  for (const { pkg } of rawEntries) {
    if (!isRecord(pkg)) continue;
    const parentName = String(pkg.name || '').trim();
    if (!parentName) continue;
    const parentKey = parentName.toLowerCase();
    const reqMap = isRecord(pkg.require) ? pkg.require : {};
    for (const depName of Object.keys(reqMap)) {
      const cleanDep = String(depName || '').trim();
      if (!cleanDep.includes('/')) continue;
      const depKey = cleanDep.toLowerCase();
      if (depKey === parentKey) continue;
      addToSetMap(requiredByMap, depKey, parentName);
      addToSetMap(requiresMap, parentKey, cleanDep);
    }
  }

  // 2. Paketobjekte normieren
  for (const { pkg, defaultScope } of rawEntries) {
    if (!isRecord(pkg)) continue;
    const name = String(pkg.name || '').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const version = cleanVersion(pkg.version);
    const direct = directScopeMap.has(key);
    const scope: DevDependencyScope = directScopeMap.get(key) || defaultScope;
    const license = normalizeLicense(pkg.license);
    const sourceUrl = isRecord(pkg.source) ? pkg.source.url : undefined;
    const homepage =
      normalizeHttpUrl(pkg.homepage) || normalizeHttpUrl(sourceUrl) || `https://packagist.org/packages/${name}`;
    const description = String(pkg.description || '').trim();

    if (version) {
      versionByName[key] = version;
    }
    metaByName[key] = { version, description, license, homepage };
    dependencies.push({
      manager: 'composer',
      name,
      version,
      direct,
      scope,
      requiredBy: [...(requiredByMap.get(key) || [])].sort((a, b) => a.localeCompare(b)),
      requires: [...(requiresMap.get(key) || [])].sort((a, b) => a.localeCompare(b)),
      license,
      homepage,
    });
  }

  dependencies.sort((a, b) => Number(b.direct) - Number(a.direct) || a.name.localeCompare(b.name));
  return { dependencies, versionByName, metaByName };
}

function splitPep508Requirement(rawLine: unknown): { name: string; declaredRange: string } | null {
  const clean = String(rawLine || '')
    .replace(/#.*$/, '')
    .trim();
  if (!clean || clean.startsWith('-')) return null;

  // Marker `; python_version < ...` abschneiden
  const base = clean.split(';')[0].trim();
  if (!base) return null;

  // Format: pkg[extra] @ https://... oder pkg[extra] >=1.0,<2.0
  const atMatch = base.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*@\s*(.+)$/);
  if (atMatch) {
    return { name: atMatch[1].trim(), declaredRange: atMatch[2].trim() };
  }

  const verMatch = base.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*(.*)$/);
  if (!verMatch) return null;
  const name = verMatch[1].trim();
  if (!isValidPythonPackageName(name)) return null;
  return { name, declaredRange: verMatch[2].trim() };
}

function stripTomlComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (ch === "'") inSingle = true;
    else if (ch === '"') inDouble = true;
    else if (ch === '#') return line.slice(0, i);
  }
  return line;
}

function extractTomlQuotedStrings(text: string): string[] {
  const out: string[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'/g;
  let match = re.exec(text);
  while (match !== null) {
    out.push(match[1] !== undefined ? match[1] : (match[2] ?? ''));
    match = re.exec(text);
  }
  return out;
}

/**
 * Parst direkte Python-Abhaengigkeiten aus `pyproject.toml` (PEP 621, PEP 735, Poetry, uv).
 */
export function parsePyprojectTomlDirect(rawText: string | null | undefined, manager = 'pip'): PyprojectParseResult {
  const text = stripBom(rawText);
  if (!text.trim()) return { packages: [], hasUvToolConfig: false };

  const lines = text.split(/\r?\n/);
  let currentSection = '';
  let hasUvToolConfig = false;
  let collectingArray = false;
  let arrayBuffer = '';
  let arrayScope: DevDependencyScope = 'prod';

  const results: DevDirectPackage[] = [];
  const seen = new Set<string>();

  const pushReq = (name: unknown, declaredRange: unknown, scope: DevDependencyScope): void => {
    const cleanName = String(name || '').trim();
    if (!cleanName || cleanName.toLowerCase() === 'python') return;
    if (!isValidPythonPackageName(cleanName)) return;
    const key = normalizePythonPackageName(cleanName);
    if (seen.has(key)) return;
    seen.add(key);
    results.push({
      manager,
      name: cleanName,
      declaredRange: String(declaredRange || '').trim(),
      installedVersion: '',
      scope,
      description: '',
    });
  };

  const flushArray = (): void => {
    for (const item of extractTomlQuotedStrings(arrayBuffer)) {
      const parsed = splitPep508Requirement(item);
      if (parsed) pushReq(parsed.name, parsed.declaredRange, arrayScope);
    }
    collectingArray = false;
    arrayBuffer = '';
  };

  for (const rawLine of lines) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;

    if (collectingArray) {
      arrayBuffer += ` ${line}`;
      if (line.includes(']')) {
        flushArray();
      }
      continue;
    }

    const secMatch = line.match(/^\[([^\]]+)\]$/);
    if (secMatch && !line.startsWith('[[')) {
      currentSection = secMatch[1].trim();
      if (currentSection === 'tool.uv' || currentSection.startsWith('tool.uv.')) {
        hasUvToolConfig = true;
      }
      continue;
    }

    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line
      .slice(0, eqIdx)
      .trim()
      .replace(/^["']|["']$/g, '');
    const val = line.slice(eqIdx + 1).trim();

    const isPep621Deps = currentSection === 'project' && key === 'dependencies';
    const isPep621Opt = currentSection === 'project.optional-dependencies';
    const isDepGroups = currentSection === 'dependency-groups';
    const isUvDevDeps = currentSection === 'tool.uv' && key === 'dev-dependencies';

    if (isPep621Deps || isPep621Opt || isDepGroups || isUvDevDeps) {
      const scope: DevDependencyScope =
        isUvDevDeps || (isDepGroups && /dev|test|lint/i.test(key))
          ? 'dev'
          : isPep621Opt
            ? /dev|test|lint/i.test(key)
              ? 'dev'
              : 'optional'
            : isDepGroups
              ? 'dev'
              : 'prod';
      if (val.startsWith('[')) {
        arrayScope = scope;
        arrayBuffer = val;
        if (val.includes(']')) {
          flushArray();
        } else {
          collectingArray = true;
        }
      }
      continue;
    }

    if (
      currentSection === 'tool.poetry.dependencies' ||
      currentSection === 'tool.poetry.dev-dependencies' ||
      /^tool\.poetry\.group\.[^.]+\.dependencies$/.test(currentSection)
    ) {
      const scope: 'prod' | 'dev' = currentSection === 'tool.poetry.dependencies' ? 'prod' : 'dev';
      let declared = '';
      if (val.startsWith('{')) {
        const verMatch = val.match(/version\s*=\s*["']([^"']+)["']/);
        declared = verMatch ? verMatch[1] : '';
      } else {
        declared = unquoteYamlScalar(val);
      }
      pushReq(key, declared, scope);
    }
  }

  return { packages: results, hasUvToolConfig };
}

/**
 * Parst `requirements.txt`.
 */
export function parseRequirementsTxt(rawText: string | null | undefined, manager = 'pip'): DevDirectPackage[] {
  const text = stripBom(rawText);
  if (!text.trim()) return [];
  const results: DevDirectPackage[] = [];
  const seen = new Set<string>();

  for (const rawLine of text.split(/\r?\n/)) {
    const parsed = splitPep508Requirement(rawLine);
    if (!parsed) continue;
    const key = normalizePythonPackageName(parsed.name);
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({
      manager,
      name: parsed.name,
      declaredRange: parsed.declaredRange,
      installedVersion: '',
      scope: 'prod',
      description: '',
    });
  }
  return results;
}

/**
 * Parst `uv.lock` (`[[package]]` TOML Bloecke).
 */
export function parseUvLock(
  rawText: string | null | undefined,
  directList: readonly DirectDependencyRef[] = []
): DevLockParseResult {
  const text = stripBom(rawText);
  if (!text.trim()) return { dependencies: [], versionByName: {}, metaByName: {} };

  const directScopeMap = buildDirectScopeMap(directList, normalizePythonPackageName);
  const packages: { name: string; version: string; source: string; deps: string[] }[] = [];
  let current: { name: string; version: string; source: string; deps: string[] } | null = null;
  let inDepsArray = false;
  let depsBuf = '';

  const flushDeps = (): void => {
    if (!current) return;
    const nameMatches = [...depsBuf.matchAll(/name\s*=\s*["']([^"']+)["']/g)].map((m) => m[1].trim());
    if (nameMatches.length > 0) {
      current.deps.push(...nameMatches);
    } else {
      for (const s of extractTomlQuotedStrings(depsBuf)) {
        const dep = s.trim();
        if (dep) current.deps.push(dep);
      }
    }
    inDepsArray = false;
    depsBuf = '';
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;

    if (inDepsArray) {
      depsBuf += ` ${line}`;
      if (line.includes(']')) {
        flushDeps();
      }
      continue;
    }

    if (line === '[[package]]') {
      current = { name: '', version: '', source: '', deps: [] };
      packages.push(current);
      continue;
    }

    if (line.startsWith('[') && line !== '[[package]]') {
      if (line.startsWith('[[package.')) {
        // Untertabelle wie [[package.wheels]]
        continue;
      }
      current = null;
      continue;
    }

    if (!current) continue;
    if (line.startsWith('name =')) {
      current.name = unquoteYamlScalar(line.slice('name ='.length));
    } else if (line.startsWith('version =')) {
      current.version = cleanVersion(unquoteYamlScalar(line.slice('version ='.length)));
    } else if (line.startsWith('source =')) {
      current.source = line.slice('source ='.length).trim();
    } else if (line.startsWith('dependencies =')) {
      const val = line.slice('dependencies ='.length).trim();
      depsBuf = val;
      if (val.includes(']')) {
        flushDeps();
      } else {
        inDepsArray = true;
      }
    }
  }

  const requiredByMap = new Map<string, Set<string>>();
  const requiresMap = new Map<string, Set<string>>();
  for (const pkg of packages) {
    if (!pkg.name) continue;
    const parentKey = normalizePythonPackageName(pkg.name);
    const isVirtualRoot = /virtual\s*=|editable\s*=/.test(pkg.source) && !directScopeMap.has(parentKey);
    if (isVirtualRoot) continue;
    for (const dep of pkg.deps) {
      const depKey = normalizePythonPackageName(dep);
      if (!depKey || depKey === parentKey) continue;
      addToSetMap(requiredByMap, depKey, pkg.name);
      addToSetMap(requiresMap, parentKey, dep);
    }
  }

  const dependencies: DevLockDependency[] = [];
  const seen = new Set<string>();
  const versionByName: Record<string, string> = {};
  const metaByName: Record<string, DevLockPackageMeta> = {};

  for (const pkg of packages) {
    if (!pkg.name) continue;
    const key = normalizePythonPackageName(pkg.name);
    const isVirtualRoot = /virtual\s*=|editable\s*=/.test(pkg.source) && !directScopeMap.has(key);
    if (isVirtualRoot || seen.has(key)) continue;
    seen.add(key);

    const homepage = `https://pypi.org/project/${encodeURIComponent(pkg.name)}/`;
    dependencies.push({
      manager: 'uv',
      name: pkg.name,
      version: pkg.version,
      direct: directScopeMap.has(key),
      scope: directScopeMap.get(key) || 'prod',
      requiredBy: [...(requiredByMap.get(key) || [])].sort((a, b) => a.localeCompare(b)),
      requires: [...(requiresMap.get(key) || [])].sort((a, b) => a.localeCompare(b)),
      license: '',
      homepage,
    });
    if (pkg.version) versionByName[key] = pkg.version;
    metaByName[key] = { version: pkg.version, description: '', license: '', homepage };
  }

  dependencies.sort((a, b) => Number(b.direct) - Number(a.direct) || a.name.localeCompare(b.name));
  return { dependencies, versionByName, metaByName };
}

/**
 * Parst direkte Rust-Crates aus `Cargo.toml`.
 */
export function parseCargoTomlDirect(rawText: string | null | undefined): CargoTomlParseResult {
  const text = stripBom(rawText);
  if (!text.trim()) return { packages: [], rootPackageName: '' };

  let currentSection = '';
  let rootPackageName = '';
  const results: DevDirectPackage[] = [];
  const seen = new Set<string>();

  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;

    const secMatch = line.match(/^\[([^\]]+)\]$/);
    if (secMatch && !line.startsWith('[[')) {
      currentSection = secMatch[1].trim();
      continue;
    }

    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line
      .slice(0, eqIdx)
      .trim()
      .replace(/^["']|["']$/g, '');
    const val = line.slice(eqIdx + 1).trim();

    if (currentSection === 'package' && key === 'name') {
      rootPackageName = unquoteYamlScalar(val);
      continue;
    }

    const isProd =
      currentSection === 'dependencies' ||
      currentSection === 'workspace.dependencies' ||
      /^target\.[^.]+\.dependencies$/.test(currentSection);
    const isDev =
      currentSection === 'dev-dependencies' ||
      currentSection === 'build-dependencies' ||
      /^target\.[^.]+\.(?:dev-dependencies|build-dependencies)$/.test(currentSection);

    if (!isProd && !isDev) continue;

    let crateName = key;
    let declaredRange = '';
    let isOptional = false;

    if (val.startsWith('{')) {
      const verMatch = val.match(/\bversion\s*=\s*["']([^"']+)["']/);
      const pkgMatch = val.match(/\bpackage\s*=\s*["']([^"']+)["']/);
      const optMatch = val.match(/\boptional\s*=\s*(true|false)/i);
      const gitMatch = val.match(/\bgit\s*=\s*["']([^"']+)["']/);
      const pathMatch = val.match(/\bpath\s*=\s*["']([^"']+)["']/);
      if (pkgMatch) crateName = pkgMatch[1].trim();
      declaredRange = verMatch ? verMatch[1].trim() : gitMatch ? gitMatch[1] : pathMatch ? `path:${pathMatch[1]}` : '';
      isOptional = optMatch?.[1]?.toLowerCase() === 'true';
    } else {
      declaredRange = unquoteYamlScalar(val);
    }

    if (!isValidCargoCrateName(crateName)) continue;
    const normKey = crateName.toLowerCase();
    if (seen.has(normKey)) continue;
    seen.add(normKey);

    const scope: DevDependencyScope = isDev ? 'dev' : isOptional ? 'optional' : 'prod';
    results.push({
      manager: 'cargo',
      name: String(crateName),
      declaredRange,
      installedVersion: '',
      scope,
      description: '',
    });
  }

  return { packages: results, rootPackageName };
}

/**
 * Parst `Cargo.lock` (`[[package]]`) inkl. `requiredBy` und Ueberspringen des Root-Crates.
 */
export function parseCargoLock(
  rawText: string | null | undefined,
  directList: readonly DirectDependencyRef[] = [],
  rootPackageName = ''
): DevLockParseResult {
  const text = stripBom(rawText);
  if (!text.trim()) return { dependencies: [], versionByName: {}, metaByName: {} };

  const directScopeMap = buildDirectScopeMap(directList);
  const rootLower = String(rootPackageName || '')
    .trim()
    .toLowerCase();
  const rawPackages: { name: string; version: string; source: string; deps: string[] }[] = [];
  let current: { name: string; version: string; source: string; deps: string[] } | null = null;
  let inDeps = false;
  let depsBuf = '';

  const flushDeps = (): void => {
    if (!current) return;
    for (const item of extractTomlQuotedStrings(depsBuf)) {
      const depName = item.trim().split(/\s+/)[0];
      if (depName) current.deps.push(depName);
    }
    inDeps = false;
    depsBuf = '';
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;

    if (inDeps) {
      depsBuf += ` ${line}`;
      if (line.includes(']')) {
        flushDeps();
      }
      continue;
    }

    if (line === '[[package]]') {
      current = { name: '', version: '', source: '', deps: [] };
      rawPackages.push(current);
      continue;
    }

    if (!current) continue;
    if (line.startsWith('name =')) {
      current.name = unquoteYamlScalar(line.slice('name ='.length));
    } else if (line.startsWith('version =')) {
      current.version = cleanVersion(unquoteYamlScalar(line.slice('version ='.length)));
    } else if (line.startsWith('source =')) {
      current.source = unquoteYamlScalar(line.slice('source ='.length));
    } else if (line.startsWith('dependencies =')) {
      const val = line.slice('dependencies ='.length).trim();
      depsBuf = val;
      if (val.includes(']')) {
        flushDeps();
      } else {
        inDeps = true;
      }
    }
  }

  const requiredByMap = new Map<string, Set<string>>();
  const requiresMap = new Map<string, Set<string>>();
  for (const pkg of rawPackages) {
    if (!pkg.name) continue;
    const parentKey = pkg.name.toLowerCase();
    const isRoot = !pkg.source && rootLower && parentKey === rootLower;
    if (isRoot) continue;
    for (const dep of pkg.deps) {
      const depKey = dep.toLowerCase();
      if (!depKey || depKey === parentKey) continue;
      addToSetMap(requiredByMap, depKey, pkg.name);
      addToSetMap(requiresMap, parentKey, dep);
    }
  }

  const dependencies: DevLockDependency[] = [];
  const seen = new Set<string>();
  const versionByName: Record<string, string> = {};
  const metaByName: Record<string, DevLockPackageMeta> = {};

  for (const pkg of rawPackages) {
    if (!pkg.name) continue;
    const key = pkg.name.toLowerCase();
    const isRoot = !pkg.source && rootLower && key === rootLower;
    if (isRoot || seen.has(key)) continue;
    seen.add(key);

    const homepage = `https://crates.io/crates/${encodeURIComponent(pkg.name)}`;
    dependencies.push({
      manager: 'cargo',
      name: pkg.name,
      version: pkg.version,
      direct: directScopeMap.has(key),
      scope: directScopeMap.get(key) || 'prod',
      requiredBy: [...(requiredByMap.get(key) || [])].sort((a, b) => a.localeCompare(b)),
      requires: [...(requiresMap.get(key) || [])].sort((a, b) => a.localeCompare(b)),
      license: '',
      homepage,
    });
    if (pkg.version) versionByName[key] = pkg.version;
    metaByName[key] = { version: pkg.version, description: '', license: '', homepage };
  }

  dependencies.sort((a, b) => Number(b.direct) - Number(a.direct) || a.name.localeCompare(b.name));
  return { dependencies, versionByName, metaByName };
}

/**
 * Parst `<PackageReference ... />` aus `.csproj` Dateien.
 */
export function parseCsprojDirect(rawText: string | null | undefined): DevDirectPackage[] {
  const text = stripBom(rawText);
  if (!text.trim()) return [];

  const results: DevDirectPackage[] = [];
  const seen = new Set<string>();

  const tagRe = /<PackageReference\b([^>]*?)(?:\/>|>([\s\S]*?)<\/PackageReference>)/gi;
  let match = tagRe.exec(text);
  while (match !== null) {
    const attrs = match[1] || '';
    const body = match[2] || '';
    const includeMatch = attrs.match(/\bInclude\s*=\s*["']([^"']+)["']/i);
    const attrVerMatch = attrs.match(/\bVersion\s*=\s*["']([^"']+)["']/i);
    const bodyVerMatch = body.match(/<Version>([^<]+)<\/Version>/i);
    const isDevAttr =
      /\bPrivateAssets\s*=\s*["']all["']/i.test(attrs) || /<PrivateAssets>\s*all\s*<\/PrivateAssets>/i.test(body);

    const name = String(includeMatch?.[1] || '').trim();
    if (name && isValidDotnetToolId(name)) {
      const key = name.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        const declaredRange = String(attrVerMatch?.[1] || bodyVerMatch?.[1] || '').trim();
        const scope: DevDependencyScope = isDevAttr ? 'dev' : 'prod';
        results.push({
          manager: 'dotnet',
          name,
          declaredRange,
          installedVersion: '',
          scope,
          description: '',
        });
      }
    }
    match = tagRe.exec(text);
  }

  return results;
}

/**
 * Parst NuGet `packages.lock.json` (`dependencies[tfm][pkg]`).
 */
export function parseDotnetPackagesLockJson(
  rawText: string | null | undefined,
  directList: readonly DirectDependencyRef[] = []
): DevLockParseResult {
  const parsed = safeJsonParse(rawText);
  if (!isRecord(parsed) || !isRecord(parsed.dependencies)) {
    return { dependencies: [], versionByName: {}, metaByName: {} };
  }

  const directScopeMap = buildDirectScopeMap(directList);
  const requiredByMap = new Map<string, Set<string>>();
  const requiresMap = new Map<string, Set<string>>();
  const pkgMap = new Map<string, { name: string; version: string; direct: boolean; scope: DevDependencyScope }>();

  for (const tfmMap of Object.values(parsed.dependencies)) {
    if (!isRecord(tfmMap)) continue;
    for (const [pkgName, info] of Object.entries(tfmMap)) {
      if (!isRecord(info)) continue;
      const cleanName = String(pkgName || '').trim();
      if (!cleanName) continue;
      const key = cleanName.toLowerCase();
      const version = cleanVersion(info.resolved || info.requested);
      const isDirect =
        directScopeMap.has(key) ||
        String(info.type || '')
          .trim()
          .toLowerCase() === 'direct';

      if (isRecord(info.dependencies)) {
        for (const childName of Object.keys(info.dependencies)) {
          const cleanChild = String(childName).trim();
          const childKey = cleanChild.toLowerCase();
          if (!cleanChild || childKey === key) continue;
          addToSetMap(requiredByMap, childKey, cleanName);
          addToSetMap(requiresMap, key, cleanChild);
        }
      }

      if (!pkgMap.has(key)) {
        pkgMap.set(key, {
          name: cleanName,
          version,
          direct: isDirect,
          scope: directScopeMap.get(key) || 'prod',
        });
      }
    }
  }

  const dependencies: DevLockDependency[] = [];
  const versionByName: Record<string, string> = {};
  const metaByName: Record<string, DevLockPackageMeta> = {};

  for (const [key, entry] of pkgMap.entries()) {
    const homepage = `https://www.nuget.org/packages/${encodeURIComponent(entry.name)}`;
    dependencies.push({
      manager: 'dotnet',
      name: entry.name,
      version: entry.version,
      direct: entry.direct,
      scope: entry.scope,
      requiredBy: [...(requiredByMap.get(key) || [])].sort((a, b) => a.localeCompare(b)),
      requires: [...(requiresMap.get(key) || [])].sort((a, b) => a.localeCompare(b)),
      license: '',
      homepage,
    });
    if (entry.version) versionByName[key] = entry.version;
    metaByName[key] = { version: entry.version, description: '', license: '', homepage };
  }

  dependencies.sort((a, b) => Number(b.direct) - Number(a.direct) || a.name.localeCompare(b.name));
  return { dependencies, versionByName, metaByName };
}

/**
 * Parst `vcpkg.json` Projekt-Manifest (`dependencies` + `overrides`).
 */
export function parseVcpkgProjectManifest(rawText: string | null | undefined): DevDirectPackage[] {
  const parsed = safeJsonParse(rawText);
  if (!isPlainObject(parsed)) return [];

  const overrideMap = new Map<string, string>();
  if (Array.isArray(parsed.overrides)) {
    for (const ov of parsed.overrides) {
      if (!isRecord(ov)) continue;
      const name = String(ov.name || '').trim();
      const ver = String(ov.version ?? ov['version-semver'] ?? ov['version-date'] ?? ov['version-string'] ?? '').trim();
      if (name && ver) {
        overrideMap.set(name.toLowerCase(), ver);
      }
    }
  }

  const results: DevDirectPackage[] = [];
  const seen = new Set<string>();
  for (const entry of Array.isArray(parsed.dependencies) ? parsed.dependencies : []) {
    const name = typeof entry === 'string' ? entry.trim() : isRecord(entry) ? String(entry.name || '').trim() : '';
    if (!name || !isValidVcpkgPortName(name)) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const declaredRange =
      (isRecord(entry) ? String(entry['version>='] || '').trim() : '') || overrideMap.get(key) || '';
    results.push({
      manager: 'vcpkg',
      name,
      declaredRange,
      installedVersion: overrideMap.get(key) || '',
      scope: 'prod',
      description: '',
    });
  }

  return results;
}

/**
 * Reichert direkte Pakete (`installed`) mit Lockfile-Versionen & Beschreibungen an.
 */
export function mergeInstalledWithLockMeta<T extends DevInstalledPackageLike>(
  installedList: readonly T[] = [],
  versionByName: Readonly<Record<string, string>> = {},
  metaByName: Readonly<Record<string, DevLockMetaLike>> = {},
  normalizeFn: (name: string) => string = (n) => String(n || '').toLowerCase()
): T[] {
  return (Array.isArray(installedList) ? installedList : []).map((pkg) => {
    const key = normalizeFn(pkg.name);
    const meta = metaByName?.[key];
    const lockVer = versionByName?.[key] || meta?.version || '';
    return {
      ...pkg,
      installedVersion: pkg.installedVersion || lockVer || '',
      description: pkg.description || meta?.description || '',
    };
  });
}

/**
 * Zerlegt eine SemVer-aehnliche Version in `[major, minor, patch]`.
 */
function parseSemverParts(version: unknown): [number, number, number] | null {
  const clean = cleanVersion(version);
  if (!clean) return null;
  const match = clean.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2] || 0), Number(match[3] || 0)];
}

/**
 * Prueft, ob `targetVersion` einen hoeheren Major-Stand als `currentVersion` hat.
 */
export function isMajorUpgrade(currentVersion: unknown, targetVersion: unknown): boolean {
  const cur = parseSemverParts(currentVersion);
  const tgt = parseSemverParts(targetVersion);
  if (!cur || !tgt) return false;
  return tgt[0] > cur[0];
}

function parseSemverDetail(rawVersion: unknown): SemverDetail | null {
  const clean = cleanVersion(rawVersion);
  if (!clean) return null;
  const match = clean.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:[.-]?([0-9A-Za-z._+-]+))?$/);
  if (!match) return null;
  const suffix = String(match[4] || '').trim();
  const isPrerelease = Boolean(
    suffix && (clean.includes('-') || /^(?:alpha|beta|rc|dev|preview|pre|snapshot|nightly|a\d+|b\d+)/i.test(suffix))
  );
  return {
    raw: clean,
    major: Number(match[1]),
    minor: Number(match[2] || 0),
    patch: Number(match[3] || 0),
    suffix,
    isPrerelease,
  };
}

function compareSemverDetails(a: SemverDetail, b: SemverDetail): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.isPrerelease !== b.isPrerelease) return a.isPrerelease ? -1 : 1;
  if (!a.suffix && !b.suffix) return 0;
  return compareVersions(a.raw, b.raw, 0);
}

/**
 * Klassifiziert verfuegbare Registry-Versionen getrennt in die jeweils hoechste
 * Patch-, Minor- und Major-Zielversion relativ zu `currentVersion`.
 * Pre-Releases werden ignoriert, sofern `currentVersion` selbst kein Pre-Release ist.
 */
export function classifySemverUpdates(
  currentVersion: unknown,
  availableVersions: readonly unknown[] = []
): SemverUpdateClassification {
  const result: SemverUpdateClassification = { patch: '', minor: '', major: '' };
  const cur = parseSemverDetail(currentVersion);
  if (!cur || !Array.isArray(availableVersions) || availableVersions.length === 0) {
    return result;
  }

  let bestPatch: SemverDetail | null = null;
  let bestMinor: SemverDetail | null = null;
  let bestMajor: SemverDetail | null = null;

  for (const rawCandidate of availableVersions) {
    const cand = parseSemverDetail(rawCandidate);
    if (!cand) continue;
    if (!cur.isPrerelease && cand.isPrerelease) continue;
    if (compareSemverDetails(cand, cur) <= 0) continue;

    if (cand.major === cur.major && cand.minor === cur.minor && cand.patch > cur.patch) {
      if (!bestPatch || compareSemverDetails(cand, bestPatch) > 0) {
        bestPatch = cand;
      }
    } else if (cand.major === cur.major && cand.minor > cur.minor) {
      if (!bestMinor || compareSemverDetails(cand, bestMinor) > 0) {
        bestMinor = cand;
      }
    } else if (cand.major > cur.major) {
      if (!bestMajor || compareSemverDetails(cand, bestMajor) > 0) {
        bestMajor = cand;
      }
    }
  }

  result.patch = bestPatch ? bestPatch.raw : '';
  result.minor = bestMinor ? bestMinor.raw : '';
  result.major = bestMajor ? bestMajor.raw : '';
  return result;
}

function resolveScope(rawType: unknown, fallback: DevDependencyScope = 'prod'): DevDependencyScope {
  const low = String(rawType || '')
    .trim()
    .toLowerCase();
  if (low === 'dev' || low === 'devdependencies' || low === 'require-dev') return 'dev';
  if (low === 'optional' || low === 'optionaldependencies') return 'optional';
  if (low === 'prod' || low === 'dependencies' || low === 'require') return 'prod';
  return fallback;
}

/**
 * Parst `npm outdated --json` und `pnpm outdated --format json` (beachtet Exit-Code 1 und Objekt/Array-Formate).
 */
export function parseProjectNpmOutdatedJson(
  rawText: string | null | undefined,
  { manager = 'npm', directScopeMap = null }: NpmOutdatedParseOptions = {}
): DevOutdatedPackage[] {
  const parsed = extractJsonPayload(rawText);
  if (!isRecord(parsed)) return [];

  const entries: [string, unknown][] = Array.isArray(parsed)
    ? parsed.map((item) => [isRecord(item) ? String(item.name || item.package || '').trim() : '', item])
    : Object.entries(parsed);

  const updates: DevOutdatedPackage[] = [];
  const seen = new Set<string>();

  for (const [pkgName, info] of entries) {
    const name = String(pkgName || '').trim();
    if (!name || !isRecord(info)) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;

    const current = cleanVersion(info.current ?? info.installed);
    const wanted = cleanVersion(info.wanted) || current;
    const latest = cleanVersion(info.latest ?? info.available);
    if (!latest && !wanted) continue;

    const hasWantedUpdate = Boolean(wanted && current && wanted !== current);
    const hasLatestUpdate = Boolean(latest && current && latest !== current);
    if (current && !hasWantedUpdate && !hasLatestUpdate) continue;

    seen.add(key);
    const scope = directScopeMap?.get(key) || resolveScope(info.dependencyType || info.type, 'prod');
    updates.push({
      manager,
      name,
      current,
      wanted: wanted || latest,
      latest: latest || wanted,
      scope,
      isMajor: isMajorUpgrade(current, latest || wanted),
      hasWantedUpdate,
      hasLatestUpdate,
      description: '',
    });
  }

  return updates;
}

/**
 * Parst `composer outdated --format=json` inkl. Unterscheidung `semver-safe-update` vs `update-possible`.
 */
export function parseProjectComposerOutdatedJson(
  rawText: string | null | undefined,
  { directScopeMap = null }: DevOutdatedParseOptions = {}
): DevOutdatedPackage[] {
  const parsed = extractComposerJson(rawText);
  if (!isRecord(parsed)) return [];

  const installed: unknown[] = Array.isArray(parsed.installed) ? parsed.installed : [];
  const updates: DevOutdatedPackage[] = [];
  const seen = new Set<string>();

  for (const entry of installed) {
    if (!isRecord(entry)) continue;
    const name = String(entry.name || '').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;

    const current = cleanVersion(entry.version);
    const latest = cleanVersion(entry.latest);
    const status = String(entry['latest-status'] || '')
      .trim()
      .toLowerCase();
    if (!latest || status === 'up-to-date' || (current && current === latest)) continue;

    seen.add(key);
    const isSemverSafe = status === 'semver-safe-update';
    const isMajor = status === 'update-possible' ? true : isMajorUpgrade(current, latest);
    const wanted = isSemverSafe ? latest : current || latest;
    const hasWantedUpdate = Boolean(wanted && current && wanted !== current);
    const hasLatestUpdate = Boolean(latest && current && latest !== current);
    const scope = directScopeMap?.get(key) || 'prod';

    updates.push({
      manager: 'composer',
      name,
      current,
      wanted,
      latest,
      scope,
      isMajor,
      hasWantedUpdate,
      hasLatestUpdate,
      description: String(entry.description || '').trim(),
    });
  }

  return updates;
}

/**
 * Parst `dotnet list package --outdated --format json`.
 */
export function parseProjectDotnetOutdatedJson(
  rawText: string | null | undefined,
  { directScopeMap = null }: DevOutdatedParseOptions = {}
): DevOutdatedPackage[] {
  const parsed = extractJsonPayload(rawText);
  if (!isRecord(parsed)) return [];

  const projects: unknown[] = Array.isArray(parsed.projects) ? parsed.projects : [];
  const updates: DevOutdatedPackage[] = [];
  const seen = new Set<string>();

  for (const project of projects) {
    const frameworks: unknown[] = isRecord(project) && Array.isArray(project.frameworks) ? project.frameworks : [];
    for (const fw of frameworks) {
      const pkgs: unknown[] = isRecord(fw) && Array.isArray(fw.topLevelPackages) ? fw.topLevelPackages : [];
      for (const entry of pkgs) {
        if (!isRecord(entry)) continue;
        const name = String(entry.id || '').trim();
        if (!name) continue;
        const key = name.toLowerCase();
        if (seen.has(key)) continue;

        const current = cleanVersion(entry.resolvedVersion);
        const latest = cleanVersion(entry.latestVersion);
        if (!latest || (current && current === latest)) continue;

        seen.add(key);
        const isMajor = isMajorUpgrade(current, latest);
        const wanted = isMajor ? current || latest : latest;
        updates.push({
          manager: 'dotnet',
          name,
          current,
          wanted,
          latest,
          scope: directScopeMap?.get(key) || 'prod',
          isMajor,
          hasWantedUpdate: Boolean(wanted && current && wanted !== current),
          hasLatestUpdate: Boolean(latest && current && latest !== current),
          description: '',
        });
      }
    }
  }

  return updates;
}

/**
 * Parst `pip list --outdated --format=json` (oder `uv pip list --outdated --format=json`).
 */
export function parseProjectPipOutdatedJson(
  rawText: string | null | undefined,
  { manager = 'pip', directScopeMap = null, allowedNamesSet = null }: PipOutdatedParseOptions = {}
): DevOutdatedPackage[] {
  const parsed = extractJsonPayload(rawText);
  if (!Array.isArray(parsed)) return [];

  const updates: DevOutdatedPackage[] = [];
  const seen = new Set<string>();

  for (const entry of parsed) {
    if (!isRecord(entry)) continue;
    const name = String(entry.name || '').trim();
    if (!name) continue;
    const key = normalizePythonPackageName(name);
    if (allowedNamesSet && !allowedNamesSet.has(key)) continue;
    if (seen.has(key)) continue;

    const current = cleanVersion(entry.version);
    const latest = cleanVersion(entry.latest_version ?? entry.latest);
    if (!latest || (current && current === latest)) continue;

    seen.add(key);
    const isMajor = isMajorUpgrade(current, latest);
    const wanted = isMajor ? current || latest : latest;
    updates.push({
      manager,
      name,
      current,
      wanted,
      latest,
      scope: directScopeMap?.get(key) || 'prod',
      isMajor,
      hasWantedUpdate: Boolean(wanted && current && wanted !== current),
      hasLatestUpdate: Boolean(latest && current && latest !== current),
      description: '',
    });
  }

  return updates;
}

/**
 * Parst `bun outdated` Tabellenausgabe (`| Package | Current | Update | Latest |`).
 */
export function parseProjectBunOutdatedOutput(
  rawText: string | null | undefined,
  { directScopeMap = null }: DevOutdatedParseOptions = {}
): DevOutdatedPackage[] {
  if (!rawText || typeof rawText !== 'string') return [];
  const lines = cleanCliLines(stripBom(rawText));
  const updates: DevOutdatedPackage[] = [];
  const seen = new Set<string>();

  for (const line of lines) {
    if (!line.includes('|')) continue;
    const cells = line
      .split('|')
      .map((c) => c.trim())
      .filter(Boolean);
    if (cells.length < 4) continue;
    if (/^package$/i.test(cells[0]) || /^-+$/.test(cells[0])) continue;

    const rawName = cells[0].replace(/\s+\(dev\)|\s+\(optional\)/gi, '').trim();
    if (!isValidNpmPackageName(rawName)) continue;
    const key = rawName.toLowerCase();
    if (seen.has(key)) continue;

    const current = cleanVersion(cells[1]);
    const wanted = cleanVersion(cells[2]) || current;
    const latest = cleanVersion(cells[3]) || wanted;
    if (!latest || (current && current === latest && wanted === current)) continue;

    seen.add(key);
    updates.push({
      manager: 'bun',
      name: rawName,
      current,
      wanted,
      latest,
      scope: directScopeMap?.get(key) || (/\(dev\)/i.test(cells[0]) ? 'dev' : 'prod'),
      isMajor: isMajorUpgrade(current, latest),
      hasWantedUpdate: Boolean(wanted && current && wanted !== current),
      hasLatestUpdate: Boolean(latest && current && latest !== current),
      description: '',
    });
  }

  return updates;
}

/**
 * Parst `yarn outdated --json` NDJSON-Tabelle.
 */
export function parseProjectYarnOutdatedOutput(
  rawText: string | null | undefined,
  { directScopeMap = null }: DevOutdatedParseOptions = {}
): DevOutdatedPackage[] {
  if (!rawText || typeof rawText !== 'string') return [];
  const lines = cleanCliLines(stripBom(rawText));
  const updates: DevOutdatedPackage[] = [];
  const seen = new Set<string>();

  for (const line of lines) {
    const parsed = safeJsonParse(line);
    if (!isRecord(parsed) || parsed.type !== 'table' || !isRecord(parsed.data) || !Array.isArray(parsed.data.body)) {
      continue;
    }
    for (const row of parsed.data.body) {
      if (!Array.isArray(row) || row.length < 4) continue;
      const name = String(row[0] || '').trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;

      const current = cleanVersion(row[1]);
      const wanted = cleanVersion(row[2]) || current;
      const latest = cleanVersion(row[3]) || wanted;
      if (!latest || (current && current === latest && wanted === current)) continue;

      seen.add(key);
      updates.push({
        manager: 'yarn',
        name,
        current,
        wanted,
        latest,
        scope: directScopeMap?.get(key) || resolveScope(row[4], 'prod'),
        isMajor: isMajorUpgrade(current, latest),
        hasWantedUpdate: Boolean(wanted && current && wanted !== current),
        hasLatestUpdate: Boolean(latest && current && latest !== current),
        description: '',
      });
    }
  }

  return updates;
}

/**
 * Parst `cargo outdated --format=json` (falls `cargo-outdated` Subcommand installiert ist).
 */
export function parseProjectCargoOutdatedJson(
  rawText: string | null | undefined,
  { directScopeMap = null }: DevOutdatedParseOptions = {}
): DevOutdatedPackage[] {
  const parsed = extractJsonPayload(rawText);
  if (!isRecord(parsed)) return [];

  const deps: unknown[] = Array.isArray(parsed.dependencies) ? parsed.dependencies : [];
  const updates: DevOutdatedPackage[] = [];
  const seen = new Set<string>();

  for (const entry of deps) {
    if (!isRecord(entry)) continue;
    const name = String(entry.name || '').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;

    const current = cleanVersion(entry.project);
    const wanted = cleanVersion(entry.compat) || current;
    const latest = cleanVersion(entry.latest) || wanted;
    if (!latest || (current && current === latest && wanted === current)) continue;

    seen.add(key);
    updates.push({
      manager: 'cargo',
      name,
      current,
      wanted,
      latest,
      scope: directScopeMap?.get(key) || resolveScope(entry.kind, 'prod'),
      isMajor: isMajorUpgrade(current, latest),
      hasWantedUpdate: Boolean(wanted && current && wanted !== current && wanted !== '---'),
      hasLatestUpdate: Boolean(latest && current && latest !== current && latest !== '---'),
      description: '',
    });
  }

  return updates;
}

/**
 * Validiert Paketnamen pro Projekt-Paketmanager gegen Command-Injection.
 */
export function isValidDevPackageName(manager: unknown, packageName: unknown): boolean {
  const cleanMgr = String(manager || '')
    .trim()
    .toLowerCase();
  switch (cleanMgr) {
    case 'npm':
    case 'pnpm':
    case 'bun':
    case 'yarn':
      return isValidNpmPackageName(packageName);
    case 'composer':
      return isValidComposerPackageName(packageName);
    case 'pip':
    case 'uv':
      return isValidPythonPackageName(packageName);
    case 'cargo':
      return isValidCargoCrateName(packageName);
    case 'dotnet':
      return isValidDotnetToolId(packageName);
    case 'vcpkg':
      return isValidVcpkgPortName(packageName);
    default:
      return false;
  }
}

/**
 * Validiert eine optionale Versionsangabe / SemVer-Range fuer sichere Argument-Uebergabe.
 */
export function isValidDevVersionSpec(version: unknown): boolean {
  const clean = String(version ?? '').trim();
  if (!clean) return true;
  if (clean.length > 64 || /\s/.test(clean) || CONTROL_CHAR_RE.test(clean)) return false;
  return SAFE_VERSION_SPEC_RE.test(clean);
}

/**
 * Erzeugt Argumente fuer `devInstallPackage`.
 */
export function buildDevInstallCommand({
  manager,
  packageName,
  version = '',
  isDev = false,
}: DevInstallCommandParams): DevCommandResult {
  const mgr = String(manager || '')
    .trim()
    .toLowerCase();
  const pkg = String(packageName || '').trim();
  const ver = String(version || '').trim();

  switch (mgr) {
    case 'npm':
      return {
        args: ['install', ...(isDev ? ['-D'] : []), ver ? `${pkg}@${ver}` : pkg],
        description: `npm install ${isDev ? '-D ' : ''}${ver ? `${pkg}@${ver}` : pkg}`,
      };
    case 'pnpm':
      return {
        args: ['add', ...(isDev ? ['-D'] : []), ver ? `${pkg}@${ver}` : pkg],
        description: `pnpm add ${isDev ? '-D ' : ''}${ver ? `${pkg}@${ver}` : pkg}`,
      };
    case 'bun':
      return {
        args: ['add', ...(isDev ? ['-d'] : []), ver ? `${pkg}@${ver}` : pkg],
        description: `bun add ${isDev ? '-d ' : ''}${ver ? `${pkg}@${ver}` : pkg}`,
      };
    case 'yarn':
      return {
        args: ['add', ...(isDev ? ['-D'] : []), ver ? `${pkg}@${ver}` : pkg],
        description: `yarn add ${isDev ? '-D ' : ''}${ver ? `${pkg}@${ver}` : pkg}`,
      };
    case 'composer':
      return {
        args: ['require', ...(isDev ? ['--dev'] : []), ver ? `${pkg}:${ver}` : pkg],
        description: `composer require ${isDev ? '--dev ' : ''}${ver ? `${pkg}:${ver}` : pkg}`,
      };
    case 'uv':
      return {
        args: ['add', ...(isDev ? ['--dev'] : []), ver ? `${pkg}==${ver}` : pkg],
        description: `uv add ${isDev ? '--dev ' : ''}${ver ? `${pkg}==${ver}` : pkg}`,
      };
    case 'pip':
      return {
        args: ['install', ver ? `${pkg}==${ver}` : pkg],
        description: `pip install ${ver ? `${pkg}==${ver}` : pkg}`,
      };
    case 'cargo':
      return {
        args: ['add', ...(isDev ? ['--dev'] : []), ver ? `${pkg}@${ver}` : pkg],
        description: `cargo add ${isDev ? '--dev ' : ''}${ver ? `${pkg}@${ver}` : pkg}`,
      };
    case 'dotnet':
      return {
        args: ['add', 'package', pkg, ...(ver ? ['--version', ver] : [])],
        description: `dotnet add package ${pkg}${ver ? ` --version ${ver}` : ''}`,
      };
    case 'vcpkg':
      return {
        args: ['add', 'port', pkg],
        description: `vcpkg add port ${pkg}`,
      };
    default:
      throw new Error(`Nicht unterstuetzter Paketmanager: ${mgr}`);
  }
}

/**
 * Erzeugt Argumente fuer `devUpdatePackage` (unterscheidet `wanted` vs `latest` / Major-Sprung / exakte Zielversion).
 */
export function buildDevUpdateCommand({
  manager,
  packageName,
  targetVersion = '',
  allowMajor = false,
  exactTarget = false,
  isDev = false,
}: DevUpdateCommandParams): DevCommandResult {
  const mgr = String(manager || '')
    .trim()
    .toLowerCase();
  const pkg = String(packageName || '').trim();
  const ver = cleanVersion(targetVersion);

  if (exactTarget && ver) {
    switch (mgr) {
      case 'npm':
        return {
          args: ['install', ...(isDev ? ['-D'] : []), `${pkg}@${ver}`],
          description: `npm install ${isDev ? '-D ' : ''}${pkg}@${ver}`,
        };
      case 'pnpm':
        return {
          args: ['add', ...(isDev ? ['-D'] : []), `${pkg}@${ver}`],
          description: `pnpm add ${isDev ? '-D ' : ''}${pkg}@${ver}`,
        };
      case 'bun':
        return {
          args: ['add', ...(isDev ? ['-d'] : []), `${pkg}@${ver}`],
          description: `bun add ${isDev ? '-d ' : ''}${pkg}@${ver}`,
        };
      case 'yarn':
        return {
          args: ['add', ...(isDev ? ['-D'] : []), `${pkg}@${ver}`],
          description: `yarn add ${isDev ? '-D ' : ''}${pkg}@${ver}`,
        };
      case 'composer':
        return {
          args: ['require', ...(isDev ? ['--dev'] : []), `${pkg}:${ver}`, '--with-all-dependencies'],
          description: `composer require ${isDev ? '--dev ' : ''}${pkg}:${ver} --with-all-dependencies`,
        };
      case 'uv':
        return {
          args: ['add', ...(isDev ? ['--dev'] : []), `${pkg}==${ver}`, '--upgrade-package', pkg],
          description: `uv add ${isDev ? '--dev ' : ''}${pkg}==${ver}`,
        };
      case 'pip':
        return {
          args: ['install', '--upgrade', `${pkg}==${ver}`],
          description: `pip install --upgrade ${pkg}==${ver}`,
        };
      case 'cargo':
        return {
          args: ['add', ...(isDev ? ['--dev'] : []), `${pkg}@=${ver}`],
          description: `cargo add ${isDev ? '--dev ' : ''}${pkg}@=${ver}`,
        };
      case 'dotnet':
        return {
          args: ['add', 'package', pkg, '--version', ver],
          description: `dotnet add package ${pkg} --version ${ver}`,
        };
      case 'vcpkg':
        return { args: ['x-update-baseline'], description: 'vcpkg x-update-baseline' };
      default:
        throw new Error(`Nicht unterstuetzter Paketmanager: ${mgr}`);
    }
  }

  if (!allowMajor) {
    switch (mgr) {
      case 'npm':
        return { args: ['update', pkg], description: `npm update ${pkg}` };
      case 'pnpm':
        return { args: ['update', pkg], description: `pnpm update ${pkg}` };
      case 'bun':
        return { args: ['update', pkg], description: `bun update ${pkg}` };
      case 'yarn':
        return { args: ['upgrade', pkg], description: `yarn upgrade ${pkg}` };
      case 'composer':
        return {
          args: ['update', pkg, '--with-all-dependencies'],
          description: `composer update ${pkg} --with-all-dependencies`,
        };
      case 'uv':
        return {
          args: ['sync', '--upgrade-package', pkg],
          description: `uv sync --upgrade-package ${pkg}`,
        };
      case 'pip':
        return {
          args: ['install', '--upgrade', ver ? `${pkg}==${ver}` : pkg],
          description: `pip install --upgrade ${ver ? `${pkg}==${ver}` : pkg}`,
        };
      case 'cargo':
        return {
          args: ['update', '-p', pkg],
          description: `cargo update -p ${pkg}`,
        };
      case 'dotnet':
        return {
          args: ['add', 'package', pkg, ...(ver ? ['--version', ver] : [])],
          description: `dotnet add package ${pkg}${ver ? ` --version ${ver}` : ''}`,
        };
      case 'vcpkg':
        return { args: ['x-update-baseline'], description: 'vcpkg x-update-baseline' };
      default:
        throw new Error(`Nicht unterstuetzter Paketmanager: ${mgr}`);
    }
  }

  // Major-Sprung (allowMajor: true) auf targetVersion oder latest
  switch (mgr) {
    case 'npm': {
      const spec = ver ? `${pkg}@${ver}` : `${pkg}@latest`;
      return {
        args: ['install', ...(isDev ? ['-D'] : []), spec],
        description: `npm install ${isDev ? '-D ' : ''}${spec}`,
      };
    }
    case 'pnpm':
      if (ver) {
        return {
          args: ['add', ...(isDev ? ['-D'] : []), `${pkg}@${ver}`],
          description: `pnpm add ${isDev ? '-D ' : ''}${pkg}@${ver}`,
        };
      }
      return { args: ['update', '--latest', pkg], description: `pnpm update --latest ${pkg}` };
    case 'bun': {
      const spec = ver ? `${pkg}@${ver}` : `${pkg}@latest`;
      return {
        args: ['add', ...(isDev ? ['-d'] : []), spec],
        description: `bun add ${isDev ? '-d ' : ''}${spec}`,
      };
    }
    case 'yarn': {
      const spec = ver ? `${pkg}@${ver}` : `${pkg}@latest`;
      return {
        args: ['add', ...(isDev ? ['-D'] : []), spec],
        description: `yarn add ${isDev ? '-D ' : ''}${spec}`,
      };
    }
    case 'composer': {
      const spec = ver ? `${pkg}:^${ver}` : `${pkg}:*`;
      return {
        args: ['require', ...(isDev ? ['--dev'] : []), spec, '--with-all-dependencies'],
        description: `composer require ${isDev ? '--dev ' : ''}${spec} --with-all-dependencies`,
      };
    }
    case 'uv':
      return {
        args: ['add', ...(isDev ? ['--dev'] : []), ver ? `${pkg}>=${ver}` : pkg, '--upgrade-package', pkg],
        description: `uv add ${isDev ? '--dev ' : ''}${ver ? `${pkg}>=${ver}` : pkg}`,
      };
    case 'pip':
      return {
        args: ['install', '--upgrade', ver ? `${pkg}==${ver}` : pkg],
        description: `pip install --upgrade ${ver ? `${pkg}==${ver}` : pkg}`,
      };
    case 'cargo': {
      const spec = ver ? `${pkg}@${ver}` : pkg;
      return {
        args: ['add', ...(isDev ? ['--dev'] : []), spec],
        description: `cargo add ${isDev ? '--dev ' : ''}${spec}`,
      };
    }
    case 'dotnet':
      return {
        args: ['add', 'package', pkg, ...(ver ? ['--version', ver] : [])],
        description: `dotnet add package ${pkg}${ver ? ` --version ${ver}` : ''}`,
      };
    case 'vcpkg':
      return { args: ['x-update-baseline'], description: 'vcpkg x-update-baseline' };
    default:
      throw new Error(`Nicht unterstuetzter Paketmanager: ${mgr}`);
  }
}

/**
 * Erzeugt Argumente fuer `devUninstallPackage`.
 */
export function buildDevUninstallCommand({
  manager,
  packageName,
  isDev = false,
}: DevUninstallCommandParams): DevCommandResult {
  const mgr = String(manager || '')
    .trim()
    .toLowerCase();
  const pkg = String(packageName || '').trim();

  switch (mgr) {
    case 'npm':
      return { args: ['uninstall', pkg], description: `npm uninstall ${pkg}` };
    case 'pnpm':
      return { args: ['remove', pkg], description: `pnpm remove ${pkg}` };
    case 'bun':
      return { args: ['remove', pkg], description: `bun remove ${pkg}` };
    case 'yarn':
      return { args: ['remove', pkg], description: `yarn remove ${pkg}` };
    case 'composer':
      return {
        args: ['remove', ...(isDev ? ['--dev'] : []), pkg],
        description: `composer remove ${isDev ? '--dev ' : ''}${pkg}`,
      };
    case 'uv':
      return {
        args: ['remove', ...(isDev ? ['--dev'] : []), pkg],
        description: `uv remove ${isDev ? '--dev ' : ''}${pkg}`,
      };
    case 'pip':
      return { args: ['uninstall', '-y', pkg], description: `pip uninstall -y ${pkg}` };
    case 'cargo':
      return {
        args: ['remove', ...(isDev ? ['--dev'] : []), pkg],
        description: `cargo remove ${isDev ? '--dev ' : ''}${pkg}`,
      };
    case 'dotnet':
      return { args: ['remove', 'package', pkg], description: `dotnet remove package ${pkg}` };
    default:
      throw new Error(`Deinstallation fuer "${mgr}" wird nicht unterstuetzt.`);
  }
}

/**
 * Erzeugt Argumente fuer `devSyncProject`.
 */
export function buildDevSyncCommand(
  manager: string,
  { hasRequirementsTxt = false, hasPyprojectToml = false }: DevSyncCommandOptions = {}
): DevCommandResult {
  const mgr = String(manager || '')
    .trim()
    .toLowerCase();

  switch (mgr) {
    case 'npm':
      return { args: ['install'], description: 'npm install' };
    case 'pnpm':
      return { args: ['install'], description: 'pnpm install' };
    case 'bun':
      return { args: ['install'], description: 'bun install' };
    case 'yarn':
      return { args: ['install'], description: 'yarn install' };
    case 'composer':
      return { args: ['install'], description: 'composer install' };
    case 'uv':
      return { args: ['sync'], description: 'uv sync' };
    case 'pip':
      if (hasRequirementsTxt) {
        return { args: ['install', '-r', 'requirements.txt'], description: 'pip install -r requirements.txt' };
      }
      if (hasPyprojectToml) {
        return { args: ['install', '.'], description: 'pip install .' };
      }
      return { args: ['install', '-r', 'requirements.txt'], description: 'pip install -r requirements.txt' };
    case 'cargo':
      return { args: ['fetch'], description: 'cargo fetch' };
    case 'dotnet':
      return { args: ['restore'], description: 'dotnet restore' };
    case 'vcpkg':
      return { args: ['install'], description: 'vcpkg install' };
    default:
      throw new Error(`Sync fuer "${mgr}" wird nicht unterstuetzt.`);
  }
}

/**
 * Erzeugt 1- oder 2-stufige CLI-Schritte zum Wechsel zwischen `prod` und `dev`.
 */
export function buildDevToggleScopeSteps({
  manager,
  packageName,
  currentRange = '',
  targetScope = 'dev',
}: DevToggleScopeParams): DevToggleScopeResult {
  const mgr = String(manager || '')
    .trim()
    .toLowerCase();
  if (!SUPPORTED_MANAGER_SET.has(mgr)) {
    return { supported: false, error: `Unbekannter Paketmanager: ${mgr}` };
  }

  const pkg = String(packageName || '').trim();
  const range = String(currentRange || '').trim();
  const toDev = targetScope === 'dev';

  switch (mgr) {
    case 'npm': {
      const spec = range && isValidDevVersionSpec(range) ? `${pkg}@${range}` : pkg;
      return { supported: true, steps: [['install', toDev ? '--save-dev' : '--save-prod', spec]] };
    }
    case 'pnpm': {
      const spec = range && isValidDevVersionSpec(range) ? `${pkg}@${range}` : pkg;
      return { supported: true, steps: [['add', toDev ? '--save-dev' : '--save-prod', spec]] };
    }
    case 'bun': {
      const spec = range && isValidDevVersionSpec(range) ? `${pkg}@${range}` : pkg;
      return { supported: true, steps: [['add', ...(toDev ? ['-d'] : []), spec]] };
    }
    case 'yarn': {
      const spec = range && isValidDevVersionSpec(range) ? `${pkg}@${range}` : pkg;
      return { supported: true, steps: [['add', ...(toDev ? ['-D'] : []), spec]] };
    }
    case 'composer': {
      const spec = range && isValidDevVersionSpec(range) ? `${pkg}:${range}` : pkg;
      return {
        supported: true,
        steps: [
          ['remove', ...(toDev ? [] : ['--dev']), pkg],
          ['require', ...(toDev ? ['--dev'] : []), spec],
        ],
      };
    }
    case 'uv': {
      const spec = range && isValidDevVersionSpec(range) ? `${pkg}${range}` : pkg;
      return {
        supported: true,
        steps: [
          ['remove', ...(toDev ? [] : ['--dev']), pkg],
          ['add', ...(toDev ? ['--dev'] : []), spec],
        ],
      };
    }
    case 'cargo': {
      const cleanRange = cleanVersion(range);
      const spec = cleanRange && isValidDevVersionSpec(cleanRange) ? `${pkg}@${cleanRange}` : pkg;
      return {
        supported: true,
        steps: [
          ['remove', ...(toDev ? [] : ['--dev']), pkg],
          ['add', ...(toDev ? ['--dev'] : []), spec],
        ],
      };
    }
    default:
      return {
        supported: false,
        error: `Scope-Wechsel (prod/dev) wird fuer "${mgr}" nicht ueber CLI unterstuetzt.`,
      };
  }
}

function formatBatchPkgSpec(
  manager: string,
  name: string,
  version = '',
  action: DevBatchPackageAction = 'install'
): string {
  const pkg = String(name || '').trim();
  const ver = String(version || '').trim();
  switch (manager) {
    case 'npm':
    case 'pnpm':
    case 'bun':
    case 'yarn':
      if (ver) return `${pkg}@${ver}`;
      return action === 'update' ? `${pkg}@latest` : pkg;
    case 'composer':
      return ver ? `${pkg}:${ver}` : pkg;
    case 'uv':
    case 'pip':
      return ver ? `${pkg}==${ver}` : pkg;
    case 'cargo':
      return ver ? `${pkg}@${ver}` : pkg;
    default:
      return pkg;
  }
}

/**
 * Erzeugt gebuendelte CLI-Schritte fuer `prod`- und `dev`-Pakete eines Dev-Buendels.
 */
export function buildDevBatchInstallSteps({ manager, packages = [] }: DevBatchInstallParams): DevBatchInstallResult {
  const mgr = String(manager || '')
    .trim()
    .toLowerCase();
  if (!SUPPORTED_MANAGER_SET.has(mgr)) {
    throw new Error(`Nicht unterstuetzter Paketmanager: ${mgr}`);
  }

  const supportsDev = !['pip', 'dotnet', 'vcpkg'].includes(mgr);
  const prodList: NormalizedBatchPackage[] = [];
  const devList: NormalizedBatchPackage[] = [];

  for (const entry of Array.isArray(packages) ? packages : []) {
    const cleanName = String(entry?.name || '').trim();
    if (!cleanName || !isValidDevPackageName(mgr, cleanName)) continue;
    const rawVer = String(entry?.version || '').trim();
    const ver = rawVer && isValidDevVersionSpec(rawVer) ? rawVer : '';
    const action: DevBatchPackageAction = entry?.action === 'update' ? 'update' : 'install';
    const isDev = supportsDev && Boolean(entry?.isDev);
    const normalized: NormalizedBatchPackage = { name: cleanName, version: ver, isDev, action };
    if (isDev) devList.push(normalized);
    else prodList.push(normalized);
  }

  const steps: string[][] = [];

  if (mgr === 'dotnet') {
    for (const p of prodList) {
      steps.push(['add', 'package', p.name, ...(p.version ? ['--version', p.version] : [])]);
    }
    return { steps, prodCount: prodList.length, devCount: 0 };
  }

  if (mgr === 'vcpkg') {
    for (const p of prodList) {
      steps.push(['add', 'port', p.name]);
    }
    return { steps, prodCount: prodList.length, devCount: 0 };
  }

  if (mgr === 'pip') {
    if (prodList.length > 0) {
      const hasUpdate = prodList.some((p) => p.action === 'update');
      const specs = prodList.map((p) => formatBatchPkgSpec(mgr, p.name, p.version, p.action));
      steps.push(['install', ...(hasUpdate ? ['--upgrade'] : []), ...specs]);
    }
    return { steps, prodCount: prodList.length, devCount: 0 };
  }

  const buildScopedStep = (list: NormalizedBatchPackage[], isDevGroup: boolean): string[] | null => {
    if (list.length === 0) return null;
    const specs = list.map((p) => formatBatchPkgSpec(mgr, p.name, p.version, p.action));
    switch (mgr) {
      case 'npm':
        return ['install', ...(isDevGroup ? ['-D'] : []), ...specs];
      case 'pnpm':
      case 'yarn':
        return ['add', ...(isDevGroup ? ['-D'] : []), ...specs];
      case 'bun':
        return ['add', ...(isDevGroup ? ['-d'] : []), ...specs];
      case 'composer':
        return ['require', ...(isDevGroup ? ['--dev'] : []), ...specs];
      case 'uv':
      case 'cargo':
        return ['add', ...(isDevGroup ? ['--dev'] : []), ...specs];
      default:
        return null;
    }
  };

  const prodStep = buildScopedStep(prodList, false);
  if (prodStep) steps.push(prodStep);
  const devStep = buildScopedStep(devList, true);
  if (devStep) steps.push(devStep);

  return { steps, prodCount: prodList.length, devCount: devList.length };
}

/**
 * Erzeugt das Audit-Kommando fuer den Sicherheits-Check im Projektordner.
 */
export function buildDevAuditCommand(manager: string): DevAuditCommandResult {
  const mgr = String(manager || '')
    .trim()
    .toLowerCase();
  switch (mgr) {
    case 'npm':
      return { supported: true, args: ['audit', '--json'], canAutoFix: true };
    case 'pnpm':
      return { supported: true, args: ['audit', '--json'], canAutoFix: false };
    case 'yarn':
      return { supported: true, args: ['audit', '--json'], canAutoFix: false };
    case 'composer':
      return { supported: true, args: ['audit', '--format=json'], canAutoFix: true };
    default:
      return { supported: false, args: [], canAutoFix: false };
  }
}

/**
 * Erzeugt das sichere Fix-Kommando fuer gefundene Sicherheitsluecken.
 */
export function buildDevAuditFixCommand(
  manager: string,
  packageNames: readonly string[] = [],
  { force = false }: { force?: boolean } = {}
): DevAuditFixCommandResult {
  const mgr = String(manager || '')
    .trim()
    .toLowerCase();
  if (mgr === 'npm') {
    return { supported: true, args: force ? ['audit', 'fix', '--force'] : ['audit', 'fix'] };
  }
  if (mgr === 'pnpm') {
    return { supported: true, args: ['audit', '--fix'] };
  }
  if (mgr === 'composer') {
    const validPkgs = [
      ...new Set(
        (Array.isArray(packageNames) ? packageNames : [])
          .map((n) => String(n || '').trim())
          .filter((n) => isValidComposerPackageName(n))
      ),
    ];
    return {
      supported: true,
      args:
        validPkgs.length > 0
          ? ['update', ...validPkgs, '--with-all-dependencies']
          : ['update', '--with-all-dependencies'],
    };
  }
  return { supported: false, args: [] };
}

/**
 * Erzeugt projektweite Standard-Befehle je Oekosystem (`install`, `update-all`, `audit`, `audit-fix`).
 * Garantiert fuer Node und Composer, dass Lockfiles und `node_modules/` bzw. `vendor/` konsistent bleiben.
 */
export function buildDevProjectCommand(
  manager: string,
  action: DevProjectActionType,
  { hasRequirementsTxt = false, hasPyprojectToml = false, force = false }: DevProjectCommandOptions = {}
): DevProjectCommandResult {
  const mgr = String(manager || '')
    .trim()
    .toLowerCase();
  const unsupported = (
    noteKey: string,
    note: string,
    fallbackArgs: string[] = [],
    desc = ''
  ): DevProjectCommandResult => ({
    supported: false,
    action,
    manager: mgr,
    args: fallbackArgs,
    description: desc,
    mutates: false,
    supportsForce: false,
    noteKey,
    note,
  });

  if (!SUPPORTED_MANAGER_SET.has(mgr)) {
    return unsupported('dev.projectActions.unsupportedManager', `Unsupported package manager: "${mgr}".`);
  }

  if (action === 'install') {
    const syncCmd = buildDevSyncCommand(mgr, { hasRequirementsTxt, hasPyprojectToml });
    return {
      supported: true,
      action,
      manager: mgr,
      args: syncCmd.args,
      description: syncCmd.description,
      mutates: true,
      supportsForce: false,
      noteKey: '',
      note: '',
    };
  }

  if (action === 'update-all') {
    switch (mgr) {
      case 'npm':
        return {
          supported: true,
          action,
          manager: mgr,
          args: ['update'],
          description: 'npm update',
          mutates: true,
          supportsForce: false,
          noteKey: '',
          note: '',
        };
      case 'pnpm':
        return {
          supported: true,
          action,
          manager: mgr,
          args: ['update'],
          description: 'pnpm update',
          mutates: true,
          supportsForce: false,
          noteKey: '',
          note: '',
        };
      case 'yarn':
        return {
          supported: true,
          action,
          manager: mgr,
          args: ['upgrade'],
          description: 'yarn upgrade',
          mutates: true,
          supportsForce: false,
          noteKey: '',
          note: '',
        };
      case 'bun':
        return {
          supported: true,
          action,
          manager: mgr,
          args: ['update'],
          description: 'bun update',
          mutates: true,
          supportsForce: false,
          noteKey: '',
          note: '',
        };
      case 'composer':
        return {
          supported: true,
          action,
          manager: mgr,
          args: ['update'],
          description: 'composer update',
          mutates: true,
          supportsForce: false,
          noteKey: '',
          note: '',
        };
      case 'cargo':
        return {
          supported: true,
          action,
          manager: mgr,
          args: ['update'],
          description: 'cargo update',
          mutates: true,
          supportsForce: false,
          noteKey: '',
          note: '',
        };
      default:
        return unsupported(
          'dev.projectActions.updateAllUnsupported',
          `Bulk update-all is not supported for ${mgr}. Update individual packages instead.`
        );
    }
  }

  if (action === 'audit') {
    const auditCmd = buildDevAuditCommand(mgr);
    if (!auditCmd.supported) {
      return unsupported(
        'dev.projectActions.auditUnsupported',
        `Automated security audit is not supported for ${mgr}.`
      );
    }
    return {
      supported: true,
      action,
      manager: mgr,
      args: auditCmd.args,
      description: `${mgr} ${auditCmd.args.join(' ')}`,
      mutates: false,
      supportsForce: false,
      noteKey: '',
      note: '',
    };
  }

  if (action === 'audit-fix') {
    if (mgr === 'npm') {
      const args = force ? ['audit', 'fix', '--force'] : ['audit', 'fix'];
      return {
        supported: true,
        action,
        manager: mgr,
        args,
        description: `npm ${args.join(' ')}`,
        mutates: true,
        supportsForce: true,
        noteKey: '',
        note: '',
      };
    }
    if (mgr === 'pnpm') {
      return {
        supported: true,
        action,
        manager: mgr,
        args: ['audit', '--fix'],
        description: 'pnpm audit --fix',
        mutates: true,
        supportsForce: false,
        noteKey: '',
        note: '',
      };
    }
    if (mgr === 'composer') {
      return unsupported(
        'dev.projectActions.composerAuditFixNote',
        'Composer has no automatic audit --fix command. Run Audit and update affected packages via the Update flow.',
        ['audit'],
        'composer audit'
      );
    }
    return unsupported('dev.projectActions.auditFixUnsupported', `Automatic audit fix is not supported for ${mgr}.`);
  }

  return unsupported('dev.projectActions.unsupportedAction', `Unsupported project action: "${String(action)}".`);
}
