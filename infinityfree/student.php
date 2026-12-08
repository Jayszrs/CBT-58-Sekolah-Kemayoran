<?php
declare(strict_types=1);

function cbtDate(mixed $value): ?int
{
    if ($value === null || $value === '') return null;
    $zone = new DateTimeZone('Asia/Jakarta');
    if (is_numeric($value) && (float) $value > 30000 && (float) $value < 90000) {
        return ((new DateTimeImmutable('1970-01-01 00:00:00',$zone))->getTimestamp()*1000)+(int)round(((float)$value-25569)*86400000);
    }
    try { return (new DateTimeImmutable((string)$value,$zone))->getTimestamp()*1000; }
    catch (Exception) { return -1; }
}

function cbtExamWindow(array $cfg): ?array
{
    if (!in_array(gradeText($cfg['ujian_aktif'] ?? ''),['true','1'],true)) return null;
    $open = cbtDate($cfg['waktu_mulai'] ?? null);
    $close = cbtDate($cfg['waktu_selesai'] ?? null);
    if ($open === -1 || $close === -1 || ($open && $close && $close <= $open)) return null;
    $key = hash('sha256',cbtUiJson([$open,$close,$cfg['nama_ujian'] ?? '',$cfg['mapel_ujian'] ?? '',$cfg['paket_ujian'] ?? '']));
    return [$open,$close,$key];
}

function cbtWindowFailure(?array $window): ?array
{
    if (!$window) return cbtFailure('Ujian sedang tidak aktif.');
    if ($window[0] && cbtNow() < $window[0]) return cbtFailure('Gagal login. Ujian belum dimulai.');
    if ($window[1] && cbtNow() >= $window[1]) return cbtFailure('Gagal login. Waktu ujian telah berakhir.');
    return null;
}

function cbtStudentLogin(CbtApp $app,string $school,array $args): array
{
    [$id,$password,$token] = array_pad($args,3,'');
    if (!is_string($id) || !preg_match('/\A[A-Za-z0-9_-]{1,32}\z/D',$id) || !is_string($password) || trim($password)==='') {
        return cbtFailure('NISN dan password atau token wajib diisi.');
    }
    $config = $app->config($school);
    $window = cbtExamWindow($config);
    $failure = cbtWindowFailure($window);
    if ($failure) return $failure;
    if (!$app->useRate('student:'.$school.':'.$id.':'.($_SERVER['REMOTE_ADDR'] ?? ''))) {
        return cbtFailure('Percobaan masuk terlalu banyak. Coba lagi sebentar.');
    }
    $student = null;
    foreach ($app->rows($school,'Data_Siswa') as $row) if ((string)$row[0]===$id) { $student=$row; break; }
    $valid = $app->verify($school,'student',$id,trim($password)) ||
        $app->verify($school,'exam_token','token_harian',strtoupper(trim($password)));
    if (!$student || !$valid) return cbtFailure('NISN atau password tidak valid.');
    $allowed = array_values(array_filter(array_map('gradeText',explode(',',(string)($config['kelas_diizinkan'] ?? '')))));
    if ($allowed && !in_array(gradeText($student[2]),$allowed,true)) return cbtFailure('Jadwal ujian bukan untuk kelas Anda.');
    if (!is_string($token) || !preg_match('/\A[a-f0-9]{72}\z/D',$token)) $token = bin2hex(random_bytes(36));
    $existing = $app->query('SELECT token_hash,receipt FROM cbt_web_attempts WHERE school_id=? AND exam_key=? AND account_id=?',
        [$school,$window[2],$id])->fetch(PDO::FETCH_ASSOC);
    if ($existing && $existing['token_hash'] !== hash('sha256',$token)) {
        if ($existing['receipt']) return cbtFailure('Anda sudah menyelesaikan ujian ini.');
        $changed=$app->query('UPDATE cbt_web_attempts SET token_hash=? WHERE school_id=? AND exam_key=? AND account_id=?
            AND token_hash=? AND receipt IS NULL AND NOT EXISTS (SELECT 1 FROM cbt_web_sessions WHERE token_hash=? AND expires_at>?)',
            [hash('sha256',$token),$school,$window[2],$id,$existing['token_hash'],$existing['token_hash'],cbtNow()]);
        if (!$changed->rowCount()) return cbtFailure('Akun sedang digunakan di perangkat lain.');
    }
    $app->storeSession($token,$school,'student',$id,cbtNow()+86400000);
    if (!$app->session($token,$school,'student') || $app->session($token,$school,'student')['account_id'] !== $id) {
        return cbtFailure('Coba masuk ulang dari halaman sekolah.');
    }
    return ['success'=>true,'data'=>['nisn'=>$id,'nama'=>cbtText($student[1]),'kelas'=>cbtText($student[2]),'sessionToken'=>$token]];
}

function cbtAttempt(CbtApp $app,array $session,bool $lock=false): array|false
{
    return $app->query('SELECT * FROM cbt_web_attempts WHERE token_hash=? AND school_id=? AND account_id=?'.($lock?' FOR UPDATE':''),
        [$session['token_hash'],$session['school_id'],$session['account_id']])->fetch(PDO::FETCH_ASSOC);
}

function cbtHasImage(mixed $value): bool
{
    if (is_string($value)) return trim($value) !== '';
    if (is_array($value) || $value instanceof stdClass) {
        foreach ((array)$value as $item) if (cbtHasImage($item)) return true;
    }
    return false;
}

function cbtStart(CbtApp $app,array $session): array
{
    $school = $session['school_id'];
    $now = cbtNow();
    $config = $app->config($school);
    $attempt = cbtAttempt($app,$session);
    if (!$attempt) {
        $window = cbtExamWindow($config);
        if ($failure = cbtWindowFailure($window)) return $failure;
        $questions = $app->examQuestions($school,$config);
        if (!$questions) return cbtFailure('Soal ujian belum tersedia.');
        foreach ($questions as $q) {
            if (cbtHasImage($q['url_gambar']) || cbtHasImage($q['opsi_gambar'])) {
                return cbtFailure('Ujian ini menunggu migrasi gambar soal.');
            }
        }
        if (in_array(gradeText($config['acak_soal'] ?? ''),['true','1'],true)) shuffle($questions);
        $duration = max(1,min(360,(int)($config['durasi_menit'] ?? 60))) * 60000;
        $deadline = min($now+$duration,$window[1] ?? PHP_INT_MAX);
        $app->query('INSERT INTO cbt_web_attempts (school_id,exam_key,account_id,token_hash,deadline,questions)
            VALUES (?,?,?,?,?,?) ON DUPLICATE KEY UPDATE exam_key=exam_key',
            [$school,$window[2],$session['account_id'],$session['token_hash'],$deadline,cbtUiJson($questions)]);
        $attempt = cbtAttempt($app,$session);
        if (!$attempt) return cbtFailure('Akun sedang digunakan di perangkat lain.');
    }
    if ($attempt['receipt']) return cbtFailure('Anda sudah menyelesaikan ujian ini.');
    if ($now >= (int)$attempt['deadline']) return cbtFailure('Waktu ujian telah berakhir.');
    $public = json_decode($attempt['questions'],true,64,JSON_THROW_ON_ERROR);
    foreach ($public as &$question) unset($question['kunci_jawaban']);
    unset($question);
    return ['success'=>true,'data'=>['soal'=>$public,'namaUjian'=>($config['nama_ujian'] ?? '') ?: 'Ujian',
        'serverTime'=>$now,'deadlineAt'=>(int)$attempt['deadline'],'answersDraft'=>$attempt['draft'],'acakSoal'=>false]];
}

function cbtSubmit(CbtApp $app,array $session,string $payload,stdClass $answers,string $log): array
{
    return $app->transaction(function() use ($app,$session,$payload,$answers,$log) {
        $attempt = cbtAttempt($app,$session,true);
        if (!$attempt) return cbtExpired();
        if ($attempt['receipt']) return json_decode($attempt['receipt'],true,64,JSON_THROW_ON_ERROR);
        if (cbtNow() > (int)$attempt['deadline']+300000) return cbtFailure('Batas waktu pengiriman telah berakhir.');
        $questions = json_decode($attempt['questions'],false,64,JSON_THROW_ON_ERROR);
        $grade = cbtGrade($answers,$questions);
        $receipt = ['success'=>true,'totalSoal'=>count($questions)] + $grade;
        unset($receipt['detailSkor']);
        $school = $session['school_id'];
        $app->schoolLock($school);
        $app->putRow($school,'Respon_Jawaban',[date('c'),$session['account_id'],$payload,$grade['skorObjektif'],0,
            $grade['nilaiAkhir'],$grade['butuhKoreksiEsai'] ? 'Belum Dikoreksi':'Selesai',$log,cbtUiJson($grade['detailSkor']),$questions[0]->mapel ?? '']);
        $app->query('UPDATE cbt_web_attempts SET receipt=?,draft=NULL WHERE token_hash=?',[cbtUiJson($receipt),$session['token_hash']]);
        return $receipt;
    });
}

function cbtStudent(CbtApp $app,string $school,string $method,array $args): array
{
    if ($method === 'loginSiswa') return cbtStudentLogin($app,$school,$args);
    $length = ['startUjian'=>2,'pingSimpanJawaban'=>3,'submitUjian'=>5][$method];
    if (count($args) !== $length) return cbtExpired();
    $session = $app->session($args[$length-1],$school,'student');
    if (!$session || $session['account_id'] !== $args[0]) return cbtExpired();
    if ($method === 'startUjian') return cbtStart($app,$session);
    $payload = $args[1];
    $answers = is_string($payload) && strlen($payload) <= 200000 ? cbtJSON($payload) : null;
    if (!$answers instanceof stdClass) return cbtFailure('Format jawaban tidak valid.');
    if ($method === 'submitUjian') return cbtSubmit($app,$session,$payload,$answers,
        is_string($args[2]) ? substr($args[2],0,18000) : '');
    $changed = $app->query('UPDATE cbt_web_attempts SET draft=? WHERE token_hash=? AND receipt IS NULL AND deadline>?',
        [$payload,$session['token_hash'],cbtNow()]);
    return $changed->rowCount() || cbtAttempt($app,$session) ? ['success'=>true] : cbtExpired();
}
