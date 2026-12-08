import fs from 'node:fs';
import path from 'node:path';
import {schoolPublicRecords} from '../scripts/school-public-links.mjs';

const root = path.resolve(import.meta.dirname,'..');
const generated = path.join(import.meta.dirname,'generated');
const directory = path.join(generated,'public');
const read = file => fs.readFileSync(path.join(root,file),'utf8');
const write = (name,value) => {
  const file = path.join(generated,name);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,value);
};
const jsonInScript = value => JSON.stringify(value).replaceAll('<','\\u003c');
const escape = value => value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const inventory = [...JSON.parse(read('config/schools.json')),...JSON.parse(read('config/direct-school-deployments.json'))];
const records = schoolPublicRecords(inventory,'');
if (records.length !== 60 || new Set(records.map(school => school.id)).size !== 60) throw Error('Inventaris CBT harus berisi 60 sekolah unik.');

const grading = read('backend/GradingService.js').split('function getIncomingEssayScore_')[0];
write('grading.mjs',read('backend/BenarSalahService.js')+'\n'+grading+'\nexport {autoGrade};\n');
write('schools.mjs','export const schools = new Map('+JSON.stringify(records.map(({slug,id}) => [slug,id]))+');\n');

const includes = new Set(['Stylesheet','SchoolTheme','StudentLogin','StudentExam','JavaScript','StudentLoginJs','StudentExamJs']);
const schoolPage = read('frontend/Page.html')
  .replace(/<template id="tmpl-admin[^>]+>.*?<\/template>/g,'')
  .replace(/<\?!=\s*include_\('([\w-]+)'\);\s*\?>/g,(_,name) => {
    if (!includes.has(name)) return '';
    const html = read('frontend/'+name+'.html');
    return name==='StudentLogin' ? html.replace(/<div>\s*<a href="#"[^>]+class="admin-link"[\s\S]+?<\/div>/,'') : html;
  })
  .replace(/<(?:script|link)\b[^>]+(?:jquery|datatables|quill|xlsx)[^>]*>(?:<\/script>)?/gi,'')
  .replace('<?!= JSON.stringify(urlParams) ?>','{}')
  .replace('<?!= JSON.stringify(centralLogin) ?>','null')
  .replace('</head>', '<script>'+read('gateway/school-rpc-client.js')+'</script></head>');
if (!schoolPage.includes('<?!= JSON.stringify(getAppConfig_()) ?>')) throw Error('Template konfigurasi siswa berubah.');

for (const school of records) {
  if (!/^[a-z0-9-]+$/.test(school.slug) || !/^SCH\d{3}$/.test(school.id)) throw Error('Rute sekolah tidak valid.');
  const config = {schoolId:school.id,schoolName:school.name,schoolTheme:school.theme,autosaveIntervalMs:660000};
  const html = schoolPage.replace('<?!= JSON.stringify(getAppConfig_()) ?>',() => jsonInScript(config))
    .replaceAll('__SCHOOL_SLUG__',school.slug)
    .replace(/(['"])(CBT_[A-Z_]+)\1/g,(_,quote,key) => quote+'PILOT_'+school.id+'_'+key+quote)
    .replace('<title>CBT-GAS</title>','<title>CBT | '+escape(school.name)+'</title>');
  write(path.join('public','sekolah',school.slug,'index.html'),html);
}

const links = records.map(school => `<li><a href="/sekolah/${school.slug}/">${escape(school.name)}</a> <small>${school.code}</small></li>`).join('\n');
write('public/index.html',`<!doctype html><html lang="id"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Uji Coba Portal CBT</title><style>body{margin:2rem auto;padding:0 1rem;max-width:62rem;background:#f1f5fb;color:#102c62;font:16px/1.5 system-ui}ul{padding:0;display:grid;gap:.5rem;grid-template-columns:repeat(auto-fit,minmax(min(100%,18rem),1fr));list-style:none}li{background:white;border:1px solid #cbd7ec;border-radius:.5rem;padding:.7rem}a{color:#102c62;font-weight:650}small{display:block}</style>
<h1>Uji Coba Portal CBT</h1><p>Pilih sekolah untuk simulasi. Gunakan akun uji yang disediakan pengelola.</p><ul>${links}</ul></html>`);
console.log('Halaman statis CBT disiapkan untuk '+records.length+' sekolah di '+directory);
