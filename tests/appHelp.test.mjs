import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {trustedReleaseUrl,releaseInstallerUrl,APP_REPOSITORY_URL,APP_RELEASES_URL} from '../src/appHelp.ts';
test('update actions accept only a validated tag of the configured repository',()=>{
 for(const tag of ['v1.2.3','1.2.3+build.1','v0.1.1-beta.20261128','v1.2.3-beta.1+build.1'])assert.equal(trustedReleaseUrl(`${APP_RELEASES_URL}/tag/${tag}`),true,tag);
 for(const url of ['javascript:alert(1)','file:///tmp/test','https://evil.invalid/v1.2.3',`${APP_RELEASES_URL}/tag/v1.2.3?redirect=bad`,`${APP_RELEASES_URL}/tag/v1.2.3#x`,`${APP_RELEASES_URL}/tag/nested/v1.2.3`,`${APP_RELEASES_URL}/tag/v1.2.3-rc.1`,`${APP_RELEASES_URL}/tag/v1.2.3-beta.01`,`${APP_RELEASES_URL}/tag/v1.2.3-beta.1%2Ffile.exe`,'https://user:pass@github.com/token-hunter/CrewVela/releases/tag/v1.2.3'])assert.equal(trustedReleaseUrl(url),false,url);
});
test('manual update downloads a compatible installer asset from the selected official release', () => {
 const tag = 'v0.1.15-beta.20261205';
 const release = `${APP_RELEASES_URL}/tag/${tag}`;
 const installer = 'CrewVela-0.1.15-beta.20261205-windows-x64-setup.exe';
 assert.equal(releaseInstallerUrl(release, installer), `${APP_RELEASES_URL}/download/${tag}/${installer}`);
 for (const asset of [null, '../CrewVela-x64-setup.exe', 'CrewVela-%2F-x64-setup.exe', 'CrewVela-x64-setup.exe\n', 'CrewVela-x64-setup.exe.sig', 'CrewVela-macos.app.tar.gz']) {
   assert.equal(releaseInstallerUrl(release, asset), undefined, String(asset));
 }
 assert.equal(releaseInstallerUrl('https://example.com/releases/tag/v1.2.3', installer), undefined);
});
test('backend and about links use the same project and privacy stays bundled',()=>{
 const backend=readFileSync('src-tauri/src/app_help.rs','utf8');assert.ok(backend.includes(`const REPOSITORY: &str = "${APP_REPOSITORY_URL}"`));
 const privacy=readFileSync('docs/privacy.md','utf8');for(const scope of ['CLI','模型服务','手动检查应用更新','分别管理'])assert.ok(privacy.includes(scope));
 assert.doesNotMatch(privacy,/所有数据绝不离开本机|保证.*加密|GDPR.*合规/);
});

test('release manifest keeps the signed Windows and Apple Silicon update paths separate',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'crewvela-updater-test-'));
 try {
  const tag='v0.1.11-beta.20261201';
  const windows='CrewVela-0.1.11-beta.20261201-windows-x64-setup.exe';
  const mac='CrewVela-0.1.11-beta.20261201-macos-aarch64.app.tar.gz';
  const dmg='CrewVela_0.1.11-beta.20261201_macos_aarch64.dmg';
  for(const [name,signature] of [[windows,'V2lu'],[mac,'TWFj'],[dmg,'VEVT']]){
   await writeFile(join(directory,name),'fixture');
   await writeFile(join(directory,name+'.sig'),signature);
  }
  const run=(script,...names)=>spawnSync(process.execPath,[script,tag,...names.map(name=>join(directory,name))],{encoding:'utf8'});
  const script='scripts/make-update-manifest.mjs';
  const result=run(script,windows,mac);
  assert.equal(result.status,0,result.stderr);
  const manifest=JSON.parse(await readFile(join(directory,'crewvela-update.json'),'utf8'));
  assert.deepEqual(manifest,{version:tag.slice(1),platforms:{
   'windows-x86_64':{url:`${APP_RELEASES_URL}/download/${tag}/${windows}`,signature:'V2lu'},
   'darwin-aarch64':{url:`${APP_RELEASES_URL}/download/${tag}/${mac}`,signature:'TWFj'},
  }});
  assert.notEqual(run(script,dmg).status,0,'DMG cannot be used as an in-app update');
  assert.notEqual(run(script,mac,mac).status,0,'duplicate architecture cannot silently replace an entry');
  assert.equal(run('scripts/make-windows-update-manifest.mjs',windows).status,0);
  assert.deepEqual(Object.keys(JSON.parse(await readFile(join(directory,'crewvela-update.json'),'utf8')).platforms),['windows-x86_64']);
 } finally {
  await rm(directory,{recursive:true,force:true});
 }
});
