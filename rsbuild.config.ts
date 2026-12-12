import path from 'path';
import { defineConfig, loadEnv, rspack } from '@rsbuild/core';
import { pluginReact } from '@rsbuild/plugin-react';
import { pluginSass } from '@rsbuild/plugin-sass';

// Load .env.production into process.env before `source.define` reads it below.
// Heroku's build doesn't surface it otherwise; a missing file is a no-op.
loadEnv({ mode: 'production' });

const isStaticBuild = process.env.NEXT_PUBLIC_APP_BUILD === 'true';

// Vendored Deriv dtrader-template (full DTrader). Compiled in this same build;
// each package gets rule-scoped resolve aliases replicating its own webpack config,
// and react-router is scoped to the v5 copy nested under react-router-dom@5 so the
// vendored routes can run inside the host app without touching its react-router v8.
const dtraderRoot = path.resolve(__dirname, './vendor/dtrader');
const dtraderSrc = (pkg: string) => path.resolve(dtraderRoot, 'packages', pkg, 'src');
const rrDom5 = path.resolve(__dirname, './node_modules/react-router-dom');
const rr5 = path.resolve(__dirname, './node_modules/react-router-dom/node_modules/react-router');
const rrV5Alias = {
  'react-router-dom': rrDom5,
  'react-router': rr5,
  'react-joyride': path.resolve(dtraderRoot, 'shims/react-joyride.js'),
};
const dtraderCoreSrc = dtraderSrc('core');
const dtraderTraderSrc = dtraderSrc('trader');
const dtraderReportsSrc = dtraderSrc('reports');
const dtraderOtherSrc = ['components', 'shared', 'stores', 'api', 'api-v2', 'utils'].map(dtraderSrc);

const svgIdPrefix = (_node: unknown, info: { path?: string }) => {
    if (!info.path) return 'svg';
    return path
        .relative(dtraderRoot, info.path)
        .replace(/\.svg$/, '')
        .replace(/[^\w-]/g, '_');
};

// Vendored dtrader-template packages. Aliases point at the package ROOTS so
// both bare imports (resolved via package.json main, patched to src/index.tsx
// for trader/reports whose shipped main points at excluded dist bundles) and
// explicit subpaths like '@deriv/trader/src/Stores' resolve; webpack keys only
// prefix-match when followed by '/', so '@deriv/api' never catches '@deriv/api-v2'.
// These MUST also be spread into each rule-scoped resolve below: rspack replaces
// (not merges) the global alias map for modules matched by a rule that declares
// its own resolve.alias.
const baseAliases = {
  react: path.dirname(require.resolve('react/package.json')),
  'react-dom': path.dirname(require.resolve('react-dom/package.json')),
  '@/external': path.resolve(__dirname, './src/external'),
  '@deriv/utils': path.resolve(dtraderRoot, 'packages/utils'),
  '@deriv/shared': path.resolve(dtraderRoot, 'packages/shared'),
  '@deriv/components': path.resolve(dtraderRoot, 'packages/components'),
  '@deriv/stores': path.resolve(dtraderRoot, 'packages/stores'),
  '@deriv/api': path.resolve(dtraderRoot, 'packages/api'),
  '@deriv/api-v2': path.resolve(dtraderRoot, 'packages/api-v2'),
  '@deriv/trader': path.resolve(dtraderRoot, 'packages/trader'),
  '@deriv/reports': path.resolve(dtraderRoot, 'packages/reports'),
  '@deriv/core': path.resolve(dtraderRoot, 'packages/core'),
};

// Resolve smartcharts from wherever the package actually lives so the asset
// copy works both standalone and inside the monorepo (npm workspaces hoist the
// package to the repo root, so a cwd-relative './node_modules/...' glob fails).
const smartchartsDist = path.join(
  path.dirname(require.resolve('@deriv-com/smartcharts-champion/package.json')),
  'dist'
);

export default defineConfig({
  plugins: [
    pluginSass({
      sassLoaderOptions: {
        sourceMap: true,
        // The vendored dtrader-template build injects @deriv/shared's sass
        // resources (mixins/devices/constants) into every scss compile via
        // sass-resources-loader. Replicate that for vendor files only.
        additionalData: (content: string, loaderContext: { resourcePath: string }) => {
          const resource_path = loaderContext.resourcePath.replace(/\\/g, '/');
          if (!resource_path.includes('vendor/dtrader/packages')) return content;
          const resources = [
            'constants/layout.scss',
            'mixins.scss',
            'fonts.scss',
            'inline-icons.scss',
            'devices.scss',
          ]
            .map(file =>
              path.resolve(dtraderRoot, 'packages/shared/src/styles', file).replace(/\\/g, '/')
            )
            .map(file => `@import "${file}";`)
            .join('\n');
          return `${resources}\n${content}`;
        },
      },
      exclude: /node_modules/,
    }),
    pluginReact(),
  ],
  source: {
    entry: { index: './src/main.tsx' },
    define: {
      'process.env': {
        // Deriv app id — drives OAuth login/sign-up and WebSocket connections. The
        // preview pipeline sets this from BOT_APP_ID (see scripts/build-previews.js);
        // sibling templates use the same name. Falls back to Deriv's public bot app
        // id so a fresh clone (no .env) still logs in and connects out of the box.
        NEXT_PUBLIC_DERIV_APP_ID: JSON.stringify(process.env.NEXT_PUBLIC_DERIV_APP_ID ?? '1089'),
        // Authoritative environment signal. The bot's URL resolver (config.ts) and
        // the vendored deriv-core OAuth resolver both read this so endpoints stay consistent
        // on a deployed partner domain (where hostname detection can't match Deriv).
        NEXT_PUBLIC_DERIV_ENV: JSON.stringify(process.env.NEXT_PUBLIC_DERIV_ENV ?? ''),
        // Partner referral link for affiliate attribution on OAuth login/sign-up.
        NEXT_PUBLIC_DERIV_REFERRAL_LINK: JSON.stringify(process.env.NEXT_PUBLIC_DERIV_REFERRAL_LINK ?? ''),
        // Partner app name. The BFF writes this into .env.production at deploy time; the header
        // logo+name mark and the document title read it (with brand.config / default fallback).
        NEXT_PUBLIC_DERIV_APP_NAME: JSON.stringify(process.env.NEXT_PUBLIC_DERIV_APP_NAME ?? ''),
        // Marks the static preview build (served under /bot/preview); drives the
        // router basename so React Router resolves under that path prefix.
        NEXT_PUBLIC_APP_BUILD: JSON.stringify(process.env.NEXT_PUBLIC_APP_BUILD ?? ''),
        // Env constants the vendored dtrader-template reads via DefinePlugin in its own build.
        REF_NAME: JSON.stringify(''),
        TRANSLATIONS_CDN_URL: JSON.stringify(''),
        GD_CLIENT_ID: JSON.stringify(process.env.GD_CLIENT_ID),
        GD_APP_ID: JSON.stringify(process.env.GD_APP_ID),
        GD_API_KEY: JSON.stringify(process.env.GD_API_KEY),
      },
    },
    alias: {
      ...baseAliases,
      '@/components': path.resolve(__dirname, './src/components'),
      '@/hooks': path.resolve(__dirname, './src/hooks'),
      '@/utils': path.resolve(__dirname, './src/utils'),
      '@/constants': path.resolve(__dirname, './src/constants'),
      '@/stores': path.resolve(__dirname, './src/stores'),
      '@/services': path.resolve(__dirname, './src/services'),
    },
  },
  output: {
    assetPrefix: isStaticBuild ? '/bot/preview/' : '/',
    distPath: {
      root: isStaticBuild ? 'out/preview' : 'dist',
    },
    copy: [
      {
        from: path.join(smartchartsDist, '*'),
        to: 'js/smartcharts/[name][ext]',
        globOptions: { ignore: ['**/*.LICENSE.txt'] },
      },
      // The flutter/canvaskit chart renderer lives in dist/chart/ and must keep its
      // directory structure so SmartCharts can load /js/smartcharts/chart/canvaskit/...
      { from: path.join(smartchartsDist, 'chart'), to: 'js/smartcharts/chart' },
      // Flutter resolves its asset bundle (AssetManifest.json, FontManifest.json, fonts,
      // packages) against the SmartCharts public path — /js/smartcharts/assets/ — even
      // though the engine files load from chart/. Mirror dist/assets/ there, preserving
      // structure. Without this the dev server's SPA fallback returns index.html and
      // flutter aborts booting on a JSON parse error, leaving the chart stuck on
      // "Retrieving Chart Data…".
      { from: path.join(smartchartsDist, 'assets'), to: 'js/smartcharts/assets' },
      { from: path.join(smartchartsDist, 'assets/*'), to: 'assets/[name][ext]' },
      { from: path.join(smartchartsDist, 'assets/fonts/*'), to: 'assets/fonts/[name][ext]' },
      { from: path.join(smartchartsDist, 'assets/shaders/*'), to: 'assets/shaders/[name][ext]' },
      { from: path.join(__dirname, 'public') },
    ],
  },
  html: { template: './index.html' },
  server: {
    compress: true,
  },
  dev: { hmr: true, lazyCompilation: false },
  tools: {
    rspack(config, { appendPlugins, appendRules }) {
      // @deriv-com/quill-ui@1.x vendors a React 18 jsx-runtime that reads
      // React.__SECRET_INTERNALS_…ReactCurrentOwner (removed in React 19). Remap
      // it to React's own jsx-runtime so ThemeProvider / Chip / Link etc. work.
      appendPlugins(
        new rspack.NormalModuleReplacementPlugin(
          /@deriv-com[\\/]quill-ui[\\/]dist[\\/]jsx-runtime[^/]*\.js$/,
          path.resolve(__dirname, './src/utils/quill-ui-jsx-runtime-shim.js')
        )
      );
      appendRules([
        {
          test: /\.xml$/,
          exclude: /node_modules/,
          use: 'raw-loader',
        },
        // --- Vendored dtrader-template: per-package scoped aliases (from each
        // package's own build/constants.js ALIASES) plus react-router v5 ---
        {
          test: /\.(js|jsx|ts|tsx)$/,
          include: [dtraderCoreSrc],
          resolve: {
            alias: {
              ...baseAliases,
              ...rrV5Alias,
              App: path.resolve(dtraderCoreSrc, 'App'),
              Assets: path.resolve(dtraderCoreSrc, 'Assets'),
              Constants: path.resolve(dtraderCoreSrc, 'Constants'),
              Fonts: path.resolve(dtraderCoreSrc, 'public/fonts'),
              Images: path.resolve(dtraderCoreSrc, 'public/images'),
              Modules: path.resolve(dtraderCoreSrc, 'Modules'),
              Sass: path.resolve(dtraderCoreSrc, 'sass'),
              Services: path.resolve(dtraderCoreSrc, 'Services'),
              Stores: path.resolve(dtraderCoreSrc, 'Stores'),
              Translations: path.resolve(dtraderCoreSrc, 'public/translations'),
              Utils: path.resolve(dtraderCoreSrc, 'Utils'),
              _common: path.resolve(dtraderCoreSrc, '_common'),
            },
          },
        },
        {
          test: /\.(js|jsx|ts|tsx)$/,
          include: [dtraderTraderSrc],
          resolve: {
            alias: {
              ...baseAliases,
              ...rrV5Alias,
              AppV2: path.resolve(dtraderTraderSrc, 'AppV2'),
              Assets: path.resolve(dtraderTraderSrc, 'Assets'),
              Constants: path.resolve(dtraderTraderSrc, 'Constants'),
              Fonts: path.resolve(dtraderTraderSrc, 'public/fonts'),
              Images: path.resolve(dtraderTraderSrc, 'public/images'),
              Modules: path.resolve(dtraderTraderSrc, 'Modules'),
              Sass: path.resolve(dtraderTraderSrc, 'sass'),
              Services: path.resolve(dtraderTraderSrc, 'Services'),
              Stores: path.resolve(dtraderTraderSrc, 'Stores'),
              Translations: path.resolve(dtraderTraderSrc, 'public/translations'),
              Types: path.resolve(dtraderTraderSrc, 'Types'),
              Utils: path.resolve(dtraderTraderSrc, 'Utils'),
              _common: path.resolve(dtraderTraderSrc, '_common'),
            },
          },
        },
        {
          test: /\.(js|jsx|ts|tsx)$/,
          include: [dtraderReportsSrc],
          resolve: {
            alias: {
              ...baseAliases,
              ...rrV5Alias,
              Components: path.resolve(dtraderReportsSrc, 'Components'),
              Constants: path.resolve(dtraderReportsSrc, 'Constants'),
              Containers: path.resolve(dtraderReportsSrc, 'Containers'),
              Modules: path.resolve(dtraderReportsSrc, 'Modules'),
              Sass: path.resolve(dtraderReportsSrc, 'sass'),
              Stores: path.resolve(dtraderReportsSrc, 'Stores'),
              Types: path.resolve(dtraderReportsSrc, 'Types'),
              _common: path.resolve(dtraderReportsSrc, '_common'),
            },
          },
        },
        {
          test: /\.(js|jsx|ts|tsx)$/,
          include: dtraderOtherSrc,
          resolve: { alias: { ...baseAliases, ...rrV5Alias } },
        },
        // SVGs: svgr for component imports (mirrors the template's svg_loaders);
        // src/public/** SVGs stay plain assets under the default asset rule.
        {
          test: /\.svg$/,
          include: [dtraderRoot],
          exclude: [/src[\\/]public[\\/]/],
          type: 'javascript/auto',
          use: [
            {
              loader: require.resolve('@svgr/webpack'),
              options: {
                svgoConfig: {
                  plugins: [
                    {
                      name: 'preset-default',
                      params: {
                        overrides: {
                          removeTitle: false,
                          removeUselessStrokeAndFill: false,
                          removeViewBox: false,
                        },
                      },
                    },
                    { name: 'prefixIds', params: { prefix: svgIdPrefix } },
                  ],
                },
              },
            },
          ],
        },
      ]);
      return config;
    },
  },
});
