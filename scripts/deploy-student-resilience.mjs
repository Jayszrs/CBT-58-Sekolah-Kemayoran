import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {execFileSync, spawnSync} from 'node:child_process';
import {setTimeout as wait} from 'node:timers/promises';
import {parseArgs} from 'node:util';
import {googleOwnerApi} from './google-owner-api.mjs';

const root = path.resolve(import.meta.dirname, '..');
const {values: options, positionals: targets} = parseArgs({
  options: {
    from: {type: 'string'},
    to: {type: 'string', default: 'HEAD'},
    apply: {type: 'boolean'},
    watch: {type: 'boolean'},
    'commit-report': {type: 'string'}
  },
  allowPositionals: true
});
if (!options.from || !targets.length || ((options.watch || options['commit-report']) && !options.apply)) {
  throw Error('Gunakan --from <commit> [--to <commit>] [--apply] [--watch] <all|SCH-019|AKUN-04>');
}

const git = (...args) => execFileSync('git', args, {cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']});
const read = file => JSON.parse(fs.readFileSync(path.join(root, file),'utf8'));
const commit = revision => git('rev-parse','--verify','--end-of-options',revision+'^{commit}').trim();
const before = commit(options.from);
const after = commit(options.to);
const revisionLabel = after.slice(0, 12);
const sourceFiles = git('diff','--name-status',before,after,'--','backend','frontend').trim().split(/\r?\n/).filter(Boolean);
const changes = sourceFiles.map(line => {
  const [status,file] = line.split('\t');
  if (status !== 'M' || !/\.(js|html)$/.test(file)) throw Error('Perubahan file perlu ditinjau terpisah: '+line);
  return {name: path.parse(file).name, old: git('show',before+':'+file), new: git('show',after+':'+file)};
});
if (!changes.length) throw Error('Tidak ada perubahan backend atau frontend pada rentang commit.');

const report = options['commit-report'];
if (report && (!/^reports\/rollout-[a-z0-9-]+\.csv$/.test(report) || !git('ls-files','--',report).trim())) {
  throw Error('Laporan harus berupa CSV rollout yang sudah dilacak Git.');
}

const owners = new Map(read('config/accounts.json').map(account => [account.account_id,account.email]));
const inventory = [...read('config/schools.json'),...read('config/direct-school-deployments.json')];
const selected = new Set(targets.map(target => target.toUpperCase()));
const schools = inventory.filter(school => selected.has('ALL') || selected.has(school.school_id) || selected.has(school.school_code) || selected.has(school.account_id));
if (!schools.length) throw Error('Sekolah atau akun tidak ditemukan.');

const normalize = value => value.replaceAll('\r\n','\n').trimEnd();
const filesOnly = files => files.map(({name,type,source}) => ({name,type,source}));
function sameContents(first, second) {
  return first.length === second.length && first.every(file => second.some(other =>
    file.name === other.name && file.type === other.type && normalize(file.source) === normalize(other.source)));
}

function mergeSource(name, source, oldSource, newSource) {
  if (normalize(source) === normalize(oldSource)) return newSource;
  if (normalize(source) === normalize(newSource)) return source;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),'cbt-source-'));
  const files = ['live','base','release'].map(label => path.join(directory,label));
  try {
    [source,oldSource,newSource].forEach((value,index) => fs.writeFileSync(files[index],normalize(value)+'\n'));
    const result = spawnSync('git',['merge-file','-p',...files],{encoding:'utf8'});
    if (result.status !== 0) throw Error('Source live memiliki konflik pada '+name);
    return result.stdout;
  } finally {
    for (const file of files) if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(directory);
  }
}

async function verifyPublicApp(school) {
  const rpc = async (method,args) => {
    for (let attempt = 1; attempt <= 3; attempt++) {
      let response;
      try {
        response = await fetch(school.webapp_url,{
          method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({method,args}),
          signal:AbortSignal.timeout(35000)
        });
      } catch (error) {
        if (attempt === 3) throw Error('Koneksi web app gagal saat '+method,{cause:error});
      }
      if (response?.ok) {
        const wire = await response.json();
        if (!wire.ok) throw Error('Web app gagal memproses '+method);
        return wire.result;
      }
      if (response && (attempt === 3 || ![429,500,502,503,504].includes(response.status))) {
        throw Error('Web app merespons HTTP '+response.status+' saat '+method);
      }
      await wait(1200 * attempt + Math.floor(Math.random() * 500));
    }
  };
  const boot = await rpc('bootstrap',[{}]);
  if (boot.config?.schoolId !== school.school_id) throw Error('Identitas sekolah pada web app berbeda.');
  const login = await rpc('loginSiswa',['','']);
  if (login.success !== false || !/tidak valid/i.test(login.message)) throw Error('Validasi login publik tidak sesuai.');
}

async function waitForVersion(request, endpoint, versionNumber) {
  for (let attempt = 0; attempt < 8; attempt++) {
    if ((await request(endpoint)).deploymentConfig.versionNumber === versionNumber) return;
    await wait(2500);
  }
  throw Error('Versi deployment belum terlihat di Google.');
}

async function release(school, request) {
  const project = 'https://script.googleapis.com/v1/projects/'+school.script_id;
  const endpoint = project+'/deployments/'+school.deployment_id;
  const contentUri = project+'/content?versionNumber=';
  const previous = (await request(endpoint)).deploymentConfig;
  const [live, head] = await Promise.all([request(contentUri+previous.versionNumber),request(project+'/content')]);
  const baseline = filesOnly(live.files);
  const patched = filesOnly(live.files);
  if (!sameContents(baseline,filesOnly(head.files))) throw Error('Ada draft Apps Script yang berbeda dari versi live.');
  for (const change of changes) {
    const file = patched.find(item => item.name === change.name);
    if (!file) throw Error('File tidak ditemukan di deployment: '+change.name);
    file.source = mergeSource(change.name,file.source,change.old,change.new);
    if (file.type === 'SERVER_JS') new vm.Script(file.source,{filename:file.name});
    if (file.type === 'HTML') {
      for (const script of file.source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) new vm.Script(script[1],{filename:file.name});
    }
  }
  await verifyPublicApp(school);
  if (sameContents(baseline,patched)) return {status:'verified',version:previous.versionNumber};
  if (!options.apply) return {status:'ready',version:previous.versionNumber};

  const description = school.school_code+' - ketahanan sesi siswa '+revisionLabel;
  if (!sameContents(baseline,filesOnly((await request(project+'/content')).files))) {
    throw Error('Draft Apps Script berubah setelah pemeriksaan awal.');
  }
  let version;
  let activating = false;
  try {
    await request(project+'/content','PUT',{files:patched});
    version = (await request(project+'/versions','POST',{description})).versionNumber;
    if (!sameContents(patched,filesOnly((await request(contentUri+version)).files))) throw Error('Source versi baru berbeda dari source yang diuji.');
    if ((await request(endpoint)).deploymentConfig.versionNumber !== previous.versionNumber) throw Error('Deployment berubah saat versi rilis disiapkan.');
    activating = true;
    await request(endpoint,'PUT',{deploymentConfig:{...previous,versionNumber:version,description}});
    await waitForVersion(request,endpoint,version);
    await verifyPublicApp(school);
    return {status:'deployed',version};
  } catch (error) {
    if (activating) {
      const active = (await request(endpoint)).deploymentConfig.versionNumber;
      if (active === version || active === previous.versionNumber) {
        await request(endpoint,'PUT',{deploymentConfig:previous});
        await waitForVersion(request,endpoint,previous.versionNumber);
      }
    }
    const draft = filesOnly((await request(project+'/content')).files);
    if (sameContents(draft,patched)) await request(project+'/content','PUT',{files:baseline});
    throw error;
  }
}

function recordReleases(account, releases) {
  if (!report || !releases.length) return;
  const reportPath = path.join(root,report);
  const current = fs.readFileSync(reportPath,'utf8');
  let updated = current;
  for (const {school,version} of releases) {
    const entry = new RegExp('^("'+school+'","(?:[^"]|"")*"),"[^"]*","[^"]*",','m');
    if (!entry.test(updated)) throw Error('Sekolah tidak ditemukan dalam laporan: '+school);
    updated = updated.replace(entry,'$1,"Rilis terverifikasi","'+version+'",');
  }
  if (current === updated) return;
  if (git('status','--porcelain','--',report).trim()) throw Error('Laporan memiliki perubahan lokal yang belum di-commit.');
  fs.writeFileSync(reportPath,updated);
  git('-c','user.name=Codex','-c','user.email=codex@localhost','commit','--only','-m','Record verified CBT rollout for '+account,'--',report);
}

const reportStatus = value => console.log(JSON.stringify(value));
const waiting = new Set();
let pending = schools;
do {
  const groups = [...Map.groupBy(pending,school => school.account_id).values()];
  pending = [];
  async function worker() {
    while (groups.length) {
      const group = groups.shift();
      const account = group[0].account_id;
      const email = owners.get(account);
      let request;
      try { request = await googleOwnerApi(email); }
      catch {
        if (!waiting.has(account)) reportStatus({account,status:'access_required',schools:group.map(school => school.school_code)});
        waiting.add(account);
        pending.push(...group);
        continue;
      }
      waiting.delete(account);
      const releases = [];
      for (const school of group) {
        let result;
        try { result = await release(school,request); }
        catch (error) { result = {status:'needs_review',reason:String(error.message).replaceAll(email,'[owner]')}; }
        reportStatus({school:school.school_code,...result});
        if (result.status === 'deployed' || result.status === 'verified') {
          releases.push({school:school.school_code,version:result.version});
        }
      }
      try { recordReleases(account,releases); }
      catch (error) { reportStatus({account,status:'report_commit_pending',reason:error.message}); }
    }
  }
  await Promise.all([worker(),worker(),worker(),worker()]);
  if (options.watch && pending.length) await wait(20000);
} while (options.watch && pending.length);
