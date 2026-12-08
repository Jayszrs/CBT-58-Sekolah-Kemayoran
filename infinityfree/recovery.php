<?php
declare(strict_types=1);

function cbtRecoveryName(CbtApp $app,string $school,string $role,string $account): ?string
{
    if ($role==='admin' && $account==='admin') return $app->schools[$school]['schoolName'] ?? null;
    if ($role!=='student') return null;
    foreach ($app->rows($school,'Data_Siswa') as $row) {
        if ((string)$row[0]===$account) return (string)($row[1] ?? '');
    }
    return null;
}

function cbtIssueRecovery(CbtApp $app,string $school,string $role,mixed $account): array
{
    if (!is_string($account) || !preg_match('/\A[A-Za-z0-9_-]{1,32}\z/D',$account)) {
        return cbtFailure('Pilih akun yang valid.');
    }
    return $app->transaction(function() use ($app,$school,$role,$account) {
        $app->schoolLock($school);
        $name=cbtRecoveryName($app,$school,$role,$account);
        if ($name===null || trim($name)==='') return cbtFailure('Akun tidak ditemukan.');
        $code=bin2hex(random_bytes(16));
        $now=cbtNow();
        $expires=$now+20*60000;
        $app->query('INSERT INTO cbt_password_resets (school_id,role_name,account_id,code_hash,expires_at) VALUES (?,?,?,?,?)
            ON DUPLICATE KEY UPDATE code_hash=VALUES(code_hash),expires_at=VALUES(expires_at)',
            [$school,$role,$account,hash('sha256',$code),$expires]);
        return ['success'=>true,'code'=>$code,'account'=>$account,'temporaryPassword'=>trim($name).'123','expiresAt'=>$expires];
    });
}

function cbtRedeemRecovery(CbtApp $app,string $school,mixed $input): array
{
    if (!is_array($input)) return cbtFailure('Data reset tidak valid.');
    $role=$input['role'] ?? null;
    $account=$role==='admin'?'admin':($input['account'] ?? null);
    $code=$input['code'] ?? null;
    $temporary=$input['temporaryPassword'] ?? null;
    $new=$input['newPassword'] ?? null;
    if (!in_array($role,['admin','student'],true) || !is_string($account) || !preg_match('/\A[A-Za-z0-9_-]{1,32}\z/D',$account) ||
        !is_string($code) || !preg_match('/\A[a-fA-F0-9]{32}\z/D',$code) || !is_string($temporary) || strlen($temporary)>300) {
        return cbtFailure('Data reset tidak valid.');
    }
    $minimum=$role==='admin'?14:8;
    if (!is_string($new) || strlen($new)<$minimum || strlen($new)>200 || trim($new)!==$new || $new===$temporary) {
        return cbtFailure('Gunakan password baru yang berbeda, minimal '.$minimum.' karakter.');
    }
    $ip=$_SERVER['REMOTE_ADDR'] ?? '';
    if (!$app->useRate('recovery:'.$school.':'.$ip.':'.$role.':'.$account,8)) {
        return cbtFailure('Terlalu banyak percobaan. Coba lagi dalam beberapa menit.');
    }
    return $app->transaction(function() use ($app,$school,$role,$account,$code,$temporary,$new) {
        $app->schoolLock($school);
        $key=[$school,$role,$account];
        $reset=$app->query('SELECT code_hash,expires_at FROM cbt_password_resets WHERE school_id=? AND role_name=? AND account_id=? FOR UPDATE',$key)->fetch(PDO::FETCH_ASSOC);
        $name=cbtRecoveryName($app,$school,$role,$account);
        if (!$reset || (int)$reset['expires_at']<=cbtNow() || !hash_equals($reset['code_hash'],hash('sha256',strtolower($code))) ||
            $name===null || !hash_equals(trim($name).'123',$temporary)) {
            return cbtFailure('Kode atau password reset salah, sudah dipakai, atau kedaluwarsa.');
        }
        $hash=password_hash(cbtSecret($new),PASSWORD_BCRYPT,['cost'=>10]);
        $app->query('INSERT INTO cbt_import_credentials (school_id,role_name,account_id,password_hash) VALUES (?,?,?,?)
            ON DUPLICATE KEY UPDATE password_hash=VALUES(password_hash)',[...$key,$hash]);
        $app->query('DELETE FROM cbt_password_resets WHERE school_id=? AND role_name=? AND account_id=?',$key);
        $app->query('DELETE FROM cbt_web_sessions WHERE school_id=? AND role_name=? AND account_id=?',$key);
        return ['success'=>true];
    });
}
