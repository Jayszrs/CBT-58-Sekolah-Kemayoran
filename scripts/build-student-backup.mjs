import {createHash} from 'node:crypto';
import fs from 'node:fs';
import {schoolPublicRecords} from './school-public-links.mjs';

const root = new URL('../', import.meta.url);
const read = file => fs.readFileSync(new URL(file, root), 'utf8');
const schools = schoolPublicRecords([
  ...JSON.parse(read('config/schools.json')),
  ...JSON.parse(read('config/direct-school-deployments.json'))
], '').sort((a, b) => a.code.localeCompare(b.code));
const routes = new Set(schools.map(school => school.backend));
if (schools.length !== 60 || routes.size !== 60 || schools.some(school =>
  !/^SCH-\d{3}$/.test(school.code) ||
  !/^https:\/\/script\.google\.com\/(?:a\/~\/)?macros\/s\/[\w-]+\/exec$/.test(school.backend))) {
  throw Error('Direktori cadangan memerlukan 60 tautan Apps Script sekolah yang unik dan valid.');
}

const entities = {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'};
const escape = value => value.replace(/[&<>"]/g, char => entities[char]);
const links = schools.map(school =>
  `      <li><a href="${school.backend}" referrerpolicy="no-referrer"><span>${escape(school.name)}</span><small>${school.code}</small></a></li>`
).join('\n');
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

const output = new URL('dist/student-backup/', root);
fs.mkdirSync(output, {recursive: true});
fs.writeFileSync(new URL('index.html', output), page);
console.log('Direktori cadangan siap dengan 60 tautan. Unggah dist/student-backup/index.html ke htdocs.');
