import test from 'node:test';
import assert from 'node:assert/strict';
import { downloadPercent, installationRunning, installationStep, runtimeInstallationInfo } from '../src/runtimeInstallation.ts';

test('下载百分比仅由真实总字节计算；未知大小和验证阶段不显示假进度', () => {
  assert.equal(downloadPercent({ phase: 'downloading', downloaded: 64, total: 100 }), 64);
  assert.equal(downloadPercent({ phase: 'downloading', downloaded: 64, total: null }), undefined);
  assert.equal(downloadPercent({ phase: 'downloading', downloaded: 64, total: 0 }), undefined);
  assert.equal(downloadPercent({ phase: 'verifying', downloaded: 100, total: 100 }), undefined);
  assert.equal(downloadPercent({ phase: 'downloading', downloaded: 101, total: 100 }), 100);
});
test('步骤和忙碌状态区分校验、安装、登录与终止结果', () => {
  for (const phase of ['checking', 'downloading', 'installing', 'verifying']) assert.equal(installationRunning({ phase }), true);
  for (const phase of ['ready', 'failed', 'cancelled']) assert.equal(installationRunning({ phase }), false);
  assert.equal(installationStep({ phase: 'verifying' }), 2);
  assert.equal(installationStep({ phase: 'ready' }), 3);
});
test('CLI 安装信息提供对应发行渠道、文件校验和登录提示', () => {
  assert.match(runtimeInstallationInfo('antigravity').checksum, /SHA-512/);
  assert.match(runtimeInstallationInfo('opencode').channel, /1\.x/);
  assert.match(runtimeInstallationInfo('opencode').checksum, /SHA512/);
  assert.match(runtimeInstallationInfo('kimi_code').checksum, /SHA256/);
  assert.match(runtimeInstallationInfo('pi').loginHint, /\/login/);
  assert.equal(runtimeInstallationInfo('codex').loginLabel, '打开 CLI 登录');
});
