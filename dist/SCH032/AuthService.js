class StudentAuthenticationService {
  constructor() {
    this.firebaseDatabaseInstance = new FirebaseDatabaseService();
    this.scriptCacheMemory = CacheService.getScriptCache();
  }

  executeLogin(nisnNumber, authenticationToken, sessionToken) {
    const activeConfiguration = getActiveExamConfiguration_();

    const isExamActive = (activeConfiguration['ujian_aktif'] === 'true' || activeConfiguration['ujian_aktif'] === true);
    const validDailyToken = activeConfiguration['token_harian'] || '';
    const allowedClassesConfiguration = String(activeConfiguration['kelas_diizinkan'] || '').trim();
    const examStartTimeString = String(activeConfiguration['waktu_mulai'] || '');
    const examEndTimeString = String(activeConfiguration['waktu_selesai'] || '');

    if (!isExamActive) {
      return { success: false, message: 'Ujian sedang tidak aktif.' };
    }

    const currentTimeMilliseconds = new Date().getTime();

    if (examStartTimeString) {
      const parsedStartTimeMilliseconds = new Date(examStartTimeString).getTime();
      if (!isNaN(parsedStartTimeMilliseconds) && currentTimeMilliseconds < parsedStartTimeMilliseconds) {
        return { success: false, message: 'Gagal login. Ujian belum dimulai.' };
      }
    }

    if (examEndTimeString) {
      const parsedEndTimeMilliseconds = new Date(examEndTimeString).getTime();
      if (!isNaN(parsedEndTimeMilliseconds) && currentTimeMilliseconds > parsedEndTimeMilliseconds) {
        return { success: false, message: 'Gagal login. Waktu ujian telah berakhir.' };
      }
    }

    let allowedClassesArray = [];
    if (allowedClassesConfiguration.length > 0) {
      allowedClassesArray = allowedClassesConfiguration.split(',').map(function (className) {
        return className.trim().toLowerCase();
      }).filter(function (className) {
        return className.length > 0;
      });
    }

    
    const studentDataSheet = getOrCreateSpreadsheet_().getSheetByName('Data_Siswa');
    const studentCount = studentDataSheet.getLastRow() - 1;
    const targetStudentCellObject = studentCount > 0 ? studentDataSheet.getRange(2, 1, studentCount, 1).createTextFinder(String(nisnNumber)).matchEntireCell(true).findNext() : null;

    if (!targetStudentCellObject) {
      return { success: false, invalidCredentials: true, message: 'NISN tidak ditemukan.' };
    }

    const studentRowIndex = targetStudentCellObject.getRow();
    const studentRowData = studentDataSheet.getRange(studentRowIndex, 1, 1, 4).getValues()[0];

    const individualPassword = String(studentRowData[3] == null ? '' : studentRowData[3]).trim();
    const suppliedCredential = String(authenticationToken == null ? '' : authenticationToken).trim();
    const matchesIndividualPassword = !!individualPassword && suppliedCredential === individualPassword;
    const matchesDailyToken = !!validDailyToken && suppliedCredential.toUpperCase() === String(validDailyToken).toUpperCase();
    if (!matchesIndividualPassword && !matchesDailyToken) {
      return { success: false, invalidCredentials: true, message: 'Password akun atau token ujian tidak valid.' };
    }

    const currentStudentData = {
      nisn: String(studentRowData[0]),
      nama: String(studentRowData[1]),
      kelas: String(studentRowData[2])
    };

    if (allowedClassesArray.length > 0) {
      const currentStudentClass = currentStudentData.kelas.trim().toLowerCase();
      if (!allowedClassesArray.includes(currentStudentClass)) {
        return { success: false, message: 'Gagal login. Jadwal ujian bukan untuk kelas Anda saat ini.' };
      }
    }

    const loginSuccess = {
      success: true,
      data: {
        nisn: SecurityService.sanitizeData(currentStudentData.nisn),
        nama: SecurityService.sanitizeData(currentStudentData.nama),
        kelas: SecurityService.sanitizeData(currentStudentData.kelas),
        sessionToken: sessionToken
      }
    };
    const sessionPathString = 'sesi_siswa/' + currentStudentData.nisn;
    const sessionRead = this.firebaseDatabaseInstance.readData(sessionPathString, true);
    if (!sessionRead.success || !sessionRead.etag) return studentServiceUnavailable_(sessionRead);

    const schoolId = getSchoolMetadata_().schoolId;
    const sessionHash = credentialHash_(sessionToken);
    const existingLogin = session => {
      if (session && session.status === 'Selesai') return {success: false, message: 'Anda sudah menyelesaikan ujian ini.'};
      if (!session || session.status !== 'Aktif' || !(Number(session.auth_expiry) > Date.now())) return null;
      if (session.school_id === schoolId && session.credential_hash === sessionHash) return loginSuccess;
      return {success: false, message: 'Akun sedang digunakan di perangkat lain.'};
    };
    const sessionResult = existingLogin(sessionRead.data);
    if (sessionResult) return sessionResult;

    const now = Date.now();
    const sessionUpdate = Object.assign({}, sessionRead.data, {
      status: 'Aktif', waktu_login: now, nama_siswa: currentStudentData.nama,
      school_id: schoolId, credential_hash: sessionHash, auth_expiry: now + 86400000
    });
    const update = this.firebaseDatabaseInstance.writeData(sessionPathString, sessionUpdate, sessionRead.etag);
    if (update.conflict) return existingLogin(update.data) || studentServiceUnavailable_();
    if (!update.success) return studentServiceUnavailable_(update);

    try {
      studentDataSheet.getRange(studentRowIndex, 5).setValue('Aktif');
      this.scriptCacheMemory.remove('DATA_SISWA');
    } catch (e) {
      console.error('Peringatan: Gagal sinkronisasi status ke Spreadsheet: ' + e.message);
    }
    return loginSuccess;
  }

  executeLogout(nisnNumber) {
    const sessionPathString = 'sesi_siswa/' + String(nisnNumber);
    const sessionUpdatePayloadObject = {
      status: 'Offline',
      waktu_logout: new Date().getTime()
    };
    const updateSessionResponse = this.firebaseDatabaseInstance.patchData(sessionPathString, sessionUpdatePayloadObject);

    if (updateSessionResponse.success) {
      
      try {
        const studentDataSheet = getOrCreateSpreadsheet_().getSheetByName('Data_Siswa');
        const targetStudentCellObject = studentDataSheet.createTextFinder(String(nisnNumber)).matchEntireCell(true).findNext();
        if (targetStudentCellObject) {
          studentDataSheet.getRange(targetStudentCellObject.getRow(), 5).setValue('Offline');
          this.scriptCacheMemory.remove('DATA_SISWA');
        }
      } catch (e) {
        console.error('Peringatan: Gagal sinkronisasi status logout ke Spreadsheet: ' + e.message);
      }
      return { success: true };
    } else {
      console.error('Kritis: Gagal memperbarui status logout ke Firebase untuk NISN: ' + nisnNumber);
      return { success: false };
    }
  }

  verifySession(nisnNumber) {
    if (!nisnNumber) {
      return false;
    }

    const sessionPathString = 'sesi_siswa/' + String(nisnNumber);
    const firebaseSessionResponse = this.firebaseDatabaseInstance.readData(sessionPathString);
    if (firebaseSessionResponse.success && firebaseSessionResponse.data) {
      return firebaseSessionResponse.data.status === 'Aktif';
    }

    return false;
  }
}

class AdminAuthenticationService {
  constructor() {
    this.scriptCacheMemory = CacheService.getScriptCache();
    this.scriptSystemProperties = PropertiesService.getScriptProperties();
  }

  checkLoginRateLimitStatus() {
    const cooldownExpirationString = this.scriptCacheMemory.get('ADMIN_LOGIN_COOLDOWN');
    if (cooldownExpirationString) {
      const cooldownExpirationMilliseconds = parseInt(cooldownExpirationString, 10);
      const currentTimeMilliseconds = new Date().getTime();
      if (currentTimeMilliseconds < cooldownExpirationMilliseconds) {
        const remainingCooldownSeconds = Math.ceil((cooldownExpirationMilliseconds - currentTimeMilliseconds) / 1000);
        return { success: false, status: 'rate_limited', remaining: remainingCooldownSeconds };
      } else {
        this.scriptCacheMemory.remove('ADMIN_LOGIN_COOLDOWN');
        this.scriptCacheMemory.remove('ADMIN_LOGIN_FAILED_ATTEMPTS');
      }
    }
    return { success: true, status: 'ready' };
  }

  _hashPassword(inputString) {
    if (!inputString) return '';
    const hashByteArray = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, inputString);
    return hashByteArray.map(function (byteValue) {
      return (byteValue < 0 ? byteValue + 256 : byteValue).toString(16).padStart(2, '0');
    }).join('');
  }

  executeLogin(providedPasswordString) {
    if (typeof providedPasswordString !== 'string' || providedPasswordString.length < 8 || providedPasswordString.length > 256) return {success:false,message:'Password admin harus 8–256 karakter.'};
    const rateLimitVerificationStatus = this.checkLoginRateLimitStatus();
    if (!rateLimitVerificationStatus.success && rateLimitVerificationStatus.status === 'rate_limited') {
      const remainingMinutesBlock = Math.ceil(rateLimitVerificationStatus.remaining / 60);
      return { success: false, message: `Login diblokir sementara. Coba lagi dalam ${remainingMinutesBlock} menit.` };
    }

    const providedPasswordHash = this._hashPassword(providedPasswordString);
    const sessionIdentifierKeyString = 'ADMIN_SESSION_' + providedPasswordHash;
    let storedAdminPassword = this.scriptSystemProperties.getProperty('ADMIN_PASSWORD');
    if (!storedAdminPassword) {
      return {
        success: false,
        message: 'Password administrator belum dikonfigurasi. Isi ADMIN_PASSWORD pada Script Properties terlebih dahulu.'
      };
    }

    // Auto-migration: Jika password tersimpan masih berupa plain text (panjang < 64 untuk SHA-256 hex)
    if (storedAdminPassword.length < 64) {
      const migratedHash = this._hashPassword(storedAdminPassword);
      this.scriptSystemProperties.setProperty('ADMIN_PASSWORD', migratedHash);
      storedAdminPassword = migratedHash;
      console.log('Sistem: Password admin berhasil dimigrasi ke format hash SHA-256.');
    }

    if (providedPasswordHash === storedAdminPassword) {
      this.scriptCacheMemory.put(sessionIdentifierKeyString, 'valid', 1800);
      this.scriptCacheMemory.remove('ADMIN_LOGIN_FAILED_ATTEMPTS');
      return { success: true, sessionToken: issueAdminSession_(storedAdminPassword) };
    }

    let currentFailedAttemptsCount = parseInt(this.scriptCacheMemory.get('ADMIN_LOGIN_FAILED_ATTEMPTS') || '0', 10);
    currentFailedAttemptsCount++;
    if (currentFailedAttemptsCount >= 5) {
      const nextCooldownExpirationMilliseconds = new Date().getTime() + (3 * 60 * 1000);
      this.scriptCacheMemory.put('ADMIN_LOGIN_COOLDOWN', nextCooldownExpirationMilliseconds.toString(), 180);
      this.scriptCacheMemory.put('ADMIN_LOGIN_FAILED_ATTEMPTS', currentFailedAttemptsCount.toString(), 180);
      return { success: false, message: 'Terlalu banyak percobaan gagal. Login diblokir selama 3 menit.', rateLimited: true, reloadNeeded: true };
    } else {
      this.scriptCacheMemory.put('ADMIN_LOGIN_FAILED_ATTEMPTS', currentFailedAttemptsCount.toString(), 3600);
      return { success: false, message: `Password salah. (Percobaan gagal: ${currentFailedAttemptsCount}/5)` };
    }
  }


  executeSuperadminRecovery(providedPasswordString) {
    return {
      success: false,
      centralLoginRequired: true,
      message: 'Akun superadmin masuk melalui Panel Super Admin pusat. Pilih sekolah dan tombol Kelola; form ini untuk admin sekolah.'
    };
  }

  executePasswordChange(oldPasswordString, newPasswordString) {
    if (typeof newPasswordString !== 'string' || newPasswordString.length < 14 || newPasswordString.length > 256) return {success:false,message:'Password admin baru harus 14–256 karakter.'};
    // 1. Cek Konfigurasi Toggle di Spreadsheet
    try {
      const spreadsheet = getOrCreateSpreadsheet_();
      const configSheet = spreadsheet.getSheetByName('Config');
      if (configSheet) {
        const configData = configSheet.getDataRange().getValues();
        let isChangeAllowed = true; // Default true jika key tidak ditemukan
        for (let i = 0; i < configData.length; i++) {
          if (configData[i][0] === 'allow_password_change') {
            isChangeAllowed = (String(configData[i][1]).toLowerCase() === 'true');
            break;
          }
        }
        if (!isChangeAllowed) {
          return { success: false, message: 'Fitur ubah password dinonaktifkan oleh Administrator.' };
        }
      }
    } catch (e) {
      console.error('Gagal memverifikasi konfigurasi allow_password_change:', e.message);
    }

    // 2. Validasi Password Lama
    const storedAdminPassword = this.scriptSystemProperties.getProperty('ADMIN_PASSWORD');
    const oldPasswordHash = this._hashPassword(oldPasswordString);
    
    if ((!storedAdminPassword && !isGoogleSchoolOwner_()) || (storedAdminPassword && oldPasswordHash !== storedAdminPassword)) {
      return { success: false, message: 'Password lama tidak sesuai.' };
    }

    // 3. Simpan Password Baru sebagai Hash
    const newPasswordHash = this._hashPassword(newPasswordString);
    this.scriptSystemProperties.setProperty('ADMIN_PASSWORD', newPasswordHash);
    
    // Bersihkan cache sesi lama agar login ulang diperlukan dengan password baru
    this.scriptCacheMemory.remove('ADMIN_LOGIN_FAILED_ATTEMPTS');
    
    return { success: true, message: 'Password berhasil diubah. Silakan login kembali pada sesi berikutnya.' };
  }
}

function loginSiswa(nisn, currentToken, attemptToken) {
  const id = normalizeStudentId_(nisn);
  if (!id || typeof currentToken !== 'string' || !currentToken.trim() || currentToken.length > 256) return {success:false,message:'NISN dan password/token tidak valid.'};
  const cache = CacheService.getScriptCache();
  const key = 'STUDENT_LOGIN_FAIL_' + credentialHash_(id);
  const failures = Number(cache.get(key) || 0);
  if (failures >= 8) return {success:false,message:'Percobaan login terlalu banyak. Coba lagi dalam 5 menit.'};
  const sessionToken = typeof attemptToken === 'string' && /^[0-9a-f]{72}$/i.test(attemptToken)
    ? attemptToken : newOpaqueCredential_();
  try {
    const result = new StudentAuthenticationService().executeLogin(id, currentToken, sessionToken);
    if (result.success) cache.remove(key);
    if (result.invalidCredentials) cache.put(key, String(failures+1), 300);
    return result;
  } catch (error) {
    console.error('Login siswa gagal diproses: ' + error.message);
    return studentServiceUnavailable_();
  }
}

function checkAdminLoginStatus() {
  const adminAuthenticationManagerInstance = new AdminAuthenticationService();
  return adminAuthenticationManagerInstance.checkLoginRateLimitStatus();
}

function loginAdmin(password, username) {
  if (/^(OWNER|ADMIN|CENTRAL):/.test(String(password || ''))) {
    const valid = verifyAdminCredential_(password);
    return { success: !!valid, message: valid ? '' : 'Sesi pemilik berakhir. Silakan masuk kembali.' };
  }
  const adminAuthenticationManagerInstance = new AdminAuthenticationService();
  const normalizedUsername = String(username == null ? '' : username).trim().toLowerCase();
  if (normalizedUsername === 'superadmin') {
    return loginCentralForSchool_(password);
  }
  if (normalizedUsername && normalizedUsername !== 'admin') {
    return { success: false, message: 'Username administrator tidak dikenal.' };
  }
  return adminAuthenticationManagerInstance.executeLogin(password);
}

function isGoogleSchoolOwner_() {
  const expected = String(getSchoolMetadata_().ownerEmail || '').toLowerCase();
  const active = String(Session.getActiveUser().getEmail() || '').toLowerCase();
  return !!expected && active === expected;
}

function loginGoogleSchoolOwner() {
  if (!isGoogleSchoolOwner_()) return { success: false, message: 'Masuk dengan akun Google pemilik sekolah.' };
  const token = 'OWNER:' + Utilities.getUuid();
  CacheService.getScriptCache().put('GOOGLE_' + token, 'valid', 1800);
  return { success: true, sessionToken: token };
}

function changeAdminPassword_(oldPassword, newPassword) {
  const adminAuthenticationManagerInstance = new AdminAuthenticationService();
  return adminAuthenticationManagerInstance.executePasswordChange(oldPassword, newPassword);
}

function defaultAccountPassword_(name) {
  const normalized = String(name || '').normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]/gu, '');
  return normalized ? normalized + '123' : '';
}

function resetSchoolAdminPasswordForOwner() {
  return resetSchoolAdminPassword_('');
}

function resetSchoolAdminPassword_(actorToken) {
  return setSchoolAdminPassword_(actorToken, defaultAccountPassword_(getSchoolMetadata_().schoolName));
}

function setSchoolAdminPassword_(actorToken, newPassword) {
  if (!verifyCentralSchoolSession_(actorToken) && !isGoogleSchoolOwner_()) {
    return {success: false, message: 'Hanya superadmin pusat atau pemilik Google yang dapat mengatur akun admin sekolah.'};
  }
  if (typeof newPassword !== 'string' || newPassword.length < 8 || newPassword.length > 256) {
    return {success: false, message: 'Password admin harus 8–256 karakter.'};
  }
  PropertiesService.getScriptProperties().setProperties({
    ADMIN_PASSWORD: credentialHash_(newPassword),
    ADMIN_PASSWORD_GENERATION: newOpaqueCredential_()
  });
  const cache = CacheService.getScriptCache();
  cache.remove('ADMIN_LOGIN_FAILED_ATTEMPTS');
  cache.remove('ADMIN_LOGIN_COOLDOWN');
  return {success: true, username: 'admin'};
}

function logoutSiswa_(nisn) {
  const studentAuthenticationManagerInstance = new StudentAuthenticationService();
  return studentAuthenticationManagerInstance.executeLogout(nisn);
}

function validateSession_(nisn) {
  const studentAuthenticationManagerInstance = new StudentAuthenticationService();
  return studentAuthenticationManagerInstance.verifySession(nisn);
}
