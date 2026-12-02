/**
 * Schema-Versionierung und strikte Laufzeit-Validierung fuer JSON-Dateien
 * und externe CLI-/Registry-Ausgaben an den Systemgrenzen.
 * Defekte oder unerwartete Felder fallen kontrolliert auf sichere Defaults zurueck,
 * statt tief in der App TypeErrors auszuloesen.
 */

export const SCHEMA_VERSIONS = Object.freeze({
  config: 1,
  state: 1,
  catalog: 1,
  meta: 1,
  bundles: 1,
  installedSnapshot: 1,
});

/**
 * @param {unknown} value
 * @returns {value is Record<string, any>}
 */
function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * @param {unknown} value
 * @param {string} fallback
 * @returns {string}
 */
function asString(value, fallback = '') {
  return typeof value === 'string' ? value : fallback;
}

/**
 * @param {unknown} value
 * @param {boolean} fallback
 * @returns {boolean}
 */
function asBoolean(value, fallback = false) {
  return typeof value === 'boolean' ? value : fallback;
}

/**
 * @param {unknown} value
 * @param {number} fallback
 * @param {{ min?: number, max?: number, integer?: boolean }} [opts]
 * @returns {number}
 */
function asNumber(value, fallback, { min = -Infinity, max = Infinity, integer = false } = {}) {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  const clamped = Math.min(max, Math.max(min, num));
  return integer ? Math.trunc(clamped) : clamped;
}

/**
 * @param {unknown} value
 * @returns {string[]}
 */
function asStringArray(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((entry) => typeof entry === 'string' && entry.trim().length > 0);
}

/**
 * @param {unknown} value
 * @returns {Record<string, string>}
 */
function asStringMap(value) {
  if (!isPlainObject(value)) return {};
  /** @type {Record<string, string>} */
  const out = {};
  for (const [key, val] of Object.entries(value)) {
    if (typeof key === 'string' && key && (typeof val === 'string' || typeof val === 'number')) {
      out[key] = String(val);
    }
  }
  return out;
}

/**
 * @param {unknown} value
 * @returns {Record<string, string>}
 */
function sanitizeFileHashes(value) {
  if (!isPlainObject(value)) return {};
  /** @type {Record<string, string>} */
  const out = {};
  for (const [fileName, hash] of Object.entries(value)) {
    if (typeof fileName !== 'string' || !fileName.trim()) continue;
    const cleanHash = typeof hash === 'string' ? hash.trim().toLowerCase() : '';
    if (/^[a-f0-9]{64}$/.test(cleanHash)) {
      out[fileName] = cleanHash;
    }
  }
  return out;
}

/**
 * @param {unknown} rawVersion
 * @param {number} currentVersion
 * @param {string} label
 * @param {string[]} warnings
 * @returns {{ migrated: boolean, schemaVersion: number }}
 */
function checkSchemaVersion(rawVersion, currentVersion, label, warnings) {
  if (rawVersion === undefined || rawVersion === null) {
    return { migrated: true, schemaVersion: currentVersion };
  }
  const parsed = Number(rawVersion);
  if (!Number.isInteger(parsed) || parsed < 1) {
    warnings.push(`${label}: invalid schemaVersion (${String(rawVersion)}), reset to ${currentVersion}`);
    return { migrated: true, schemaVersion: currentVersion };
  }
  if (parsed < currentVersion) {
    return { migrated: true, schemaVersion: currentVersion };
  }
  if (parsed > currentVersion) {
    warnings.push(`${label}: newer schemaVersion (${parsed} > ${currentVersion}), keeping compatible fields`);
  }
  return { migrated: false, schemaVersion: currentVersion };
}

/**
 * Validiert `config.json` gegen das aktuelle Schema und faellt bei defekten Feldern auf `defaults` zurueck.
 * @param {unknown} raw
 * @param {Record<string, any>} [defaults]
 * @returns {{ data: Record<string, any>, warnings: string[], migrated: boolean, valid: boolean }}
 */
export function validateConfigJson(raw, defaults = {}) {
  /** @type {string[]} */
  const warnings = [];
  if (!isPlainObject(raw)) {
    warnings.push('config.json: root must be a JSON object, falling back to defaults');
    return {
      data: { schemaVersion: SCHEMA_VERSIONS.config, ...defaults },
      warnings,
      migrated: true,
      valid: false,
    };
  }

  const versionInfo = checkSchemaVersion(raw.schemaVersion, SCHEMA_VERSIONS.config, 'config.json', warnings);
  /** @type {Record<string, any>} */
  const out = { ...defaults, ...raw, schemaVersion: versionInfo.schemaVersion };

  const stringFields = [
    'targetPath',
    'jsonPath',
    'customScriptPath',
    'archiveSaveMode',
    'startTab',
    'catalogViewMode',
    'language',
    'multiProviderStrategy',
    'theme',
  ];
  for (const field of stringFields) {
    if (raw[field] !== undefined && typeof raw[field] !== 'string') {
      warnings.push(`config.json: field "${field}" must be a string, reset to default`);
      out[field] = defaults[field] ?? '';
    }
  }

  const boolFields = [
    'scanNested',
    'silentInstall',
    'showDevTab',
    'strictOriginLock',
    'backgroundCheckEnabled',
    'backgroundCheckOnStartup',
    'backgroundNotifyUpdates',
    'minimizeToTray',
    'startWithWindows',
    'startMinimized',
    'autoUpdateEnabled',
    'autoUpdatePaused',
  ];
  for (const field of boolFields) {
    if (raw[field] !== undefined && typeof raw[field] !== 'boolean') {
      warnings.push(`config.json: field "${field}" must be a boolean, reset to default`);
      out[field] = Boolean(defaults[field]);
    }
  }

  if (raw.nestedDepth !== undefined) {
    const val = asNumber(raw.nestedDepth, Number(defaults.nestedDepth ?? 1), { min: 0, max: 10, integer: true });
    if (typeof raw.nestedDepth !== 'number' || !Number.isFinite(raw.nestedDepth)) {
      warnings.push('config.json: field "nestedDepth" invalid, reset to safe number');
    }
    out.nestedDepth = val;
  }

  if (raw.versionCompareDepth !== undefined) {
    const val = asNumber(raw.versionCompareDepth, Number(defaults.versionCompareDepth ?? 3), {
      min: 1,
      max: 4,
      integer: true,
    });
    if (typeof raw.versionCompareDepth !== 'number' || !Number.isFinite(raw.versionCompareDepth)) {
      warnings.push('config.json: field "versionCompareDepth" invalid, reset to safe number');
    }
    out.versionCompareDepth = val;
  }

  if (raw.archivePaths !== undefined) {
    if (!Array.isArray(raw.archivePaths)) {
      warnings.push('config.json: field "archivePaths" must be an array, reset to default');
      out.archivePaths = Array.isArray(defaults.archivePaths) ? [...defaults.archivePaths] : [];
    } else {
      out.archivePaths = asStringArray(raw.archivePaths);
    }
  }

  if (raw.autoExtensions !== undefined) {
    if (!Array.isArray(raw.autoExtensions)) {
      warnings.push('config.json: field "autoExtensions" must be an array, reset to default');
      out.autoExtensions = Array.isArray(defaults.autoExtensions)
        ? [...defaults.autoExtensions]
        : ['.exe', '.msi', '.zip'];
    } else {
      out.autoExtensions = asStringArray(raw.autoExtensions);
    }
  }

  if (raw.enabledProviders !== undefined && !Array.isArray(raw.enabledProviders)) {
    warnings.push('config.json: field "enabledProviders" must be an array, reset to default');
    out.enabledProviders = Array.isArray(defaults.enabledProviders) ? [...defaults.enabledProviders] : [];
  }

  if (raw.providerPriority !== undefined && !Array.isArray(raw.providerPriority)) {
    warnings.push('config.json: field "providerPriority" must be an array, reset to default');
    out.providerPriority = Array.isArray(defaults.providerPriority) ? [...defaults.providerPriority] : [];
  }

  if (raw.providerSettings !== undefined && !isPlainObject(raw.providerSettings)) {
    warnings.push('config.json: field "providerSettings" must be an object, reset to default');
    out.providerSettings = isPlainObject(defaults.providerSettings) ? { ...defaults.providerSettings } : {};
  }

  if (raw.defaultSortModes !== undefined && !isPlainObject(raw.defaultSortModes)) {
    warnings.push('config.json: field "defaultSortModes" must be an object, reset to default');
    out.defaultSortModes = isPlainObject(defaults.defaultSortModes) ? { ...defaults.defaultSortModes } : {};
  }

  return {
    data: out,
    warnings,
    migrated: versionInfo.migrated,
    valid: true,
  };
}

/**
 * Validiert `state.json` (lokaler PC-State in userData).
 * @param {unknown} raw
 * @param {Record<string, any>} [defaults]
 * @returns {{ data: Record<string, any>, warnings: string[], migrated: boolean, valid: boolean }}
 */
export function validateStateJson(raw, defaults = {}) {
  /** @type {string[]} */
  const warnings = [];
  if (!isPlainObject(raw)) {
    warnings.push('state.json: root must be a JSON object, falling back to defaults');
    return {
      data: { schemaVersion: SCHEMA_VERSIONS.state, ...defaults },
      warnings,
      migrated: true,
      valid: false,
    };
  }

  const versionInfo = checkSchemaVersion(raw.schemaVersion, SCHEMA_VERSIONS.state, 'state.json', warnings);
  /** @type {Record<string, any>} */
  const out = { ...defaults, ...raw, schemaVersion: versionInfo.schemaVersion };

  if (raw.installedVersions !== undefined) {
    if (!isPlainObject(raw.installedVersions)) {
      warnings.push('state.json: field "installedVersions" must be an object, reset to {}');
      out.installedVersions = {};
    } else {
      out.installedVersions = asStringMap(raw.installedVersions);
    }
  }

  if (raw.notifiedUpdateVersions !== undefined) {
    if (!isPlainObject(raw.notifiedUpdateVersions)) {
      warnings.push('state.json: field "notifiedUpdateVersions" must be an object, reset to {}');
      out.notifiedUpdateVersions = {};
    } else {
      out.notifiedUpdateVersions = asStringMap(raw.notifiedUpdateVersions);
    }
  }

  if (raw.ignoredUpdates !== undefined && !Array.isArray(raw.ignoredUpdates)) {
    warnings.push('state.json: field "ignoredUpdates" must be an array, reset to []');
    out.ignoredUpdates = [];
  }

  if (raw.scanOnStartup !== undefined && typeof raw.scanOnStartup !== 'boolean') {
    warnings.push('state.json: field "scanOnStartup" must be a boolean, reset to true');
    out.scanOnStartup = true;
  }

  return {
    data: out,
    warnings,
    migrated: versionInfo.migrated,
    valid: true,
  };
}

/**
 * Validiert `_metadata/meta.json` eines Archiv-Programms.
 * @param {unknown} raw
 * @param {string} [fallbackName]
 * @returns {{ data: Record<string, any>, warnings: string[], migrated: boolean, valid: boolean }}
 */
export function validateMetaJson(raw, fallbackName = '') {
  /** @type {string[]} */
  const warnings = [];
  if (!isPlainObject(raw)) {
    warnings.push('meta.json: root must be a JSON object, falling back to safe template');
    return {
      data: {
        schemaVersion: SCHEMA_VERSIONS.meta,
        name: fallbackName || 'Unknown',
        tags: [],
        formats: [],
        os: [],
        installPaths: [],
        autoPaths: [],
        providerBindings: [],
        rejectedBindings: [],
        fileHashes: {},
      },
      warnings,
      migrated: true,
      valid: false,
    };
  }

  const versionInfo = checkSchemaVersion(raw.schemaVersion, SCHEMA_VERSIONS.meta, 'meta.json', warnings);
  /** @type {Record<string, any>} */
  const out = { ...raw, schemaVersion: versionInfo.schemaVersion };

  out.name = asString(raw.name, fallbackName || '').trim() || fallbackName || '';
  if (raw.tags !== undefined && !Array.isArray(raw.tags)) {
    warnings.push('meta.json: field "tags" must be an array, reset to []');
    out.tags = [];
  } else if (Array.isArray(raw.tags)) {
    out.tags = asStringArray(raw.tags);
  }

  if (raw.formats !== undefined && !Array.isArray(raw.formats)) {
    warnings.push('meta.json: field "formats" must be an array, reset to []');
    out.formats = [];
  } else if (Array.isArray(raw.formats)) {
    out.formats = asStringArray(raw.formats);
  }

  if (raw.os !== undefined && !Array.isArray(raw.os)) {
    warnings.push('meta.json: field "os" must be an array, reset to []');
    out.os = [];
  } else if (Array.isArray(raw.os)) {
    out.os = asStringArray(raw.os);
  }

  if (raw.installPaths !== undefined && !Array.isArray(raw.installPaths)) {
    warnings.push('meta.json: field "installPaths" must be an array, reset to []');
    out.installPaths = [];
  } else if (Array.isArray(raw.installPaths)) {
    out.installPaths = asStringArray(raw.installPaths);
  }

  if (raw.autoPaths !== undefined && !Array.isArray(raw.autoPaths)) {
    warnings.push('meta.json: field "autoPaths" must be an array, reset to []');
    out.autoPaths = [];
  } else if (Array.isArray(raw.autoPaths)) {
    out.autoPaths = asStringArray(raw.autoPaths);
  }

  if (raw.providerBindings !== undefined && !Array.isArray(raw.providerBindings)) {
    warnings.push('meta.json: field "providerBindings" must be an array, reset to []');
    out.providerBindings = [];
  }

  if (raw.rejectedBindings !== undefined && !Array.isArray(raw.rejectedBindings)) {
    warnings.push('meta.json: field "rejectedBindings" must be an array, reset to []');
    out.rejectedBindings = [];
  }

  if (raw.keepAllVersions !== undefined && typeof raw.keepAllVersions !== 'boolean') {
    warnings.push('meta.json: field "keepAllVersions" must be a boolean, reset to false');
    out.keepAllVersions = false;
  }

  if (raw.fileHashes !== undefined) {
    if (!isPlainObject(raw.fileHashes)) {
      warnings.push('meta.json: field "fileHashes" must be an object, reset to {}');
      out.fileHashes = {};
    } else {
      out.fileHashes = sanitizeFileHashes(raw.fileHashes);
    }
  }

  return {
    data: out,
    warnings,
    migrated: versionInfo.migrated,
    valid: true,
  };
}

/**
 * Validiert einen einzelnen Katalog-Eintrag.
 * @param {unknown} rawItem
 * @param {number} idx
 * @param {string[]} warnings
 * @returns {Record<string, any> | null}
 */
function sanitizeCatalogItem(rawItem, idx, warnings) {
  if (!isPlainObject(rawItem)) {
    warnings.push(`catalog.json: dropped non-object entry at index ${idx}`);
    return null;
  }
  const id = asString(rawItem.id, '').trim();
  const name = asString(rawItem.name, '').trim();
  if (!id && !name) {
    warnings.push(`catalog.json: dropped entry at index ${idx} without id/name`);
    return null;
  }

  /** @type {Record<string, any>} */
  const out = {
    ...rawItem,
    id: id || name,
    name: name || id,
    path: asString(rawItem.path, ''),
    tags: Array.isArray(rawItem.tags) ? asStringArray(rawItem.tags) : [],
    os: Array.isArray(rawItem.os) ? asStringArray(rawItem.os) : [],
    installPaths: Array.isArray(rawItem.installPaths) ? asStringArray(rawItem.installPaths) : [],
    autoPaths: Array.isArray(rawItem.autoPaths) ? asStringArray(rawItem.autoPaths) : [],
    lastFiles: Array.isArray(rawItem.lastFiles) ? asStringArray(rawItem.lastFiles) : [],
    screenshots: Array.isArray(rawItem.screenshots) ? asStringArray(rawItem.screenshots) : [],
    providerBindings: Array.isArray(rawItem.providerBindings) ? rawItem.providerBindings : [],
    rejectedBindings: Array.isArray(rawItem.rejectedBindings) ? rawItem.rejectedBindings : [],
    keepAllVersions: asBoolean(rawItem.keepAllVersions, false),
  };

  if (rawItem.fileHashes !== undefined) {
    out.fileHashes = sanitizeFileHashes(rawItem.fileHashes);
  }

  return out;
}

/**
 * Validiert `catalog.json` - akzeptiert sowohl das versionierte Envelope-Format
 * `{ schemaVersion: 1, items: [...] }` als auch das Legacy-Array `[...]`.
 * @param {unknown} raw
 * @returns {{ items: Array<Record<string, any>>, schemaVersion: number, warnings: string[], migrated: boolean, valid: boolean }}
 */
export function validateCatalogJson(raw) {
  /** @type {string[]} */
  const warnings = [];

  if (Array.isArray(raw)) {
    const items = raw.map((entry, idx) => sanitizeCatalogItem(entry, idx, warnings)).filter((entry) => entry !== null);
    return {
      items,
      schemaVersion: SCHEMA_VERSIONS.catalog,
      warnings,
      migrated: true,
      valid: true,
    };
  }

  if (isPlainObject(raw) && Array.isArray(raw.items)) {
    const versionInfo = checkSchemaVersion(raw.schemaVersion, SCHEMA_VERSIONS.catalog, 'catalog.json', warnings);
    const items = raw.items
      .map((entry, idx) => sanitizeCatalogItem(entry, idx, warnings))
      .filter((entry) => entry !== null);
    return {
      items,
      schemaVersion: versionInfo.schemaVersion,
      warnings,
      migrated: versionInfo.migrated,
      valid: true,
    };
  }

  warnings.push('catalog.json: expected array or { schemaVersion, items } object, falling back to []');
  return {
    items: [],
    schemaVersion: SCHEMA_VERSIONS.catalog,
    warnings,
    migrated: true,
    valid: false,
  };
}

/**
 * Verpackt Katalog-Eintraege in das versionierte `catalog.json`-Envelope-Format.
 * @param {Array<Record<string, any>>} items
 * @returns {{ schemaVersion: number, items: Array<Record<string, any>> }}
 */
export function wrapCatalogEnvelope(items) {
  return {
    schemaVersion: SCHEMA_VERSIONS.catalog,
    items: Array.isArray(items) ? items : [],
  };
}

/**
 * Validiert externe Windows-Registry-JSON-Dumps aus PowerShell an der Systemgrenze.
 * Akzeptiert Einzelobjekte (PowerShell ConvertTo-Json bei 1 Ergebnis) sowie Arrays
 * und sowohl camelCase- als auch PascalCase-Schluessel.
 * @param {unknown} raw
 * @returns {{ entries: Array<Record<string, any>>, warnings: string[], valid: boolean }}
 */
export function validateRegistryDumpJson(raw) {
  /** @type {string[]} */
  const warnings = [];
  if (raw === null || raw === undefined) {
    return { entries: [], warnings, valid: true };
  }

  const list = Array.isArray(raw) ? raw : isPlainObject(raw) ? [raw] : null;
  if (!list) {
    warnings.push('registry-dump: expected JSON object or array, dropping payload');
    return { entries: [], warnings, valid: false };
  }

  const pickStr = (row, camel, pascal) => {
    const val = row[camel] !== undefined ? row[camel] : row[pascal];
    if (typeof val === 'string') return val.trim();
    if (typeof val === 'number') return String(val).trim();
    return '';
  };

  const pickFlag = (row, camel, pascal) => {
    const val = row[camel] !== undefined ? row[camel] : row[pascal];
    return val === 1 || val === '1' || val === true ? 1 : 0;
  };

  /** @type {Array<Record<string, any>>} */
  const entries = [];
  for (let i = 0; i < list.length; i++) {
    const row = list[i];
    if (!isPlainObject(row)) {
      warnings.push(`registry-dump: skipped non-object row at index ${i}`);
      continue;
    }

    const displayName = pickStr(row, 'displayName', 'DisplayName');
    if (!displayName) continue;

    entries.push({
      displayName,
      displayVersion: pickStr(row, 'displayVersion', 'DisplayVersion'),
      publisher: pickStr(row, 'publisher', 'Publisher'),
      uninstallString: pickStr(row, 'uninstallString', 'UninstallString'),
      quietUninstallString: pickStr(row, 'quietUninstallString', 'QuietUninstallString'),
      displayIcon: pickStr(row, 'displayIcon', 'DisplayIcon'),
      installLocation: pickStr(row, 'installLocation', 'InstallLocation'),
      registryKey: pickStr(row, 'registryKey', 'PSChildName') || pickStr(row, 'productCode', 'ProductCode'),
      windowsInstaller: pickFlag(row, 'windowsInstaller', 'WindowsInstaller'),
      systemComponent: pickFlag(row, 'systemComponent', 'SystemComponent'),
      parentKeyName: pickStr(row, 'parentKeyName', 'ParentKeyName'),
    });
  }

  return { entries, warnings, valid: true };
}
