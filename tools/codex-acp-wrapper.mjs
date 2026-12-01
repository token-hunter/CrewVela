// Locked adapter bridge. Never modify the installed package: preserve its module
// URL so createRequire and bundled Codex discovery still resolve beside it.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// npm exec exposes its pinned installation through PATH, so installed builds
// can use this same bridge without embedding the developer's checkout path.
export async function resolveAdapterEntry(pathValue = process.env.PATH ?? '') {
  for (const directory of pathValue.split(path.delimiter).filter(Boolean)) {
    const roots = [path.join(directory, 'node_modules')];
    if (path.basename(directory) === '.bin') roots.unshift(path.dirname(directory));
    roots.push(path.resolve(directory, '../lib/node_modules'));
    for (const root of roots) {
      const entry = path.join(root, '@agentclientprotocol/codex-acp/dist/index.js');
      try {
        const pkg = JSON.parse(await readFile(path.join(root, '@agentclientprotocol/codex-acp/package.json'), 'utf8'));
        if (pkg.version === '1.11.0') { await readFile(entry); return entry; }
      } catch (error) {
        if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
      }
    }
  }
  throw new Error('Pinned codex-acp 1.11.0 was not found on the runtime PATH');
}

export function patchAdapter(source, originalUrl) {
  const replaceOnce = (before, after) => {
    if (source.split(before).length !== 2) throw new Error(`Unsupported codex-acp 1.11.0 source marker: ${before.slice(0, 60)}`);
    source = source.replace(before, after);
  };
  replaceOnce('  let codex;\n  if (codexPath) {',
    `  let codex;
  if (process.env.CREWVELA_CODEX_SQLITE_HOME !== undefined) {
    codex = crewvelaStartIsolatedAppServer(codexPath, process.env.CREWVELA_CODEX_SQLITE_HOME, spawnEnv);
  } else if (codexPath) {`);
  replaceOnce('function startCodexConnection(codexPath, env) {', `${crewvelaStartIsolatedAppServer.toString()}
function startCodexConnection(codexPath, env) {`);
  return source.replaceAll('import.meta.url', JSON.stringify(originalUrl));
}

function crewvelaStartIsolatedAppServer(codexPath, home, inherited) {
  if (!codexPath || !path.isAbsolute(codexPath) || !path.isAbsolute(home) || home.includes('\0')) {
    throw new Error('CrewVela Codex isolation requires an absolute CLI and storage path');
  }
  const env = { ...inherited, CODEX_HOME: home, CODEX_SQLITE_HOME: home };
  const override = `sqlite_home=${home}`;
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(codexPath)) {
    // Keep the native npm shim without handing its paths to an interpolating shell.
    // cmd quoting protects spaces/metacharacters but cannot disable percent expansion.
    if (/["%!^\r\n]/.test(codexPath + home)) {
      throw new Error('CrewVela Codex isolation cannot quote these paths for a Windows batch launcher');
    }
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/v:off', '/c', `""${codexPath}" -c "${override}" app-server"`],
      { env, windowsVerbatimArguments: true });
  }
  return spawn(codexPath, ['-c', override, 'app-server'], { env });
}

async function main() {
  const entry = process.argv[2] ?? await resolveAdapterEntry();
  const originalUrl = pathToFileURL(entry).href;
  if (process.env.CREWVELA_CODEX_SQLITE_HOME === undefined) {
    await import(originalUrl);
    return;
  }
  const pkg = JSON.parse(await readFile(new URL('../package.json', originalUrl), 'utf8'));
  if (pkg.version !== '1.11.0') throw new Error('CrewVela Codex isolation requires codex-acp 1.11.0');
  const patched = patchAdapter((await readFile(entry, 'utf8')).replaceAll('\r\n', '\n'), originalUrl);
  await import('data:text/javascript;base64,' + Buffer.from(patched).toString('base64'));
}
if (process.env.CREWVELA_CODEX_ACP_BRIDGE === '1') await main();
