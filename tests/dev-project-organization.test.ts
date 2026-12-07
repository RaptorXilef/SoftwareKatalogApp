import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { createDevProjectsService } from '../src/main/dev-projects/dev-projects-service.ts';
import { isProtectedAdminChannel } from '../src/shared/auth-logic.ts';
import {
  DEFAULT_DEV_PROJECT_TYPES,
  isAllowedDevProjectIconExtension,
  isValidDevProjectIconFileName,
  MAX_DEV_PROJECT_ICON_BYTES,
  normalizeDevProjectIcon,
  validateDevProjectIconInput,
} from '../src/shared/dev-projects-logic.ts';
import {
  collectDevProjectTypeOptions,
  DEV_PROJECT_TYPE_FILTER_ALL,
  DEV_PROJECT_TYPE_FILTER_NONE,
  filterAndSortDevProjects,
  normalizeDevProjectSortMode,
} from '../src/shared/dev-ui-logic.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'sk-dev-org-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignorieren
    }
  }
});

describe('dev-projects-service: Abwaertskompatibilitaet, Projektarten & Custom-Icons', () => {
  it('laedt alte Array-dev-projects.json ohne projectType/projectTypes/structured icon nahtlos', () => {
    const root = makeTempDir();
    const dataDir = path.join(root, 'data');
    const projDirA = path.join(root, 'alpha');
    const projDirB = path.join(root, 'beta');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(projDirA, { recursive: true });
    fs.mkdirSync(projDirB, { recursive: true });

    const legacyArray = [
      {
        id: 'legacy-1',
        name: 'Alpha Legacy',
        path: projDirA,
        icon: '🌐',
        notes: 'Altes Format',
        createdAt: 1000,
        updatedAt: 1000,
        lastScannedAt: null,
      },
      {
        id: 'legacy-2',
        name: 'Beta Legacy',
        path: projDirB,
        icon: '',
        notes: '',
        createdAt: 2000,
        updatedAt: 2000,
        lastScannedAt: null,
      },
    ];
    fs.writeFileSync(path.join(dataDir, 'dev-projects.json'), JSON.stringify(legacyArray, null, 2), 'utf-8');

    const svc = createDevProjectsService({ getDataFolderFn: () => dataDir });
    const listed = svc.listDevProjects();
    assert.equal(listed.success, true);
    assert.equal(listed.projects.length, 2);
    assert.deepEqual(listed.projects[0].icon, { kind: 'preset', value: 'web' });
    assert.equal(listed.projects[0].projectType, undefined);
    assert.equal(listed.projects[1].icon, undefined);
    assert.deepEqual(listed.projectTypes, [...DEFAULT_DEV_PROJECT_TYPES]);
  });

  it('legt wiederverwendbare Projektarten an, dedupliziert case-insensitiv, benennt um und entfernt Vorlagen sicher', async () => {
    const root = makeTempDir();
    const dataDir = path.join(root, 'data');
    const dir1 = path.join(root, 'shop');
    const dir2 = path.join(root, 'blog');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(dir1, { recursive: true });
    fs.mkdirSync(dir2, { recursive: true });

    const svc = createDevProjectsService({ getDataFolderFn: () => dataDir });

    // Neue Projektart ueber Projekt-Anlage automatisch in Vorlagenliste aufnehmen
    const p1 = svc.addDevProject({
      name: 'Shop Backend',
      path: dir1,
      projectType: '  Laravel   Shop  ',
      icon: { kind: 'preset', value: 'php' },
    });
    assert.equal(p1.success, true);
    assert.equal(p1.project?.projectType, 'Laravel Shop');
    assert.ok(p1.projectTypes?.includes('Laravel Shop'));

    // Case-insensitive Deduplizierung beim erneuten Anlegen ueber manageDevProjectTypes
    const addDup = await svc.manageDevProjectTypes({ action: 'add', name: 'laravel shop' });
    assert.equal(addDup.success, true);
    assert.equal(addDup.projectTypes.filter((t) => t.toLowerCase() === 'laravel shop').length, 1);

    // Zweites Projekt verwendet dieselbe Art
    const p2 = svc.addDevProject({
      name: 'Blog',
      path: dir2,
      projectType: 'Laravel Shop',
    });
    assert.equal(p2.success, true);

    // Umbenennen aktualisiert Vorlagenliste und zugeordnete Projekte
    const renamed = await svc.manageDevProjectTypes({
      action: 'rename',
      name: 'laravel shop',
      newName: 'PHP Shop-System',
      updateProjects: true,
    });
    assert.equal(renamed.success, true);
    assert.equal(renamed.updatedProjectsCount, 2);
    assert.equal(renamed.projectTypes.includes('PHP Shop-System'), true);
    assert.equal(renamed.projectTypes.includes('Laravel Shop'), false);
    assert.equal(
      renamed.projects?.every((p) => p.projectType === 'PHP Shop-System'),
      true
    );

    // Entfernen einer Vorlage loescht nur die Vorlage, laesst bestehende Projekte aber intakt
    const removed = await svc.manageDevProjectTypes({
      action: 'remove',
      name: 'PHP Shop-System',
    });
    assert.equal(removed.success, true);
    assert.equal(removed.projectTypes.includes('PHP Shop-System'), false);
    assert.equal(
      svc.listDevProjects().projects.every((p) => p.projectType === 'PHP Shop-System'),
      true
    );
  });

  it('validiert Preset- & Datei-Icons strikt, kopiert gueltige Bilder in dev-project-icons und raeumt verwaiste Dateien auf', async () => {
    // Reine Validierung gegen Traversal und verbotene Dateiendungen
    assert.equal(isAllowedDevProjectIconExtension('logo.png'), true);
    assert.equal(isAllowedDevProjectIconExtension('logo.SVG'), true);
    assert.equal(isAllowedDevProjectIconExtension('logo.ico'), true);
    assert.equal(isAllowedDevProjectIconExtension('logo.webp'), true);
    assert.equal(isAllowedDevProjectIconExtension('evil.exe'), false);
    assert.equal(isAllowedDevProjectIconExtension('script.js'), false);

    assert.equal(isValidDevProjectIconFileName('dev-icon-1234abcd.png'), true);
    assert.equal(isValidDevProjectIconFileName('../escape.png'), false);
    assert.equal(isValidDevProjectIconFileName('sub/icon.png'), false);
    assert.equal(isValidDevProjectIconFileName('sub\\icon.png'), false);
    assert.equal(isValidDevProjectIconFileName('bad.exe'), false);

    assert.equal(validateDevProjectIconInput({ kind: 'file', fileName: '../secret.png' }).valid, false);
    assert.equal(validateDevProjectIconInput({ kind: 'file', fileName: 'run.exe' }).valid, false);
    assert.equal(validateDevProjectIconInput({ kind: 'preset', value: 'does-not-exist' }).valid, false);
    assert.deepEqual(normalizeDevProjectIcon('⚡'), { kind: 'preset', value: 'electron' });

    const root = makeTempDir();
    const dataDir = path.join(root, 'data');
    const projDir = path.join(root, 'electron-app');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(projDir, { recursive: true });

    const validPng = path.join(root, 'icon-a.png');
    const validWebp = path.join(root, 'icon-b.webp');
    const invalidExe = path.join(root, 'malware.exe');
    const hugePng = path.join(root, 'too-big.png');
    fs.writeFileSync(validPng, Buffer.from('PNG_FAKE_BYTES_A'));
    fs.writeFileSync(validWebp, Buffer.from('WEBP_FAKE_BYTES_B'));
    fs.writeFileSync(invalidExe, Buffer.from('MZ'));
    fs.writeFileSync(hugePng, Buffer.alloc(MAX_DEV_PROJECT_ICON_BYTES + 10, 1));

    const svc = createDevProjectsService({ getDataFolderFn: () => dataDir });
    const added = svc.addDevProject({ name: 'Electron App', path: projDir });
    const projectId = added.project?.id || '';

    // Ungueltige Endung und Uebergroesse ablehnen
    assert.equal((await svc.pickDevProjectIcon({ filePath: invalidExe })).success, false);
    assert.equal((await svc.pickDevProjectIcon({ filePath: hugePng })).success, false);

    // Gueltiges PNG uebernehmen & zuweisen
    const pickedA = await svc.pickDevProjectIcon({
      projectId,
      filePath: validPng,
      applyImmediately: true,
    });
    assert.equal(pickedA.success, true);
    assert.equal(pickedA.icon?.kind, 'file');
    assert.ok(pickedA.iconPath && fs.existsSync(pickedA.iconPath));
    const iconFileA = pickedA.iconPath;

    // Ersetzen durch zweites Bild -> altes verwaistes Bild wird aufgeraeumt
    const pickedB = await svc.pickDevProjectIcon({
      projectId,
      filePath: validWebp,
      applyImmediately: true,
    });
    assert.equal(pickedB.success, true);
    assert.ok(pickedB.iconPath && fs.existsSync(pickedB.iconPath));
    assert.equal(fs.existsSync(iconFileA), false);

    // Projekt entfernen -> verbliebenes Bild wird ebenfalls aufgeraeumt
    const iconFileB = pickedB.iconPath;
    svc.removeDevProject(projectId);
    assert.equal(fs.existsSync(iconFileB), false);

    // Admin-Schutz fuer neue mutierende IPC-Kanaele pruefen
    assert.equal(isProtectedAdminChannel('dev-projects-manage-types'), true);
    assert.equal(isProtectedAdminChannel('dev-projects-pick-icon'), true);
  });
});

describe('dev-ui-logic: Sortierung & Projektart-Filterung', () => {
  const sampleProjects = [
    { id: 'p1', name: 'Zeta Portal', path: 'C:\\dev\\zeta', projectType: 'Webseite', createdAt: 100 },
    { id: 'p2', name: 'App 10', path: 'C:\\dev\\app10', projectType: 'Electron-Projekt', createdAt: 300 },
    { id: 'p3', name: 'Ärzte-Tool', path: 'C:\\dev\\aerzte', projectType: 'PHP Anwendung', createdAt: 200 },
    { id: 'p4', name: 'App 2', path: 'C:\\dev\\app2', projectType: 'Electron-Projekt', createdAt: 400 },
    { id: 'p5', name: 'Beta CLI', path: 'C:\\dev\\beta', projectType: '', createdAt: 50 },
  ];

  const scans = {
    p1: { updates: [{ name: 'a' }] },
    p2: { updates: [{ name: 'a' }, { name: 'b' }, { name: 'c' }] },
    p3: { updates: [] },
    p4: { updates: [{ name: 'a' }, { name: 'b' }, { name: 'c' }] },
    p5: { updates: [] },
  };

  it('sortiert Alphabetisch A-Z (inkl. Umlaute & Zahlen), Z-A, Updates zuerst und Zuletzt hinzugefuegt', () => {
    const asc = filterAndSortDevProjects(sampleProjects, { sortMode: 'name-asc', locale: 'de' });
    assert.deepEqual(
      asc.map((p) => p.name),
      ['App 2', 'App 10', 'Ärzte-Tool', 'Beta CLI', 'Zeta Portal']
    );

    const desc = filterAndSortDevProjects(sampleProjects, { sortMode: 'name-desc', locale: 'de' });
    assert.deepEqual(
      desc.map((p) => p.name),
      ['Zeta Portal', 'Beta CLI', 'Ärzte-Tool', 'App 10', 'App 2']
    );

    // Updates zuerst mit A-Z Tie-Breaker
    const byUpdates = filterAndSortDevProjects(sampleProjects, {
      sortMode: 'updates-desc',
      scanByProjectId: scans,
      locale: 'de',
    });
    assert.deepEqual(
      byUpdates.map((p) => p.name),
      ['App 2', 'App 10', 'Zeta Portal', 'Ärzte-Tool', 'Beta CLI']
    );

    const recent = filterAndSortDevProjects(sampleProjects, { sortMode: 'recent' });
    assert.deepEqual(
      recent.map((p) => p.id),
      ['p4', 'p2', 'p3', 'p1', 'p5']
    );

    assert.equal(normalizeDevProjectSortMode('unknown'), 'name-asc');
  });

  it('filtert nach Projektart (Alle, konkret, Ohne Art) in Kombination mit Suchbegriff', () => {
    const onlyElectron = filterAndSortDevProjects(sampleProjects, {
      projectTypeFilter: 'electron-projekt',
      sortMode: 'name-asc',
    });
    assert.deepEqual(
      onlyElectron.map((p) => p.name),
      ['App 2', 'App 10']
    );

    const electronPlusSearch = filterAndSortDevProjects(sampleProjects, {
      projectTypeFilter: 'Electron-Projekt',
      query: '10',
      sortMode: 'name-asc',
    });
    assert.deepEqual(
      electronPlusSearch.map((p) => p.name),
      ['App 10']
    );

    const withoutType = filterAndSortDevProjects(sampleProjects, {
      projectTypeFilter: DEV_PROJECT_TYPE_FILTER_NONE,
      sortMode: 'name-asc',
    });
    assert.deepEqual(
      withoutType.map((p) => p.name),
      ['Beta CLI']
    );

    const allWithTypeQuery = filterAndSortDevProjects(sampleProjects, {
      projectTypeFilter: DEV_PROJECT_TYPE_FILTER_ALL,
      query: 'php',
      sortMode: 'name-asc',
    });
    assert.deepEqual(
      allWithTypeQuery.map((p) => p.name),
      ['Ärzte-Tool']
    );

    const options = collectDevProjectTypeOptions(sampleProjects, ['Webseite', 'Custom-Art'], 'de');
    assert.deepEqual(options, ['Custom-Art', 'Electron-Projekt', 'PHP Anwendung', 'Webseite']);
  });
});
