<?php
declare(strict_types=1);

function cbtImportClasses(CbtApp $app,string $school,mixed $rows): array
{
    if (!is_array($rows) || !$rows || count($rows)>1000) return cbtFailure('Daftar kelas tidak valid.');
    $records=[];
    foreach ($rows as $row) {
        $id=trim((string)($row['id'] ?? ''));
        $name=trim((string)($row['nama'] ?? ''));
        if ($name==='' || strlen($name)>200 || ($id!=='' && !preg_match('/\A[A-Za-z0-9_-]{1,40}\z/D',$id))) {
            return cbtFailure('Periksa ID dan nama kelas dalam file.');
        }
        $records[]=[$id,$name];
    }
    return $app->transaction(function() use ($app,$school,$records) {
        $app->schoolLock($school);
        $ids=$names=[];
        foreach ($app->rows($school,'Daftar_Kelas') as $row) {
            $ids[$row[0]]=true;
            $names[gradeText($row[1])]=true;
        }
        $count=$skipped=0;
        foreach ($records as [$id,$name]) {
            $label=gradeText($name);
            if (isset($ids[$id]) || isset($names[$label])) { $skipped++; continue; }
            $id=$id ?: 'KLS_'.bin2hex(random_bytes(8));
            $app->putRow($school,'Daftar_Kelas',[$id,$name]);
            $ids[$id]=$names[$label]=true;
            $count++;
        }
        return ['success'=>true,'count'=>$count,'skipped'=>$skipped];
    });
}

function cbtImportStudents(CbtApp $app,string $school,mixed $rows): array
{
    if (!is_array($rows) || !$rows || count($rows)>200) return cbtFailure('Daftar peserta tidak valid.');
    $records=[];
    foreach ($rows as $row) {
        $id=trim((string)($row['nisn'] ?? ''));
        $name=trim((string)($row['nama'] ?? ''));
        $class=trim((string)($row['kelas'] ?? ''));
        $password=trim((string)($row['password'] ?? ''));
        if (!preg_match('/\A[A-Za-z0-9_-]{1,32}\z/D',$id) || $name==='' || $class==='' ||
            strlen($name)>230 || strlen($class)>100 || strlen($password)>200) {
            return cbtFailure('Periksa NISN, nama, kelas, dan password di file peserta.');
        }
        $records[]=[$id,$name,$class,$password];
    }
    $existing=array_fill_keys(array_column($app->rows($school,'Data_Siswa'),0),true);
    $hashes=[];
    foreach ($records as [$id,,,$password]) {
        if ($password!=='' && !isset($existing[$id]) && !isset($hashes[$id])) {
            $hashes[$id]=password_hash(cbtSecret($password),PASSWORD_BCRYPT,['cost'=>10]);
        }
    }
    return $app->transaction(function() use ($app,$school,$records,$hashes) {
        $app->schoolLock($school);
        $existing=array_fill_keys(array_column($app->rows($school,'Data_Siswa'),0),true);
        $classes=[];
        foreach ($app->rows($school,'Daftar_Kelas') as $row) $classes[gradeText($row[1])]=$row[1];
        $count=$skipped=0;
        foreach ($records as [$id,$name,$class,$password]) {
            if (isset($existing[$id])) { $skipped++; continue; }
            $key=gradeText($class);
            if (!isset($classes[$key])) {
                $app->putRow($school,'Daftar_Kelas',['KLS_'.bin2hex(random_bytes(8)),$class]);
                $classes[$key]=$class;
            }
            $app->putRow($school,'Data_Siswa',[$id,$name,$classes[$key],null,'Offline']);
            if ($password!=='') {
                $app->query("INSERT INTO cbt_import_credentials (school_id,role_name,account_id,password_hash) VALUES (?,'student',?,?)
                    ON DUPLICATE KEY UPDATE password_hash=VALUES(password_hash)",
                    [$school,$id,$hashes[$id] ?? password_hash(cbtSecret($password),PASSWORD_BCRYPT,['cost'=>10])]);
            }
            $existing[$id]=true;
            $count++;
        }
        return ['success'=>true,'count'=>$count,'skippedDuplicate'=>$skipped];
    });
}

function cbtImportQuestions(CbtApp $app,string $school,array $input): array
{
    $rows=$input['dataArray'] ?? null;
    $batch=$input['batchId'] ?? '';
    $start=$input['rowOffset'] ?? null;
    if (!is_array($rows) || !$rows || count($rows)>200 || !is_string($batch) ||
        !preg_match('/\A[a-zA-Z0-9-]{12,80}\z/D',$batch) || !is_int($start) || $start<0 || $start>100000) {
        return cbtFailure('Batch impor soal tidak valid.');
    }
    $records=[];
    $resolved=[];
    $deadline=cbtNow()+14000;
    foreach (array_values($rows) as $offset=>$data) {
        $id='SOAL_'.substr(hash('sha256',$batch.':'.($start+$offset)),0,28);
        $record=cbtQuestionRecord($id,$data);
        if (!$record) return cbtFailure('Periksa format data soal di baris '.($start+$offset+1).'.');
        $options=cbtJSON($record[10],[]);
        foreach (cbtImageRefs([$record[6],$options]) as $ref) {
            if (isset($resolved[$ref])) continue;
            $stored=cbtImageAsset($school,$ref)?$ref:cbtImportDriveImage($school,$ref,$deadline);
            if (!$stored) return cbtFailure('Gambar di baris '.($start+$offset+1).' belum dapat diunduh. Periksa akses unduh Drive atau coba impor lagi.');
            $resolved[$ref]=$stored;
        }
        $record[6]=$resolved[trim($record[6])] ?? $record[6];
        $record[10]=cbtUiJson(cbtRemapImages($options,$resolved));
        $records[$id]=$record;
    }
    return $app->transaction(function() use ($app,$school,$records) {
        $app->schoolLock($school);
        $existing=array_fill_keys(array_column($app->rows($school,'Bank_Soal'),0),true);
        foreach ($records as $id=>$row) if (!isset($existing[$id])) $app->putRow($school,'Bank_Soal',$row);
        return ['success'=>true,'count'=>count($records)];
    });
}
