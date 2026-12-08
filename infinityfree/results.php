<?php
declare(strict_types=1);

function cbtResultId(int $index,array $row): string
{
    return substr(hash('sha256',cbtUiJson([$index,$row[0] ?? '',$row[1] ?? '',$row[9] ?? ''])),0,24);
}

function cbtFindResult(CbtApp $app,string $school,array $input): ?array
{
    $student=$input['nisn'] ?? null;
    $id=$input['resultId'] ?? '';
    if (!is_string($student) || !is_string($id)) return null;
    foreach (array_reverse($app->rows($school,'Respon_Jawaban'),true) as $index=>$row) {
        if ((string)($row[1] ?? '')===$student && ($id==='' || cbtResultId($index,$row)===$id)) return [$index,$row];
    }
    return null;
}

function cbtResultHasManual(array $row): bool
{
    if (($row[6] ?? '')==='Belum Dikoreksi' || (float)($row[4] ?? 0)>0) return true;
    foreach ((array)cbtJSON($row[8] ?? '',[]) as $id=>$detail) {
        if (str_starts_with((string)$id,'__')) continue;
        if (is_numeric($detail) || in_array(((array)$detail)['tipe'] ?? '', ['Esai','Isian Singkat'],true)) return true;
    }
    return false;
}

function cbtSubjectQuestions(array $questions,array $packages,string $subject): array
{
    if (str_starts_with($subject,'Paket: ')) {
        foreach ($packages as $package) if (($package[1] ?? '')===substr($subject,7)) {
            $ids=(array)cbtJSON($package[3] ?? '',[]);
            return array_values(array_filter($questions,fn($q)=>in_array($q['id'],$ids,true)));
        }
    }
    return array_values(array_filter($questions,fn($q)=>$q['mapel']===$subject));
}

function cbtResultQuestions(array $questions,array $packages,array $row,array $details): array
{
    $order=$details['__urutan_soal__'] ?? [];
    if (!is_array($order) || !$order) return cbtSubjectQuestions($questions,$packages,(string)($row[9] ?? ''));
    $bank=array_column($questions,null,'id');
    $ordered=[];
    foreach ($order as $id) {
        if (!is_string($id) && !is_int($id)) continue;
        $stored=(array)($details[$id] ?? []);
        if (isset($bank[$id])) {
            $question=$bank[$id];
            if (is_numeric($stored['bobot'] ?? null)) $question['bobot']=(float)$stored['bobot'];
            $ordered[]=$question;
        } elseif (isset($stored['bobot'],$stored['tipe'])) {
            $ordered[]=['id'=>(string)$id,'tipe'=>$stored['tipe'],'bobot'=>(float)$stored['bobot'],
                'pertanyaan'=>'Soal '.$id,'url_gambar'=>'','opsi_gambar'=>[],'kunci_jawaban'=>null];
        }
    }
    return $ordered;
}

function cbtResultDetails(CbtApp $app,string $school,array $input): array
{
    $found=cbtFindResult($app,$school,$input);
    if (!$found) return cbtFailure('Hasil ujian tidak ditemukan.');
    [, $row]=$found;
    $details=(array)cbtJSON($row[8] ?? '',[]);
    $scores=[];
    foreach ($details as $id=>$detail) {
        if (!str_starts_with((string)$id,'__')) $scores[$id]=is_numeric($detail)?(float)$detail:(float)(((array)$detail)['skor'] ?? 0);
    }
    $questions=cbtResultQuestions($app->questionList($school),$app->rows($school,'Paket_Soal'),$row,$details);
    return ['success'=>true,'jawaban'=>cbtJSON($row[2] ?? '',new stdClass()),'detailSkor'=>(object)$scores,'soal'=>$questions];
}

function cbtReviewResult(CbtApp $app,string $school,array $input): array
{
    $scores=$input['detailSkor'] ?? null;
    if (!is_array($scores)) return cbtFailure('Format skor tidak valid.');
    return $app->transaction(function() use ($app,$school,$input,$scores) {
        $app->schoolLock($school);
        $found=cbtFindResult($app,$school,$input);
        if (!$found) return cbtFailure('Hasil ujian tidak ditemukan.');
        [$index,$row]=$found;
        $details=(array)cbtJSON($row[8] ?? '',[]);
        $questions=cbtResultQuestions($app->questionList($school),$app->rows($school,'Paket_Soal'),$row,$details);
        $possible=array_sum(array_column($questions,'bobot'));
        $manual=array_filter($questions,fn($q)=>in_array($q['tipe'],['Esai','Isian Singkat'],true));
        if (!$manual || $possible<=0) return cbtFailure('Soal koreksi atau bobot ujian tidak tersedia.');
        $earned=0;
        foreach ($manual as $q) {
            $key=$q['id'];
            $score=$scores[$key] ?? null;
            if (!is_numeric($score) || !is_finite((float)$score) || $score<0 || $score>$q['bobot']) {
                return cbtFailure('Isi skor setiap soal sesuai bobotnya.');
            }
            $earned+=(float)$score;
            $entry=(array)($details[$key] ?? []);
            $details[$key]=['tipe'=>$q['tipe'],'skor'=>(float)$score,'bobot'=>$q['bobot'],'status'=>'Dikoreksi']+$entry;
        }
        $row[4]=$earned;
        $row[5]=round(min(100,100*((float)$row[3]+$earned)/$possible),2);
        $row[6]='Selesai';
        $row[8]=cbtUiJson((object)$details);
        $app->putRow($school,'Respon_Jawaban',$row,$index);
        return ['success'=>true,'nilaiAkhir'=>$row[5],'message'=>'Koreksi berhasil disimpan.'];
    });
}

function cbtMoveResults(CbtApp $app,string $school,bool $archive,string $subject): array
{
    $from=$archive?'Respon_Jawaban':'Arsip_Respon_Jawaban';
    $to=$archive?'Arsip_Respon_Jawaban':'Respon_Jawaban';
    return $app->transaction(function() use ($app,$school,$from,$to,$subject,$archive) {
        $app->schoolLock($school);
        $count=0;
        $next=(int)$app->query('SELECT GREATEST(1,COALESCE(MAX(row_number),0))+1 FROM cbt_import_records WHERE school_id=? AND section_name=?',[$school,$to])->fetchColumn();
        foreach ($app->rows($school,$from) as $index=>$row) {
            if (empty($row[1]) || ($subject!=='' && (string)($row[9] ?? '')!==$subject)) continue;
            $app->putRow($school,$to,$row,$next++);
            $app->query('DELETE FROM cbt_import_records WHERE school_id=? AND section_name=? AND row_number=?',[$school,$from,$index]);
            $count++;
        }
        if (!$count) return cbtFailure('Tidak ada data jawaban yang sesuai.');
        return ['success'=>true,'count'=>$count,'message'=>$count.' jawaban '.($archive?'diarsipkan.':'dikembalikan.')];
    });
}

function cbtArchiveStats(CbtApp $app,string $school): array
{
    $stats=[];
    foreach ($app->rows($school,'Arsip_Respon_Jawaban') as $row) {
        if (empty($row[1])) continue;
        $subject=trim((string)($row[9] ?? ''));
        $label=cbtText($subject==='' || $subject==='-' ? 'Tanpa Mata Pelajaran' : $subject);
        $stats[$label]=($stats[$label] ?? 0)+1;
    }
    return ['success'=>true,'stats'=>(object)$stats];
}

function cbtPrintReport(array $row,array $student,array $questions,array $packages): array
{
    $answers=(array)cbtJSON($row[2] ?? '',[]);
    $details=(array)cbtJSON($row[8] ?? '',[]);
    $items=[];
    $objectiveMax=$correct=$incorrect=0;
    foreach (cbtResultQuestions($questions,$packages,$row,$details) as $q) {
        $id=$q['id'];
        $answer=$answers[$id] ?? null;
        $detail=$details[$id] ?? null;
        $manual=in_array($q['tipe'],['Esai','Isian Singkat'],true);
        $weight=(float)$q['bobot'];
        $stored=is_numeric($detail)?(float)$detail:((array)$detail)['skor'] ?? null;
        $score=(float)($stored ?? (!$manual && gradeObjective($q['tipe'],$answer,$q['kunci_jawaban'])?$weight:0));
        if (!$manual) {
            $objectiveMax+=$weight;
            if ($score>=$weight && $weight>0) $correct++; else $incorrect++;
        }
        $label=$manual ? (($row[6] ?? '')==='Selesai'?'Dikoreksi':'Menunggu Koreksi') :
            ($answer===null?'Tidak dijawab':($score>=$weight?'Benar':'Salah'));
        $items[]=['id'=>$id,'nomor'=>count($items)+1,'tipe'=>$q['tipe'],'pertanyaan'=>$q['pertanyaan'],
            'jawaban'=>is_scalar($answer)?(string)$answer:($answer===null?'':cbtUiJson($answer)),
            'kunci'=>is_scalar($q['kunci_jawaban'])?(string)$q['kunci_jawaban']:cbtUiJson($q['kunci_jawaban']),
            'hasil'=>$label,'skor'=>$score,'bobot'=>$weight];
    }
    return ['siswa'=>$student,'waktu'=>$row[0] ?? '-','mapel'=>$row[9] ?? '-','status'=>$row[6] ?? '-',
        'skorObjektif'=>(float)$row[3],'skorEsai'=>(float)$row[4],'nilaiAkhir'=>(float)$row[5],
        'nilaiObjektif100'=>$objectiveMax>0?round(min(100,100*(float)$row[3]/$objectiveMax),2):null,
        'jumlahBenar'=>$correct,'jumlahSalah'=>$incorrect,'totalSoal'=>count($items),'questions'=>$items,
        'logPelanggaran'=>($row[7] ?? '') ?: 'Aman','kelebihan'=>$correct>0?[$correct.' jawaban objektif tepat.']:[],
        'perluDitingkatkan'=>$incorrect>0?[$incorrect.' jawaban objektif perlu ditinjau.']:[]];
}

function cbtPrintAnalysis(CbtApp $app,string $school,string $action,array $input): array
{
    $filter=(string)($input['mapelFilter'] ?? '');
    $latest=[];
    foreach ($app->rows($school,'Respon_Jawaban') as $row) {
        $id=(string)($row[1] ?? '');
        $subject=(string)($row[9] ?? '-');
        if ($id==='' || ($filter!=='' && $subject!==$filter)) continue;
        $key=cbtDate($row[0] ?? null) ?? 0;
        if (!isset($latest[$id][$subject]) || $key>=$latest[$id][$subject][0]) $latest[$id][$subject]=[$key,$row];
    }
    ksort($latest,SORT_NATURAL);
    $students=[];
    foreach ($app->rows($school,'Data_Siswa') as $row) {
        $students[(string)$row[0]]=['nisn'=>(string)$row[0],'nama'=>(string)($row[1] ?? '-'),'kelas'=>(string)($row[2] ?? '-')];
    }
    if ($action==='getPrintAnalysisIndex') {
        $index=[];
        foreach ($latest as $id=>$subjects) {
            $newest=max($subjects)[1];
            $index[]=($students[$id] ?? ['nisn'=>(string)$id,'nama'=>'-','kelas'=>'-'])+
                ['mapel'=>implode(', ',array_keys($subjects)),'jumlahAnalisis'=>count($subjects),'timestamp'=>$newest[0],'status'=>$newest[6]];
        }
        return $index;
    }
    $questions=$app->questionList($school);
    $packages=$app->rows($school,'Paket_Soal');
    if ($action==='getPrintAnalysisReport') {
        $id=(string)($input['nisn'] ?? '');
        if (!isset($latest[$id])) return cbtFailure('Data analisis peserta belum ditemukan.');
        $student=$students[$id] ?? ['nisn'=>$id,'nama'=>'-','kelas'=>'-'];
        return ['success'=>true,'reports'=>array_map(fn($entry)=>cbtPrintReport($entry[1],$student,$questions,$packages),array_values($latest[$id]))];
    }
    $subjects=[];
    foreach ($questions as $q) if ($q['mapel']!=='') $subjects[$q['mapel']]=true;
    foreach ($latest as $bySubject) foreach (array_keys($bySubject) as $subject) $subjects[$subject]=true;
    if ($filter!=='') $subjects=[$filter=>true];
    ksort($subjects);
    $groups=[];
    foreach (array_keys($subjects) as $subject) {
        $class=$students;
        $ids=array_column(cbtSubjectQuestions($questions,$packages,(string)$subject),'id');
        $reports=[];
        foreach ($latest as $id=>$bySubject) if (isset($bySubject[$subject])) {
            $class[$id] ??= ['nisn'=>(string)$id,'nama'=>'-','kelas'=>'-'];
            $report=cbtPrintReport($bySubject[$subject][1],$class[$id],$questions,$packages);
            $ids=array_values(array_unique([...$ids,...array_column($report['questions'],'id')]));
            $reports[$id]=$report;
        }
        uasort($class,fn($a,$b)=>strnatcasecmp($a['kelas'],$b['kelas']) ?: strnatcmp($a['nisn'],$b['nisn']));
        $lines=[];
        foreach ($class as $id=>$student) {
            $report=$reports[$id] ?? null;
            $byId=array_column($report['questions'] ?? [],null,'id');
            $points=array_map(fn($qid)=>isset($byId[$qid]) && $byId[$qid]['bobot']>0 && $byId[$qid]['skor']>=$byId[$qid]['bobot']?1:0,$ids);
            $lines[]=$student+['poin'=>$points,'benar'=>array_sum($points),'total'=>count($ids),'nilaiAkhir'=>$report['nilaiAkhir'] ?? null,
                'status'=>$report['status'] ?? 'Belum mengerjakan','waktu'=>$report['waktu'] ?? '-'];
        }
        $groups[]=['mapel'=>(string)$subject,'soalIds'=>$ids,'siswa'=>$lines];
    }
    return ['success'=>true,'groups'=>$groups];
}
