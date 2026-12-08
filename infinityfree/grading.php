<?php
declare(strict_types=1);

function gradeText(mixed $value): string
{
    if (!is_scalar($value)) return '';
    if (is_bool($value)) return $value ? 'true' : 'false';
    $text = trim(preg_replace('/\s+/u', ' ', (string) $value) ?? '');
    return function_exists('mb_strtolower') ? mb_strtolower($text, 'UTF-8') : strtolower($text);
}

function gradeObjective(string $type, mixed $answer, mixed $key): bool
{
    if ($type === 'PG') return is_string($answer) && gradeText($answer) === gradeText($key);
    if ($type === 'Menjodohkan') {
        if (!$answer instanceof stdClass || !$key instanceof stdClass) return false;
        $first = array_map('gradeText', (array) $answer);
        $second = array_map('gradeText', (array) $key);
        ksort($first);
        ksort($second);
        return $first === $second;
    }
    if (!is_array($answer) || !is_array($key) || count($answer) !== count($key)) return false;
    $first = array_map('gradeText', $answer);
    $second = array_map('gradeText', $key);
    if ($type === 'PG Kompleks') {
        sort($first, SORT_STRING);
        sort($second, SORT_STRING);
        return $first === $second;
    }
    if ($type === 'Benar Salah') {
        $aliases = ['benar'=>'benar','true'=>'benar','salah'=>'salah','false'=>'salah'];
        $first = array_map(fn($value) => $aliases[$value] ?? '', $first);
        $second = array_map(fn($value) => $aliases[$value] ?? '', $second);
        return count($first) === 3 && !in_array('', $first, true) && $first === $second;
    }
    return $type === 'Sesuai Tidak Sesuai' && count($first) === 3 &&
        array_diff($first, ['sesuai','tidak sesuai']) === [] && $first === $second;
}

function cbtGrade(stdClass $answers, array $questions): array
{
    $score = $total = 0;
    $manual = false;
    $details = [];
    foreach ($questions as $question) {
        $id = $question->id;
        $given = $answers->{$id} ?? null;
        $weight = max(1, (float) $question->bobot);
        $total += $weight;
        $review = in_array($question->tipe, ['Esai','Isian Singkat'], true);
        $manual = $manual || $review;
        $correct = !$review && gradeObjective($question->tipe, $given, $question->kunci_jawaban);
        $earned = $correct ? $weight : 0;
        $score += $earned;
        $details[$id] = ['tipe'=>$question->tipe,'jawaban_siswa'=>$given,'bobot'=>$weight,'skor'=>$earned,
            'status'=>$review ? 'Menunggu Koreksi' : ($correct ? 'Benar' : 'Salah')];
    }
    return ['skorObjektif'=>$score,'nilaiAkhir'=>$total > 0 ? round(100*$score/$total,2) : 0,
        'butuhKoreksiEsai'=>$manual,'detailSkor'=>$details];
}
