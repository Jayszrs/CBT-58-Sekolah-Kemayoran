<?php
declare(strict_types=1);

if (!defined('CBT_HOST_DIR')) define('CBT_HOST_DIR',__DIR__);

require __DIR__.'/app.php';
require __DIR__.'/student.php';
require __DIR__.'/admin.php';
require __DIR__.'/admin-import.php';
require __DIR__.'/results.php';
require __DIR__.'/media.php';
require __DIR__.'/recovery.php';
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: no-referrer');
header("Content-Security-Policy: frame-ancestors 'none'; base-uri 'self'; form-action 'self'");

function cbtWire(int $status,array $body): never
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    echo cbtUiJson($body);
    exit;
}

function cbtCentral(CbtApp $app,string $method,array $args): array
{
    if ($method==='centralLogin') {
        if (($args[0] ?? '')!=='superadmin') return cbtFailure('Username atau password salah.');
        return cbtAdminLogin($app,'CENTRAL','superadmin',$args[1] ?? '');
    }
    if ($method==='centralOwnerLogin') return cbtFailure('Gunakan username dan password Super Admin.');
    $session=$app->session($args[0] ?? null,'CENTRAL','superadmin');
    if (!$session) return cbtExpired();
    switch($method) {
        case 'centralSchools':
            $schools=[];
            foreach ($app->schools as $id=>$school) {
                if ($id==='SCH999') continue;
                $url='portal.php?s='.rawurlencode($school['slug'] ?? $id);
                $schools[]=['code'=>'SCH-'.substr($id,3),'name'=>$school['schoolName'],'account'=>$school['account'],
                    'owner'=>'','color'=>$school['schoolTheme']['primary'] ?? '', 'centralAccess'=>true,'canResetAdmin'=>true,
                    'webapp'=>$url,'spreadsheet'=>$school['spreadsheet'] ?: $url.'&admin=1','drive'=>$school['drive'] ?: $url.'&admin=1'];
            }
            return ['success'=>true,'schools'=>$schools,'ownerEmail'=>'superadmin'];
        case 'centralOpenSchool':
            $school=str_replace('-','',(string)($args[1] ?? ''));
            if (!isset($app->schools[$school]) || $school==='SCH999') return cbtFailure('Sekolah tidak ditemukan.');
            $ticket=$app->issue($school,'handoff','superadmin',60000);
            return ['success'=>true,'url'=>'portal.php?s='.rawurlencode($app->schools[$school]['slug'] ?? $school).'&admin=1&ticket='.$ticket];
        case 'centralResetSchoolAdmin':
            $school=str_replace('-','',(string)($args[1] ?? ''));
            if (!isset($app->schools[$school]) || $school==='SCH999') return cbtFailure('Sekolah tidak ditemukan.');
            return cbtIssueRecovery($app,$school,'admin','admin');
        case 'centralLogout':
            $app->revoke($session);
            return ['success'=>true];
        case 'centralChangePassword':
            $new=$args[2] ?? '';
            if (!is_string($new)||strlen($new)<14||strlen($new)>256||
                !$app->verify('CENTRAL','superadmin','superadmin',(string)($args[1] ?? ''))) {
                return cbtFailure('Password lama atau panjang password baru tidak valid.');
            }
            $app->transaction(fn()=>cbtReplacePassword($app,'CENTRAL','superadmin',$new));
            return ['success'=>true,'token'=>$app->issue('CENTRAL','superadmin','superadmin',1800000)];
        default: return cbtFailure('Operasi Super Admin tidak dikenal.');
    }
}

function cbtRoutes(CbtApp $app,string $school,string $method,array $args): mixed
{
    if (in_array($method,['loginSiswa','startUjian','pingSimpanJawaban','submitUjian'],true)) return cbtStudent($app,$school,$method,$args);
    if ($method==='executeAdminAction') return cbtAdminAction($app,$school,$args);
    if ($method==='checkAdminLoginStatus') return ['success'=>true];
    if ($method==='redeemPasswordReset') return cbtRedeemRecovery($app,$school,$args[0] ?? null);
    if ($method==='loginAdmin' && gradeText($args[1] ?? 'admin')==='admin') {
        $result=cbtAdminLogin($app,$school,'admin',$args[0] ?? '');
        if (isset($result['token'])) return ['success'=>true,'sessionToken'=>$result['token']];
        return $result;
    }
    return cbtFailure('Operasi sekolah belum tersedia.');
}

try {
    $schools = require __DIR__.'/schools.php';
    $settings = require CBT_HOST_DIR.'/settings.php';
    if (($_SERVER['REQUEST_METHOD'] ?? '')==='GET' && ($_GET['library'] ?? '')==='exceljs-4.4.0') {
        $library=CBT_HOST_DIR.'/vendor/exceljs-4.4.0.min.js';
        if (!is_file($library)) { http_response_code(404); exit; }
        header('Cache-Control: public, max-age=31536000, immutable');
        header('Content-Type: text/javascript; charset=utf-8');
        readfile($library);
        exit;
    }
    $route = $_GET['s'] ?? '';
    $school = is_string($route) ? $route : null;
    if ($school !== null && $school !== '' && !isset($schools[$school])) {
        $school = array_search($route, array_map(fn($record) => $record['slug'] ?? null, $schools), true);
    }
    if ($school === null || $school === false) {
        cbtWire(404,['ok'=>false,'error'=>'Sekolah tidak ditemukan.']);
    }
    if ($school !== '' && ($_SERVER['REQUEST_METHOD'] ?? '') === 'GET' && (isset($_GET['asset']) || isset($_GET['logo']))) {
        cbtServeImage($settings,$school,$_GET);
    }
    if ($school !== '' && $route===$school && isset($schools[$school]['slug']) &&
        ($_SERVER['REQUEST_METHOD'] ?? '') === 'GET' && !isset($_GET['ticket'])) {
        $admin=($_GET['admin'] ?? '')==='1'?'&admin=1':'';
        header('Location: portal.php?s='.rawurlencode($schools[$school]['slug']).$admin,true,302);
        exit;
    }
    $central = ($_GET['page'] ?? '') === 'admin' && $school==='';
    if (($_SERVER['REQUEST_METHOD'] ?? '') === 'GET' && $school==='' && !$central) {
        require __DIR__.'/directory.php';
        exit;
    }
    $rpc = ($_SERVER['REQUEST_METHOD'] ?? '') === 'POST';
    $db=null;
    if ($rpc || isset($_GET['ticket'])) {
        $db=new PDO('mysql:host='.$settings['host'].';dbname='.$settings['database'].';charset=utf8mb4',
            $settings['username'],$settings['password'],[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION,PDO::ATTR_EMULATE_PREPARES=>false]);
    }
    if ($rpc) {
        if (!$central && $school==='') cbtWire(404,['ok'=>false]);
        if (isset($_SERVER['HTTP_ORIGIN']) && $_SERVER['HTTP_ORIGIN'] !== $settings['origin']) {
            cbtWire(403,['ok'=>false,'error'=>'Asal permintaan tidak valid.']);
        }
        if (!str_starts_with($_SERVER['CONTENT_TYPE'] ?? '', 'application/json')) cbtWire(415,['ok'=>false]);
        $bytes=file_get_contents('php://input',false,null,0,5_000_001);
        if (!$bytes || strlen($bytes)>5_000_000) cbtWire(413,['ok'=>false]);
        $body=json_decode($bytes,true,64,JSON_THROW_ON_ERROR);
        if (!is_string($body['method'] ?? null) || !is_array($body['args'] ?? null) || count($body['args'])>8) cbtWire(400,['ok'=>false]);
        $app=new CbtApp($db,$schools);
        if ($central) $result=cbtCentral($app,$body['method'],$body['args']);
        elseif (in_array($body['method'],['getImageBase64','getMultipleImageBase64'],true)) {
            $result=cbtImageLinks($app,$settings,$school,$body['method'],$body['args']);
        } else $result=cbtRoutes($app,$school,$body['method'],$body['args']);
        cbtWire(200,['ok'=>true,'result'=>$result]);
    }
    if ($central) {
        $rpcUrl='portal.php?page=admin';
        require __DIR__.'/central.php';
        exit;
    }
    $rpcUrl='portal.php?s='.$school;
    $schoolConfig=$schools[$school] + ['centralAdminUrl'=>$settings['origin'].$settings['base'].'/portal.php?page=admin','ownerGoogleLoginAvailable'=>false,
        'autosaveIntervalMs'=>660000,'serverAdminLogout'=>true,'passwordRecoveryAvailable'=>true];
    if ($logo=cbtLogoAsset($school)) $schoolConfig['logo_url']='portal.php?s='.$school.'&logo='.$logo;
    unset($schoolConfig['spreadsheet'],$schoolConfig['drive']);
    $urlParams=['admin'=>($_GET['admin'] ?? '')==='1'?'1':''];
    $centralLogin=null;
    if (isset($_GET['ticket']) && $urlParams['admin']==='1') {
        $app=new CbtApp($db,$schools);
        $session=$app->session($_GET['ticket'],$school,'handoff');
        if ($session && $app->revoke($session)) {
            $centralLogin=['role'=>'admin','data'=>['token'=>$app->issue($school,'admin','superadmin',1800000)]];
        }
    }
    require __DIR__.'/school.php';
} catch(Throwable $error) {
    error_log('CBT PHP request failed: '.$error->getCode());
    if (($school ?? '')==='SCH999' && isset($settings['qa_digest']) &&
        hash_equals($settings['qa_digest'],hash('sha256',$_SERVER['HTTP_X_CBT_IMPORT'] ?? ''))) {
        cbtWire(503,['ok'=>false,'error'=>$error->getMessage()]);
    }
    cbtWire(503,['ok'=>false,'retryable'=>true,'error'=>'Server ujian belum bisa memproses permintaan.']);
}
