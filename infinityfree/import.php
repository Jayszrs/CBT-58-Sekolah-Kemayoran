<?php
declare(strict_types=1);

// Temporary operator endpoint. The deployment injects the config below;
// the checked-in file never accepts any request until it is configured.
$config = [];
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

function respond(int $status, array $value): never
{
    http_response_code($status);
    echo json_encode($value, JSON_THROW_ON_ERROR);
    exit;
}

function importPassword(string $password): string
{
    return password_hash(base64_encode(hash('sha384', $password, true)), PASSWORD_BCRYPT, ['cost' => 10]);
}

$token = $_SERVER['HTTP_X_CBT_IMPORT'] ?? '';
if (($_SERVER['REQUEST_METHOD'] ?? '') === 'GET') {
    respond(200, ['ok' => false]);
}
if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST' || !isset($config['token_digest']) ||
    !hash_equals($config['token_digest'], hash('sha256', $token))) {
    respond(404, ['ok' => false]);
}

$sections = ['Bank_Soal', 'Data_Siswa', 'Respon_Jawaban', 'Arsip_Respon_Jawaban',
    'Daftar_Kelas', 'Daftar_Mapel', 'Paket_Soal', 'Config'];
$db = null;

try {
    $input = file_get_contents('php://input', false, null, 0, 6_000_001);
    if ($input === false || strlen($input) > 6_000_000) {
        respond(413, ['ok' => false]);
    }
    $body = json_decode($input, true, 64, JSON_THROW_ON_ERROR);
    $db = new PDO(
        'mysql:host=' . $config['host'] . ';dbname=' . $config['database'] . ';charset=utf8mb4',
        $config['username'], $config['password'],
        [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_EMULATE_PREPARES => false]
    );

    switch ($body['action'] ?? '') {
        case 'install':
            foreach ($config['schema'] as $statement) {
                $db->exec($statement);
            }
            respond(200, ['ok' => true]);

        case 'summary':
            $schools = $db->query('SELECT school_id, source_digest, section_counts FROM cbt_import_schools ORDER BY school_id')
                ->fetchAll(PDO::FETCH_ASSOC);
            $records = $db->query('SELECT section_name, COUNT(*) AS total FROM cbt_import_records GROUP BY section_name')
                ->fetchAll(PDO::FETCH_KEY_PAIR);
            $credentials = $db->query('SELECT role_name, COUNT(*) AS total FROM cbt_import_credentials GROUP BY role_name')
                ->fetchAll(PDO::FETCH_KEY_PAIR);
            respond(200, ['ok' => true, 'schools' => $schools, 'records' => $records, 'credentials' => $credentials]);

        case 'purgeFixture':
            $db->beginTransaction();
            foreach (['cbt_web_attempts','cbt_web_sessions','cbt_import_credentials','cbt_import_records','cbt_import_schools'] as $table) {
                $db->exec("DELETE FROM $table WHERE school_id='SCH999'");
            }
            $db->commit();
            respond(200, ['ok' => true]);

        case 'school':
            $school = $body['school'] ?? [];
            $id = $school['id'] ?? '';
            if (!is_string($id) || !preg_match('/\ASCH\d{3}\z/D', $id) ||
                !is_string($school['name'] ?? null) || !is_string($school['captured_at'] ?? null) ||
                !preg_match('/\A[a-f0-9]{64}\z/D', $school['digest'] ?? '') ||
                !is_array($body['records'] ?? null) || array_keys($body['records']) !== $sections ||
                !is_array($body['credentials'] ?? null)) {
                respond(422, ['ok' => false, 'error' => 'invalid_school']);
            }
            $counts = array_map('count', $body['records']);
            $passwords = [];
            foreach ($body['credentials'] as $credential) {
                $role = $credential['role'] ?? '';
                $account = $credential['account'] ?? '';
                $password = $credential['password'] ?? '';
                if (!in_array($role, ['student', 'admin', 'exam_token'], true) ||
                    !is_string($account) || $account === '' || strlen($account) > 191 ||
                    !is_string($password) || $password === '' || strlen($password) > 1024) {
                    respond(422, ['ok' => false, 'error' => 'invalid_credential']);
                }
                $passwords[] = [$id, $role, $account, importPassword($password)];
            }

            $db->beginTransaction();
            $writeSchool = $db->prepare('INSERT INTO cbt_import_schools (school_id, school_name, captured_at, source_digest, section_counts)
                VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE school_name=VALUES(school_name), captured_at=VALUES(captured_at),
                source_digest=VALUES(source_digest), section_counts=VALUES(section_counts)');
            $writeSchool->execute([$id, $school['name'], $school['captured_at'], $school['digest'], json_encode($counts, JSON_THROW_ON_ERROR)]);
            $db->prepare('DELETE FROM cbt_import_records WHERE school_id=?')->execute([$id]);
            $db->prepare('DELETE FROM cbt_import_credentials WHERE school_id=?')->execute([$id]);
            $record = $db->prepare('INSERT INTO cbt_import_records (school_id, section_name, row_number, payload) VALUES (?, ?, ?, ?)');
            foreach ($body['records'] as $section => $rows) {
                foreach ($rows as $index => $row) {
                    $record->execute([$id, $section, $index + 1, json_encode($row, JSON_THROW_ON_ERROR)]);
                }
            }
            $credential = $db->prepare('INSERT INTO cbt_import_credentials (school_id, role_name, account_id, password_hash) VALUES (?, ?, ?, ?)');
            foreach ($passwords as $password) {
                $credential->execute($password);
            }
            $db->commit();
            respond(200, ['ok' => true, 'school' => $id, 'counts' => $counts]);

        case 'superadmin':
            $password = $body['password'] ?? null;
            if (!is_string($password) || strlen($password) < 14 || strlen($password) > 256) {
                respond(422, ['ok' => false, 'error' => 'invalid_credential']);
            }
            $credential = $db->prepare("INSERT INTO cbt_import_credentials (school_id, role_name, account_id, password_hash)
                VALUES ('CENTRAL', 'superadmin', 'superadmin', ?) ON DUPLICATE KEY UPDATE password_hash=VALUES(password_hash)");
            $credential->execute([importPassword($password)]);
            respond(200, ['ok' => true]);

        default:
            respond(400, ['ok' => false, 'error' => 'unknown_action']);
    }
} catch (Throwable $error) {
    if ($db instanceof PDO && $db->inTransaction()) {
        $db->rollBack();
    }
    $code = $error instanceof PDOException ? (string) $error->getCode() : 'invalid_request';
    error_log('CBT import failed: ' . $code);
    respond(500, ['ok' => false, 'error' => $code]);
}
