import {createHash} from 'node:crypto';
import fs from 'node:fs';
import {parseArgs} from 'node:util';
import {schoolPublicRecords} from './school-public-links.mjs';

const {values: {infinityfree}} = parseArgs({options: {infinityfree: {type: 'boolean'}}});
const root = new URL('../', import.meta.url);
const read = file => fs.readFileSync(new URL(file, root), 'utf8');
const schools = schoolPublicRecords([
  ...JSON.parse(read('config/schools.json')),
  ...JSON.parse(read('config/direct-school-deployments.json'))
], '').sort((a, b) => a.code.localeCompare(b.code));
if (schools.length !== 60 || schools.some((school, index) =>
  school.code !== `SCH-${String(index + 1).padStart(3, '0')}` || school.id !== school.code.replace('-', ''))) {
  throw Error('Direktori memerlukan kode sekolah SCH-001 hingga SCH-060.');
}
const routes = new Set(schools.map(school => school.backend));
if (!infinityfree && (routes.size !== 60 || schools.some(school =>
  !/^https:\/\/script\.google\.com\/(?:a\/~\/)?macros\/s\/[\w-]+\/exec$/.test(school.backend)))) {
  throw Error('Direktori cadangan memerlukan 60 tautan Apps Script sekolah yang unik dan valid.');
}

const entities = {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'};
const escape = value => value.replace(/[&<>"]/g, char => entities[char]);
const phpSchoolUrl = school => `/cbt-php/portal.php?s=${encodeURIComponent(school.slug)}`;
const links = schools.map(school => {
  const href = infinityfree ? phpSchoolUrl(school) : school.backend;
  return `      <li><a href="${href}" referrerpolicy="no-referrer"><span>${escape(school.name)}</span><small>${school.code}</small></a></li>`;
}).join('\n');
const template = read('admin-central/StudentPortal.html').replaceAll('\r\n', '\n');
const loop = /<\? schools\.forEach\(function\(school\) \{ \?>[\s\S]+?<\? \}\); \?>/;
if (!loop.test(template)) throw Error('Templat portal siswa berubah.');
const inlineHash = tag => {
  const matches = Array.from(template.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g')));
  if (matches.length !== 1) throw Error(`Templat harus memiliki satu elemen ${tag}.`);
  return `'sha256-${createHash('sha256').update(matches[0][1]).digest('base64')}'`;
};

const page = template.replace(loop, () => links)
  .replace('<meta charset="utf-8">', `<meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="referrer" content="no-referrer">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${inlineHash('style')}; script-src ${inlineHash('script')}; base-uri 'none'; form-action 'none'">
  <title>Portal Cadangan Ujian Siswa</title>`)
  .replace('<h1>Portal Ujian Siswa</h1>', '<h1>Portal Cadangan Ujian Siswa</h1>');

const output = new URL(infinityfree ? 'dist/infinityfree/' : 'dist/student-backup/', root);
fs.mkdirSync(output, {recursive: true});
fs.writeFileSync(new URL('index.html', output), page);
if (infinityfree) {
  const schoolDirectory = new URL('sekolah/', output);
  fs.mkdirSync(schoolDirectory, {recursive: true});
  const css = 'body{margin:2rem auto;padding:0 1rem;max-width:38rem;font:1rem/1.5 system-ui;color:#172844;background:#f1f5fb}h1{line-height:1.15}a{color:#124d91}.login{display:inline-block;padding:.65rem 1rem;background:#102c62;color:#fff;border-radius:.4rem}';
  const cssHash = createHash('sha256').update(css).digest('base64');
  for (const school of schools) {
    const name = escape(school.name);
    const url = phpSchoolUrl(school);
    const schoolPage = `<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="referrer" content="no-referrer">
  <meta http-equiv="refresh" content="0;url=${url}">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'sha256-${cssHash}'; base-uri 'none'; form-action 'none'">
  <title>Portal Ujian | ${name}</title>
  <style>${css}</style>
</head>
<body>
  <main>
    <p><a href="../index.html">Daftar sekolah</a></p>
    <h1>${name}</h1>
    <p>${school.code} · Portal cadangan siswa</p>
    <a class="login" href="${url}" referrerpolicy="no-referrer">Buka portal ujian siswa</a>
  </main>
</body>
</html>
`;
    fs.writeFileSync(new URL(`${school.code.toLowerCase()}.html`, schoolDirectory), schoolPage);
  }
  console.log('Direktori dan 60 halaman sekolah siap di dist/infinityfree.');
} else {
  console.log('Direktori cadangan siap di dist/student-backup/index.html.');
}
