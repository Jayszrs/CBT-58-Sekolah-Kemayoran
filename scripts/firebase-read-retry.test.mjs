import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import vm from 'node:vm';
const source=fs.readFileSync(new URL('../backend/FirebaseService.js',import.meta.url),'utf8');
function scenario(method,statuses){let calls=0,sleeps=0;const c=vm.createContext({console:{error(){}},CacheService:{getScriptCache:()=>({get:()=> 'test-token'})},getSchoolMetadata_:()=>({schoolId:'SCH001',firebaseDatabaseUrl:'https://example.invalid'}),PropertiesService:{getScriptProperties:()=>({getProperty:()=>''})},Utilities:{sleep(){sleeps++;}},UrlFetchApp:{fetch(){const status=statuses[Math.min(calls++,statuses.length-1)];if(status==='network')throw Error('Network temporarily unavailable');return{getResponseCode:()=>status,getContentText:()=>status===200?'{"status":"Aktif"}':'{"error":"temporary"}'};}}});vm.runInContext(source+'\nthis.service=new FirebaseDatabaseService();',c);return{result:c.service.requestFirebase_(method,'sesi_siswa/123',{}),calls:()=>calls,sleeps:()=>sleeps};}
test('a transient Firebase read recovers without dropping an active session',()=>{const s=scenario('get',[503,200]);assert.equal(s.result.success,true);assert.equal(s.result.data.status,'Aktif');assert.equal(s.calls(),2);});
test('network read errors retry with a fixed upper limit',()=>{const s=scenario('get',['network','network','network']);assert.equal(s.result.success,false);assert.equal(s.calls(),3);assert.equal(s.sleeps(),2);});
test('permission denial is not retried',()=>{const s=scenario('get',[403,200]);assert.equal(s.result.success,false);assert.equal(s.calls(),1);});
test('writes are not repeated after an ambiguous server failure',()=>{const s=scenario('patch',[503,200]);assert.equal(s.result.success,false);assert.equal(s.calls(),1);});

test('the daily URL Fetch quota stops retries and temporarily defers later calls', () => {
  const cached = new Map([['FIREBASE_OAUTH_ACCESS_TOKEN','test-token']]);
  let fetches = 0;
  const context = vm.createContext({
    console:{error(){}},
    CacheService:{getScriptCache:()=>({get:key=>cached.get(key),put:(key,value)=>cached.set(key,value)})},
    PropertiesService:{getScriptProperties:()=>({getProperty:()=>''})},
    getSchoolMetadata_:()=>({schoolId:'SCH001',firebaseDatabaseUrl:'https://example.invalid'}),
    Utilities:{sleep:()=>assert.fail('Quota exhaustion should not sleep and try another fetch')},
    UrlFetchApp:{fetch:()=>{fetches++;throw Error('Layanan terlalu sering diminta di hari yang sama: urlfetch.');}}
  });
  vm.runInContext(source+'\nthis.service = new FirebaseDatabaseService();',context);
  assert.equal(context.service.readData('sesi_siswa/synthetic',true).quotaExceeded,true);
  assert.equal(context.service.patchData('sesi_siswa/synthetic',{}).quotaExceeded,true);
  assert.equal(fetches,1);
});

test('conditional writes preserve the active record when another request already changed it', () => {
  const requests = [];
  const context = vm.createContext({
    console,
    CacheService: {getScriptCache: () => ({get: () => 'test-token'})},
    PropertiesService: {getScriptProperties: () => ({getProperty: () => ''})},
    getSchoolMetadata_: () => ({schoolId:'SCH001',firebaseDatabaseUrl:'https://example.invalid'}),
    UrlFetchApp: {fetch: (_, options) => {
      requests.push(options);
      return options.method === 'get'
        ? {getResponseCode: () => 200, getContentText: () => 'null', getHeaders: () => ({ETag:'null_etag'})}
        : {getResponseCode: () => 412, getContentText: () => '{"status":"Aktif"}'};
    }}
  });
  vm.runInContext(source+'\nthis.service = new FirebaseDatabaseService();',context);
  const initial = context.service.readData('sesi_siswa/synthetic', true);
  assert.equal(initial.etag,'null_etag');
  const result = context.service.writeData('sesi_siswa/synthetic',{status:'Aktif'},initial.etag);
  assert.equal(result.conflict,true);
  assert.equal(result.data.status,'Aktif');
  assert.equal(requests.length,2);
  assert.equal(requests[0].headers['X-Firebase-ETag'],'true');
  assert.equal(requests[1].headers['If-Match'],'null_etag');
});
