import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveUpdateExecutionTarget } from '../src/shared/multi-provider-logic.ts';
import { createUpdateQueueManager } from '../src/shared/update-queue-core.ts';

describe('update-queue & multi-provider Ausfuehrungspfad', () => {
  it('waehlt den Gewinner-Provider nach providerPriority und newest-version fuer die echte Ausfuehrung', async () => {
    const executed = [];
    const bindings = [
      {
        provider: 'winget',
        packageId: '7zip.7zip',
        latestVersion: '24.08',
        installedViaThisProvider: true,
        confidence: 1,
        origin: 'installed',
        checkedAt: 1000,
      },
      {
        provider: 'chocolatey',
        packageId: '7zip',
        latestVersion: '24.09',
        installedViaThisProvider: true,
        confidence: 1,
        origin: 'installed',
        checkedAt: 1000,
      },
    ];

    const queue = createUpdateQueueManager({
      executor: async (entry) => {
        const target = resolveUpdateExecutionTarget({
          entry,
          providerPriority: ['chocolatey', 'winget'],
          multiProviderStrategy: 'priority-first',
          strictOriginLock: true,
          enabledProviders: ['winget', 'chocolatey'],
        });
        executed.push(target);
        return { success: target.allowed };
      },
    });

    queue.enqueueUpdates([
      {
        id: 'winget:7zip.7zip',
        name: '7-Zip',
        fromVersion: '24.07',
        toVersion: '24.09',
        packageManager: 'winget',
        packageId: '7zip.7zip',
        isInstalled: true,
        providerBindings: bindings,
      },
    ]);

    await queue.waitUntilIdle();
    assert.equal(executed.length, 1);
    assert.equal(executed[0].allowed, true);
    assert.equal(executed[0].provider, 'chocolatey');
    assert.equal(executed[0].packageId, '7zip');
    assert.equal(executed[0].targetVersion, '24.09');
  });

  it('honoriert pinnedProvider in der Update-Warteschlange auch gegenueber hoeher priorisierten Providern', () => {
    const target = resolveUpdateExecutionTarget({
      entry: {
        id: '7zip',
        name: '7-Zip',
        fromVersion: '24.07',
        packageManager: 'winget',
        packageId: '7zip.7zip',
        isInstalled: true,
        pinnedProvider: 'chocolatey',
        providerBindings: [
          {
            provider: 'winget',
            packageId: '7zip.7zip',
            latestVersion: '24.10',
            installedViaThisProvider: true,
            confidence: 1,
            origin: 'installed',
            checkedAt: 1000,
          },
          {
            provider: 'chocolatey',
            packageId: '7zip',
            latestVersion: '24.09',
            installedViaThisProvider: false,
            confidence: 0.95,
            origin: 'auto',
            checkedAt: 1000,
          },
        ],
      },
      providerPriority: ['winget', 'chocolatey'],
      multiProviderStrategy: 'newest-version',
      strictOriginLock: true,
      enabledProviders: ['winget', 'chocolatey'],
    });

    assert.equal(target.allowed, true);
    assert.equal(target.provider, 'chocolatey');
    assert.equal(target.packageId, '7zip');
    assert.equal(target.reason, 'pinned-provider');
  });

  it('blockiert bei strictOriginLock: true Cross-Provider-Updates fuer alle isolierten Oekosysteme (Scoop, MS Store, npm, pip, cargo, dotnet)', () => {
    const isolatedProviders = ['scoop', 'msstore', 'npm', 'pip', 'cargo', 'dotnet'];

    for (const isolatedPm of isolatedProviders) {
      const bindings = [
        {
          provider: isolatedPm,
          packageId: `pkg-${isolatedPm}`,
          latestVersion: '1.0.0',
          installedViaThisProvider: true,
          confidence: 1,
          origin: 'installed',
          checkedAt: 1000,
        },
        {
          provider: 'winget',
          packageId: `Vendor.${isolatedPm}`,
          latestVersion: '2.0.0',
          installedViaThisProvider: false,
          confidence: 0.95,
          origin: 'auto',
          checkedAt: 1000,
        },
      ];

      // 1. Auto-Aufloesung bleibt strikt beim isolierten Herkunfts-Provider
      const resolved = resolveUpdateExecutionTarget({
        entry: {
          id: `${isolatedPm}:pkg`,
          fromVersion: '1.0.0',
          packageManager: 'winget',
          packageId: `Vendor.${isolatedPm}`,
          isInstalled: true,
          providerBindings: bindings,
        },
        providerPriority: ['winget', 'chocolatey', isolatedPm],
        multiProviderStrategy: 'newest-version',
        strictOriginLock: true,
        enabledProviders: ['winget', 'chocolatey', isolatedPm],
      });
      assert.equal(resolved.allowed, true);
      assert.equal(resolved.provider, isolatedPm);
      assert.equal(resolved.lockedToOriginProvider, isolatedPm);

      // 2. Direkte Anforderung eines fremden Providers (winget/chocolatey) wird hart geblockt
      const blockedWinget = resolveUpdateExecutionTarget({
        entry: {
          id: `${isolatedPm}:pkg`,
          fromVersion: '1.0.0',
          packageManager: 'winget',
          packageId: `Vendor.${isolatedPm}`,
          isInstalled: true,
          providerBindings: bindings,
        },
        requestedProvider: 'winget',
        strictRequestedProvider: true,
        providerPriority: ['winget', 'chocolatey', isolatedPm],
        multiProviderStrategy: 'newest-version',
        strictOriginLock: true,
        enabledProviders: ['winget', 'chocolatey', isolatedPm],
      });
      assert.equal(blockedWinget.allowed, false);
      assert.equal(blockedWinget.originLockBlocked, true);
      assert.equal(blockedWinget.lockedToOriginProvider, isolatedPm);

      // 3. Bei deaktiviertem strictOriginLock darf Winget uebernehmen
      const unlocked = resolveUpdateExecutionTarget({
        entry: {
          id: `${isolatedPm}:pkg`,
          fromVersion: '1.0.0',
          packageManager: 'winget',
          packageId: `Vendor.${isolatedPm}`,
          isInstalled: true,
          providerBindings: bindings,
        },
        requestedProvider: 'winget',
        strictRequestedProvider: true,
        providerPriority: ['winget', 'chocolatey', isolatedPm],
        multiProviderStrategy: 'newest-version',
        strictOriginLock: false,
        enabledProviders: ['winget', 'chocolatey', isolatedPm],
      });
      assert.equal(unlocked.allowed, true);
      assert.equal(unlocked.provider, 'winget');
    }
  });
});
