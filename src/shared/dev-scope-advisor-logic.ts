/**
 * Reine Heuristik zur Entscheidungshilfe `dependencies` vs. `devDependencies`
 * sowie Composer `require` vs. `require-dev` (0 Node-/Electron-Imports, strict TS).
 *
 * Grundsatz: Klare, bekannte Signale werden transparent begruendet; unbekannte Pakete
 * bleiben ehrlich `'unknown'` ohne falsches Besserwissen.
 */

type DevScopeRecommendation = 'prod' | 'dev' | 'unknown';
type DevScopeAdvisorEcosystem = 'node' | 'composer' | 'other';

export interface DevScopeFieldLabels {
  ecosystem: DevScopeAdvisorEcosystem;
  prodField: string;
  devField: string;
}

export interface DevScopeAdvice {
  recommendedScope: DevScopeRecommendation;
  reasonKey: string;
  isMismatch: boolean;
  currentScope: 'prod' | 'dev' | 'optional';
  targetScope: 'prod' | 'dev' | null;
  ecosystem: DevScopeAdvisorEcosystem;
}

interface ScopeRule {
  scope: 'prod' | 'dev';
  reasonKey: string;
  exact?: readonly string[];
  prefixes?: readonly string[];
}

const NODE_MANAGERS: ReadonlySet<string> = new Set(['npm', 'pnpm', 'yarn', 'bun']);

const NODE_SCOPE_RULES: readonly ScopeRule[] = [
  {
    scope: 'dev',
    reasonKey: 'dev.scopeAdvisor.reasonNodeTypes',
    prefixes: ['@types/'],
  },
  {
    scope: 'dev',
    reasonKey: 'dev.scopeAdvisor.reasonNodeCompilerRunner',
    exact: ['typescript', 'ts-node', 'tsx', 'nodemon', 'concurrently', 'cross-env', 'rimraf'],
  },
  {
    scope: 'dev',
    reasonKey: 'dev.scopeAdvisor.reasonNodeBundler',
    exact: [
      'vite',
      'webpack',
      'webpack-cli',
      'webpack-dev-server',
      'esbuild',
      'rollup',
      'tsup',
      'parcel',
      'turbo',
      'electron-builder',
      'electron-vite',
      'electron-forge',
    ],
    prefixes: ['@vitejs/', '@rollup/', '@electron-forge/'],
  },
  {
    scope: 'dev',
    reasonKey: 'dev.scopeAdvisor.reasonNodeLintFormat',
    exact: ['eslint', 'prettier', 'stylelint', 'knip', 'husky', 'lint-staged', 'commitlint', 'release-it', 'repomix'],
    prefixes: [
      'eslint-',
      '@eslint/',
      '@typescript-eslint/',
      '@biomejs/',
      'prettier-',
      'stylelint-',
      '@commitlint/',
      '@release-it/',
    ],
  },
  {
    scope: 'dev',
    reasonKey: 'dev.scopeAdvisor.reasonNodeTest',
    exact: ['vitest', 'jest', 'ts-jest', 'mocha', 'chai', 'sinon', 'playwright', 'cypress', 'storybook', 'c8', 'nyc'],
    prefixes: ['@vitest/', '@jest/', '@playwright/', '@testing-library/', '@storybook/'],
  },
  {
    scope: 'prod',
    reasonKey: 'dev.scopeAdvisor.reasonNodeFramework',
    exact: [
      'react',
      'react-dom',
      'react-router',
      'react-router-dom',
      'vue',
      'vue-router',
      'pinia',
      'svelte',
      'next',
      'nuxt',
      'solid-js',
      'preact',
      'express',
      'fastify',
      'koa',
      'hono',
      'socket.io',
      'ws',
    ],
    prefixes: ['@angular/', '@nestjs/'],
  },
  {
    scope: 'prod',
    reasonKey: 'dev.scopeAdvisor.reasonNodeHttpRuntime',
    exact: [
      'axios',
      'got',
      'ky',
      'node-fetch',
      'undici',
      'graphql',
      'zod',
      'valibot',
      'yup',
      'joi',
      'ajv',
      'dompurify',
      'dayjs',
      'date-fns',
      'luxon',
      'lodash',
      'lodash-es',
      'uuid',
      'nanoid',
      'i18next',
      'dotenv',
      'pino',
      'winston',
    ],
    prefixes: ['@apollo/'],
  },
  {
    scope: 'prod',
    reasonKey: 'dev.scopeAdvisor.reasonNodeDatabase',
    exact: [
      'prisma',
      '@prisma/client',
      'drizzle-orm',
      'typeorm',
      'sequelize',
      'mongoose',
      'pg',
      'mysql2',
      'better-sqlite3',
      'sqlite3',
      'ioredis',
      'redis',
    ],
  },
];

const COMPOSER_SCOPE_RULES: readonly ScopeRule[] = [
  {
    scope: 'dev',
    reasonKey: 'dev.scopeAdvisor.reasonPhpTest',
    exact: ['mockery/mockery', 'fakerphp/faker', 'fzaninotto/faker'],
    prefixes: ['phpunit/', 'pestphp/', 'codeception/', 'behat/'],
  },
  {
    scope: 'dev',
    reasonKey: 'dev.scopeAdvisor.reasonPhpQuality',
    exact: [
      'vimeo/psalm',
      'friendsofphp/php-cs-fixer',
      'squizlabs/php_codesniffer',
      'rector/rector',
      'laravel/pint',
      'phpmd/phpmd',
      'phpro/grumphp',
    ],
    prefixes: ['phpstan/', 'psalm/'],
  },
  {
    scope: 'dev',
    reasonKey: 'dev.scopeAdvisor.reasonPhpDevTool',
    exact: [
      'roave/security-advisories',
      'symfony/debug-bundle',
      'symfony/web-profiler-bundle',
      'symfony/maker-bundle',
      'barryvdh/laravel-debugbar',
      'barryvdh/laravel-ide-helper',
      'laravel/sail',
    ],
  },
  {
    scope: 'prod',
    reasonKey: 'dev.scopeAdvisor.reasonPhpRuntime',
    exact: [
      'monolog/monolog',
      'guzzlehttp/guzzle',
      'laravel/framework',
      'symfony/routing',
      'symfony/console',
      'symfony/mailer',
      'symfony/framework-bundle',
      'symfony/dependency-injection',
      'symfony/uid',
      'nesbot/carbon',
      'ramsey/uuid',
      'vlucas/phpdotenv',
      'twig/twig',
      'phpmailer/phpmailer',
      'league/flysystem',
      'league/commonmark',
      'slim/slim',
    ],
    prefixes: ['guzzlehttp/', 'doctrine/', 'symfony/http-', 'psr/', 'illuminate/'],
  },
];

function matchScopeRules(
  pkgNameLower: string,
  rules: readonly ScopeRule[]
): { scope: 'prod' | 'dev'; reasonKey: string } | null {
  for (const rule of rules) {
    if (rule.exact?.includes(pkgNameLower)) {
      return { scope: rule.scope, reasonKey: rule.reasonKey };
    }
    if (rule.prefixes?.some((prefix) => pkgNameLower.startsWith(prefix))) {
      return { scope: rule.scope, reasonKey: rule.reasonKey };
    }
  }
  return null;
}

/**
 * Liefert die manifest-spezifischen Feldnamen (`dependencies` / `devDependencies` vs. `require` / `require-dev`).
 */
export function getScopeFieldLabelsForManager(manager: unknown): DevScopeFieldLabels {
  const mgr = String(manager || '')
    .trim()
    .toLowerCase();
  if (mgr === 'composer') {
    return {
      ecosystem: 'composer',
      prodField: 'require',
      devField: 'require-dev',
    };
  }
  if (NODE_MANAGERS.has(mgr)) {
    return {
      ecosystem: 'node',
      prodField: 'dependencies',
      devField: 'devDependencies',
    };
  }
  return {
    ecosystem: 'other',
    prodField: 'dependencies',
    devField: 'dev-dependencies',
  };
}

/**
 * Bewertet ein Projekt-Paket transparent als `'prod'`, `'dev'` oder `'unknown'`
 * und erkennt potenzielle Fehlzuordnungen gegenueber dem aktuellen Scope.
 */
export function adviseDevPackageScope(params: { manager?: unknown; name?: unknown; scope?: unknown }): DevScopeAdvice {
  const mgr = String(params?.manager || '')
    .trim()
    .toLowerCase();
  const pkgNameLower = String(params?.name || '')
    .trim()
    .toLowerCase();
  const rawScope = String(params?.scope || 'prod')
    .trim()
    .toLowerCase();
  const currentScope: 'prod' | 'dev' | 'optional' =
    rawScope === 'dev' ? 'dev' : rawScope === 'optional' ? 'optional' : 'prod';

  const ecosystem: DevScopeAdvisorEcosystem = NODE_MANAGERS.has(mgr)
    ? 'node'
    : mgr === 'composer'
      ? 'composer'
      : 'other';

  if (!pkgNameLower || ecosystem === 'other') {
    return {
      recommendedScope: 'unknown',
      reasonKey: 'dev.scopeAdvisor.reasonUnknown',
      isMismatch: false,
      currentScope,
      targetScope: null,
      ecosystem,
    };
  }

  const rules = ecosystem === 'composer' ? COMPOSER_SCOPE_RULES : NODE_SCOPE_RULES;
  const matched = matchScopeRules(pkgNameLower, rules);

  if (!matched) {
    return {
      recommendedScope: 'unknown',
      reasonKey: 'dev.scopeAdvisor.reasonUnknown',
      isMismatch: false,
      currentScope,
      targetScope: null,
      ecosystem,
    };
  }

  const isMismatch =
    (currentScope === 'prod' && matched.scope === 'dev') || (currentScope === 'dev' && matched.scope === 'prod');

  return {
    recommendedScope: matched.scope,
    reasonKey: matched.reasonKey,
    isMismatch,
    currentScope,
    targetScope: isMismatch ? matched.scope : null,
    ecosystem,
  };
}
