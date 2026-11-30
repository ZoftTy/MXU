import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import * as semver from 'semver';
import ts from 'typescript';

function updateService() {
  const calls: Array<{ command: string; args: Record<string, unknown> }> = [];
  const downloadCalls: Array<{
    url: string;
    savePath: string;
    options: Record<string, unknown> | undefined;
  }> = [];
  const log = { info() {}, warn() {}, error() {} };
  const dependencies: Record<string, unknown> = {
    '@/stores/appStore': {
      useAppStore: {
        getState: () => ({ backendOS: 'windows', backendArch: 'x86_64' }),
      },
    },
    '@/utils/logger': { loggers: { app: log } },
    '@/utils/pendingUpdateVersion': {},
    '@/utils/paths': { joinPath: posix.join, getCacheDir: async () => '/fixture/cache' },
    '@tauri-apps/api/core': {
      invoke: async (command: string, args: Record<string, unknown>) => {
        calls.push({ command, args });
        if (command === 'get_latest_github_release') {
          return {
            tag_name: 'v2.0.0',
            name: 'v2.0.0',
            body: 'Release notes',
            prerelease: false,
            draft: false,
            assets: [
              {
                name: 'app-win-x86_64-v2.0.0.zip',
                browser_download_url:
                  'https://github.com/example/app/releases/download/v2.0.0/app-win-x86_64-v2.0.0.zip',
                url: 'https://api.github.com/repos/example/app/releases/assets/42',
                size: 123,
              },
            ],
          };
        }
        throw new Error(`Unexpected command: ${command}`);
      },
    },
    '@tauri-apps/api/path': { dirname: posix.dirname },
    '@tauri-apps/plugin-fs': { exists: async () => true },
    '@tauri-apps/plugin-http': {},
    '@tauri-apps/plugin-opener': { openPath() {}, openUrl() {} },
    semver,
    i18next: {},
    './configService': { backupConfigBeforeUpdate: async () => {} },
    './proxyService': {
      downloadWithProxy: async (
        url: string,
        savePath: string,
        options?: Record<string, unknown>,
      ) => {
        downloadCalls.push({ url, savePath, options });
        return {
          session_id: 1,
          actual_save_path: savePath,
          detected_filename: null,
        };
      },
    },
  };
  const exports: Record<string, unknown> = {};
  const source = readFileSync(new URL('../src/services/updateService.ts', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  runInNewContext(compiled.outputText, {
    exports,
    URL,
    URLSearchParams,
    require(name: string) {
      assert.ok(Object.hasOwn(dependencies, name), 'Unexpected dependency ' + name);
      return dependencies[name];
    },
  });
  return {
    calls,
    downloadCalls,
    service: exports as unknown as typeof import('../src/services/updateService.ts'),
  };
}

test('a project without a MirrorChyan ID checks GitHub and keeps the private asset URL', async () => {
  const { calls, service } = updateService();

  const result = await service.checkAndPrepareDownload({
    currentVersion: 'v1.0.0',
    githubUrl: 'https://github.com/example/app',
    githubPat: 'github_pat_example',
    proxyUrl: 'http://127.0.0.1:8080',
    channel: 'stable',
  });

  assert.equal(result?.hasUpdate, true);
  assert.equal(result?.versionName, 'v2.0.0');
  assert.equal(result?.downloadSource, 'github');
  assert.equal(result?.filename, 'app-win-x86_64-v2.0.0.zip');
  assert.equal(result?.downloadUrl, 'https://api.github.com/repos/example/app/releases/assets/42');
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    {
      command: 'get_latest_github_release',
      args: {
        owner: 'example',
        repo: 'app',
        channel: 'stable',
        githubPat: 'github_pat_example',
        proxyUrl: 'http://127.0.0.1:8080',
      },
    },
  ]);
});

test('private GitHub assets forward the PAT to the authenticated downloader', async () => {
  const { downloadCalls, service } = updateService();

  const result = await service.downloadUpdate({
    url: 'https://api.github.com/repos/example/app/releases/assets/42',
    savePath: '/fixture/cache/app.zip',
    totalSize: 123,
    githubPat: 'github_pat_example',
  });

  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    success: true,
    actualSavePath: '/fixture/cache/app.zip',
  });
  assert.deepEqual(JSON.parse(JSON.stringify(downloadCalls)), [
    {
      url: 'https://api.github.com/repos/example/app/releases/assets/42',
      savePath: '/fixture/cache/app.zip',
      options: {
        totalSize: 123,
        githubPat: 'github_pat_example',
      },
    },
  ]);
});
