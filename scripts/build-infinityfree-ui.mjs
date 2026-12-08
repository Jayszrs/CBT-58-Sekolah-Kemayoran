import fs from 'node:fs';
import vm from 'node:vm';
import {schoolPublicRecords} from './school-public-links.mjs';

const project = new URL('../', import.meta.url);
const read = file => fs.readFileSync(new URL(file, project), 'utf8');
const output = new URL('dist/infinityfree-ui/', project);
const jsonConfig = file => JSON.parse(read('config/'+file+'.json'));
const owner = new Map(jsonConfig('accounts').map(account => [account.account_id,account.email]));
const schools = [...jsonConfig('schools'),...jsonConfig('direct-school-deployments')];
if (schools.length!==60 || new Set(schools.map(s=>s.school_id)).size!==60 ||
    schools.some(s=>!/^SCH\d{3}$/.test(s.school_id))) throw Error('Inventaris harus berisi 60 sekolah unik.');
const slugs = new Map(schoolPublicRecords(schools, '').map(school => [school.id, school.slug]));
if (new Set(slugs.values()).size !== schools.length || [...slugs.values()].some(slug => !/^[a-z0-9-]+$/.test(slug))) {
  throw Error('Alamat sekolah harus unik dan valid.');
}

// PHP supplies these values with JSON_HEX_TAG and JSON_THROW_ON_ERROR.
const embedded = {
  '<?!= JSON.stringify(getAppConfig_()) ?>': '<?= cbtUiJson($schoolConfig) ?>',
  '<?!= JSON.stringify(urlParams) ?>': '<?= cbtUiJson($urlParams) ?>',
  '<?!= JSON.stringify(centralLogin) ?>': '<?= cbtUiJson($centralLogin) ?>'
};

const rpc = read('gateway/school-rpc-client.js');
const gasRoute = "fetch('/api/school/__SCHOOL_SLUG__',";
if (!rpc.includes(gasRoute)) throw Error('Rute API pada transport sekolah berubah.');
const transport = rpc.replace(gasRoute, 'fetch(CBT_RPC_URL,');
new vm.Script(transport, {filename:'infinityfree-rpc.js'});

function withTransport(html) {
  if (!html.includes('</head>')) throw Error('Bagian head tidak ditemukan.');
  return html.replace('</head>', () => `<script>\nconst CBT_RPC_URL = <?= cbtUiJson($rpcUrl) ?>;\nconst CBT_EXCEL_ASSET = 'portal.php?library=exceljs-4.4.0';\n${transport}</script>\n</head>`);
}

let school = read('frontend/Page.html').replace(/<\?!=\s*include_\('([\w-]+)'\);\s*\?>/g,
  (_, name) => read(`frontend/${name}.html`));
for (const [source, target] of Object.entries(embedded)) {
  if (!school.includes(source)) throw Error('Templat konfigurasi sekolah berubah.');
  school = school.replace(source, target);
}
if (school.includes('<?!=')) throw Error('Ada template Apps Script yang belum dipindahkan.');
school = school.replace(/(['"])(CBT_[A-Z_]+)\1/g, (_, quote, key) => `(APP_GLOBAL_CONFIG.schoolId + '_PHP_${key}')`);

fs.mkdirSync(output, {recursive: true});
fs.writeFileSync(new URL('school.php', output), withTransport(school));
const central = read('admin-central/CentralPage.html').replace('</head>', () => read('frontend/ExcelExport.html') + '\n</head>');
fs.writeFileSync(new URL('central.php', output), withTransport(central));
const records = schools.map(s => [s.school_id,{
  schoolId:s.school_id, schoolName:s.school_name, slug:slugs.get(s.school_id), account:s.account_id, owner:owner.get(s.account_id),
  spreadsheet:s.spreadsheet_url ?? '',drive:s.drive_folder_url ?? '',
  schoolTheme:{primary:s.theme_primary ?? '#102c62',hover:s.theme_hover ?? '#173e7b',accent:s.theme_accent ?? '#1b61c0',
    background:s.theme_background ?? '#f1f5fb',onPrimary:s.theme_on_primary ?? '#ffffff'}
}]);
const metadata = JSON.stringify(Object.fromEntries(records)).replaceAll('\\','\\\\').replaceAll("'","\\'");
fs.writeFileSync(new URL('schools.php', output), `<?php return json_decode('${metadata}', true, 64, JSON_THROW_ON_ERROR);\n`);
const directory = read('admin-central/StudentPortal.html').replace(
  /<\? schools\.forEach\(function\(school\) \{ \?>[\s\S]+?<\? \}\); \?>/,
  `<?php foreach ($schools as $id=>$school): if ($id==='SCH999') continue; ?>
        <li><a href="portal.php?s=<?= rawurlencode($school['slug'] ?? $id) ?>"><span><?= htmlspecialchars($school['schoolName'], ENT_QUOTES, 'UTF-8') ?></span><small>SCH-<?= substr($id,3) ?></small></a></li>
      <?php endforeach; ?>`).replace('<h1>Portal Ujian Siswa</h1>','<h1>Portal Ujian Siswa</h1><p><a style="color:inherit" href="portal.php?page=admin">Super Admin</a></p>');
if (directory.includes('<? schools')) throw Error('Templat direktori berubah.');
fs.writeFileSync(new URL('directory.php', output),directory);
for (const file of ['portal.php','app.php','student.php','admin.php','admin-import.php','grading.php','media.php','results.php','recovery.php']) {
  fs.copyFileSync(new URL('infinityfree/'+file,project),new URL(file,output));
}
console.log('Templat PHP untuk tampilan sekolah dan Super Admin tersedia di dist/infinityfree-ui.');
