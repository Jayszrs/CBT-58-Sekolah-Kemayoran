import fs from 'node:fs';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {passwordMac, randomHex} from './credentials.mjs';
import {schools} from './generated/schools.mjs';

const {values:options} = parseArgs({options:{'students-per-school':{type:'string',default:'1'}}});
const count = Number(options['students-per-school']);
if (!Number.isInteger(count) || count < 1 || count > 150) throw Error('Isi 1 sampai 150 akun simulasi per sekolah.');

const vars = path.join(import.meta.dirname,'.dev.vars');
const secret = fs.existsSync(vars) ? fs.readFileSync(vars,'utf8').match(/^PASSWORD_PEPPER=([a-f0-9]{64})$/m)?.[1] : randomHex(32);
if (!secret) throw Error('PASSWORD_PEPPER pilot harus berisi 64 karakter hex.');
if (!fs.existsSync(vars)) fs.writeFileSync(vars,'PASSWORD_PEPPER='+secret+'\n',{flag:'wx'});

const now = Date.now(), examId = 'simulasi-'+now;
const questions = [{id:'Q1',tipe:'PG',pertanyaan:'Berapakah hasil 2 + 3?',opsi:['4','5','6','7'],kunci_jawaban:'5',bobot:1}];
const sql = value => typeof value === 'number' ? String(value) : "'"+value.replaceAll("'","''")+"'";
const record = (table,values) => `INSERT INTO ${table} VALUES (${values.map(sql).join(',')});`;
const statements = [], students = [];
for (const [slug,school] of schools) {
  statements.push(record('exams',[school,examId,'Simulasi CBT',now-60000,now+86400000,3900000,JSON.stringify(questions)]));
  statements.push(`INSERT INTO current_exams VALUES (${sql(school)},${sql(examId)}) ON CONFLICT(school_id) DO UPDATE SET exam_id = excluded.exam_id;`);
  for (let index=1;index<=count;index++) {
    const id = 'QA-'+index, password = randomHex(24);
    const passwordHash = await passwordMac(secret,school,examId,id,password);
    statements.push(record('students',[school,examId,id,'Siswa Simulasi '+index,'Kelas Uji',passwordHash]));
    students.push({school,slug,id,password});
  }
}
const generated = path.join(import.meta.dirname,'generated');
fs.writeFileSync(path.join(generated,'seed-test-data.sql'),statements.join('\n')+'\n');
fs.writeFileSync(path.join(generated,'test-students.json'),JSON.stringify(students)+'\n');
console.log('Data sintetis disiapkan untuk '+schools.size+' sekolah, '+students.length+' peserta.');
