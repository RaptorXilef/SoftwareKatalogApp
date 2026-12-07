import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { adviseDevPackageScope, getScopeFieldLabelsForManager } from '../src/shared/dev-scope-advisor-logic.ts';

describe('dev-scope-advisor-logic: dependencies vs devDependencies & require vs require-dev', () => {
  it('classifies well-known Node dev tools and flags mismatches in prod', () => {
    const devPackages = [
      '@types/node',
      'typescript',
      'vite',
      'webpack',
      'esbuild',
      'rollup',
      'tsup',
      'eslint',
      '@biomejs/biome',
      'prettier',
      'knip',
      'vitest',
      'jest',
      'mocha',
      '@playwright/test',
      'cypress',
      'electron-builder',
      'electron-vite',
      'nodemon',
      'tsx',
    ];

    for (const pkg of devPackages) {
      const inProd = adviseDevPackageScope({ manager: 'npm', name: pkg, scope: 'prod' });
      assert.equal(inProd.recommendedScope, 'dev', `Expected ${pkg} to be recommended as dev`);
      assert.equal(inProd.isMismatch, true, `Expected ${pkg} in prod to be flagged as mismatch`);
      assert.equal(inProd.targetScope, 'dev');

      const inDev = adviseDevPackageScope({ manager: 'pnpm', name: pkg, scope: 'dev' });
      assert.equal(inDev.recommendedScope, 'dev');
      assert.equal(inDev.isMismatch, false);
      assert.equal(inDev.targetScope, null);
    }
  });

  it('classifies well-known Node runtime packages as prod and flags mismatches in dev', () => {
    const prodPackages = ['react', 'vue', 'express', 'fastify', 'axios', 'zod', 'prisma', 'dompurify'];

    for (const pkg of prodPackages) {
      const inDev = adviseDevPackageScope({ manager: 'npm', name: pkg, scope: 'dev' });
      assert.equal(inDev.recommendedScope, 'prod', `Expected ${pkg} to be recommended as prod`);
      assert.equal(inDev.isMismatch, true);
      assert.equal(inDev.targetScope, 'prod');

      const inProd = adviseDevPackageScope({ manager: 'yarn', name: pkg, scope: 'prod' });
      assert.equal(inProd.recommendedScope, 'prod');
      assert.equal(inProd.isMismatch, false);
    }
  });

  it('classifies Composer dev & prod packages accurately', () => {
    const phpDev = [
      'phpunit/phpunit',
      'phpstan/phpstan',
      'vimeo/psalm',
      'friendsofphp/php-cs-fixer',
      'squizlabs/php_codesniffer',
      'rector/rector',
      'roave/security-advisories',
    ];
    for (const pkg of phpDev) {
      const res = adviseDevPackageScope({ manager: 'composer', name: pkg, scope: 'prod' });
      assert.equal(res.recommendedScope, 'dev', `Expected ${pkg} -> dev`);
      assert.equal(res.isMismatch, true);
      assert.equal(res.ecosystem, 'composer');
    }

    const phpProd = [
      'monolog/monolog',
      'guzzlehttp/guzzle',
      'doctrine/orm',
      'laravel/framework',
      'symfony/http-foundation',
    ];
    for (const pkg of phpProd) {
      const res = adviseDevPackageScope({ manager: 'composer', name: pkg, scope: 'dev' });
      assert.equal(res.recommendedScope, 'prod', `Expected ${pkg} -> prod`);
      assert.equal(res.isMismatch, true);
    }
  });

  it('stays honest with unknown for unrecognized packages, optional scope, and other managers', () => {
    const unknownNode = adviseDevPackageScope({ manager: 'npm', name: 'my-internal-helper', scope: 'prod' });
    assert.equal(unknownNode.recommendedScope, 'unknown');
    assert.equal(unknownNode.isMismatch, false);
    assert.equal(unknownNode.reasonKey, 'dev.scopeAdvisor.reasonUnknown');

    const unknownPhp = adviseDevPackageScope({ manager: 'composer', name: 'acme/domain-sdk', scope: 'dev' });
    assert.equal(unknownPhp.recommendedScope, 'unknown');
    assert.equal(unknownPhp.isMismatch, false);

    const optionalPkg = adviseDevPackageScope({ manager: 'npm', name: 'typescript', scope: 'optional' });
    assert.equal(optionalPkg.recommendedScope, 'dev');
    assert.equal(optionalPkg.isMismatch, false);

    const cargoPkg = adviseDevPackageScope({ manager: 'cargo', name: 'serde', scope: 'prod' });
    assert.equal(cargoPkg.recommendedScope, 'unknown');
    assert.equal(cargoPkg.isMismatch, false);
  });

  it('returns manifest-accurate scope field labels per manager', () => {
    assert.deepEqual(getScopeFieldLabelsForManager('npm'), {
      ecosystem: 'node',
      prodField: 'dependencies',
      devField: 'devDependencies',
    });
    assert.deepEqual(getScopeFieldLabelsForManager('composer'), {
      ecosystem: 'composer',
      prodField: 'require',
      devField: 'require-dev',
    });
  });
});
