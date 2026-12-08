import fs from 'node:fs';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import worker from './worker.mjs';
import {randomHex} from './credentials.mjs';

const read = name => fs.readFileSync(new URL(name,import.meta.url),'utf8');
const accounts = JSON.parse(read('generated/test-students.json'));
const passwordPepper = read('.dev.vars').match(/^PASSWORD_PEPPER=(.+)$/m)[1];

export function localEnvironment() {
  const db = new DatabaseSync(':memory:');
  db.exec(read('migrations/0001_exam.sql'));
  db.exec(read('generated/seed-test-data.sql'));
  return {db, env:{
    PASSWORD_PEPPER:passwordPepper,
    LOGIN_LIMIT:{limit:async () => ({success:true})},
    DB:{prepare:sql => ({bind:(...args) => ({first:async () => db.prepare(sql).get(...args) || null})})}
  }};
}

export function requestFor(slug, method, args, origin = 'https://cbt.test') {
  return new Request(origin+'/api/school/'+slug,{
    method:'POST',headers:{'Content-Type':'application/json','Origin':origin},body:JSON.stringify({method,args})
  });
}

test('separate school sessions, saved drafts, and idempotent submissions', async () => {
  const {db,env} = localEnvironment();
  const student = accounts[0], other = accounts.find(account => account.school !== student.school);
  const call = async (school, method, args) => (await (await worker.fetch(requestFor(school.slug,method,args),env)).json()).result;
  try {
    assert.equal((await call(student,'loginSiswa',[student.id,'wrong-password'])).success,false);
    const token = randomHex(36);
    await Promise.all(Array.from({length:4},async () => {
      assert.equal((await call(student,'loginSiswa',[student.id,student.password,token])).data.sessionToken,token);
    }));
    assert.equal((await call(student,'loginSiswa',[student.id,student.password,randomHex(36)])).success,false);
    assert.equal((await call(other,'startUjian',[student.id,token])).sessionExpired,true);
    const exam = await call(student,'startUjian',[student.id,token]);
    assert.equal(exam.success,true);
    assert.equal(exam.data.soal[0].kunci_jawaban,undefined);
    assert.equal((await call(student,'pingSimpanJawaban',[student.id,'{"Q1":"5"}',token])).success,true);
    const reopened = await call(student,'startUjian',[student.id,token]);
    assert.equal(reopened.data.deadlineAt,exam.data.deadlineAt);
    assert.equal(reopened.data.answersDraft,'{"Q1":"5"}');
    const submissions = await Promise.all(Array.from({length:5},() => call(student,'submitUjian',[
      student.id,'{"Q1":"5"}','Uji kirim ulang','["Q1"]',token
    ])));
    assert.ok(submissions.every(result => result.success && result.nilaiAkhir===100));
    assert.equal(db.prepare('SELECT COUNT(*) AS total FROM sessions WHERE submitted_at IS NOT NULL').get().total,1);
    assert.equal((await call(student,'pingSimpanJawaban',[student.id,'{"Q1":"4"}',token])).sessionExpired,true);
  } finally {db.close();}
});

test('synthetic login, start, save and submit reach all 60 schools', async () => {
  const {db,env} = localEnvironment();
  const participants = accounts.map(account => ({...account,token:randomHex(36)}));
  const schools = new Set(participants.map(account => account.school));
  const started = performance.now();
  async function stage(method, args) {
    await Promise.all(participants.map(async student => {
      const response = await worker.fetch(requestFor(student.slug,method,args(student)),env);
      assert.equal(response.status,200,method+' '+student.school);
      assert.equal((await response.json()).result.success,true,method+' '+student.school);
    }));
  }
  try {
    assert.equal(schools.size,60);
    await stage('loginSiswa',s => [s.id,s.password,s.token]);
    await stage('startUjian',s => [s.id,s.token]);
    await stage('pingSimpanJawaban',s => [s.id,'{"Q1":"5"}',s.token]);
    await stage('submitUjian',s => [s.id,'{"Q1":"5"}','Simulasi','["Q1"]',s.token]);
    assert.equal(db.prepare('SELECT COUNT(*) AS total FROM sessions WHERE submitted_at IS NOT NULL').get().total,participants.length);
    console.log(JSON.stringify({schools:schools.size,participants:participants.length,requests:participants.length*4,localMs:Math.round(performance.now()-started)}));
  } finally {db.close();}
});
