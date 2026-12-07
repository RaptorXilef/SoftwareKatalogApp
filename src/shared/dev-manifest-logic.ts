/**
 * Reine Manifest-Logik fuer DEV-Projekte (0 Node-/Electron-Imports, strict TS).
 * Behandelt `scripts` in `package.json` & `composer.json`, Post-Update-Pruef-Skripte,
 * sichere Ausführungsbefehle (`shell: false`), JSON-Formatierungserhalt sowie
 * `overrides` / `pnpm.overrides` / `resolutions` in `package.json`.
 */

import { isValidNpmPackageName } from './npm-parser.ts';

export type DevManifestEcosystem = 'node' | 'composer';
export type DevJsPackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';
export type DevOverrideField = 'overrides' | 'pnpm.overrides' | 'resolutions';
type DevScriptValueKind = 'string' | 'array' | 'complex';
export type DevQuickCheckCategory = 'typecheck' | 'lint' | 'analyse' | 'test' | 'build' | 'check';

export interface JsonFormatInfo {
  indent: string | number;
  eol: '\r\n' | '\n';
  trailingNewline: boolean;
  hasBom: boolean;
}

export interface DevManifestScriptEntry {
  ecosystem: DevManifestEcosystem;
  manager: string;
  name: string;
  command: string;
  commands: string[];
  kind: DevScriptValueKind;
  editable: boolean;
  runnable: boolean;
  isEventHook: boolean;
  isQuickCheck: boolean;
  quickCheckCategory: DevQuickCheckCategory | null;
}

export interface DevOverrideEntry {
  selector: string;
  value: string;
}

interface DevPreservedNestedOverride {
  selector: string;
  rawJson: string;
}

export interface DevPackageOverridesSnapshot {
  field: DevOverrideField;
  jsManager: DevJsPackageManager;
  entries: DevOverrideEntry[];
  preservedNested: DevPreservedNestedOverride[];
  otherPopulatedFields: DevOverrideField[];
}

export interface DevManifestToolsSnapshot {
  jsManager: DevJsPackageManager | null;
  hasPackageJson: boolean;
  hasComposerJson: boolean;
  scripts: DevManifestScriptEntry[];
  quickCheckScripts: DevManifestScriptEntry[];
  overrides: DevPackageOverridesSnapshot | null;
  warnings: string[];
}

export type DevScriptValidationResult =
  | { valid: true; value: string }
  | { valid: false; errorKey: string; error: string };

export function isValidationFailure(
  res: DevScriptValidationResult
): res is { valid: false; errorKey: string; error: string } {
  return !res.valid;
}

export type DevScriptCommandBuildResult =
  | { valid: true; manager: string; args: string[]; description: string }
  | { valid: false; error: string };

export interface DevOverridesDryRunCommand {
  supported: boolean;
  manager: string;
  args: string[];
  description: string;
  noteKey: string;
}

export type DevManifestMutationResult =
  | { ok: true; nextObject: Record<string, unknown> }
  | { ok: false; error: string };

const MAX_SCRIPT_NAME_LENGTH = 120;
const MAX_SCRIPT_COMMAND_LENGTH = 2000;
const MAX_OVERRIDE_SELECTOR_LENGTH = 240;
const MAX_OVERRIDE_VALUE_LENGTH = 240;

const JS_MANAGERS: readonly DevJsPackageManager[] = Object.freeze(['npm', 'pnpm', 'yarn', 'bun']);

const COMPOSER_EVENT_HOOKS: ReadonlySet<string> = new Set<string>([
  'pre-install-cmd',
  'post-install-cmd',
  'pre-update-cmd',
  'post-update-cmd',
  'pre-status-cmd',
  'post-status-cmd',
  'pre-archive-cmd',
  'post-archive-cmd',
  'pre-autoload-dump',
  'post-autoload-dump',
  'post-root-package-install',
  'post-create-project-cmd',
  'pre-operations-exec',
  'pre-package-install',
  'post-package-install',
  'pre-package-update',
  'post-package-update',
  'pre-package-uninstall',
  'post-package-uninstall',
  'pre-file-download',
  'post-file-download',
  'pre-command-run',
  'pre-pool-create',
]);

const QUICK_CHECK_ORDER: Readonly<Record<DevQuickCheckCategory, number>> = Object.freeze({
  typecheck: 1,
  lint: 2,
  analyse: 3,
  test: 4,
  build: 5,
  check: 6,
});

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasControlChars(str: string): boolean {
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function stripBom(raw: string): string {
  return raw.startsWith('\uFEFF') ? raw.slice(1) : raw;
}

/**
 * Normalisiert einen erkannten JS-Paketmanager auf `'npm' | 'pnpm' | 'yarn' | 'bun'`.
 */
export function normalizeJsPackageManager(manager: unknown): DevJsPackageManager {
  const clean = String(manager || '')
    .trim()
    .toLowerCase();
  if (JS_MANAGERS.includes(clean as DevJsPackageManager)) {
    return clean as DevJsPackageManager;
  }
  return 'npm';
}

/**
 * Erkennt Einrueckung (2/4 Spaces oder Tab), Zeilenende (CRLF/LF), abschliessenden Umbruch und BOM.
 */
export function detectJsonFormat(rawText: string): JsonFormatInfo {
  const source = typeof rawText === 'string' ? rawText : '';
  const hasBom = source.startsWith('\uFEFF');
  const body = stripBom(source);
  const eol: '\r\n' | '\n' = body.includes('\r\n') ? '\r\n' : '\n';
  const trailingNewline = body.length === 0 ? true : body.endsWith('\n');

  let indent: string | number = 2;
  const lines = body.split(/\r?\n/);
  for (const line of lines) {
    if (!line?.trim()) continue;
    const match = line.match(/^([ \t]+)\S/);
    if (match) {
      const ws = match[1];
      if (ws.startsWith('\t')) {
        indent = '\t';
      } else {
        indent = Math.min(8, Math.max(1, ws.length));
      }
      break;
    }
  }

  return { indent, eol, trailingNewline, hasBom };
}

/**
 * Serialisiert ein JSON-Objekt unter Erhalt der erkannten Einrueckung, Zeilenenden und BOM.
 */
export function formatJsonPreservingStyle(obj: Record<string, unknown>, format: JsonFormatInfo): string {
  const serialized = JSON.stringify(obj, null, format.indent);
  const withEol = format.eol === '\r\n' ? serialized.replace(/\n/g, '\r\n') : serialized;
  const withNewline = format.trailingNewline ? `${withEol}${format.eol}` : withEol;
  return format.hasBom ? `\uFEFF${withNewline}` : withNewline;
}

/**
 * Validiert einen Script-Namen fuer `package.json` oder `composer.json`.
 * Verbietet leere Namen, Steuerzeichen, Whitespace und fuehrendes `-` (CLI-Flag-Schutz).
 */
export function validateDevScriptName(rawName: unknown): DevScriptValidationResult {
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  if (!name) {
    return { valid: false, errorKey: 'dev.manifest.errScriptNameEmpty', error: 'Script name must not be empty.' };
  }
  if (name.length > MAX_SCRIPT_NAME_LENGTH) {
    return {
      valid: false,
      errorKey: 'dev.manifest.errScriptNameTooLong',
      error: `Script name exceeds ${MAX_SCRIPT_NAME_LENGTH} characters.`,
    };
  }
  if (hasControlChars(name) || /\s/.test(name)) {
    return {
      valid: false,
      errorKey: 'dev.manifest.errScriptNameInvalid',
      error: 'Script name must not contain whitespace or control characters.',
    };
  }
  if (name.startsWith('-')) {
    return {
      valid: false,
      errorKey: 'dev.manifest.errScriptNameDash',
      error: 'Script name must not start with "-".',
    };
  }
  if (name === '__proto__' || name === 'constructor' || name === 'prototype') {
    return {
      valid: false,
      errorKey: 'dev.manifest.errScriptNameInvalid',
      error: 'Reserved script name is not allowed.',
    };
  }
  return { valid: true, value: name };
}

/**
 * Validiert ein Script-Kommando (nicht leer, keine Steuerzeichen/Zeilenumbrueche).
 */
export function validateDevScriptCommand(rawCommand: unknown): DevScriptValidationResult {
  const command = typeof rawCommand === 'string' ? rawCommand.trim() : '';
  if (!command) {
    return {
      valid: false,
      errorKey: 'dev.manifest.errScriptCommandEmpty',
      error: 'Script command must not be empty.',
    };
  }
  if (command.length > MAX_SCRIPT_COMMAND_LENGTH) {
    return {
      valid: false,
      errorKey: 'dev.manifest.errScriptCommandTooLong',
      error: `Script command exceeds ${MAX_SCRIPT_COMMAND_LENGTH} characters.`,
    };
  }
  if (hasControlChars(command)) {
    return {
      valid: false,
      errorKey: 'dev.manifest.errScriptCommandInvalid',
      error: 'Script command must not contain control characters or line breaks.',
    };
  }
  return { valid: true, value: command };
}

/**
 * Klassifiziert typische Post-Update-Pruef-Skripte (build, typecheck, test, lint, phpstan, psalm, cs-check ...).
 */
export function classifyQuickCheckScript(scriptName: string): DevQuickCheckCategory | null {
  const clean = String(scriptName || '')
    .trim()
    .toLowerCase();
  if (!clean) return null;

  if (clean === 'typecheck' || clean === 'type-check' || clean === 'tsc' || /^type[-:_]?check(?::|$)/.test(clean)) {
    return 'typecheck';
  }
  if (
    clean === 'lint' ||
    clean === 'chk:biome' ||
    clean === 'biome' ||
    clean === 'eslint' ||
    clean === 'cs-check' ||
    clean === 'cs:check' ||
    clean === 'phpcs' ||
    /^lint(?::|$)/.test(clean)
  ) {
    return 'lint';
  }
  if (
    clean === 'phpstan' ||
    clean === 'psalm' ||
    clean === 'analyse' ||
    clean === 'analyze' ||
    clean === 'static-analysis' ||
    /^phpstan(?::|$)/.test(clean) ||
    /^psalm(?::|$)/.test(clean)
  ) {
    return 'analyse';
  }
  if (
    clean === 'test' ||
    clean === 'tests' ||
    clean === 'phpunit' ||
    clean === 'test:unit' ||
    clean === 'test:ci' ||
    /^test(?::unit|:ci|:run)?$/.test(clean)
  ) {
    return 'test';
  }
  if (
    clean === 'build' ||
    clean === 'build:vite' ||
    clean === 'compile' ||
    clean === 'bundle' ||
    /^build(?::vite|:app|:prod)?$/.test(clean)
  ) {
    return 'build';
  }
  if (clean === 'check' || clean === 'verify' || clean === 'qa' || clean === 'ci') {
    return 'check';
  }

  return null;
}

/**
 * Liest `scripts` aus `package.json`.
 */
export function parsePackageJsonScripts(rawText: string, jsManager: unknown = 'npm'): DevManifestScriptEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBom(String(rawText || '')));
  } catch {
    return [];
  }
  if (!isPlainObject(parsed) || !isPlainObject(parsed.scripts)) {
    return [];
  }

  const mgr = normalizeJsPackageManager(jsManager);
  const out: DevManifestScriptEntry[] = [];

  for (const [rawKey, rawVal] of Object.entries(parsed.scripts)) {
    const nameCheck = validateDevScriptName(rawKey);
    if (!nameCheck.valid) continue;

    if (typeof rawVal === 'string') {
      const cmd = rawVal.trim();
      const quickCat = classifyQuickCheckScript(nameCheck.value);
      out.push({
        ecosystem: 'node',
        manager: mgr,
        name: nameCheck.value,
        command: cmd,
        commands: cmd ? [cmd] : [],
        kind: 'string',
        editable: true,
        runnable: cmd.length > 0,
        isEventHook: false,
        isQuickCheck: quickCat !== null,
        quickCheckCategory: quickCat,
      });
    } else {
      const serialized = JSON.stringify(rawVal);
      out.push({
        ecosystem: 'node',
        manager: mgr,
        name: nameCheck.value,
        command: serialized || '',
        commands: serialized ? [serialized] : [],
        kind: 'complex',
        editable: false,
        runnable: false,
        isEventHook: false,
        isQuickCheck: false,
        quickCheckCategory: null,
      });
    }
  }

  return out;
}

/**
 * Liest `scripts` aus `composer.json` inkl. sicherem Schutz fuer String-Arrays und komplexe Event-Hooks.
 */
export function parseComposerJsonScripts(rawText: string): DevManifestScriptEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBom(String(rawText || '')));
  } catch {
    return [];
  }
  if (!isPlainObject(parsed) || !isPlainObject(parsed.scripts)) {
    return [];
  }

  const out: DevManifestScriptEntry[] = [];

  for (const [rawKey, rawVal] of Object.entries(parsed.scripts)) {
    const nameCheck = validateDevScriptName(rawKey);
    if (!nameCheck.valid) continue;

    const isEventHook = COMPOSER_EVENT_HOOKS.has(nameCheck.value.toLowerCase());
    const quickCat = isEventHook ? null : classifyQuickCheckScript(nameCheck.value);

    if (typeof rawVal === 'string') {
      const cmd = rawVal.trim();
      out.push({
        ecosystem: 'composer',
        manager: 'composer',
        name: nameCheck.value,
        command: cmd,
        commands: cmd ? [cmd] : [],
        kind: 'string',
        editable: true,
        runnable: cmd.length > 0,
        isEventHook,
        isQuickCheck: quickCat !== null,
        quickCheckCategory: quickCat,
      });
    } else if (Array.isArray(rawVal)) {
      const allStrings = rawVal.every((item) => typeof item === 'string');
      if (allStrings) {
        const commands = rawVal.map((item) => String(item).trim()).filter(Boolean);
        out.push({
          ecosystem: 'composer',
          manager: 'composer',
          name: nameCheck.value,
          command: commands.join(' && '),
          commands,
          kind: 'array',
          editable: false,
          runnable: commands.length > 0,
          isEventHook,
          isQuickCheck: quickCat !== null && commands.length > 0,
          quickCheckCategory: commands.length > 0 ? quickCat : null,
        });
      } else {
        const serialized = JSON.stringify(rawVal);
        out.push({
          ecosystem: 'composer',
          manager: 'composer',
          name: nameCheck.value,
          command: serialized || '',
          commands: serialized ? [serialized] : [],
          kind: 'complex',
          editable: false,
          runnable: false,
          isEventHook,
          isQuickCheck: false,
          quickCheckCategory: null,
        });
      }
    } else {
      const serialized = JSON.stringify(rawVal);
      out.push({
        ecosystem: 'composer',
        manager: 'composer',
        name: nameCheck.value,
        command: serialized || '',
        commands: serialized ? [serialized] : [],
        kind: 'complex',
        editable: false,
        runnable: false,
        isEventHook,
        isQuickCheck: false,
        quickCheckCategory: null,
      });
    }
  }

  return out;
}

/**
 * Waehlt und sortiert hervorgehobene Post-Update-Pruef-Skripte deterministisch.
 */
export function selectQuickCheckScripts(scripts: readonly DevManifestScriptEntry[]): DevManifestScriptEntry[] {
  return scripts
    .filter((s) => s.isQuickCheck && s.runnable && s.quickCheckCategory !== null)
    .sort((a, b) => {
      const rankA = a.quickCheckCategory ? QUICK_CHECK_ORDER[a.quickCheckCategory] : 99;
      const rankB = b.quickCheckCategory ? QUICK_CHECK_ORDER[b.quickCheckCategory] : 99;
      if (rankA !== rankB) return rankA - rankB;
      if (a.ecosystem !== b.ecosystem) return a.ecosystem.localeCompare(b.ecosystem);
      return a.name.localeCompare(b.name);
    });
}

/**
 * Erzeugt ein sicheres CLI-Argument-Array (`shell: false`) fuer ein im Manifest vorhandenes Script.
 */
export function buildDevScriptRunCommand(params: {
  ecosystem: DevManifestEcosystem;
  manager: string;
  scriptName: string;
  availableScripts: readonly string[];
}): DevScriptCommandBuildResult {
  const nameCheck = validateDevScriptName(params.scriptName);
  if (isValidationFailure(nameCheck)) {
    return { valid: false, error: nameCheck.error };
  }

  const allowSet = new Set(params.availableScripts);
  if (!allowSet.has(nameCheck.value)) {
    return { valid: false, error: `Script "${nameCheck.value}" does not exist in the manifest.` };
  }

  if (params.ecosystem === 'composer') {
    const args = ['run-script', nameCheck.value];
    return {
      valid: true,
      manager: 'composer',
      args,
      description: `composer ${args.join(' ')}`,
    };
  }

  const mgr = normalizeJsPackageManager(params.manager);
  const args = ['run', nameCheck.value];
  return {
    valid: true,
    manager: mgr,
    args,
    description: `${mgr} ${args.join(' ')}`,
  };
}

/**
 * Wendet eine Script-Aenderung (`save` oder `delete`) sicher auf ein Manifest-Objekt an.
 * Komplexe Array-/Objekt-Skripte (z. B. Composer Event-Hooks) werden niemals still ueberschrieben.
 */
export function applyScriptMutationToManifest(
  rawObj: Record<string, unknown>,
  params: { action: 'save'; name: string; previousName?: string; command: string } | { action: 'delete'; name: string }
): DevManifestMutationResult {
  const nameCheck = validateDevScriptName(params.name);
  if (isValidationFailure(nameCheck)) {
    return { ok: false, error: nameCheck.error };
  }

  const existingScripts = isPlainObject(rawObj.scripts) ? { ...rawObj.scripts } : {};

  if (params.action === 'delete') {
    if (!Object.hasOwn(existingScripts, nameCheck.value)) {
      return { ok: false, error: `Script "${nameCheck.value}" was not found.` };
    }
    delete existingScripts[nameCheck.value];
    const nextObject: Record<string, unknown> = { ...rawObj };
    if (Object.keys(existingScripts).length === 0) {
      delete nextObject.scripts;
    } else {
      nextObject.scripts = existingScripts;
    }
    return { ok: true, nextObject };
  }

  const cmdCheck = validateDevScriptCommand(params.command);
  if (isValidationFailure(cmdCheck)) {
    return { ok: false, error: cmdCheck.error };
  }

  const prevClean = typeof params.previousName === 'string' ? params.previousName.trim() : '';
  const isRename = Boolean(prevClean && prevClean !== nameCheck.value);

  if (isRename && Object.hasOwn(existingScripts, nameCheck.value)) {
    return { ok: false, error: `A script named "${nameCheck.value}" already exists.` };
  }

  if (prevClean && Object.hasOwn(existingScripts, prevClean) && typeof existingScripts[prevClean] !== 'string') {
    return {
      ok: false,
      error: `Script "${prevClean}" uses a complex array/object definition and is protected from plain-text edits.`,
    };
  }

  if (
    !prevClean &&
    Object.hasOwn(existingScripts, nameCheck.value) &&
    typeof existingScripts[nameCheck.value] !== 'string'
  ) {
    return {
      ok: false,
      error: `Script "${nameCheck.value}" uses a complex array/object definition and cannot be overwritten.`,
    };
  }

  const rebuiltScripts: Record<string, unknown> = {};
  if (isRename && Object.hasOwn(existingScripts, prevClean)) {
    for (const [k, v] of Object.entries(existingScripts)) {
      if (k === prevClean) {
        rebuiltScripts[nameCheck.value] = cmdCheck.value;
      } else {
        rebuiltScripts[k] = v;
      }
    }
  } else {
    Object.assign(rebuiltScripts, existingScripts);
    rebuiltScripts[nameCheck.value] = cmdCheck.value;
  }

  return {
    ok: true,
    nextObject: {
      ...rawObj,
      scripts: rebuiltScripts,
    },
  };
}

/**
 * Liefert das Standard-Override-Feld fuer den erkannten JS-Paketmanager.
 */
export function getDefaultOverrideFieldForManager(jsManager: unknown): DevOverrideField {
  const mgr = normalizeJsPackageManager(jsManager);
  if (mgr === 'pnpm') return 'pnpm.overrides';
  if (mgr === 'yarn') return 'resolutions';
  return 'overrides';
}

/**
 * Validiert ein Override-Feld (`overrides` | `pnpm.overrides` | `resolutions`).
 */
export function isValidOverrideField(field: unknown): field is DevOverrideField {
  return field === 'overrides' || field === 'pnpm.overrides' || field === 'resolutions';
}

function isValidOverrideSegment(segment: string): boolean {
  if (!segment) return false;
  if (segment === '**' || segment === '*') return true;

  // Optionales Versions-Suffix nach erstem (oder bei @scope/pkg zweitem) `@`
  let pkgPart = segment;
  let verPart = '';
  const searchStart = segment.startsWith('@') ? segment.indexOf('/') + 1 : 0;
  if (segment.startsWith('@') && searchStart <= 1) return false;
  const atIdx = segment.indexOf('@', searchStart);
  if (atIdx !== -1) {
    pkgPart = segment.slice(0, atIdx);
    verPart = segment.slice(atIdx + 1);
    if (!verPart || hasControlChars(verPart) || /\s/.test(verPart)) return false;
    if (!/^[A-Za-z0-9._^~><=|*+-]+$/.test(verPart)) return false;
  }

  if (pkgPart === '**' || pkgPart === '*') return true;
  return isValidNpmPackageName(pkgPart);
}

/**
 * Validiert einen Paket-/Selektor-Key fuer `overrides`, `pnpm.overrides` oder `resolutions`
 * (z. B. `lodash`, `@scope/pkg`, `foo@1.x>bar` oder Yarn-Glob-Selektoren).
 */
export function validateOverrideSelector(rawSelector: unknown): DevScriptValidationResult {
  const selector = typeof rawSelector === 'string' ? rawSelector.trim() : '';
  if (!selector) {
    return {
      valid: false,
      errorKey: 'dev.manifest.errOverrideSelectorEmpty',
      error: 'Package selector must not be empty.',
    };
  }
  if (selector.length > MAX_OVERRIDE_SELECTOR_LENGTH) {
    return {
      valid: false,
      errorKey: 'dev.manifest.errOverrideSelectorInvalid',
      error: 'Package selector is too long.',
    };
  }
  if (hasControlChars(selector) || /\s/.test(selector)) {
    return {
      valid: false,
      errorKey: 'dev.manifest.errOverrideSelectorInvalid',
      error: 'Package selector must not contain whitespace or control characters.',
    };
  }
  if (selector === '__proto__' || selector === 'constructor' || selector === 'prototype') {
    return {
      valid: false,
      errorKey: 'dev.manifest.errOverrideSelectorInvalid',
      error: 'Invalid package selector.',
    };
  }

  // Unterstuetzt npm/pnpm (`foo@1.x>bar`) sowie Yarn-Resolutions (`foo/bar` oder `**/bar`)
  const parts = selector.includes('>')
    ? selector.split('>')
    : selector.startsWith('**/')
      ? ['**', selector.slice(3)]
      : [selector];

  for (const part of parts) {
    if (!isValidOverrideSegment(part)) {
      return {
        valid: false,
        errorKey: 'dev.manifest.errOverrideSelectorInvalid',
        error: `Invalid package selector: "${selector}".`,
      };
    }
  }

  return { valid: true, value: selector };
}

/**
 * Validiert einen Versions- oder Referenz-Wert fuer Overrides (z. B. `^4.17.21`, `1.2.3`, `$react`, `npm:pkg@^1.0.0`).
 */
export function validateOverrideValue(rawValue: unknown): DevScriptValidationResult {
  const value = typeof rawValue === 'string' ? rawValue.trim() : '';
  if (!value) {
    return {
      valid: false,
      errorKey: 'dev.manifest.errOverrideValueEmpty',
      error: 'Override version or reference must not be empty.',
    };
  }
  if (value.length > MAX_OVERRIDE_VALUE_LENGTH) {
    return {
      valid: false,
      errorKey: 'dev.manifest.errOverrideValueInvalid',
      error: 'Override version string is too long.',
    };
  }
  if (hasControlChars(value)) {
    return {
      valid: false,
      errorKey: 'dev.manifest.errOverrideValueInvalid',
      error: 'Override version must not contain control characters.',
    };
  }

  // Referenz auf direkte Abhaengigkeit: `$react` oder `$@scope/pkg`
  if (value.startsWith('$')) {
    const refPkg = value.slice(1);
    if (!isValidNpmPackageName(refPkg)) {
      return {
        valid: false,
        errorKey: 'dev.manifest.errOverrideValueInvalid',
        error: `Invalid package reference: "${value}".`,
      };
    }
    return { valid: true, value };
  }

  // npm-Alias: `npm:other-pkg@^1.2.3`
  if (value.startsWith('npm:')) {
    const aliasRest = value.slice(4);
    if (!aliasRest || !isValidOverrideSegment(aliasRest)) {
      return {
        valid: false,
        errorKey: 'dev.manifest.errOverrideValueInvalid',
        error: `Invalid npm alias override: "${value}".`,
      };
    }
    return { valid: true, value };
  }

  // SemVer-Range, exakte Version, Tag (`latest`) oder `-` (pnpm remove)
  if (!/^[A-Za-z0-9._^~><=|*+ -]+$/.test(value)) {
    return {
      valid: false,
      errorKey: 'dev.manifest.errOverrideValueInvalid',
      error: `Invalid override version specification: "${value}".`,
    };
  }

  return { valid: true, value };
}

function readRawOverrideMap(parsed: Record<string, unknown>, field: DevOverrideField): Record<string, unknown> | null {
  if (field === 'overrides') {
    return isPlainObject(parsed.overrides) ? parsed.overrides : null;
  }
  if (field === 'resolutions') {
    return isPlainObject(parsed.resolutions) ? parsed.resolutions : null;
  }
  if (field === 'pnpm.overrides') {
    return isPlainObject(parsed.pnpm) && isPlainObject(parsed.pnpm.overrides) ? parsed.pnpm.overrides : null;
  }
  return null;
}

/**
 * Parst `overrides` / `pnpm.overrides` / `resolutions` aus `package.json`.
 * Trennt editierbare flache String-Regeln von verschachtelten Objekten (die geschuetzt/read-only bleiben).
 */
export function parsePackageJsonOverrides(
  rawText: string,
  jsManager: unknown = 'npm',
  explicitField?: DevOverrideField
): DevPackageOverridesSnapshot {
  const mgr = normalizeJsPackageManager(jsManager);
  const field =
    explicitField && isValidOverrideField(explicitField) ? explicitField : getDefaultOverrideFieldForManager(mgr);

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBom(String(rawText || '')));
  } catch {
    return { field, jsManager: mgr, entries: [], preservedNested: [], otherPopulatedFields: [] };
  }

  if (!isPlainObject(parsed)) {
    return { field, jsManager: mgr, entries: [], preservedNested: [], otherPopulatedFields: [] };
  }

  const allFields: readonly DevOverrideField[] = ['overrides', 'pnpm.overrides', 'resolutions'];
  const otherPopulatedFields: DevOverrideField[] = [];
  for (const candidate of allFields) {
    if (candidate === field) continue;
    const map = readRawOverrideMap(parsed, candidate);
    if (map && Object.keys(map).length > 0) {
      otherPopulatedFields.push(candidate);
    }
  }

  const rawMap = readRawOverrideMap(parsed, field);
  const entries: DevOverrideEntry[] = [];
  const preservedNested: DevPreservedNestedOverride[] = [];

  if (rawMap) {
    for (const [key, val] of Object.entries(rawMap)) {
      if (typeof val === 'string') {
        entries.push({ selector: key, value: val });
      } else {
        preservedNested.push({
          selector: key,
          rawJson: JSON.stringify(val, null, 2) || String(val),
        });
      }
    }
  }

  return {
    field,
    jsManager: mgr,
    entries,
    preservedNested,
    otherPopulatedFields,
  };
}

/**
 * Aktualisiert `overrides` / `pnpm.overrides` / `resolutions` in einem `package.json`-Objekt.
 * Bestehende verschachtelte Override-Objekte bleiben dabei unveraendert erhalten.
 * Ist das Zielfeld komplett leer (weder flache noch verschachtelte Eintraege), wird das Feld sauber entfernt.
 */
export function applyOverridesMutationToPackageJson(
  rawObj: Record<string, unknown>,
  params: { field: DevOverrideField; entries: readonly DevOverrideEntry[] }
): DevManifestMutationResult {
  if (!isValidOverrideField(params.field)) {
    return { ok: false, error: `Unsupported override field: "${String(params.field)}".` };
  }

  const existingMap = readRawOverrideMap(rawObj, params.field) || {};
  const preservedNestedEntries: Array<[string, unknown]> = [];
  const preservedNestedKeys = new Set<string>();

  for (const [k, v] of Object.entries(existingMap)) {
    if (typeof v !== 'string') {
      preservedNestedEntries.push([k, v]);
      preservedNestedKeys.add(k);
    }
  }

  const nextMap: Record<string, unknown> = {};
  const seenFlat = new Set<string>();

  for (const item of Array.isArray(params.entries) ? params.entries : []) {
    const selCheck = validateOverrideSelector(item?.selector);
    if (isValidationFailure(selCheck)) {
      return { ok: false, error: selCheck.error };
    }
    const valCheck = validateOverrideValue(item?.value);
    if (isValidationFailure(valCheck)) {
      return { ok: false, error: valCheck.error };
    }
    if (preservedNestedKeys.has(selCheck.value)) {
      return {
        ok: false,
        error: `Selector "${selCheck.value}" already exists as a nested override object and is protected.`,
      };
    }
    if (seenFlat.has(selCheck.value)) {
      return { ok: false, error: `Duplicate override selector: "${selCheck.value}".` };
    }
    seenFlat.add(selCheck.value);
    nextMap[selCheck.value] = valCheck.value;
  }

  // Bestehende verschachtelte Eintraege sicher erhalten
  for (const [k, v] of preservedNestedEntries) {
    nextMap[k] = v;
  }

  const nextObject: Record<string, unknown> = { ...rawObj };
  const hasAnyEntries = Object.keys(nextMap).length > 0;

  if (params.field === 'overrides') {
    if (hasAnyEntries) {
      nextObject.overrides = nextMap;
    } else {
      delete nextObject.overrides;
    }
  } else if (params.field === 'resolutions') {
    if (hasAnyEntries) {
      nextObject.resolutions = nextMap;
    } else {
      delete nextObject.resolutions;
    }
  } else if (params.field === 'pnpm.overrides') {
    const prevPnpm = isPlainObject(rawObj.pnpm) ? { ...rawObj.pnpm } : {};
    if (hasAnyEntries) {
      prevPnpm.overrides = nextMap;
      nextObject.pnpm = prevPnpm;
    } else {
      delete prevPnpm.overrides;
      if (Object.keys(prevPnpm).length === 0) {
        delete nextObject.pnpm;
      } else {
        nextObject.pnpm = prevPnpm;
      }
    }
  }

  return { ok: true, nextObject };
}

/**
 * Baut den nicht-schreibenden Dry-Run-Sync-Befehl zum Pruefen gespeicherter Overrides.
 */
export function buildOverridesDryRunCommand(jsManager: unknown): DevOverridesDryRunCommand {
  const mgr = normalizeJsPackageManager(jsManager);
  if (mgr === 'npm') {
    return {
      supported: true,
      manager: 'npm',
      args: ['install', '--dry-run'],
      description: 'npm install --dry-run',
      noteKey: '',
    };
  }
  if (mgr === 'pnpm') {
    return {
      supported: true,
      manager: 'pnpm',
      args: ['install', '--dry-run'],
      description: 'pnpm install --dry-run',
      noteKey: '',
    };
  }
  if (mgr === 'bun') {
    return {
      supported: true,
      manager: 'bun',
      args: ['install', '--dry-run'],
      description: 'bun install --dry-run',
      noteKey: '',
    };
  }
  return {
    supported: false,
    manager: 'yarn',
    args: [],
    description: '',
    noteKey: 'dev.manifest.overridesDryRunYarnUnsupported',
  };
}
