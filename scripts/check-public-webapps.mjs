import fs from 'node:fs';
import { appsScriptBrowserUrl } from './school-public-links.mjs';
const schools=JSON.parse(fs.readFileSync(new URL('../config/schools.json',import.meta.url))).filter(s=>s.deployment_access==='ANYONE_ANONYMOUS');
const results=[];

async function check(url, school) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, {signal: AbortSignal.timeout(20000)});
      if (response.status >= 500 && attempt < 2) continue;
      const html = await response.text();
      const title = html.match(/<title>(.*?)<\/title>/i)?.[1] || '';
      const accountRoute = /\/u\/\d+\//.test(new URL(response.url).pathname);
      const rendered = response.ok && !accountRoute && title === `CBT | ${school.school_name}` && html.includes('APP_GLOBAL_CONFIG');
      const status = rendered ? 'PUBLIC_LOGIN_RENDERED' : title === 'Authorization needed' ? 'OWNER_AUTHORIZATION_REQUIRED' : 'PUBLIC_ACCESS_FAILED';
      return {status, http_status: response.status, title};
    } catch (error) {
      if (attempt === 2) return {status: 'CHECK_FAILED', error: error.message};
    }
  }
}

for (let index = 0; index < schools.length; index += 5) {
  await Promise.all(schools.slice(index, index + 5).map(async school => {
    const browserUrl = appsScriptBrowserUrl(school.webapp_url);
    const [backend, browser] = await Promise.all([check(school.webapp_url, school), check(browserUrl, school)]);
    results.push({school: school.school_code, ...backend, browser_url: browserUrl, browser});
  }));
}
results.sort((a,b)=>a.school.localeCompare(b.school));
const failures = results.filter(r => r.status !== 'PUBLIC_LOGIN_RENDERED' || r.browser.status !== 'PUBLIC_LOGIN_RENDERED');
const passed = results.length === schools.length && !failures.length;
fs.writeFileSync(new URL('../reports/public-webapps.json',import.meta.url),JSON.stringify({checked_at:new Date().toISOString(),passed,results},null,2)+'\n');
console.log(JSON.stringify({checked: results.length, passed, failures}));
if (!passed) process.exitCode = 1;
