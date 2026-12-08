import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {setTimeout as pause} from 'node:timers/promises';

const {values: options} = parseArgs({options: {
  workbook: {type: 'string'}, xlsx: {type: 'string'}, playwright: {type: 'string'}, chrome: {type: 'string'},
  endpoint: {type: 'string'}, report: {type: 'string'}, resume: {type: 'boolean'}
}});
if (!options.workbook || !options.xlsx || !options.report) throw Error('Isi --workbook, --xlsx, dan --report.');
const publish = !!options.endpoint;
const endpoint = publish ? new URL(options.endpoint) : null;
const importToken = process.env.CBT_IMPORT_TOKEN;
if (publish && (endpoint.protocol !== 'https:' || !options.playwright || !options.chrome || !/^[a-f0-9]{64}$/.test(importToken || ''))) {
  throw Error('Impor live memerlukan URL HTTPS, Chrome, Playwright, dan token.');
}
const xlsx = createRequire(import.meta.url)(path.resolve(options.xlsx));
const readConfig = name => JSON.parse(fs.readFileSync(new URL('../config/'+name+'.json', import.meta.url)));
const roster = [...readConfig('schools'), ...readConfig('direct-school-deployments')];
const central = readConfig('central-admin');
const sections = ['Bank_Soal', 'Data_Siswa', 'Respon_Jawaban', 'Arsip_Respon_Jawaban', 'Daftar_Kelas', 'Daftar_Mapel', 'Paket_Soal', 'Config'];
const passwordFile = path.join(process.env.LOCALAPPDATA, 'CBT58-Private', 'AKSES-SUPER-ADMIN.txt');
const passwordText = fs.readFileSync(passwordFile, 'utf8');
const centralPassword = (passwordText.match(/^Password aktif: (.+)$/m) || passwordText.match(/^Password awal: (.+)$/m))?.[1].trim();
const sourceBook = xlsx.read(fs.readFileSync(options.workbook), {type: 'buffer'});
const toRows = sheet => xlsx.utils.sheet_to_json(sheet, {header: 1, defval: null, raw: true, blankrows: false});
const sourceRows = toRows(sourceBook.Sheets[sourceBook.SheetNames[0]]);
const [header] = sourceRows;
const adminAccounts = new Map(sourceRows.slice(1).filter(row => /^SCH-\d{3}$/.test(row[1])).map(row => [row[1], {
  account: String(row[header.indexOf('Username Admin')] ?? '').trim(),
  password: String(row[header.indexOf('Password Admin')] ?? '').trim()
}]));
assert.equal(adminAccounts.size, 60);

async function rpc(url, method, args) {
  const response = await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({method, args}), signal: AbortSignal.timeout(30000)});
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) throw Error(`${method}: HTTP ${response.status}`);
  const data = await response.json();
  if (!data.ok) throw Error(`${method}: ditolak`);
  return data.result;
}

async function downloadSchool(school, registered) {
  const id = school.spreadsheet_id ?? new URL(registered.spreadsheet).pathname.match(/\/spreadsheets\/d\/([\w-]+)/)?.[1];
  if (!id || !/^[\w-]+$/.test(id)) throw Error('ID spreadsheet tidak tersedia');
  const response = await fetch(`https://docs.google.com/spreadsheets/d/${id}/export?format=xlsx`, {signal: AbortSignal.timeout(35000)});
  if (!response.ok || !response.headers.get('content-type')?.includes('spreadsheetml')) throw Error(`Ekspor workbook HTTP ${response.status}`);
  const contents = Buffer.from(await response.arrayBuffer());
  const workbook = xlsx.read(contents, {type: 'buffer'});
  const records = Object.fromEntries(sections.map(section => {
    if (!workbook.Sheets[section]) throw Error('Tab sumber hilang: '+section);
    return [section, toRows(workbook.Sheets[section])];
  }));
  const studentHeader = records.Data_Siswa[0];
  if (studentHeader?.[0] !== 'NISN' || studentHeader?.[3] !== 'Password') {
    throw Error('Struktur kolom Data_Siswa berbeda');
  }
  const credentials = [];
  for (const row of records.Data_Siswa.slice(1)) {
    const account = String(row[0] ?? '').trim();
    const password = String(row[3] ?? '').trim().replace(/^'(?=[=+@-])/, '');
    if (account && password) credentials.push({role: 'student', account, password});
    row[3] = null;
  }
  const examToken = records.Config.find(row => row[0] === 'token_harian');
  if (examToken && String(examToken[1] ?? '').trim()) {
    credentials.push({role: 'exam_token', account: 'token_harian', password: String(examToken[1]).trim().toUpperCase()});
    examToken[1] = null;
  }
  const admin = adminAccounts.get(school.school_code);
  const verified = admin.account === 'admin' && !!admin.password && (await rpc(school.webapp_url,'loginAdmin',[admin.password,admin.account])).success === true;
  if (verified) credentials.push({role:'admin',...admin});
  return {school: {id: school.school_id, name: school.school_name, captured_at: new Date().toISOString().slice(0,23).replace('T',' '),
    digest: createHash('sha256').update(contents).digest('hex')}, records, credentials, verified};
}

let browser, centralSession;
const previous = options.resume ? JSON.parse(fs.readFileSync(options.report, 'utf8')) : null;
assert.ok(!previous || (publish && previous.target === endpoint.origin), 'Laporan resume berasal dari target berbeda.');
const tasks = (previous?.schools ?? []).filter(school => school.imported);
const report = {schools: tasks, superadmin: false, imported: false, target: endpoint?.origin};
const save = () => fs.writeFileSync(options.report, JSON.stringify(report, null, 2)+'\n');
try {
  const login = await rpc(central.webapp_url, 'centralLogin', [central.username, centralPassword]);
  assert.ok(login.success && login.token, 'Akses Super Admin sumber ditolak.');
  centralSession = login.token;
  const directory = await rpc(central.webapp_url, 'centralSchools', [centralSession]);
  const registered = new Map(directory.schools.map(school => [school.code, school]));
  assert.equal(registered.size, roster.length);

  let transport;
  if (publish) {
    const {chromium} = await import(pathToFileURL(path.resolve(options.playwright)));
    browser = await chromium.launch({headless: true, executablePath: options.chrome});
    const page = await browser.newPage();
    await page.goto(endpoint.href, {waitUntil:'domcontentloaded', timeout:35000});
    const send = request => page.evaluate(async ({url, token, body}) => {
      const response = await fetch(url, {method:'POST', headers:{'Content-Type':'application/json','X-CBT-Import':token},
        body: JSON.stringify(body), signal: AbortSignal.timeout(100000)});
      const parsed = await response.json().catch(() => ({}));
      return {http:response.status, ...parsed};
    }, {url: endpoint.href, token: importToken, body: request});
    transport = async request => {
      let result = await send(request);
      for (let attempt = 1; request.action === 'school' && result.error === '40001' && attempt <= 2; attempt++) {
        await pause(400 * attempt);
        result = await send(request);
      }
      if (!result.ok) throw Error(`Impor HTTP ${result.http} (${result.error || 'balasan tidak valid'})`);
      return result;
    };
    await transport({action:'install'});
    await transport({action:'superadmin',password:centralPassword});
    report.superadmin = true;
  }

  const imported = new Set(tasks.map(school => school.code));
  const queue = roster.filter(school => !imported.has(school.school_code));
  await Promise.all(Array.from({length: 2}, async () => {
    while (queue.length) {
      const school = queue.shift();
      const result = {code: school.school_code};
      try {
        const snapshot = await downloadSchool(school, registered.get(school.school_code));
        result.counts = Object.fromEntries(Object.entries(snapshot.records).map(([key,rows])=>[key,rows.length]));
        result.adminVerified = snapshot.verified;
        if (transport) {
          const added = await transport({action:'school',...snapshot});
          assert.equal(added.school, school.school_id);
          assert.deepEqual(added.counts, result.counts);
          result.imported = true;
        }
      } catch (error) {
        result.error = String(error.message).split('\n')[0];
      }
      tasks.push(result);
      save();
      console.log(JSON.stringify(result));
    }
  }));
  if (transport) {
    const summary = await transport({action:'summary'});
    report.database = {schools:summary.schools.length, records:summary.records, credentials:summary.credentials};
    const expected = Object.fromEntries(sections.map(section => [section,
      tasks.reduce((total, school) => total + (school.imported ? school.counts[section] : 0), 0)]));
    report.imported = tasks.length === 60 && tasks.every(school=>school.imported) && summary.schools.length === 60 &&
      sections.every(section => Number(summary.records[section]) === expected[section]);
  }
  save();
  console.log(JSON.stringify({count:tasks.length, imported:report.imported, database:report.database, failures:tasks.filter(x=>x.error).map(x=>x.code)}));
} finally {
  await browser?.close();
  if (centralSession) await rpc(central.webapp_url, 'centralLogout', [centralSession]).catch(()=>{});
}
