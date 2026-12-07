import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyOverridesMutationToPackageJson,
  applyScriptMutationToManifest,
  buildDevScriptRunCommand,
  buildOverridesDryRunCommand,
  classifyQuickCheckScript,
  detectJsonFormat,
  formatJsonPreservingStyle,
  getDefaultOverrideFieldForManager,
  parseComposerJsonScripts,
  parsePackageJsonOverrides,
  parsePackageJsonScripts,
  selectQuickCheckScripts,
  validateDevScriptCommand,
  validateDevScriptName,
  validateOverrideSelector,
  validateOverrideValue,
} from '../src/shared/dev-manifest-logic.ts';

describe('dev-manifest-logic: scripts parsing, validation, quick-checks & commands', () => {
  it('reads package.json scripts and detects post-update verification scripts', () => {
    const raw = JSON.stringify(
      {
        name: 'demo-app',
        scripts: {
          dev: 'vite',
          build: 'vite build',
          typecheck: 'tsc --noEmit',
          lint: 'biome check .',
          test: 'vitest run',
        },
      },
      null,
      2
    );

    const scripts = parsePackageJsonScripts(raw, 'pnpm');
    assert.equal(scripts.length, 5);
    assert.equal(scripts[0].manager, 'pnpm');
    assert.equal(scripts[0].isQuickCheck, false);

    const quick = selectQuickCheckScripts(scripts);
    assert.deepEqual(
      quick.map((s) => s.name),
      ['typecheck', 'lint', 'test', 'build']
    );
    assert.equal(classifyQuickCheckScript('phpstan'), 'analyse');
    assert.equal(classifyQuickCheckScript('psalm'), 'analyse');
    assert.equal(classifyQuickCheckScript('cs-check'), 'lint');
    assert.equal(classifyQuickCheckScript('start'), null);
  });

  it('reads composer.json scripts and safely protects array commands & event hooks', () => {
    const raw = JSON.stringify(
      {
        name: 'acme/app',
        scripts: {
          phpstan: 'vendor/bin/phpstan analyse',
          'cs-check': ['vendor/bin/phpcs', 'vendor/bin/php-cs-fixer fix --dry-run'],
          'post-autoload-dump': ['@php artisan package:discover'],
        },
      },
      null,
      4
    );

    const scripts = parseComposerJsonScripts(raw);
    assert.equal(scripts.length, 3);

    const phpstan = scripts.find((s) => s.name === 'phpstan');
    assert.equal(phpstan?.editable, true);
    assert.equal(phpstan?.runnable, true);
    assert.equal(phpstan?.isQuickCheck, true);
    assert.equal(phpstan?.isEventHook, false);

    const csCheck = scripts.find((s) => s.name === 'cs-check');
    assert.equal(csCheck?.kind, 'array');
    assert.equal(csCheck?.editable, false);
    assert.equal(csCheck?.runnable, true);
    assert.equal(csCheck?.isQuickCheck, true);
    assert.deepEqual(csCheck?.commands, ['vendor/bin/phpcs', 'vendor/bin/php-cs-fixer fix --dry-run']);

    const hook = scripts.find((s) => s.name === 'post-autoload-dump');
    assert.equal(hook?.isEventHook, true);
    assert.equal(hook?.editable, false);
    assert.equal(hook?.isQuickCheck, false);
  });

  it('validates script names and commands strictly against injection/control chars', () => {
    assert.equal(validateDevScriptName('build:vite').valid, true);
    assert.equal(validateDevScriptName('').valid, false);
    assert.equal(validateDevScriptName('--version').valid, false);
    assert.equal(validateDevScriptName('my script').valid, false);
    assert.equal(validateDevScriptName('foo\nbar').valid, false);
    assert.equal(validateDevScriptName('__proto__').valid, false);

    assert.equal(validateDevScriptCommand('vite build').valid, true);
    assert.equal(validateDevScriptCommand('   ').valid, false);
    assert.equal(validateDevScriptCommand('echo hi\nrm -rf /').valid, false);
  });

  it('builds safe argv commands only for scripts present in the manifest', () => {
    const npmCmd = buildDevScriptRunCommand({
      ecosystem: 'node',
      manager: 'npm',
      scriptName: 'typecheck',
      availableScripts: ['typecheck', 'build'],
    });
    assert.equal(npmCmd.valid, true);
    if (npmCmd.valid) {
      assert.equal(npmCmd.manager, 'npm');
      assert.deepEqual(npmCmd.args, ['run', 'typecheck']);
      assert.equal(npmCmd.description, 'npm run typecheck');
    }

    const bunCmd = buildDevScriptRunCommand({
      ecosystem: 'node',
      manager: 'bun',
      scriptName: 'test',
      availableScripts: ['test'],
    });
    assert.equal(bunCmd.valid, true);
    if (bunCmd.valid) {
      assert.deepEqual(bunCmd.args, ['run', 'test']);
      assert.equal(bunCmd.description, 'bun run test');
    }

    const compCmd = buildDevScriptRunCommand({
      ecosystem: 'composer',
      manager: 'composer',
      scriptName: 'phpstan',
      availableScripts: ['phpstan'],
    });
    assert.equal(compCmd.valid, true);
    if (compCmd.valid) {
      assert.equal(compCmd.manager, 'composer');
      assert.deepEqual(compCmd.args, ['run-script', 'phpstan']);
      assert.equal(compCmd.description, 'composer run-script phpstan');
    }

    const unknownCmd = buildDevScriptRunCommand({
      ecosystem: 'node',
      manager: 'npm',
      scriptName: 'not-in-manifest',
      availableScripts: ['test'],
    });
    assert.equal(unknownCmd.valid, false);
  });

  it('mutates scripts cleanly without overwriting complex array scripts', () => {
    const base: Record<string, unknown> = {
      name: 'acme/app',
      scripts: {
        test: 'phpunit',
        'post-install-cmd': ['@php bin/console cache:clear'],
      },
    };

    const addRes = applyScriptMutationToManifest(base, {
      action: 'save',
      name: 'phpstan',
      command: 'phpstan analyse',
    });
    assert.equal(addRes.ok, true);
    if (addRes.ok) {
      const scripts = addRes.nextObject.scripts as Record<string, unknown>;
      assert.equal(scripts.phpstan, 'phpstan analyse');
      assert.deepEqual(scripts['post-install-cmd'], ['@php bin/console cache:clear']);
    }

    const blockedEdit = applyScriptMutationToManifest(base, {
      action: 'save',
      name: 'post-install-cmd',
      previousName: 'post-install-cmd',
      command: 'echo broken',
    });
    assert.equal(blockedEdit.ok, false);

    const renameRes = applyScriptMutationToManifest(base, {
      action: 'save',
      name: 'test:unit',
      previousName: 'test',
      command: 'phpunit --testsuite unit',
    });
    assert.equal(renameRes.ok, true);
    if (renameRes.ok) {
      const scripts = renameRes.nextObject.scripts as Record<string, unknown>;
      assert.equal('test' in scripts, false);
      assert.equal(scripts['test:unit'], 'phpunit --testsuite unit');
    }
  });
});

describe('dev-manifest-logic: overrides, resolutions & JSON format preservation', () => {
  it('selects the right override field per JS manager and parses flat vs nested rules', () => {
    assert.equal(getDefaultOverrideFieldForManager('npm'), 'overrides');
    assert.equal(getDefaultOverrideFieldForManager('bun'), 'overrides');
    assert.equal(getDefaultOverrideFieldForManager('pnpm'), 'pnpm.overrides');
    assert.equal(getDefaultOverrideFieldForManager('yarn'), 'resolutions');

    const npmPkg = JSON.stringify({
      name: 'demo',
      overrides: {
        lodash: '^4.17.21',
        'foo@1.x>bar': '2.0.0',
        complexPkg: {
          '.': '1.0.0',
          nestedDep: '^2.0.0',
        },
      },
    });
    const parsedNpm = parsePackageJsonOverrides(npmPkg, 'npm');
    assert.equal(parsedNpm.field, 'overrides');
    assert.deepEqual(parsedNpm.entries, [
      { selector: 'lodash', value: '^4.17.21' },
      { selector: 'foo@1.x>bar', value: '2.0.0' },
    ]);
    assert.equal(parsedNpm.preservedNested.length, 1);
    assert.equal(parsedNpm.preservedNested[0].selector, 'complexPkg');

    const pnpmPkg = JSON.stringify({
      name: 'demo',
      pnpm: {
        overrides: {
          minimatch: '^11.0.9',
        },
      },
    });
    const parsedPnpm = parsePackageJsonOverrides(pnpmPkg, 'pnpm');
    assert.equal(parsedPnpm.field, 'pnpm.overrides');
    assert.deepEqual(parsedPnpm.entries, [{ selector: 'minimatch', value: '^11.0.9' }]);

    const yarnPkg = JSON.stringify({
      name: 'demo',
      resolutions: {
        '**/tar': '^7.4.3',
      },
    });
    const parsedYarn = parsePackageJsonOverrides(yarnPkg, 'yarn');
    assert.equal(parsedYarn.field, 'resolutions');
    assert.deepEqual(parsedYarn.entries, [{ selector: '**/tar', value: '^7.4.3' }]);
  });

  it('validates override selectors and version/reference strings', () => {
    assert.equal(validateOverrideSelector('lodash').valid, true);
    assert.equal(validateOverrideSelector('@scope/pkg').valid, true);
    assert.equal(validateOverrideSelector('foo@1.x>bar').valid, true);
    assert.equal(validateOverrideSelector('**/lodash').valid, true);
    assert.equal(validateOverrideSelector('bad selector').valid, false);
    assert.equal(validateOverrideSelector('').valid, false);

    assert.equal(validateOverrideValue('^4.17.21').valid, true);
    assert.equal(validateOverrideValue('1.2.3').valid, true);
    assert.equal(validateOverrideValue('$react').valid, true);
    assert.equal(validateOverrideValue('$@scope/core').valid, true);
    assert.equal(validateOverrideValue('npm:other-pkg@^1.0.0').valid, true);
    assert.equal(validateOverrideValue('$bad pkg').valid, false);
    assert.equal(validateOverrideValue('1.0.0; rm -rf /').valid, false);
  });

  it('preserves nested overrides on save and removes empty fields cleanly', () => {
    const withNested: Record<string, unknown> = {
      name: 'demo',
      overrides: {
        lodash: '^4.17.20',
        complexPkg: { sub: '^1.0.0' },
      },
    };
    const mutated = applyOverridesMutationToPackageJson(withNested, {
      field: 'overrides',
      entries: [{ selector: 'lodash', value: '^4.17.21' }],
    });
    assert.equal(mutated.ok, true);
    if (mutated.ok) {
      assert.deepEqual(mutated.nextObject.overrides, {
        lodash: '^4.17.21',
        complexPkg: { sub: '^1.0.0' },
      });
    }

    const pnpmObj: Record<string, unknown> = {
      name: 'demo',
      pnpm: { overrides: { glob: '^14.0.0' } },
    };
    const clearedPnpm = applyOverridesMutationToPackageJson(pnpmObj, {
      field: 'pnpm.overrides',
      entries: [],
    });
    assert.equal(clearedPnpm.ok, true);
    if (clearedPnpm.ok) {
      assert.equal('pnpm' in clearedPnpm.nextObject, false);
    }

    const pnpmWithExtra: Record<string, unknown> = {
      name: 'demo',
      pnpm: { overrides: { glob: '^14.0.0' }, patchedDependencies: { foo: 'patches/foo.patch' } },
    };
    const clearedKeepSiblings = applyOverridesMutationToPackageJson(pnpmWithExtra, {
      field: 'pnpm.overrides',
      entries: [],
    });
    assert.equal(clearedKeepSiblings.ok, true);
    if (clearedKeepSiblings.ok) {
      assert.deepEqual(clearedKeepSiblings.nextObject.pnpm, {
        patchedDependencies: { foo: 'patches/foo.patch' },
      });
    }
  });

  it('detects and preserves 4-space CRLF and tab LF JSON formatting', () => {
    const rawCrlf4 = '{\r\n    "name": "demo",\r\n    "version": "1.0.0"\r\n}\r\n';
    const fmt4 = detectJsonFormat(rawCrlf4);
    assert.equal(fmt4.indent, 4);
    assert.equal(fmt4.eol, '\r\n');
    assert.equal(fmt4.trailingNewline, true);
    assert.equal(formatJsonPreservingStyle({ name: 'demo', version: '1.0.0' }, fmt4), rawCrlf4);

    const rawTabs = '{\n\t"name": "demo"\n}';
    const fmtTab = detectJsonFormat(rawTabs);
    assert.equal(fmtTab.indent, '\t');
    assert.equal(fmtTab.eol, '\n');
    assert.equal(fmtTab.trailingNewline, false);
    assert.equal(formatJsonPreservingStyle({ name: 'demo' }, fmtTab), rawTabs);
  });

  it('builds dry-run sync commands for npm/pnpm/bun and reports yarn limitation honestly', () => {
    assert.equal(buildOverridesDryRunCommand('npm').supported, true);
    assert.deepEqual(buildOverridesDryRunCommand('npm').args, ['install', '--dry-run']);
    assert.equal(buildOverridesDryRunCommand('pnpm').supported, true);
    assert.equal(buildOverridesDryRunCommand('bun').supported, true);
    assert.equal(buildOverridesDryRunCommand('yarn').supported, false);
  });
});
