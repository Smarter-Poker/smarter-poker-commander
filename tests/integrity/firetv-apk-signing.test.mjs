import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
const root = resolve(import.meta.dirname, '../..');
const policy = join(root, 'apps/firetv-kiosk/signing-policy.sh');
function fixture(run) {
  const dir = mkdtempSync(join(tmpdir(), 'apk-signing-test-'));
  try {
    mkdirSync(join(dir, 'public/downloads'), {recursive:true});
    writeFileSync(join(dir, 'public/downloads/commander-tv-kiosk.apk'), 'retained-public-artifact');
    return run(dir);
  } finally { rmSync(dir, {recursive:true, force:true}); }
}
function check(dir, expression, extra={}) {
  const env = {...process.env, REPO_ROOT:dir, OUT_APK:join(dir,'public/downloads/commander-tv-kiosk.apk'), DEVELOPER_BUILD:'0'};
  for (const name of ['COMMANDER_APK_KEYSTORE','COMMANDER_APK_KEYSTORE_PASS','COMMANDER_APK_KEY_ALIAS']) delete env[name];
  return spawnSync('bash', ['-c', 'source "$1"; '+expression, 'policy-test', policy], {env:{...env,...extra},encoding:'utf8'});
}
test('release refuses missing signing inputs before Android tools or compilation', () => {
  const env={...process.env,ANDROID_SDK_ROOT:'/unavailable-test-sdk'};
  for(const n of ['COMMANDER_APK_KEYSTORE','COMMANDER_APK_KEYSTORE_PASS','COMMANDER_APK_KEY_ALIAS'])delete env[n];
  const r=spawnSync('bash',[join(root,'apps/firetv-kiosk/build-apk.sh')],{env,encoding:'utf8'});
  assert.notEqual(r.status,0); assert.match(r.stderr,/keystore, password and alias are required before compilation/);
  assert.doesNotMatch(r.stderr,/SDK not found/);
});
test('developer signing requires explicit non-public output, including symlink resolution',()=>fixture(dir=>{
  assert.notEqual(check(dir,'validate_signing_inputs',{DEVELOPER_BUILD:'1'}).status,0);
  assert.equal(check(dir,'validate_signing_inputs',{DEVELOPER_BUILD:'1',OUT_APK:join(dir,'development.apk')}).status,0);
  symlinkSync(join(dir,'public'),join(dir,'public-alias'));
  assert.notEqual(check(dir,'validate_signing_inputs',{DEVELOPER_BUILD:'1',OUT_APK:join(dir,'public-alias/hidden.apk')}).status,0);
  symlinkSync(join(dir,'development.apk'),join(dir,'public/outbound.apk'));
  assert.notEqual(check(dir,'validate_signing_inputs',{DEVELOPER_BUILD:'1',OUT_APK:join(dir,'public/outbound.apk')}).status,0);
}));
test('partial release configuration refuses without revealing fixture input',()=>fixture(dir=>{
  writeFileSync(join(dir,'test-keystore'),'inert fixture; never a key');
  const r=check(dir,'validate_signing_inputs',{COMMANDER_APK_KEYSTORE:join(dir,'test-keystore'),COMMANDER_APK_KEYSTORE_PASS:'nonsecret-test-fixture'});
  assert.notEqual(r.status,0);assert.doesNotMatch(r.stderr,/nonsecret-test-fixture/);
}));
test('same signer passes, rotated or unreadable signer refuses and public bytes remain intact',()=>fixture(dir=>{
  const signer=join(dir,'apksigner-stub');
  writeFileSync(signer,`#!/usr/bin/env bash
case "$3" in *candidate*) printf 'Signer #1 certificate SHA-256 digest: %s\\n' "$CANDIDATE_DIGEST";; *) printf 'Signer #1 certificate SHA-256 digest: stable\\n';; esac
`,{mode:0o700});
  for(const [digest,ok] of [['stable',true],['rotated',false],['',false]]){
    const r=check(dir,'verify_release_identity "$REPO_ROOT/candidate.apk"',{APKSIGNER:signer,CANDIDATE_DIGEST:digest});
    assert.equal(r.status===0,ok,r.stderr);
    assert.equal(readFileSync(join(dir,'public/downloads/commander-tv-kiosk.apk'),'utf8'),'retained-public-artifact');
  }
}));
