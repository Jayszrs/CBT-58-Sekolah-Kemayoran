class ExamDeliveryService {
  retrieveQuestionsForStudent(subjectFilterString, packageIdString) {
    
    let allQuestionsArray = getAllSoal_();
    
    if (packageIdString && packageIdString !== '' && packageIdString !== 'undefined') {
      const allPackages = getAllPaketSoal_();
      const targetPackage = allPackages.find(p => String(p.id_paket) === String(packageIdString));
      
      if (targetPackage && targetPackage.soal_ids) {
        
        const packageSoalIds = new Set(targetPackage.soal_ids.map(String));
        allQuestionsArray = allQuestionsArray.filter(q => packageSoalIds.has(String(q.id)));
      }
    } else if (subjectFilterString && subjectFilterString !== '' && subjectFilterString !== 'undefined') {
      allQuestionsArray = allQuestionsArray.filter(function (questionObject) {
        return SecurityService.restoreDisplayText(questionObject.mapel) === String(subjectFilterString);
      });
    }

    const formattedStudentQuestionsArray = allQuestionsArray.map(function (questionObject) {
      return {
        id: questionObject.id,
        tipe: questionObject.tipe,
        pertanyaan: questionObject.pertanyaan,
        petunjuk: questionObject.petunjuk || '',
        teks_pendukung: questionObject.teks_pendukung || '',
        opsi: questionObject.opsi,
        opsi_gambar: questionObject.opsi_gambar || [],
        bobot: questionObject.bobot,
        url_gambar: questionObject.url_gambar,
        mapel: questionObject.mapel
      };
    });
    return formattedStudentQuestionsArray;
  }

  executeExamStart() {
    const configurationDataMatrix = Object.entries(getActiveExamConfiguration_());

    let examDurationMinutes = 60;
    let isQuestionRandomized = false;
    let examStartTimeString = '';
    let examEndTimeString = '';
    let examNameString = '';
    let examSubjectString = '';
    let examPackageIdString = '';
    for (let index = 0; index < configurationDataMatrix.length; index++) {
      const configurationKey = configurationDataMatrix[index][0];
      const configurationValue = configurationDataMatrix[index][1];

      if (configurationKey === 'durasi_menit') {
        examDurationMinutes = parseInt(configurationValue, 10) || 60;
      }
      if (configurationKey === 'acak_soal') {
        isQuestionRandomized = (String(configurationValue).toLowerCase() === 'true');
      }
      if (configurationKey === 'waktu_mulai') {
        examStartTimeString = String(configurationValue);
      }
      if (configurationKey === 'waktu_selesai') {
        examEndTimeString = String(configurationValue);
      }
      if (configurationKey === 'nama_ujian') {
        examNameString = String(configurationValue);
      }
      if (configurationKey === 'mapel_ujian') {
        examSubjectString = String(configurationValue);
      }
      if (configurationKey === 'paket_ujian') {
        examPackageIdString = String(configurationValue);
      }
    }

    const currentServerTimeMilliseconds = new Date().getTime();
    if (examStartTimeString) {
      const parsedStartTimeMilliseconds = new Date(examStartTimeString).getTime();
      if (!isNaN(parsedStartTimeMilliseconds) && currentServerTimeMilliseconds < parsedStartTimeMilliseconds) {
        return { success: false, message: 'Gagal memulai. Ujian belum dimulai.' };
      }
    }

    if (examEndTimeString) {
      const parsedEndTimeMilliseconds = new Date(examEndTimeString).getTime();
      if (!isNaN(parsedEndTimeMilliseconds) && currentServerTimeMilliseconds > parsedEndTimeMilliseconds) {
        return { success: false, message: 'Gagal memulai. Waktu ujian telah berakhir.' };
      }
    }

    return {
      success: true,
      data: {
        namaUjian: examNameString,
        soal: this.retrieveQuestionsForStudent(examSubjectString, examPackageIdString),
        durasiMenit: examDurationMinutes,
        serverTime: currentServerTimeMilliseconds,
        acakSoal: isQuestionRandomized
      }
    };
  }

  getCurrentServerTimeMilliseconds() {
    return new Date().getTime();
  }
}

class ExamAutoSaveService {
  constructor() {
    this.scriptCacheMemory = CacheService.getScriptCache();
    this.firebaseDatabaseInstance = new FirebaseDatabaseService();
  }

  executeTemporarySave(nisnString, rawAnswerJsonString) {
    try {
      const normalizedNisn = String(nisnString == null ? '' : nisnString).trim();
      if (!normalizedNisn || !rawAnswerJsonString) {
        return { success: false, message: 'Data autosave tidak lengkap.' };
      }

      const currentServerTimeMilliseconds = new Date().getTime();
      const memoryCacheKeyString = 'AUTOSAVE_' + normalizedNisn;
      const throttleCacheKeyString = 'LAST_FIREBASE_SAVE_' + normalizedNisn;
      if (rawAnswerJsonString.length <= 90000) this.scriptCacheMemory.put(memoryCacheKeyString, rawAnswerJsonString, 21600);

      const lastFirebaseSaveTimeString = this.scriptCacheMemory.get(throttleCacheKeyString);
      let shouldPushToFirebase = false;
      if (!lastFirebaseSaveTimeString) {
        shouldPushToFirebase = true;
      } else {
        const lastFirebaseSaveTimeMilliseconds = parseInt(lastFirebaseSaveTimeString, 10);
        shouldPushToFirebase = currentServerTimeMilliseconds - lastFirebaseSaveTimeMilliseconds >= 240000;
      }

      if (shouldPushToFirebase) {
        const targetFirebasePathString = 'autosave_jawaban_berjalan/' + normalizedNisn;
        const firebasePayloadObject = {
          jawaban_terakhir: rawAnswerJsonString,
          waktu_pembaruan: currentServerTimeMilliseconds
        };
        const saveResponse = this.firebaseDatabaseInstance.patchData(targetFirebasePathString, firebasePayloadObject);
        if (!saveResponse.success) {
          if (saveResponse.quotaExceeded) return studentServiceUnavailable_(saveResponse);
          return { success: false, message: 'Autosave belum tersinkron ke server.' };
        }
        this.scriptCacheMemory.put(throttleCacheKeyString, currentServerTimeMilliseconds.toString(), 21600);
      }

      return { success: true };
    } catch (systemError) {
      console.error('Kritis: Gagal mengeksekusi autosave memori/Firebase. Detail: ' + systemError.message);
      return { success: false, message: 'Gagal menyimpan jawaban sementara.' };
    }
  }
}

class ExamSubmissionService {
  constructor() {
    this.firebaseDatabaseInstance = new FirebaseDatabaseService();
    this.scriptCacheMemory = CacheService.getScriptCache();
  }

  finishSession_(studentSession) {
    if (studentSession.session.status !== 'Aktif') return;
    const result = this.firebaseDatabaseInstance.writeData('sesi_siswa/' + studentSession.id,
      {...studentSession.session, status: 'Selesai'}, studentSession.etag);
    if (result.success) {
      this.firebaseDatabaseInstance.writeData('autosave_jawaban_berjalan/' + studentSession.id, null);
      this.scriptCacheMemory.remove('AUTOSAVE_' + studentSession.id);
      this.scriptCacheMemory.remove('LAST_FIREBASE_SAVE_' + studentSession.id);
    }
  }

  executeFinalSubmission(nisn, sessionToken, rawAnswerJsonString, violationLogString, rawQuestionOrderJsonString) {
    const studentSession = getStudentSession_(nisn, sessionToken, this.firebaseDatabaseInstance, true);
    if (studentSession.error) return studentSession.error;
    const nisnString = studentSession.id;
    const finalPath = 'rekapan_hasil_ujian/' + nisnString;
    const prior = this.firebaseDatabaseInstance.readData(finalPath, true);
    if (!prior.success || !prior.etag) return studentServiceUnavailable_(prior);
    const receiptForSession = record => record?.submission_credential_hash === studentSession.session.credential_hash
      ? record.submission_receipt : null;
    const priorReceipt = receiptForSession(prior.data);
    if (priorReceipt) {
      this.finishSession_(studentSession);
      return priorReceipt;
    }
    if (studentSession.session.status === 'Selesai') return invalidStudentSession_();

    let parsedStudentAnswersObject = {};

    try {
      parsedStudentAnswersObject = JSON.parse(rawAnswerJsonString);
    } catch (jsonError) {
      return { success: false, message: 'Format jawaban tidak valid.' };
    }

    let questionBankArray = getAllSoal_();
    const activeConfiguration = getActiveExamConfiguration_();

    if (activeConfiguration && activeConfiguration.paket_ujian) {
      const allPackages = getAllPaketSoal_();
      const targetPackage = allPackages.find(p => p.id_paket === activeConfiguration.paket_ujian);
      if (targetPackage && targetPackage.soal_ids && targetPackage.soal_ids.length > 0) {
        questionBankArray = questionBankArray.filter(q => targetPackage.soal_ids.includes(q.id));
      }
    } else if (activeConfiguration && activeConfiguration.mapel_ujian) {
      questionBankArray = questionBankArray.filter(function (questionObject) {
        return SecurityService.restoreDisplayText(questionObject.mapel) === activeConfiguration.mapel_ujian;
      });
    }

    const gradingResultObject = autoGrade(parsedStudentAnswersObject, questionBankArray);
    // Urutan client hanya untuk kesesuaian nomor soal pada cetak individu, tidak digunakan menilai.
    if (rawQuestionOrderJsonString) {
      try {
        const order = JSON.parse(rawQuestionOrderJsonString);
        const validIds = new Set(questionBankArray.map(q => String(q.id)));
        if (Array.isArray(order) && order.length === validIds.size &&
            order.every(id => validIds.has(String(id))) && new Set(order.map(String)).size === validIds.size) {
          gradingResultObject.detailSkor.__urutan_soal__ = order.map(String);
        }
      } catch (ignore) { /* Fallback urutan bank soal untuk client versi lama. */ }
    }
    const correctionStatusString = gradingResultObject.butuhKoreksiEsai ? 'Belum Dikoreksi' : 'Selesai';
    
    let activeSubjectValueString = '-';
    if (activeConfiguration && activeConfiguration.paket_ujian) {
      const allPackages = getAllPaketSoal_();
      const targetPackage = allPackages.find(p => p.id_paket === activeConfiguration.paket_ujian);
      activeSubjectValueString = targetPackage ? ('Paket: ' + targetPackage.nama_paket) : 'Paket Tidak Ditemukan';
    } else if (activeConfiguration && activeConfiguration.mapel_ujian) {
      activeSubjectValueString = activeConfiguration.mapel_ujian;
    }

    const timestampFormatString = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
    const finalViolationLogString = violationLogString || 'Aman';
    const receipt = {
      success: true,
      message: 'Ujian berhasil diselesaikan.',
      butuhKoreksiEsai: gradingResultObject.butuhKoreksiEsai,
      nilaiAkhir: gradingResultObject.nilaiAkhir,
      skorObjektif: gradingResultObject.skorObjektif,
      totalSoal: questionBankArray.length
    };
    const finalFirebasePayloadObject = {
        ...prior.data,
        waktu_submit: timestampFormatString,
        nisn_siswa: nisnString,
        jawaban_lengkap: rawAnswerJsonString,
        skor_objektif: gradingResultObject.skorObjektif,
        skor_esai: 0,
        nilai_akhir: gradingResultObject.nilaiAkhir,
        detail_skor: gradingResultObject.detailSkor || {},
        status_koreksi: correctionStatusString,
        log_pelanggaran: finalViolationLogString,
        mata_pelajaran: activeSubjectValueString,
        submission_credential_hash: studentSession.session.credential_hash,
        submission_receipt: receipt
    };

    const durableSave = this.firebaseDatabaseInstance.writeData(finalPath, finalFirebasePayloadObject, prior.etag);
    if (!durableSave.success) {
      const concurrentReceipt = durableSave.conflict && receiptForSession(durableSave.data);
      if (!concurrentReceipt) return studentServiceUnavailable_(durableSave);
      this.finishSession_(studentSession);
      return concurrentReceipt;
    }
    this.finishSession_(studentSession);

    let submissionRetryCount = 0;
    let isSheetWriteSuccessful = false;
    const maximumRetryLimit = 1;

    while (submissionRetryCount < maximumRetryLimit && !isSheetWriteSuccessful) {
      const systemDatabaseLock = LockService.getScriptLock();
      try {
        systemDatabaseLock.waitLock(1500);

        const spreadsheet = getOrCreateSpreadsheet_();
        const responseDatabaseSheet = spreadsheet.getSheetByName('Respon_Jawaban');
        const responseRow = responseDatabaseSheet.getLastRow() + 1;
        responseDatabaseSheet.getRange(responseRow, 2).setNumberFormat('@');
        responseDatabaseSheet.getRange(responseRow, 1, 1, 10).setValues([[
          new Date(),
          safeSheetLiteral_(nisnString),
          rawAnswerJsonString,
          gradingResultObject.skorObjektif,
          0,
          gradingResultObject.nilaiAkhir,
          correctionStatusString,
          safeSheetLiteral_(finalViolationLogString),
          JSON.stringify(gradingResultObject.detailSkor || {}),
          activeSubjectValueString
        ]]);

        const studentDataSheet = spreadsheet.getSheetByName('Data_Siswa');
        
        const targetStudentCellObject = studentDataSheet.createTextFinder(nisnString).matchEntireCell(true).findNext();
        if (targetStudentCellObject) {
          studentDataSheet.getRange(targetStudentCellObject.getRow(), 5).setValue('Selesai');
        }

        this.scriptCacheMemory.remove('REKAP_NILAI');
        this.scriptCacheMemory.remove('DATA_SISWA');

        isSheetWriteSuccessful = true;
        console.log('Log Keamanan: Transaksi penyelesaian ujian di Sheets berhasil untuk NISN: ' + nisnString);

        return receipt;
      } catch (lockError) {
        submissionRetryCount++;
        console.error('Peringatan: Antrean Sheets penuh, melepaskan koneksi untuk performa server. Detail: ' + lockError.message);
      } finally {
        systemDatabaseLock.releaseLock();
      }
    }

    return {
      ...receipt,
      message: 'Jawaban berhasil tersimpan. Sinkronisasi ke spreadsheet masih tertunda.'
    };
  }
}

function getSoalForStudent_(mapelFilter, packageId) {
  const examDeliveryManagerInstance = new ExamDeliveryService();
  return examDeliveryManagerInstance.retrieveQuestionsForStudent(mapelFilter, packageId);
}

function startUjian(nisn, sessionToken) {
  const sessionError = checkStudentCredential_(nisn, sessionToken);
  if (sessionError) return sessionError;
  const examDeliveryManagerInstance = new ExamDeliveryService();
  return examDeliveryManagerInstance.executeExamStart();
}

function pingSimpanJawaban(nisn, jawabanJson, sessionToken) {
  if (typeof jawabanJson !== 'string' || jawabanJson.length > 200000) return {success:false,message:'Ukuran jawaban tidak valid.'};
  const studentId = normalizeStudentId_(nisn);
  if (!studentId || typeof sessionToken !== 'string' || !/^[0-9a-f-]{72}$/i.test(sessionToken)) return invalidStudentSession_();
  const cache = CacheService.getScriptCache();
  const snapshotKey = 'AUTOSAVE_ACK_' + credentialHash_(studentId + ':' + sessionToken);
  const snapshot = credentialHash_(jawabanJson);
  // Acknowledge an already accepted snapshot without writing it again.
  if (cache.get(snapshotKey) === snapshot) return {success: true};
  const sessionError = checkStudentCredential_(studentId, sessionToken);
  if (sessionError) return sessionError;
  const examAutoSaveManagerInstance = new ExamAutoSaveService();
  const result = examAutoSaveManagerInstance.executeTemporarySave(studentId, jawabanJson);
  if (result.success) {
    try { cache.put(snapshotKey, snapshot, 300); } catch (error) { /* The save remains valid. */ }
  }
  return result;
}

function submitUjian(nisn, jawabanJson, logPelanggaran, urutanSoalJson, sessionToken) {
  if (typeof jawabanJson !== 'string' || jawabanJson.length > 200000 || String(logPelanggaran || '').length > 20000 || String(urutanSoalJson || '').length > 50000) return {success:false,message:'Ukuran kiriman ujian tidak valid.'};
  const examSubmissionManagerInstance = new ExamSubmissionService();
  return examSubmissionManagerInstance.executeFinalSubmission(nisn, sessionToken, jawabanJson, logPelanggaran, urutanSoalJson);
}

function getServerTime() {
  return Date.now();
}
