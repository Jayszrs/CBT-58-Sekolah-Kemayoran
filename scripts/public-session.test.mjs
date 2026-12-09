import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
const root=path.resolve(import.meta.dirname,'..');
const read=name=>fs.readFileSync(path.join(root,'backend',name),'utf8');

function fixture() {
  const cache=new Map(),props=new Map(),records=new Map(),writes=[];
  const firebase = {reads: 0, unavailable: false, dropNextWriteResponse: false, beforeWrite: null};
  const etagFor = value => JSON.stringify(value ?? null);
  const studentRows=[['student-a','student-b','Kelas 1','student-password-123','Offline']];
  const config=[['ujian_aktif','true'],['token_harian','EXAM-TOKEN'],['durasi_menit','60']];
  const dataSheet={getLastRow:()=>studentRows.length+1,getDataRange:()=>({getValues:()=>[['NISN','Nama','Kelas','Password','Status Login'],...studentRows]}),getRange:(row,column,count,width)=>({
    createTextFinder:value=>({matchEntireCell:()=>({findNext:()=>{
      const index=studentRows.findIndex(r=>r[0]===value);
      return index<0?null:{getRow:()=>index+2};
    }})}),
    getValues:()=>[studentRows[row-2].slice(column-1,column-1+(width||1))],
    setNumberFormat(){return this;},
    setValue:value=>{studentRows[row-2][column-1]=value;},
  })};
  const context=vm.createContext({
    console,Date,activeEmail:'',schoolId:'SCH001',
    getSchoolMetadata_:()=>({schoolId:context.schoolId,schoolName:'SD Uji Coba',ownerEmail:'owner@example.com'}),
    getOrCreateSpreadsheet_:()=>({getSheetByName:name=>name==='Data_Siswa'?dataSheet:{getDataRange:()=>({getValues:()=>config})}}),
    PropertiesService:{getScriptProperties:()=>({getProperty:key=>props.get(key),setProperty:(key,value)=>props.set(key,value),setProperties:values=>Object.entries(values).forEach(([key,value])=>props.set(key,value))})},
    LockService:{getScriptLock:()=>({waitLock(){},releaseLock(){}})},
    SpreadsheetApp:{flush(){}},
    CacheService:{getScriptCache:()=>({get:key=>cache.get(key),put:(key,value)=>cache.set(key,value),remove:key=>cache.delete(key)})},
    Session:{getActiveUser:()=>({getEmail:()=>context.activeEmail}),getScriptTimeZone:()=>'Asia/Jakarta'},
    Utilities:{DigestAlgorithm:{SHA_256:'sha256'},getUuid:randomUUID,computeDigest:(_,value)=>[...createHash('sha256').update(String(value)).digest()],formatDate:()=> '2026-12-08 09:00:00'},
    FirebaseDatabaseService:class{
      readData(key, withEtag){
        firebase.reads++;
        if (firebase.unavailable) return {success:false};
        const data=records.get(key)||null;
        return {success:true,data,etag:withEtag?etagFor(data):undefined};
      }
      patchData(key,value){writes.push(key);records.set(key,{...(records.get(key)||{}),...value});return {success:true};}
      writeData(key,value,expectedEtag){
        firebase.beforeWrite?.(key);
        if (expectedEtag && expectedEtag!==etagFor(records.get(key))) return {success:false,conflict:true,data:records.get(key)};
        writes.push(key);
        records.set(key,value);
        if (firebase.dropNextWriteResponse) {
          firebase.dropNextWriteResponse=false;
          return {success:false};
        }
        return {success:true};
      }
    },
    getAllSoal_:()=>[{id:'Q1',tipe:'Pilihan Ganda',pertanyaan:'Soal uji',opsi:['a','b'],kunci:'SECRET',bobot:1}],
  });
  const openSpreadsheet = context.getOrCreateSpreadsheet_;
  vm.runInContext(read('SetupService.js'),context);
  context.getOrCreateSpreadsheet_ = openSpreadsheet;
  for(const file of ['SecurityService.js','SessionSecurity.js','CentralAccess.js','AuthService.js','UjianService.js','AdminService.js'])vm.runInContext(read(file),context);
  return {context,cache,props,records,writes,studentRows,firebase};
}

test('only the verified Google owner can initialize the first administrator password',()=>{
  const f=fixture();
  const change=()=>vm.runInContext('new AdminAuthenticationService().executePasswordChange("", "test-admin-password-2026")',f.context);
  assert.equal(change().success,false);
  f.context.activeEmail='owner@example.com';
  assert.equal(change().success,true);
  assert.equal(f.context.loginAdmin('test-admin-password-2026','admin').success,true);
  assert.equal(change().success,false);
});

test('school-name password setup requires a central session or verified owner and revokes old school-admin sessions',()=>{
  const f=fixture();const oldPassword='test-old-school-password';const newPassword='sdujicoba123';
  f.props.set('ADMIN_PASSWORD',f.context.credentialHash_(oldPassword));
  const oldSession=f.context.loginAdmin(oldPassword,'admin').sessionToken;
  assert.equal(f.context.executeAdminAction(oldSession,'setSchoolAdminPassword',{newPassword}).success,false);
  assert.equal(f.context.loginAdmin(newPassword,'admin').success,false);
  assert.equal(f.context.executeAdminAction('invalid','setSchoolAdminPassword',{newPassword}).success,false);
  f.context.verifyCentralSchoolSession_=token=>token==='CENTRAL:verified-test';
  f.cache.set('ADMIN_LOGIN_COOLDOWN',String(Date.now()+180000));
  assert.equal(f.context.executeAdminAction('CENTRAL:verified-test','setSchoolAdminPassword',{newPassword:'short'}).success,false);
  assert.equal(f.context.executeAdminAction('CENTRAL:verified-test','setSchoolAdminPassword',{newPassword}).success,true);
  assert.equal(f.cache.has('ADMIN_LOGIN_COOLDOWN'),false);
  assert.equal(f.props.get('ADMIN_PASSWORD'),f.context.credentialHash_(newPassword));
  assert.notEqual(f.props.get('ADMIN_PASSWORD'),newPassword);
  assert.equal(f.context.verifyAdminCredential_(oldSession),false);
  const newSession=f.context.loginAdmin(newPassword,'admin');assert.equal(newSession.success,true);
  assert.equal(f.context.executeAdminAction(newSession.sessionToken,'ping',{}).success,true);
  assert.equal(f.context.loginAdmin(newPassword,'unknown').success,false);
});

test('a central password submitted to a school cannot authenticate or reset its administrator',()=>{
  const f=fixture();f.props.set('ADMIN_PASSWORD','unchanged-school-password-hash');
  const result=f.context.loginAdmin('central-password-for-routing-test','superadmin');
  assert.equal(result.success,false);
  assert.equal(result.centralAccessUnavailable,true);
  assert.match(result.message,/belum diaktifkan/);
  assert.equal(f.props.get('ADMIN_PASSWORD'),'unchanged-school-password-hash');
});

test('a default admin reset requires a verified owner or central session and revokes sessions even when repeated',()=>{
  const f=fixture(), c=f.context;
  const password='sdujicoba123';
  f.props.set('ADMIN_PASSWORD',c.credentialHash_(password));
  const prior=c.loginAdmin(password,'admin').sessionToken;
  assert.equal(c.resetSchoolAdminPasswordForOwner().success,false);
  assert.equal(c.executeAdminAction(prior,'resetSchoolAdminPassword',{}).success,false);
  c.verifyCentralSchoolSession_=token=>token==='CENTRAL:verified-test';
  assert.equal(c.executeAdminAction('CENTRAL:verified-test','resetSchoolAdminPassword',{}).success,true);
  assert.equal(c.verifyAdminCredential_(prior),false);
  const current=c.loginAdmin(password,'admin').sessionToken;
  c.activeEmail='owner@example.com';
  assert.equal(c.resetSchoolAdminPasswordForOwner().success,true);
  assert.equal(c.verifyAdminCredential_(current),false);
});

test('student password reset updates just the named student and clears attempts',()=>{
  const f=fixture(), c=f.context;
  f.props.set('ADMIN_PASSWORD',c.credentialHash_('secure-school-password'));
  const token=c.loginAdmin('secure-school-password','admin').sessionToken;
  const failureKey='STUDENT_LOGIN_FAIL_'+c.credentialHash_('student-a');
  f.cache.set(failureKey,8);
  assert.equal(c.executeAdminAction('', 'resetStudentPassword', {nisn:'student-a'}).success,false);
  assert.equal(c.executeAdminAction(token,'resetStudentPassword',{nisn:'other-student'}).success,false);
  assert.equal(c.executeAdminAction(token,'resetStudentPassword',{nisn:'student-a'}).success,true);
  assert.deepEqual(f.studentRows[0],['student-a','student-b','Kelas 1','studentb123','Offline']);
  assert.equal(f.cache.has(failureKey),false);
  assert.equal(c.loginSiswa('student-a','student-password-123').success,false);
  assert.equal(c.loginSiswa('student-a','studentb123').success,true);
});

test('student login returns an opaque credential and stores only its hash',()=>{
  const f=fixture();const result=f.context.loginSiswa('student-a','student-password-123');
  assert.equal(result.success,true);assert.match(result.data.sessionToken,/^[0-9a-f-]{72}$/i);
  const session=f.records.get('sesi_siswa/student-a');
  assert.notEqual(session.credential_hash,result.data.sessionToken);
  assert.equal(f.context.verifyStudentCredential_('student-a',result.data.sessionToken),true);
  const started=f.context.startUjian('student-a',result.data.sessionToken);
  assert.equal(started.success,true);assert.equal(started.data.soal[0].kunci,undefined);
});

test('a lost login response can be retried with the same token without replacing the active session', () => {
  const f = fixture();
  const attemptToken = randomBytes(36).toString('hex');
  f.firebase.dropNextWriteResponse = true;
  assert.equal(f.context.loginSiswa('student-a','EXAM-TOKEN',attemptToken).retryable,true);
  const recorded = f.records.get('sesi_siswa/student-a');
  assert.equal(f.context.loginSiswa('student-a','wrong-password',attemptToken).success,false);
  assert.equal(f.context.loginSiswa('student-a','EXAM-TOKEN',attemptToken).data.sessionToken,attemptToken);
  assert.match(f.context.loginSiswa('student-a','EXAM-TOKEN',randomBytes(36).toString('hex')).message,/perangkat lain/);
  assert.equal(f.records.get('sesi_siswa/student-a'),recorded);
  assert.equal(f.writes.length,1);
});

test('overlapping logins never overwrite the other browser or a completed session', () => {
  const f = fixture();
  f.firebase.beforeWrite = key => {
    f.firebase.beforeWrite = null;
    assert.equal(f.context.loginSiswa('student-a','EXAM-TOKEN').success,true);
    f.records.get(key).status='Selesai';
  };
  const result = f.context.loginSiswa('student-a','EXAM-TOKEN');
  assert.match(result.message,/menyelesaikan/);
  assert.equal(f.records.get('sesi_siswa/student-a').status,'Selesai');
  assert.equal(f.writes.length,1);
});

test('Firebase outages do not expire student sessions or consume login attempts', () => {
  const f = fixture();
  const {data} = f.context.loginSiswa('student-a','EXAM-TOKEN');
  const token = data.sessionToken;
  f.firebase.unavailable = true;
  const results = [
    f.context.startUjian('student-a',token),
    f.context.pingSimpanJawaban('student-a','{}',token),
    f.context.submitUjian('student-a','{}','','[]',token),
    ...Array.from({length: 9}, () => f.context.loginSiswa('student-a','EXAM-TOKEN'))
  ];
  assert.ok(results.every(result=>result.retryable&&!result.sessionExpired));
  assert.equal(f.writes.length,1);
  f.firebase.unavailable = false;
  const before = f.firebase.reads;
  assert.equal(f.context.startUjian('student-a',token).success,true);
  assert.equal(f.context.pingSimpanJawaban('student-a','{}',token).success,true);
  assert.equal(f.firebase.reads-before,2);
  assert.equal(f.context.startUjian('student-a','0'.repeat(72)).sessionExpired,true);
});

test('autosave retries of an unchanged accepted snapshot do not read or write Firebase again', () => {
  const f = fixture();
  const login = f.context.loginSiswa('student-a','EXAM-TOKEN');
  const session = login.data.sessionToken;
  const first = f.context.pingSimpanJawaban('student-a','{"Q1":"A"}',session);
  assert.equal(first.success,true);
  const baselineReads = f.firebase.reads;
  const baselineWrites = f.writes.length;
  assert.equal(f.context.pingSimpanJawaban('student-a','{"Q1":"A"}',session).success,true);
  assert.equal(f.firebase.reads,baselineReads);
  assert.equal(f.writes.length,baselineWrites);
  const unauthorized = f.context.pingSimpanJawaban('student-a','{"Q1":"A"}','0'.repeat(72));
  assert.equal(unauthorized.sessionExpired,true);
  assert.equal(f.writes.length,baselineWrites);
});

test('submission retries return the durable receipt without rewriting answers or grading again', () => {
  const f = fixture();
  let graded = 0;
  f.context.autoGrade = () => {
    graded++;
    return {skorObjektif:1,nilaiAkhir:100,butuhKoreksiEsai:false,detailSkor:{}};
  };
  f.context.LockService = {getScriptLock: () => ({waitLock(){ throw Error('Test busy spreadsheet'); },releaseLock(){}})};
  const token = f.context.loginSiswa('student-a','EXAM-TOKEN').data.sessionToken;
  f.firebase.dropNextWriteResponse = true;
  assert.equal(f.context.submitUjian('student-a','{"Q1":"a"}','','["Q1"]',token).retryable,true);
  assert.equal(f.context.submitUjian('student-a','{"Q1":"b"}','','["Q1"]',token).nilaiAkhir,100);
  assert.equal(f.records.get('sesi_siswa/student-a').status,'Selesai');
  assert.equal(f.context.submitUjian('student-a','{}','','[]',token).success,true);
  assert.equal(f.context.submitUjian('student-a','{}','','[]','0'.repeat(72)).sessionExpired,true);
  assert.equal(f.records.get('rekapan_hasil_ujian/student-a').jawaban_lengkap,'{"Q1":"a"}');
  assert.equal(f.writes.filter(key=>key==='rekapan_hasil_ujian/student-a').length,1);
  assert.equal(graded,1);
});

test('subject filtering preserves slashes and ampersands instead of dropping every question',()=>{
  const f=fixture();
  f.context.getAllSoal_=()=>[{id:'Q1',mapel:'IPA&#x2F;IPS &amp; Sains',opsi:['a','b']}];
  const questions=f.context.getSoalForStudent_('IPA/IPS & Sains','');
  assert.equal(questions.length,1);
});

test('knowing a NISN alone cannot start, autosave or submit an exam',()=>{
  const f=fixture();f.context.loginSiswa('student-a','student-password-123');const before=f.writes.length;
  assert.equal(f.context.startUjian('student-a').success,false);
  assert.equal(f.context.pingSimpanJawaban('student-a','{}').success,false);
  assert.equal(f.context.submitUjian('student-a','{}','','[]').success,false);
  assert.equal(f.writes.length,before);
});

test('student credentials reject another student, another school, expiry and path traversal',()=>{
  const f=fixture();const token=f.context.loginSiswa('student-a','EXAM-TOKEN').data.sessionToken;
  assert.equal(f.context.verifyStudentCredential_('student-c',token),false);
  assert.equal(f.context.verifyStudentCredential_('../student-a',token),false);
  f.context.schoolId='SCH002';assert.equal(f.context.verifyStudentCredential_('student-a',token),false);
  f.context.schoolId='SCH001';f.records.get('sesi_siswa/student-a').auth_expiry=0;
  assert.equal(f.context.verifyStudentCredential_('student-a',token),false);
});

test('student lookup cannot use a name as the NISN with a shared exam token',()=>{
  const f=fixture();assert.equal(f.context.loginSiswa('student-b','EXAM-TOKEN').success,false);
});

test('invalid media requests cannot retrieve question images',()=>{
  const f=fixture();assert.equal(f.context.authorizeMediaRead_({role:'student',nisn:'student-a'}),false);
  assert.equal(f.context.authorizeMediaRead_({role:'admin',token:'guess'}),false);
  assert.equal(f.context.authorizeMediaRead_(null),false);
});

test('admin actions require an issued session and password changes revoke sessions',()=>{
  const f=fixture();const password='strong-admin-password-123';f.props.set('ADMIN_PASSWORD',f.context.credentialHash_(password));
  const login=f.context.loginAdmin(password,'admin');assert.equal(login.success,true);assert.match(login.sessionToken,/^ADMIN:/);
  assert.notEqual(login.sessionToken,password);
  assert.equal(f.context.executeAdminAction(password,'ping',{}).success,false);
  assert.equal(f.context.executeAdminAction(login.sessionToken,'ping',{}).success,true);
  f.props.set('ADMIN_PASSWORD',f.context.credentialHash_('different-admin-password'));
  assert.equal(f.context.executeAdminAction(login.sessionToken,'ping',{}).success,false);
});

test('anonymous callers cannot run owner setup functions',()=>{
  const f=fixture();
  assert.throws(()=>f.context.setupSchoolResources(),/hanya.*pemilik/);
  assert.throws(()=>f.context.getSchoolResourceLinks(),/hanya.*pemilik/);
});

test('untrusted spreadsheet values are written as literals',()=>{
  const f=fixture();assert.equal(f.context.safeSheetLiteral_('=IMPORTDATA("https://example.test")'),'\'=IMPORTDATA("https://example.test")');
  assert.equal(f.context.safeSheetLiteral_('Normal log'),'Normal log');
});

test('public POST routes use the same student session checks',()=>{
  const f=fixture();f.context.ContentService={MimeType:{JSON:'json'},createTextOutput:value=>({value,setMimeType(){return this;}})};
  vm.runInContext(read('Code.js'),f.context);
  const result=f.context.doPost({postData:{contents:JSON.stringify({action:'submitUjian',nisn:'student-a',jawaban_mentah:'{}'})}});
  assert.equal(JSON.parse(result.value).sessionExpired,true);assert.equal(f.writes.length,0);
});
