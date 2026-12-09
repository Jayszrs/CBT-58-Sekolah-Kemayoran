import fs from 'node:fs';import path from 'node:path';
const root=path.resolve(import.meta.dirname,'..');
const schools=JSON.parse(fs.readFileSync(path.join(root,'config','schools.json')));
const acc=JSON.parse(fs.readFileSync(path.join(root,'config','accounts.json')));
const source=JSON.parse(fs.readFileSync(path.join(root,'config','spreadsheet-source.json')));
const operational=acc.filter(a=>a.role==='OPERASIONAL');
const capacity=source.schools_per_account;
if(schools.length!==source.schools.length || operational.length!==Math.ceil(schools.length/capacity))throw Error('Incorrect counts');
const ids=new Set(),colors=new Set();
for(const s of schools){
if(ids.has(s.school_id)||colors.has(s.theme_primary))throw Error('Duplicate school ID/color');
ids.add(s.school_id);colors.add(s.theme_primary);
const sourceSchool=source.schools.find(row=>row.school_code===s.school_code);
const account=operational[Math.floor(source.schools.indexOf(sourceSchool)/capacity)];
if(!sourceSchool || s.school_id!==sourceSchool.school_code.replace('-','') || s.school_name!==sourceSchool.school_name || s.account_id!==account?.account_id || s.account_email!==account?.email)throw Error('Bad school or account mapping');
if(!s.school_name || !/^#[0-9a-f]{6}$/i.test(s.theme_accent) || !/^#[0-9a-f]{6}$/i.test(s.theme_background))throw Error('Missing school identity/palette');
}
for(const a of operational)if(a.count>capacity || a.count!==schools.filter(s=>s.account_id===a.account_id).length)throw Error('Bad account capacity');
console.log(`OK: ${schools.length} schools, ${operational.length} operational accounts, up to ${capacity} schools/account, unique palettes and valid mapping.`);
