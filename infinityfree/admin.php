<?php
declare(strict_types=1);

function cbtText(mixed $value): string { return htmlspecialchars((string)$value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8'); }

function cbtAdminLogin(CbtApp $app,string $school,string $role,mixed $password): array
{
    $ip = $_SERVER['REMOTE_ADDR'] ?? '';
    if (!$app->useRate('admin:'.$school.':'.$ip,10)) {
        return cbtFailure('Percobaan masuk terlalu banyak. Coba lagi dalam 5 menit.') + ['rateLimited'=>true];
    }
    if (!is_string($password) || !$app->verify($school,$role,$role,$password)) return cbtFailure('Username atau password salah.');
    return ['success'=>true,'token'=>$app->issue($school,$role,$role,1800000)];
}

function cbtReplacePassword(CbtApp $app,string $school,string $role,string $new): void
{
    $hash = password_hash(cbtSecret($new), PASSWORD_BCRYPT, ['cost'=>10]);
    $app->query('INSERT INTO cbt_import_credentials (school_id,role_name,account_id,password_hash) VALUES (?,?,?,?)
        ON DUPLICATE KEY UPDATE password_hash=VALUES(password_hash)',[$school,$role,$role,$hash]);
    $app->query('DELETE FROM cbt_web_sessions WHERE school_id=? AND role_name=?',[$school,$role]);
    if ($role==='admin') $app->query("DELETE FROM cbt_password_resets WHERE school_id=? AND role_name='admin' AND account_id='admin'",[$school]);
}

function cbtConfigResponse(array $rows): array
{
    $fields = ['aktif'=>'ujian_aktif','durasi'=>'durasi_menit','kelas_diizinkan'=>'kelas_diizinkan','acak_soal'=>'acak_soal',
        'waktu_mulai'=>'waktu_mulai','waktu_selesai'=>'waktu_selesai','nama_ujian'=>'nama_ujian','mapel_ujian'=>'mapel_ujian','paket_ujian'=>'paket_ujian'];
    $out = ['token'=>''];
    foreach ($fields as $field=>$key) {
        $value = $rows[$key] ?? '';
        $out[$field] = match ($field) {
            'aktif','acak_soal'=>in_array(gradeText($value),['true','1'],true),
            'durasi'=>(int)$value ?: 60,
            'waktu_mulai','waktu_selesai'=>($date=cbtDate($value)) && $date>0 ? date('c',intdiv($date,1000)) : '',
            default=>cbtText($value)
        };
    }
    return $out;
}

function cbtSetConfig(CbtApp $app,string $school,array $config): array
{
    $fields = ['aktif'=>'ujian_aktif','durasi'=>'durasi_menit','kelas_diizinkan'=>'kelas_diizinkan','acak_soal'=>'acak_soal',
        'waktu_mulai'=>'waktu_mulai','waktu_selesai'=>'waktu_selesai','nama_ujian'=>'nama_ujian','mapel_ujian'=>'mapel_ujian','paket_ujian'=>'paket_ujian'];
    $open = cbtDate($config['waktu_mulai'] ?? '');
    $close = cbtDate($config['waktu_selesai'] ?? '');
    if ($open===-1 || $close===-1 || ($open && $close && $close<=$open)) return cbtFailure('Periksa jam mulai dan selesai.');
    return $app->transaction(function() use ($app,$school,$config,$fields) {
        $app->schoolLock($school);
        $index = [];
        foreach ($app->rows($school,'Config') as $i=>$r) $index[$r[0]]=$i;
        foreach ($fields as $name=>$field) {
            if (!array_key_exists($name,$config) || !is_scalar($config[$name])) continue;
            $app->putRow($school,'Config',[$field,$config[$name]],$index[$field] ?? null);
        }
        $token = strtoupper(trim((string)($config['token'] ?? '')));
        if ($token !== '' && strlen($token) <= 200) {
            $app->query("INSERT INTO cbt_import_credentials (school_id,role_name,account_id,password_hash)
                VALUES (?,'exam_token','token_harian',?) ON DUPLICATE KEY UPDATE password_hash=VALUES(password_hash)",
                [$school,password_hash(cbtSecret($token),PASSWORD_BCRYPT,['cost'=>10])]);
        }
        return ['success'=>true,'config'=>cbtConfigResponse($app->config($school))];
    });
}

function cbtGradeRows(CbtApp $app,string $school): array
{
    $students=[];
    foreach ($app->rows($school,'Data_Siswa') as $r) $students[(string)($r[0] ?? '')]=$r;
    $data=[];
    foreach ($app->rows($school,'Respon_Jawaban') as $index=>$row) {
        if (empty($row[1])) continue;
        $student=$students[(string)$row[1]] ?? [];
        $date=cbtDate($row[0] ?? '');
        $data[]=['timestamp'=>$date>0?date('d-m-Y H:i:s',intdiv($date,1000)):'-','nisn'=>cbtText($row[1]),
            'nama'=>cbtText($student[1] ?? '-'),'kelas'=>cbtText($student[2] ?? '-'),'skorObjektif'=>(float)($row[3] ?? 0),
            'skorEsai'=>(float)($row[4] ?? 0),'nilaiAkhir'=>(float)($row[5] ?? 0),'status'=>cbtText($row[6] ?? '-'),
            'logP'=>cbtText(($row[7] ?? '') ?: 'Aman'),'mapel'=>cbtText($row[9] ?? '-'),
            'resultId'=>cbtResultId($index,$row),'adaEsai'=>cbtResultHasManual($row)];
    }
    return $data;
}

function cbtEditNamed(CbtApp $app,string $school,string $section,string $method,array $args): array
{
    return $app->transaction(function() use($app,$school,$section,$method,$args){
        $app->schoolLock($school);
        $input=$args['data'] ?? [];
        $from=(string)($args['idLama'] ?? $args['id'] ?? '');
        $id=trim((string)($input['id'] ?? ''));
        $name=trim((string)($input['nama'] ?? ''));
        $found=null;
        foreach($app->rows($school,$section) as $index=>$row){
            if ((string)$row[0]===$from) $found=$index;
            if (str_starts_with($method,'save') && (string)$row[0]!==$from && (string)$row[0]===$id) return cbtFailure('Kode sudah digunakan.');
        }
        if ($from!=='' && $found===null) return cbtFailure('Data tidak ditemukan.');
        if (str_starts_with($method,'delete')) {
            if (!$found) return cbtFailure('Kode tidak ditemukan.');
            $app->query('DELETE FROM cbt_import_records WHERE school_id=? AND section_name=? AND row_number=?',[$school,$section,$found]);
        } else {
            if (!preg_match('/\A[A-Za-z0-9_-]{1,40}\z/D',$id)||$name===''||strlen($name)>200) return cbtFailure('Kode atau nama tidak valid.');
            $app->putRow($school,$section,[$id,$name],$found);
        }
        return ['success'=>true];
    });
}

function cbtEditBank(CbtApp $app,string $school,string $action,array $input): array
{
    $package = str_contains($action,'Paket');
    $section = $package?'Paket_Soal':'Bank_Soal';
    $id=(string)($input[$package?'idPaket':'id'] ?? '');
    $data=$input['data'] ?? [];
    return $app->transaction(function() use($app,$school,$action,$input,$section,$package,$id,$data) {
        $app->schoolLock($school);
        $byId=[];
        foreach($app->rows($school,$section) as $row=>$record) $byId[(string)($record[0] ?? '')]=$row;
        if (str_starts_with($action,'delete')) {
            $ids=$action==='deleteMultipleSoal'?($input['ids'] ?? []):[$id];
            if (!is_array($ids)||count($ids)>1000) return cbtFailure('Daftar pilihan tidak valid.');
            $count=0;
            foreach(array_unique(array_filter($ids,'is_string')) as $target) if(isset($byId[$target])) {
                $count+=$app->query('DELETE FROM cbt_import_records WHERE school_id=? AND section_name=? AND row_number=?',
                    [$school,$section,$byId[$target]])->rowCount();
            }
            return ['success'=>true,'count'=>$count,'message'=>'Data berhasil dihapus.'];
        }
        $edit=str_starts_with($action,'update');
        if ($edit&&!isset($byId[$id])) return cbtFailure('Data yang diedit tidak ditemukan.');
        $target=$edit?$id:($package?'PKT_':'SOAL_').bin2hex(random_bytes(10));
        if ($package) {
            $name=trim((string)($data['nama_paket'] ?? ''));
            $ids=$data['soal_ids'] ?? [];
            if ($name===''||strlen($name)>255||!is_array($ids)||!$ids) return cbtFailure('Isi nama paket dan pilih soal.');
            $existing=array_column($app->questionList($school),'id');
            if (array_diff($ids,$existing)) return cbtFailure('Salah satu soal sudah tidak tersedia.');
            $row=[$target,$name,(string)($data['deskripsi'] ?? ''),cbtUiJson(array_values(array_unique($ids))),date('c')];
        } else {
            $row=cbtQuestionRecord($target,$data);
            if (!$row) return cbtFailure('Jenis dan isi soal wajib valid.');
        }
        $app->putRow($school,$section,$row,$byId[$id] ?? null);
        return ['success'=>true,'id'=>$target,'id_paket'=>$target,'message'=>'Data berhasil disimpan.'];
    });
}

function cbtEditStudent(CbtApp $app,string $school,string $action,array $input): array
{
    $data=$input['data'] ?? [];
    $id=trim((string)($data['nisn'] ?? $input['nisn'] ?? ''));
    if (!preg_match('/\A[A-Za-z0-9_-]{1,32}\z/D',$id)) return cbtFailure('NISN tidak valid.');
    $original=$action==='updateSiswa'?(string)($input['nisn'] ?? ''):$id;
    return $app->transaction(function() use($app,$school,$action,$data,$id,$original) {
        $app->schoolLock($school);
        $index = null;
        foreach ($app->rows($school,'Data_Siswa') as $i=>$row) {
            if ((string)$row[0]===$original) $index=$i;
            if ($id!==$original && (string)$row[0]===$id) return cbtFailure('NISN sudah terdaftar.');
        }
        if (($index===null) !== ($action==='createSiswa')) return cbtFailure($index?'NISN sudah terdaftar.':'Siswa tidak ditemukan.');
        if ($action==='deleteSiswa') {
            $app->query('DELETE FROM cbt_import_records WHERE school_id=? AND section_name=? AND row_number=?',[$school,'Data_Siswa',$index]);
            $app->query("DELETE FROM cbt_import_credentials WHERE school_id=? AND role_name='student' AND account_id=?",[$school,$id]);
            $app->query("DELETE FROM cbt_web_sessions WHERE school_id=? AND role_name='student' AND account_id=?",[$school,$id]);
            $app->query("DELETE FROM cbt_password_resets WHERE school_id=? AND role_name='student' AND account_id=?",[$school,$id]);
            return ['success'=>true];
        }
        $name=trim((string)($data['nama'] ?? ''));
        $class=trim((string)($data['kelas'] ?? ''));
        $password=trim((string)($data['password'] ?? ''));
        if ($name===''||strlen($name)>230||$class===''||strlen($class)>100||strlen($password)>200) return cbtFailure('Periksa nama, kelas, dan password.');
        if ($id!==$original) {
            $attempts=$app->query('SELECT account_id, deadline, receipt FROM cbt_web_attempts WHERE school_id=? AND account_id IN (?,?)',[$school,$original,$id]);
            foreach ($attempts as $attempt) {
                if ($attempt['account_id']===$id) return cbtFailure('NISN tujuan sudah memiliki riwayat ujian.');
                if (!$attempt['receipt'] && $attempt['deadline']>cbtNow()) return cbtFailure('Tunggu sampai ujian peserta selesai sebelum mengganti NISN.');
            }
            $history=[];
            foreach (['Respon_Jawaban','Arsip_Respon_Jawaban'] as $section) {
                foreach ($app->rows($school,$section) as $position=>$record) {
                    if ((string)($record[1] ?? '')===$id) return cbtFailure('NISN tujuan sudah memiliki riwayat ujian.');
                    if ((string)($record[1] ?? '')===$original) $history[]=[$section,$position,$record];
                }
            }
            foreach ($history as [$section,$position,$record]) {
                $record[1]=$id;
                $app->putRow($school,$section,$record,$position);
            }
            $app->query('UPDATE cbt_web_attempts SET account_id=? WHERE school_id=? AND account_id=?',[$id,$school,$original]);
            $app->query("UPDATE cbt_import_credentials SET account_id=? WHERE school_id=? AND role_name='student' AND account_id=?",[$id,$school,$original]);
            $app->query("DELETE FROM cbt_web_sessions WHERE school_id=? AND role_name='student' AND account_id=?",[$school,$original]);
            $app->query("DELETE FROM cbt_password_resets WHERE school_id=? AND role_name='student' AND account_id=?",[$school,$original]);
        }
        $app->putRow($school,'Data_Siswa',[$id,$name,$class,null,'Offline'],$index);
        if ($password!=='') {
            $app->query("INSERT INTO cbt_import_credentials (school_id,role_name,account_id,password_hash)
                VALUES (?,'student',?,?) ON DUPLICATE KEY UPDATE password_hash=VALUES(password_hash)",
                [$school,$id,password_hash(cbtSecret($password),PASSWORD_BCRYPT,['cost'=>10])]);
            $app->query("DELETE FROM cbt_web_sessions WHERE school_id=? AND role_name='student' AND account_id=?",[$school,$id]);
            $app->query("DELETE FROM cbt_password_resets WHERE school_id=? AND role_name='student' AND account_id=?",[$school,$id]);
        }
        return ['success'=>true];
    });
}

function cbtQuestionRecord(string $id,mixed $data): ?array
{
    if (!is_array($data)) return null;
    $type=$data['tipe'] ?? '';
    $question=$data['pertanyaan'] ?? '';
    if (!in_array($type,['PG','PG Kompleks','Isian Singkat','Esai','Menjodohkan','Benar Salah','Sesuai Tidak Sesuai'],true) ||
        !is_string($question) || trim($question)==='') return null;
    $key=$data['kunci_jawaban'] ?? null;
    if ($type==='Menjodohkan' && is_array($key)) $key=(object)$key;
    return [$id,$type,trim($question),cbtUiJson($data['opsi'] ?? []),cbtUiJson($key),max(1,(float)($data['bobot'] ?? 1)),
        (string)($data['url_gambar'] ?? ''),(string)($data['mapel'] ?? ''),(string)($data['petunjuk'] ?? ''),
        (string)($data['teks_pendukung'] ?? ''),cbtUiJson($data['opsi_gambar'] ?? [])];
}

function cbtAdminAction(CbtApp $app,string $school,array $args): mixed
{
    [$token,$action,$input] = array_pad($args,3,null);
    $session=$app->session($token,$school,'admin');
    if (!$session) return cbtExpired();
    $input=is_array($input)?$input:[];
    switch ($action) {
        case 'ping': return ['success'=>true,'message'=>'pong'];
        case 'resetStudentPassword': return cbtIssueRecovery($app,$school,'student',$input['nisn'] ?? null);
        case 'logoutAdmin': return ['success'=>$app->revoke($session)];
        case 'uploadImage': return cbtSaveImage($school,$input['base64Data'] ?? null,false);
        case 'uploadLogoApp': return cbtSaveImage($school,$input['fileData'] ?? null,true);
        case 'importKelas': return cbtImportClasses($app,$school,$input['dataArray'] ?? null);
        case 'importSiswa': return cbtImportStudents($app,$school,$input['dataArray'] ?? null);
        case 'importSoal': return cbtImportQuestions($app,$school,$input);
        case 'getKelas': case 'getMapel':
            return array_values(array_map(fn($r)=>['id'=>cbtText($r[0] ?? ''),'nama'=>cbtText($r[1] ?? '')],
                $app->rows($school,$action==='getKelas'?'Daftar_Kelas':'Daftar_Mapel')));
        case 'saveKelas': case 'deleteKelas': return cbtEditNamed($app,$school,'Daftar_Kelas',$action,$input);
        case 'saveMapel': case 'deleteMapel': return cbtEditNamed($app,$school,'Daftar_Mapel',$action,$input);
        case 'getSiswa': case 'exportSiswa':
            $active = $app->query("SELECT account_id FROM cbt_web_sessions WHERE school_id=? AND role_name='student' AND expires_at>?",
                [$school,cbtNow()])->fetchAll(PDO::FETCH_COLUMN);
            $passwords=array_fill_keys($app->query("SELECT account_id FROM cbt_import_credentials WHERE school_id=? AND role_name='student'",
                [$school])->fetchAll(PDO::FETCH_COLUMN),true);
            return array_values(array_map(fn($r)=>['nisn'=>cbtText($r[0] ?? ''),'nama'=>cbtText($r[1] ?? ''),'kelas'=>cbtText($r[2] ?? ''),
                'password'=>'','hasPassword'=>isset($passwords[$r[0]]),
                'status'=>in_array((string)$r[0],$active,true)?'Aktif':'Offline'],$app->rows($school,'Data_Siswa')));
        case 'getConfig': return cbtConfigResponse($app->config($school));
        case 'setConfig': return cbtSetConfig($app,$school,$input['config'] ?? []);
        case 'createSiswa': case 'updateSiswa': case 'deleteSiswa': return cbtEditStudent($app,$school,$action,$input);
        case 'logoutSiswa': case 'resetAllSiswaStatus':
            $params=[$school];
            $filter='';
            if ($action==='logoutSiswa') { $filter=' AND account_id=?';$params[]=(string)($input['nisn'] ?? ''); }
            $count=$app->query("DELETE FROM cbt_web_sessions WHERE school_id=? AND role_name='student'".$filter,$params)->rowCount();
            return ['success'=>true,'count'=>$count];
        case 'getAllSoal':
            return array_map(function($question){$question['mapel']=cbtText($question['mapel']);return $question;},$app->questionList($school));
        case 'exportSoal': return $app->questionList($school);
        case 'createSoal': case 'updateSoal': case 'deleteSoal': case 'deleteMultipleSoal':
        case 'createPaketSoal': case 'updatePaketSoal': case 'deletePaketSoal':
            return cbtEditBank($app,$school,$action,$input);
        case 'getAllPaketSoal':
            return array_values(array_map(fn($r)=>['id_paket'=>cbtText($r[0]),'nama_paket'=>cbtText($r[1]),'deskripsi'=>cbtText($r[2] ?? ''),
                'soal_ids'=>cbtJSON($r[3] ?? '',[]),'dibuat_pada'=>cbtText($r[4] ?? '')],$app->rows($school,'Paket_Soal')));
        case 'getStatistik':
            $grades=cbtGradeRows($app,$school);
            return ['totalSiswa'=>count($app->rows($school,'Data_Siswa')),'totalSoal'=>count($app->questionList($school)),
                'sudahUjian'=>count($grades),'belumKoreksi'=>count(array_filter($grades,fn($r)=>$r['status']==='Belum Dikoreksi'))];
        case 'getRekapNilai': return cbtGradeRows($app,$school);
        case 'getJawabanSiswa': return cbtResultDetails($app,$school,$input);
        case 'saveEssayScore': return cbtReviewResult($app,$school,$input);
        case 'archiveJawaban': case 'unarchiveJawaban':
            return cbtMoveResults($app,$school,$action==='archiveJawaban',(string)($input['mapelFilter'] ?? ''));
        case 'getArsipStats': return cbtArchiveStats($app,$school);
        case 'getPrintAnalysisIndex': case 'getPrintAnalysisReport': case 'getPrintAnalysisMatrix':
            return cbtPrintAnalysis($app,$school,$action,$input);
        case 'changePassword': case 'setSchoolAdminPassword':
            $new=$input['newPassword'] ?? '';
            if (!is_string($new)||strlen($new)<14||strlen($new)>256) return cbtFailure('Gunakan password 14–256 karakter.');
            $canChange=$action==='setSchoolAdminPassword' ? $session['account_id']==='superadmin' :
                $app->verify($school,'admin','admin',(string)($input['oldPassword'] ?? ''));
            if (!$canChange) return cbtFailure('Password atau izin perubahan tidak valid.');
            $app->transaction(fn()=>cbtReplacePassword($app,$school,'admin',$new));
            return ['success'=>true];
        default: return cbtFailure('Fitur ini belum tersedia di portal PHP.');
    }
}
