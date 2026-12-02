import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createUpdateQueueManager } from '../src/shared/update-queue-core.js';

describe('update-queue-core: uninstallBeforeUpdate (clean reinstall)', () => {
  it('propagates uninstallBeforeUpdate and uninstall strings to the executor in interactive and silent modes', async () => {
    const executed = [];
    const manager = createUpdateQueueManager({
      executor: async (entry) => {
        executed.push(entry);
        return { success: true };
      },
    });

    const res = manager.enqueueUpdates(
      [
        {
          itemId: 'pkg-interactive',
          name: 'TestTool A',
          packageManager: 'winget',
          packageId: 'Vendor.TestToolA',
          isInstalled: true,
          uninstallString: '"C:\\Program Files\\TestToolA\\unins000.exe"',
          quietUninstallString: '"C:\\Program Files\\TestToolA\\unins000.exe" /VERYSILENT',
        },
      ],
      { silent: false, forceInteractive: true, uninstallBeforeUpdate: true }
    );
    assert.equal(res.success, true);
    assert.equal(res.added, 1);

    await manager.waitUntilIdle();

    assert.equal(executed.length, 1);
    assert.equal(executed[0].uninstallBeforeUpdate, true);
    assert.equal(executed[0].mode, 'interactive');
    assert.equal(executed[0].uninstallString, '"C:\\Program Files\\TestToolA\\unins000.exe"');
    assert.equal(executed[0].quietUninstallString, '"C:\\Program Files\\TestToolA\\unins000.exe" /VERYSILENT');
    assert.equal(manager.getQueueState().history[0]?.detail, 'Erfolgreich neu installiert');

    manager.enqueueUpdates(
      [
        {
          itemId: 'pkg-silent',
          name: 'TestTool B',
          packageManager: 'winget',
          packageId: 'Vendor.TestToolB',
          isInstalled: true,
        },
      ],
      { silent: true, uninstallBeforeUpdate: true }
    );
    await manager.waitUntilIdle();

    assert.equal(executed.length, 2);
    assert.equal(executed[1].uninstallBeforeUpdate, true);
    assert.equal(executed[1].mode, 'silent');
  });

  it('enforces interactive mode on adware-protected items even when uninstallBeforeUpdate + silent is requested', async () => {
    const executed = [];
    const manager = createUpdateQueueManager({
      executor: async (entry) => {
        executed.push(entry);
        return { success: true };
      },
    });

    manager.enqueueUpdates(
      [
        {
          itemId: 'pkg-adware',
          name: 'ProtectedTool',
          packageManager: 'winget',
          packageId: 'Vendor.ProtectedTool',
          isInstalled: true,
          installMode: 'interactive-required',
        },
      ],
      { silent: true, uninstallBeforeUpdate: true }
    );
    await manager.waitUntilIdle();

    assert.equal(executed.length, 1);
    assert.equal(executed[0].uninstallBeforeUpdate, true);
    assert.equal(executed[0].interactiveRequired, true);
    assert.equal(executed[0].mode, 'interactive');
  });
});
