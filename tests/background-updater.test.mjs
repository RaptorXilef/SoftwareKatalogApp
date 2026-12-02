import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createAutostartService } from '../src/main/autostart-core.js';
import { createBackgroundUpdater } from '../src/main/background-updater-core.js';
import {
  AUTOSTART_TASK_NAME,
  buildTrayMenuDescriptors,
  computeNotificationDelta,
  DEFAULT_BACKGROUND_SETTINGS,
  evaluateAutoUpdateEligibility,
  filterAutoUpdateCandidates,
  formatTrayTooltip,
  hasTrayStartupArg,
  normalizeBackgroundSettings,
  removeAutoUpdateEntry,
  upsertAutoUpdateEntry,
} from '../src/shared/background-update-logic.js';
import { createI18n } from '../src/shared/i18n.js';
import { createDefaultAccessPolicy } from '../src/shared/policy-logic.js';

describe('background-update-logic: CLI-Flags, Tooltip & Normalisierung', () => {
  it('erkennt --tray und --minimized unabhaengig von Gross-/Kleinschreibung', () => {
    assert.equal(hasTrayStartupArg(['app.exe', '--tray']), true);
    assert.equal(hasTrayStartupArg(['app.exe', '--minimized']), true);
    assert.equal(hasTrayStartupArg(['app.exe', ' --TRAY ']), true);
    assert.equal(hasTrayStartupArg(['app.exe', '--dev']), false);
    assert.equal(hasTrayStartupArg(null), false);
  });

  it('formatiert den dynamischen Tray-Tooltip mit ASCII-Bindestrichen', () => {
    assert.equal(formatTrayTooltip({ updateCount: 0 }), 'Software Catalog - All programs up to date');
    assert.equal(formatTrayTooltip({ updateCount: 1 }), 'Software Catalog - 1 update available');
    assert.equal(formatTrayTooltip({ updateCount: 3 }), 'Software Catalog - 3 updates available');
    assert.equal(formatTrayTooltip({ isChecking: true }), 'Software Catalog - Checking for updates...');
    assert.equal(
      formatTrayTooltip({ updateCount: 2, autoUpdateEnabled: true, autoUpdatePaused: true }),
      'Software Catalog - 2 updates available (Auto-Update paused)'
    );

    const deDict = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'src', 'locales', 'de.json'), 'utf-8'));
    const deI18n = createI18n({ locale: 'de', messages: deDict });
    assert.equal(formatTrayTooltip({ updateCount: 2, t: deI18n.t }), 'Software Katalog - 2 Updates verfügbar');
  });

  it('setzt minimizeToTrayOnClose standardmaessig auf true und baut Tray-Menue mit Version & Einstellungen', () => {
    assert.equal(DEFAULT_BACKGROUND_SETTINGS.minimizeToTrayOnClose, true);
    assert.equal(normalizeBackgroundSettings({}).minimizeToTrayOnClose, true);
    assert.equal(normalizeBackgroundSettings({ minimizeToTrayOnClose: false }).minimizeToTrayOnClose, false);

    const unlockedMenu = buildTrayMenuDescriptors({
      appVersion: '1.27.0',
      isChecking: false,
      autoUpdateEnabled: true,
      autoUpdatePaused: false,
      settingsLocked: false,
    });
    assert.equal(unlockedMenu[0].type, 'item');
    if (unlockedMenu[0].type === 'item') {
      assert.equal(unlockedMenu[0].label, 'Software Catalog v1.27.0');
      assert.equal(unlockedMenu[0].enabled, false);
    }
    assert.equal(
      unlockedMenu.some((item) => item.type === 'item' && item.actionId === 'open-settings'),
      true
    );

    const deDict = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'src', 'locales', 'de.json'), 'utf-8'));
    const deI18n = createI18n({ locale: 'de', messages: deDict });
    const deMenu = buildTrayMenuDescriptors({
      appVersion: '1.27.0',
      settingsLocked: false,
      t: deI18n.t,
    });
    assert.equal(deMenu[0].type === 'item' && deMenu[0].label, 'Software Katalog v1.27.0');
    assert.equal(
      deMenu.some(
        (item) => item.type === 'item' && item.actionId === 'open-settings' && item.label.includes('Einstellungen')
      ),
      true
    );

    const lockedMenu = buildTrayMenuDescriptors({
      appVersion: '1.27.0',
      settingsLocked: true,
    });
    assert.equal(
      lockedMenu.some((item) => item.type === 'item' && item.actionId === 'open-settings'),
      false
    );
  });

  it('normalisiert Einstellungen sowie Whitelist-/Blacklist-Eintraege sauber und unveraenderlich', () => {
    const norm = normalizeBackgroundSettings({
      autostartMode: 'ADMIN',
      backgroundCheckIntervalMinutes: 999,
      autoUpdateListType: 'WHITELIST',
      autoUpdateEntries: [
        { matchType: 'provider', value: 'Winget', label: 'Winget' },
        { matchType: 'provider', value: 'winget', label: 'Winget Duplikat' },
        { matchType: 'invalid', value: 'foo' },
      ],
    });
    assert.equal(norm.autostartMode, 'admin');
    assert.equal(norm.backgroundCheckIntervalMinutes, 360);
    assert.equal(norm.autoUpdateListType, 'whitelist');
    assert.equal(norm.autoUpdateEntries.length, 1);
    assert.equal(norm.autoUpdateEntries[0].value, 'winget');

    const added = upsertAutoUpdateEntry(norm.autoUpdateEntries, {
      matchType: 'packageId',
      value: 'VideoLAN.VLC',
      label: 'VLC',
    });
    assert.equal(norm.autoUpdateEntries.length, 1);
    assert.equal(added.length, 2);

    const removed = removeAutoUpdateEntry(added, 'provider', 'winget');
    assert.equal(removed.length, 1);
    assert.equal(removed[0].value, 'VideoLAN.VLC');
  });
});

describe('background-update-logic: Auto-Update Filterlogik', () => {
  const vlcPkg = {
    id: 'winget:VideoLAN.VLC',
    name: 'VLC media player',
    packageManager: 'winget',
    packageId: 'VideoLAN.VLC',
    installMode: 'interactive',
    webVersion: '3.0.21',
  };

  const sevenZipPkg = {
    id: 'winget:7zip.7zip',
    name: '7-Zip',
    packageManager: 'winget',
    packageId: '7zip.7zip',
    installMode: 'silent',
    webVersion: '24.09',
  };

  const interactiveRequiredPkg = {
    id: 'archive:custom-app',
    inArchive: true,
    archiveItemId: 'custom-app',
    name: 'Protected Setup',
    packageManager: 'winget',
    packageId: 'Vendor.Protected',
    installMode: 'interactive-required',
    webVersion: '2.0.0',
  };

  const adwareFlaggedPkg = {
    id: 'winget:Piriform.CCleaner',
    name: 'CCleaner',
    packageManager: 'winget',
    packageId: 'Piriform.CCleaner',
    installMode: 'interactive',
    webVersion: '6.30',
  };

  it('erzwingt Admin-Rechte (isElevated === true) und respektiert Pause/Aus', () => {
    const notElevated = evaluateAutoUpdateEligibility(vlcPkg, {
      isElevated: false,
      autoUpdateEnabled: true,
    });
    assert.equal(notElevated.eligible, false);
    assert.equal(notElevated.reason, 'not-elevated');

    const paused = evaluateAutoUpdateEligibility(vlcPkg, {
      isElevated: true,
      autoUpdateEnabled: true,
      autoUpdatePaused: true,
    });
    assert.equal(paused.eligible, false);
    assert.equal(paused.reason, 'auto-update-paused');

    const disabled = evaluateAutoUpdateEligibility(vlcPkg, {
      isElevated: true,
      autoUpdateEnabled: false,
    });
    assert.equal(disabled.eligible, false);
    assert.equal(disabled.reason, 'auto-update-disabled');

    const ok = evaluateAutoUpdateEligibility(vlcPkg, {
      isElevated: true,
      autoUpdateEnabled: true,
    });
    assert.equal(ok.eligible, true);
  });

  it('schliesst Pakete mit interactive-required und Adware-Signalen strikt aus (auch auf Whitelist)', () => {
    const whitelist = [
      { matchType: 'packageId', value: 'Vendor.Protected', label: 'Protected Setup' },
      { matchType: 'packageId', value: 'Piriform.CCleaner', label: 'CCleaner' },
      { matchType: 'packageId', value: 'VideoLAN.VLC', label: 'VLC' },
    ];

    const resProtected = evaluateAutoUpdateEligibility(interactiveRequiredPkg, {
      isElevated: true,
      autoUpdateEnabled: true,
      autoUpdateListType: 'whitelist',
      autoUpdateEntries: whitelist,
    });
    assert.equal(resProtected.eligible, false);
    assert.equal(resProtected.reason, 'interactive-required');

    const resAdware = evaluateAutoUpdateEligibility(adwareFlaggedPkg, {
      isElevated: true,
      autoUpdateEnabled: true,
      autoUpdateListType: 'whitelist',
      autoUpdateEntries: whitelist,
    });
    assert.equal(resAdware.eligible, false);
    assert.equal(resAdware.reason, 'interactive-required');

    const resVlc = evaluateAutoUpdateEligibility(vlcPkg, {
      isElevated: true,
      autoUpdateEnabled: true,
      autoUpdateListType: 'whitelist',
      autoUpdateEntries: whitelist,
    });
    assert.equal(resVlc.eligible, true);
  });

  it('wendet Ignorierliste (version & all) korrekt an', () => {
    const ignored = [
      { packageKey: 'winget:videolan.vlc', mode: 'version', ignoredVersion: '3.0.21' },
      { packageKey: 'winget:7zip.7zip', mode: 'all', ignoredVersion: '' },
    ];

    const vlcSame = evaluateAutoUpdateEligibility(vlcPkg, {
      targetVersion: 'v3.0.21',
      isElevated: true,
      autoUpdateEnabled: true,
      ignoredUpdates: ignored,
    });
    assert.equal(vlcSame.eligible, false);
    assert.equal(vlcSame.reason, 'ignored');

    const vlcNewer = evaluateAutoUpdateEligibility(vlcPkg, {
      targetVersion: '3.0.22',
      isElevated: true,
      autoUpdateEnabled: true,
      ignoredUpdates: ignored,
    });
    assert.equal(vlcNewer.eligible, true);

    const sevenAll = evaluateAutoUpdateEligibility(sevenZipPkg, {
      targetVersion: '25.00',
      isElevated: true,
      autoUpdateEnabled: true,
      ignoredUpdates: ignored,
    });
    assert.equal(sevenAll.eligible, false);
    assert.equal(sevenAll.reason, 'ignored');
  });

  it('unterstuetzt eigene Auto-Update-Whitelist/-Blacklist unabhaengig von der Nutzer-Policy', () => {
    const userPolicy = {
      ...createDefaultAccessPolicy(),
      enabled: true,
      scopeMode: 'shared',
      shared: {
        listType: 'blacklist',
        defaultExecutionMode: 'allow-interactive',
        entries: [{ matchType: 'packageId', value: '7zip.7zip', label: '7-Zip', executionMode: 'inherit' }],
      },
    };

    const candidates = [vlcPkg, sevenZipPkg, interactiveRequiredPkg];

    // Eigene Whitelist fuer Auto-Update erlaubt 7-Zip, aber Nutzer-Policy blockiert 7-Zip -> trotzdem gesperrt
    const wlRes = filterAutoUpdateCandidates(candidates, {
      isElevated: true,
      autoUpdateEnabled: true,
      autoUpdateListType: 'whitelist',
      autoUpdateEntries: [
        { matchType: 'packageId', value: '7zip.7zip', label: '7-Zip' },
        { matchType: 'packageId', value: 'VideoLAN.VLC', label: 'VLC' },
      ],
      accessPolicy: userPolicy,
    });
    assert.deepEqual(
      wlRes.eligible.map((e) => e.item.packageId),
      ['VideoLAN.VLC']
    );

    // Eigene Auto-Update-Blacklist sperrt VLC, obwohl Nutzer-Policy VLC erlaubt
    const blRes = filterAutoUpdateCandidates([vlcPkg, sevenZipPkg], {
      isElevated: true,
      autoUpdateEnabled: true,
      autoUpdateListType: 'blacklist',
      autoUpdateEntries: [{ matchType: 'name', value: '*VLC*', label: 'VLC' }],
      accessPolicy: null,
    });
    assert.deepEqual(
      blRes.eligible.map((e) => e.item.packageId),
      ['7zip.7zip']
    );
    assert.equal(blRes.skipped[0].decision.reason, 'in-auto-update-blacklist');
  });
});

describe('background-update-logic: Anti-Notification-Spam', () => {
  it('meldet nur neue/geaenderte Versionen und bereinigt erledigte Updates', () => {
    const updatesRun1 = [
      {
        item: { id: 'winget:VideoLAN.VLC', packageManager: 'winget', packageId: 'VideoLAN.VLC' },
        targetVersion: '3.0.21',
      },
      { item: { id: 'winget:7zip.7zip', packageManager: 'winget', packageId: '7zip.7zip' }, targetVersion: '24.09' },
    ];

    const d1 = computeNotificationDelta(updatesRun1, {});
    assert.equal(d1.newUpdates.length, 2);
    assert.equal(d1.changed, true);

    // Zweiter Lauf mit identischen (oder numerisch gleichen) Versionen -> kein Spam
    const updatesRun2 = [
      {
        item: { id: 'winget:VideoLAN.VLC', packageManager: 'winget', packageId: 'VideoLAN.VLC' },
        targetVersion: 'v3.0.21.0',
      },
      { item: { id: 'winget:7zip.7zip', packageManager: 'winget', packageId: '7zip.7zip' }, targetVersion: '24.09' },
    ];
    const d2 = computeNotificationDelta(updatesRun2, d1.nextNotifiedVersions);
    assert.equal(d2.newUpdates.length, 0);

    // Neuer Patch fuer VLC + 7-Zip behoben -> nur VLC neu melden, 7-Zip aus Merkliste entfernen
    const updatesRun3 = [
      {
        item: { id: 'winget:VideoLAN.VLC', packageManager: 'winget', packageId: 'VideoLAN.VLC' },
        targetVersion: '3.0.22',
      },
    ];
    const d3 = computeNotificationDelta(updatesRun3, d1.nextNotifiedVersions);
    assert.equal(d3.newUpdates.length, 1);
    assert.equal(d3.newUpdates[0].targetVersion, '3.0.22');
    assert.equal(Object.hasOwn(d3.nextNotifiedVersions, 'winget:7zip.7zip'), false);
    assert.equal(d3.changed, true);
  });
});

describe('background-updater & autostart-core: Orchestrierung mit Mocks', () => {
  it('reiht bei aktivem Auto-Update und Admin-Rechten nur erlaubte Pakete still ein', async () => {
    let savedPatch = {};
    const enqueuedCalls = [];
    const notifications = [];

    const updater = createBackgroundUpdater({
      getConfigFn: () => ({
        versionCompareDepth: 3,
        notifyOnUpdates: true,
        autoUpdateEnabled: true,
        autoUpdateListType: 'all',
        autoUpdateEntries: [],
        notifiedUpdateVersions: savedPatch.notifiedUpdateVersions || {},
      }),
      saveConfigFn: (patch) => {
        savedPatch = { ...savedPatch, ...patch };
      },
      loadCatalogFn: () => [],
      scanInstalledFn: async () => ({
        success: true,
        programs: [
          {
            id: 'winget:7zip.7zip',
            name: '7-Zip',
            packageManager: 'winget',
            packageId: '7zip.7zip',
            installedVersion: '24.08',
            availableVersion: '24.09',
            hasUpdate: true,
          },
          {
            id: 'winget:Piriform.CCleaner',
            name: 'CCleaner',
            packageManager: 'winget',
            packageId: 'Piriform.CCleaner',
            installedVersion: '6.29',
            availableVersion: '6.30',
            hasUpdate: true,
          },
        ],
      }),
      checkWebVersionsFn: async () => ({ success: true, count: 0 }),
      loadIgnoredFn: () => ({ entries: [] }),
      getAccessPolicyFn: () => ({ accessPolicy: null, isAdmin: false }),
      isProcessElevatedFn: async () => true,
      enqueueUpdatesFn: async (items, opts) => {
        enqueuedCalls.push({ items, opts });
        return { success: true, added: items.length };
      },
      getQueueStateFn: () => ({ isRunning: false }),
      waitForQueueIdleFn: async () => ({
        completedCount: 1,
        failedCount: 0,
        history: [{ itemId: 'winget:7zip.7zip', status: 'done' }],
      }),
      sendNotificationFn: (payload) => notifications.push(payload),
    });

    const res = await updater.runCheck({ manual: true });
    assert.equal(res.success, true);
    assert.equal(enqueuedCalls.length, 1);
    assert.deepEqual(
      enqueuedCalls[0].items.map((i) => i.packageId),
      ['7zip.7zip']
    );
    assert.equal(enqueuedCalls[0].opts.silent, true);
    assert.equal(enqueuedCalls[0].opts.skipAutoAdminPrompt, true);
    assert.equal(notifications.length, 2);
    assert.equal(notifications[0].title, 'Software Catalog - Auto-Update');
    assert.match(notifications[0].body, /1 program updated automatically/);
    assert.equal(notifications[1].title, 'Software Catalog - Updates available');
    assert.match(notifications[1].body, /CCleaner/);

    // Zweiter Lauf ohne neue Updates sendet keine doppelte "Updates verfuegbar"-Benachrichtigung
    const res2 = await updater.runCheck({ manual: false });
    assert.equal(res2.success, true);
    assert.equal(notifications.length, 3);
  });

  it('fuehrt ohne Admin-Rechte kein Auto-Update aus und prueft Anti-Spam', async () => {
    let savedState = {};
    const enqueuedCalls = [];
    const notifications = [];

    const updater = createBackgroundUpdater({
      getConfigFn: () => ({
        versionCompareDepth: 3,
        notifyOnUpdates: true,
        autoUpdateEnabled: true,
        autoUpdateListType: 'all',
        autoUpdateEntries: [],
        notifiedUpdateVersions: savedState.notifiedUpdateVersions || {},
      }),
      saveConfigFn: (patch) => {
        savedState = { ...savedState, ...patch };
      },
      loadCatalogFn: () => [],
      scanInstalledFn: async () => ({
        success: true,
        programs: [
          {
            id: 'winget:7zip.7zip',
            name: '7-Zip',
            packageManager: 'winget',
            packageId: '7zip.7zip',
            installedVersion: '24.08',
            availableVersion: '24.09',
            hasUpdate: true,
          },
        ],
      }),
      checkWebVersionsFn: async () => ({ success: true, count: 0 }),
      loadIgnoredFn: () => ({ entries: [] }),
      getAccessPolicyFn: () => ({ accessPolicy: null, isAdmin: false }),
      isProcessElevatedFn: async () => false,
      enqueueUpdatesFn: async (items, opts) => {
        enqueuedCalls.push({ items, opts });
        return { success: true, added: items.length };
      },
      sendNotificationFn: (payload) => notifications.push(payload),
    });

    await updater.runCheck({ manual: false });
    assert.equal(enqueuedCalls.length, 0);
    assert.equal(notifications.length, 1);

    await updater.runCheck({ manual: false });
    assert.equal(notifications.length, 1);
  });

  it('zaehlt im Hintergrund-Check exakt die installierten Updates wie im Updates-Tab (ohne nicht installierte Archiv-Web-Updates oder deaktivierte Provider)', async () => {
    const notifications = [];
    const statusSnapshots = [];

    const updater = createBackgroundUpdater({
      getConfigFn: () => ({
        versionCompareDepth: 3,
        notifyOnUpdates: true,
        autoUpdateEnabled: false,
        notifiedUpdateVersions: {},
      }),
      loadCatalogFn: () => [
        // 1. Nicht im PC installiert, aber neuere Web-Version im Archiv -> darf NICHT als installiertes Update zaehlen
        {
          id: 'arch-only-web',
          name: 'Uninstalled Archive Tool',
          lastFiles: ['C:\\Archiv\\Tool\\tool_v1.0.0.exe'],
          webVersion: '2.0.0',
          isInstalled: false,
        },
        // 2. Auf PC bereits aktuell (v2.0.0), nur Archiv-Ordner ist aelter (v1.0.0) -> darf NICHT zaehlen
        {
          id: 'arch-pc-current',
          name: 'Already UpToDate App',
          wingetId: 'Vendor.CurrentApp',
          lastFiles: ['C:\\Archiv\\Current\\current_v1.0.0.exe'],
          webVersion: '2.0.0',
        },
        // 3. Auf PC installiert (v1.0.0) mit neuerer Version im Archiv/Web (v2.0.0) -> MUSS zaehlen
        {
          id: 'arch-installed-outdated',
          name: 'Installed Archive App',
          wingetId: 'Vendor.OutdatedArchiveApp',
          lastFiles: ['C:\\Archiv\\Outdated\\app_v2.0.0.exe'],
          webVersion: '2.0.0',
        },
      ],
      scanInstalledFn: async () => ({
        success: true,
        programs: [
          {
            id: 'winget:vendor.currentapp',
            name: 'Already UpToDate App',
            packageManager: 'winget',
            packageId: 'Vendor.CurrentApp',
            installedVersion: '2.0.0',
            availableVersion: '',
            hasUpdate: false,
          },
          {
            id: 'winget:vendor.outdatedarchiveapp',
            name: 'Installed Archive App',
            packageManager: 'winget',
            packageId: 'Vendor.OutdatedArchiveApp',
            installedVersion: '1.0.0',
            availableVersion: '2.0.0',
            hasUpdate: true,
          },
          {
            id: 'winget:7zip.7zip',
            name: '7-Zip',
            packageManager: 'winget',
            packageId: '7zip.7zip',
            installedVersion: '24.08',
            availableVersion: '24.09',
            hasUpdate: true,
          },
          // Deaktivierter Provider -> darf NICHT zaehlen
          {
            id: 'scoop:disabled-tool',
            name: 'Disabled Provider Tool',
            packageManager: 'scoop',
            packageId: 'disabled-tool',
            installedVersion: '1.0.0',
            availableVersion: '1.1.0',
            hasUpdate: true,
          },
        ],
      }),
      listProvidersFn: () => [
        { id: 'winget', enabled: true, availability: { available: true } },
        { id: 'scoop', enabled: false, availability: { available: true } },
      ],
      checkWebVersionsFn: async () => ({ success: true, count: 0 }),
      loadIgnoredFn: () => ({ entries: [] }),
      getAccessPolicyFn: () => ({ accessPolicy: null, isAdmin: false }),
      isProcessElevatedFn: async () => false,
      sendNotificationFn: (payload) => notifications.push(payload),
      onStatusChange: (st) => statusSnapshots.push(st),
    });

    const res = await updater.runCheck({ manual: true });
    assert.equal(res.success, true);
    assert.equal(res.updateCount, 2);
    assert.equal(updater.getStatus().availableUpdateCount, 2);
    assert.equal(statusSnapshots.at(-1)?.availableUpdateCount, 2);
    assert.equal(notifications.length, 1);
    assert.doesNotMatch(notifications[0].body, /Uninstalled Archive Tool/);
    assert.doesNotMatch(notifications[0].body, /Already UpToDate App/);
    assert.doesNotMatch(notifications[0].body, /Disabled Provider Tool/);
  });

  it('verwaltet Normal- und Admin-Autostart sauber ohne echte System-Seiteneffekte', async () => {
    let loginItemEnabled = false;
    let loginItemArgs = [];
    let adminTaskExists = false;
    const psScripts = [];

    const autostart = createAutostartService({
      platform: 'win32',
      execPath: 'C:\\Program Files\\Software Katalog\\Software Katalog.exe',
      isPackaged: true,
      appPath: 'C:\\Program Files\\Software Katalog',
      username: 'tester',
      userDomain: 'PC',
      getLoginItemSettingsFn: () => ({ openAtLogin: loginItemEnabled }),
      setLoginItemSettingsFn: (settings) => {
        loginItemEnabled = Boolean(settings.openAtLogin);
        loginItemArgs = settings.args || [];
      },
      queryScheduledTaskFn: async () => ({ exists: adminTaskExists, accessDenied: false }),
      isProcessElevatedFn: async () => false,
      isAdminSessionActiveFn: () => true,
      runPowerShellElevatedFn: async (script) => {
        psScripts.push(script);
        if (script.includes('Register-ScheduledTask')) {
          adminTaskExists = true;
          return { code: 0, stdout: 'TASK_OK', stderr: '' };
        }
        if (script.includes('Unregister-ScheduledTask')) {
          adminTaskExists = false;
          return { code: 0, stdout: 'TASK_REMOVED', stderr: '' };
        }
        return { code: -1, stdout: '', stderr: '' };
      },
    });

    const resNormal = await autostart.applySettings({ enabled: true, mode: 'normal' });
    assert.equal(resNormal.success, true);
    assert.equal(loginItemEnabled, true);
    assert.deepEqual(loginItemArgs, ['--tray']);
    assert.equal(resNormal.status.mode, 'normal');

    const resAdmin = await autostart.applySettings({ enabled: true, mode: 'admin' });
    assert.equal(resAdmin.success, true);
    assert.equal(loginItemEnabled, false);
    assert.equal(adminTaskExists, true);
    assert.equal(resAdmin.status.mode, 'admin');
    assert.match(psScripts.at(-1) || '', new RegExp(AUTOSTART_TASK_NAME));
    assert.match(psScripts.at(-1) || '', /RunLevel Highest/);
    assert.match(psScripts.at(-1) || '', /--tray/);

    const resBackToNormal = await autostart.applySettings({ enabled: true, mode: 'normal' });
    assert.equal(resBackToNormal.success, true);
    assert.equal(adminTaskExists, false);
    assert.equal(loginItemEnabled, true);

    const resOff = await autostart.applySettings({ enabled: false, mode: 'normal' });
    assert.equal(resOff.success, true);
    assert.equal(loginItemEnabled, false);
    assert.equal(adminTaskExists, false);
  });
});
