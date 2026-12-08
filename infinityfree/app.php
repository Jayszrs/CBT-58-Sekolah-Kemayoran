<?php
declare(strict_types=1);

require_once __DIR__.'/grading.php';
date_default_timezone_set('Asia/Jakarta');

function cbtUiJson(mixed $data): string
{
    return json_encode($data, JSON_THROW_ON_ERROR | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT);
}

function cbtNow(): int { return (int) floor(microtime(true) * 1000); }
function cbtFailure(string $message): array { return ['success'=>false,'message'=>$message]; }
function cbtExpired(): array { return cbtFailure('Sesi sudah berakhir. Silakan masuk lagi.') + ['sessionExpired'=>true]; }
function cbtSecret(string $password): string { return base64_encode(hash('sha384', $password, true)); }
function cbtJSON(mixed $value, mixed $fallback = null): mixed
{
    if ($value === null || $value === '') return $fallback;
    if (!is_string($value)) return $value;
    $decoded = json_decode($value);
    return json_last_error() === JSON_ERROR_NONE ? $decoded : $fallback;
}

final class CbtApp
{
    public function __construct(public readonly PDO $db, public readonly array $schools) {}

    public function query(string $sql, array $params = []): PDOStatement
    {
        $stmt = $this->db->prepare($sql);
        $stmt->execute($params);
        return $stmt;
    }

    public function rows(string $school, string $section): array
    {
        $result = $this->query('SELECT row_number,payload FROM cbt_import_records WHERE school_id=? AND section_name=? AND row_number>1 ORDER BY row_number', [$school,$section]);
        $rows = [];
        foreach ($result as $row) $rows[(int) $row['row_number']] = json_decode($row['payload'], true, 64, JSON_THROW_ON_ERROR);
        return $rows;
    }

    public function config(string $school): array
    {
        $out = [];
        foreach ($this->rows($school,'Config') as $row) if (isset($row[0])) $out[$row[0]] = $row[1] ?? null;
        return $out;
    }

    public function verify(string $school, string $role, string $user, string $password): bool
    {
        if ($password === '' || strlen($password) > 1024) return false;
        $hash = $this->query('SELECT password_hash FROM cbt_import_credentials WHERE school_id=? AND role_name=? AND account_id=?',
            [$school,$role,$user])->fetchColumn();
        // Equal verification cost for unknown accounts.
        $actual = password_verify(cbtSecret($password), $hash ?: '$2y$10$PkYLTJQdAjTMOGibld4O8.gvGsKWZwHucRU45kS9QlVY.8qS72GvO');
        return $hash && $actual;
    }

    public function useRate(string $key, int $max = 15, int $seconds = 300): bool
    {
        $now = cbtNow();
        $bucket = hash('sha256', $key . ':' . intdiv($now, $seconds * 1000));
        $this->query('INSERT INTO cbt_web_rate (bucket,attempts,expires_at) VALUES (?,1,?)
            ON DUPLICATE KEY UPDATE attempts=attempts+1', [$bucket,$now+$seconds*1000]);
        if (random_int(1, 80) === 1) $this->query('DELETE FROM cbt_web_rate WHERE expires_at<?',[$now]);
        return (int) $this->query('SELECT attempts FROM cbt_web_rate WHERE bucket=?',[$bucket])->fetchColumn() <= $max;
    }

    public function issue(string $school, string $role, string $user, int $duration): string
    {
        $token = bin2hex(random_bytes(36));
        $this->storeSession($token,$school,$role,$user,cbtNow()+$duration);
        if (random_int(1, 50) === 1) $this->query('DELETE FROM cbt_web_sessions WHERE expires_at<?',[cbtNow()]);
        return $token;
    }

    public function storeSession(string $token, string $school, string $role, string $user, int $expires): void
    {
        $this->query('INSERT INTO cbt_web_sessions (token_hash,school_id,role_name,account_id,expires_at) VALUES (?,?,?,?,?)
            ON DUPLICATE KEY UPDATE expires_at=GREATEST(expires_at,VALUES(expires_at))',
            [hash('sha256',$token),$school,$role,$user,$expires]);
    }

    public function session(mixed $token, string $school, string $role): ?array
    {
        if (!is_string($token) || !preg_match('/\A[a-f0-9]{72}\z/D',$token)) return null;
        return $this->query('SELECT * FROM cbt_web_sessions WHERE token_hash=? AND school_id=? AND role_name=? AND expires_at>?',
            [hash('sha256',$token),$school,$role,cbtNow()])->fetch(PDO::FETCH_ASSOC) ?: null;
    }

    public function revoke(array $session): bool
    {
        return $this->query('DELETE FROM cbt_web_sessions WHERE token_hash=?',[$session['token_hash']])->rowCount() === 1;
    }

    public function transaction(callable $run): mixed
    {
        $this->db->beginTransaction();
        try {
            $result = $run();
            $this->db->commit();
            return $result;
        } catch (Throwable $error) {
            if ($this->db->inTransaction()) $this->db->rollBack();
            throw $error;
        }
    }

    public function schoolLock(string $school): void
    {
        $this->query('SELECT school_id FROM cbt_import_schools WHERE school_id=? FOR UPDATE',[$school])->fetchColumn();
    }

    public function putRow(string $school, string $section, array $row, ?int $index = null): void
    {
        if ($index === null) {
            $index = (int) $this->query('SELECT GREATEST(1,COALESCE(MAX(row_number),0))+1 FROM cbt_import_records WHERE school_id=? AND section_name=?',[$school,$section])->fetchColumn();
        }
        $this->query('INSERT INTO cbt_import_records (school_id,section_name,row_number,payload) VALUES (?,?,?,?)
            ON DUPLICATE KEY UPDATE payload=VALUES(payload)',[$school,$section,$index,cbtUiJson($row)]);
    }

    public function questionList(string $school): array
    {
        $out = [];
        foreach ($this->rows($school,'Bank_Soal') as $r) {
            if (!preg_match('/\A[A-Za-z0-9_-]{1,100}\z/D',(string)($r[0] ?? '')) ||
                !in_array($r[1] ?? '', ['PG','PG Kompleks','Menjodohkan','Benar Salah','Sesuai Tidak Sesuai','Isian Singkat','Esai'],true)) continue;
            $out[] = ['id'=>(string)$r[0],'tipe'=>(string)$r[1],'pertanyaan'=>(string)$r[2],
                'opsi'=>cbtJSON($r[3] ?? '', []),'kunci_jawaban'=>cbtJSON($r[4] ?? '', $r[4] ?? null),
                'bobot'=>(float)($r[5] ?? 1),'url_gambar'=>(string)($r[6] ?? ''),'mapel'=>(string)($r[7] ?? ''),
                'petunjuk'=>(string)($r[8] ?? ''),'teks_pendukung'=>(string)($r[9] ?? ''),'opsi_gambar'=>cbtJSON($r[10] ?? '',[])];
        }
        return $out;
    }

    public function examQuestions(string $school, array $config): array
    {
        $questions = $this->questionList($school);
        $package = $config['paket_ujian'] ?? '';
        if ($package !== '') {
            foreach ($this->rows($school,'Paket_Soal') as $row) {
                if ((string) $row[0] === (string) $package) {
                    $ids = cbtJSON($row[3] ?? '[]', []);
                    return array_values(array_filter($questions,fn($q)=>is_array($ids)&&in_array($q['id'],$ids,true)));
                }
            }
            return [];
        }
        $subject = (string) ($config['mapel_ujian'] ?? '');
        return $subject === '' ? [] : array_values(array_filter($questions,fn($q) => $q['mapel'] === $subject));
    }
}
