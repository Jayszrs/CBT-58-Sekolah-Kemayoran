import fs from 'node:fs';
import vm from 'node:vm';

const project = new URL('../', import.meta.url);
const read = file => fs.readFileSync(new URL(file, project), 'utf8');
const output = new URL('dist/infinityfree-ui/', project);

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

function withTransport(html, endpoint) {
  if (!html.includes('</head>')) throw Error('Bagian head tidak ditemukan.');
  return html.replace('</head>', () => `<script>\nconst CBT_RPC_URL = ${JSON.stringify(endpoint)};\n${transport}</script>\n</head>`);
}

let school = read('frontend/Page.html').replace(/<\?!=\s*include_\('([\w-]+)'\);\s*\?>/g,
  (_, name) => read(`frontend/${name}.html`));
for (const [source, target] of Object.entries(embedded)) {
  if (!school.includes(source)) throw Error('Templat konfigurasi sekolah berubah.');
  school = school.replace(source, target);
}
if (school.includes('<?!=')) throw Error('Ada template Apps Script yang belum dipindahkan.');

fs.mkdirSync(output, {recursive: true});
fs.writeFileSync(new URL('school.php', output), withTransport(school, './rpc.php'));
fs.writeFileSync(new URL('central.php', output), withTransport(read('admin-central/CentralPage.html'), './central-rpc.php'));
console.log('Templat PHP untuk tampilan sekolah dan Super Admin tersedia di dist/infinityfree-ui.');
