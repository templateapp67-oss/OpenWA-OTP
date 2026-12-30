import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openwa-otp-test-'));
const env = { ...process.env, OPENWA_STATE_DIR: dir, NODE_ENV: 'test' };
function run(code, extra={}) {
  const r = spawnSync(process.execPath, ['--input-type=module','-e',
    'import assert from "node:assert/strict"; import * as otp from "./src/otp.js"; '+code],
    { env: {...env,...extra}, encoding:'utf8' });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  return r.stdout;
}
test('OTP and cooldown survive restart, single use and application isolation', () => {
  run(`assert.equal(otp.reserveRecipientSend('12025550123').limited,false);
    assert.equal(otp.reserveRecipientSend('12025550123').limited,true);
    otp.saveOtp('new-user','12025550123','847295',300); otp.finishRecipientSend('12025550123');`);
  const raw = fs.readFileSync(path.join(dir,'data','otp-state.json'),'utf8');
  assert.ok(!raw.includes('847295')); assert.ok(!raw.includes('12025550123'));
  run(`assert.equal(otp.reserveRecipientSend('12025550123').limited,true);
    assert.equal(otp.verifyOtp('other','12025550123','847295').ok,false);
    assert.equal(otp.verifyOtp('new-user','12025550123','847295').ok,true);
    assert.equal(otp.verifyOtp('new-user','12025550123','847295').ok,false);`);
  run(`assert.equal(otp.verifyOtp('new-user','12025550123','847295').ok,false);`);
});
test('wrong attempts persisted and terminal limit removes challenge', () => {
  run(`otp.saveOtp('new-user','12025550124','847295',300);
    for(let i=0;i<4;i++) assert.equal(otp.verifyOtp('new-user','12025550124','000000').ok,false);`);
  run(`assert.equal(otp.verifyOtp('new-user','12025550124','000000').status,429);
    assert.equal(otp.verifyOtp('new-user','12025550124','847295').ok,false);`);
});
test('expiry and resend invalidation fail closed', () => {
  run(`otp.saveOtp('new-user','12025550125','847295',-1);
    assert.equal(otp.verifyOtp('new-user','12025550125','847295').ok,false);
    otp.saveOtp('new-user','12025550125','847296',300);
    otp.invalidateOtp('new-user','12025550125');
    assert.equal(otp.verifyOtp('new-user','12025550125','847296').ok,false);`);
});
test('admin authentication fails closed with absent production password', () => {
  run(`const a=await import('./src/auth.js'); assert.equal(a.isProductionMissingPassword(),true);
    assert.equal(a.getAuthStatusForRequest({}).authenticated,false);
    let status; a.requireAdminAuth({}, {status(n){status=n;return this},json(){return this}},
      ()=>assert.fail('admin must not be bypassed')); assert.equal(status,503);`,
    {NODE_ENV:'production', ADMIN_PASSWORD:''});
});
test.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
