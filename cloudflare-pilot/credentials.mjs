const encoder = new TextEncoder();

export function randomHex(bytes) {
  return hex(crypto.getRandomValues(new Uint8Array(bytes)));
}

function hex(buffer) {
  return Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function sessionHash(token, schoolId) {
  return hex(await crypto.subtle.digest('SHA-256', encoder.encode(schoolId + ':' + token)));
}

export async function passwordMac(secret, schoolId, examId, studentId, password) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const message = JSON.stringify([schoolId, examId, studentId, password]);
  return hex(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
}

export function matchesMac(actual, expected) {
  let mismatch = actual.length ^ expected.length;
  for (let index = 0; index < actual.length; index++) mismatch |= actual.charCodeAt(index) ^ expected.charCodeAt(index);
  return mismatch === 0;
}
