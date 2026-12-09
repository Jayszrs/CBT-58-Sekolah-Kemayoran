function normalizeStudentId_(value) {
  const id = String(value == null ? '' : value).trim();
  return /^[A-Za-z0-9_-]{1,32}$/.test(id) ? id : '';
}

function credentialHash_(value) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(value)).map(function (byte) {
    return (byte < 0 ? byte + 256 : byte).toString(16).padStart(2, '0');
  }).join('');
}

function newOpaqueCredential_() {
  return Utilities.getUuid() + Utilities.getUuid();
}

function getStudentSession_(nisn, token, firebase, includeCompleted = false) {
  const id = normalizeStudentId_(nisn);
  if (!id || typeof token !== 'string' || !/^[0-9a-f-]{72}$/i.test(token)) return {error: invalidStudentSession_()};
  const response = (firebase || new FirebaseDatabaseService()).readData('sesi_siswa/' + id, includeCompleted);
  if (!response.success || (includeCompleted && !response.etag)) return {error: studentServiceUnavailable_(response)};
  const session = response.data;
  const valid = session && (session.status === 'Aktif' || (includeCompleted && session.status === 'Selesai')) &&
    Number(session.auth_expiry) > Date.now() &&
    session.school_id === getSchoolMetadata_().schoolId && session.credential_hash === credentialHash_(token);
  return valid ? {id, session, etag: response.etag} : {error: invalidStudentSession_()};
}

function checkStudentCredential_(nisn, token) {
  return getStudentSession_(nisn, token).error || null;
}

function verifyStudentCredential_(nisn, token) {
  return !checkStudentCredential_(nisn, token);
}

function studentServiceUnavailable_(response) {
  if (response?.quotaExceeded) {
    return {success: false, retryable: true, quotaExceeded: true, message: 'Batas koneksi harian server ujian tercapai. Silakan coba lagi setelah layanan pulih.'};
  }
  return { success: false, retryable: true, message: 'Server ujian sedang sibuk. Silakan coba lagi sebentar.' };
}

function invalidStudentSession_() {
  return { success: false, sessionExpired: true, message: 'Sesi siswa tidak valid atau berakhir. Silakan login kembali.' };
}

function issueAdminSession_(passwordHash) {
  const token = 'ADMIN:' + newOpaqueCredential_();
  const generation = PropertiesService.getScriptProperties().getProperty('ADMIN_PASSWORD_GENERATION') || '';
  const data = {school_id:getSchoolMetadata_().schoolId,password_hash:passwordHash,generation,expires_at:Date.now()+1800000};
  CacheService.getScriptCache().put('ADMIN_TOKEN_' + credentialHash_(token), JSON.stringify(data), 1800);
  return token;
}

function verifyAdminCredential_(token) {
  if (typeof token !== 'string') return false;
  if (token.startsWith('CENTRAL:')) return verifyCentralSchoolSession_(token);
  if (token.startsWith('OWNER:')) return isGoogleSchoolOwner_() && CacheService.getScriptCache().get('GOOGLE_' + token) === 'valid';
  if (!/^ADMIN:[0-9a-f-]{72}$/i.test(token)) return false;
  try {
    const data = JSON.parse(CacheService.getScriptCache().get('ADMIN_TOKEN_' + credentialHash_(token)) || 'null');
    const props = PropertiesService.getScriptProperties();
    return !!data && data.school_id === getSchoolMetadata_().schoolId && data.expires_at > Date.now() &&
      data.password_hash === props.getProperty('ADMIN_PASSWORD') &&
      (data.generation || '') === (props.getProperty('ADMIN_PASSWORD_GENERATION') || '');
  } catch (error) { return false; }
}

function authorizeMediaRead_(auth) {
  if (!auth || typeof auth !== 'object') return false;
  if (auth.role === 'admin') return verifyAdminCredential_(auth.token);
  return auth.role === 'student' && verifyStudentCredential_(auth.nisn, auth.token);
}

function requireSchoolOwner_() {
  if (!isGoogleSchoolOwner_()) throw new Error('Fungsi ini hanya dapat dijalankan akun Google pemilik sekolah.');
}

function safeSheetLiteral_(value) {
  const text = String(value == null ? '' : value);
  return /^[\s]*[=+@-]/.test(text) ? "'" + text : text;
}
