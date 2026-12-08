<?php
declare(strict_types=1);

const CBT_IMAGE_TYPES = ['png'=>'image/png', 'jpg'=>'image/jpeg', 'webp'=>'image/webp'];

function cbtImageRefs(mixed $value): array
{
    if (is_string($value)) return trim($value) === '' ? [] : [trim($value)];
    $refs=[];
    if (is_array($value) || $value instanceof stdClass) {
        foreach ($value as $item) foreach (cbtImageRefs($item) as $ref) $refs[]=$ref;
    }
    return $refs;
}

function cbtMediaFilename(mixed $file): bool
{
    return is_string($file) && preg_match('/\A[a-f0-9]{64}\.(?:png|jpg|webp)\z/D',$file) === 1;
}

function cbtImageAsset(string $school,string $ref): ?string
{
    static $migrated;
    $prefix='CBT_MEDIA:'.$school.':';
    if (str_starts_with($ref,$prefix)) {
        $file=substr($ref,strlen($prefix));
        $folder=$school;
    } else {
        $migrated ??= is_file(CBT_HOST_DIR.'/media/migrated/manifest.json')
            ? json_decode(file_get_contents(CBT_HOST_DIR.'/media/migrated/manifest.json'),true,32,JSON_THROW_ON_ERROR) : [];
        $file=$migrated[$ref] ?? null;
        $folder='migrated';
    }
    return cbtMediaFilename($file) && is_file(CBT_HOST_DIR.'/media/'.$folder.'/'.$file.'.bin') ? $folder.'/'.$file : null;
}

function cbtLogoAsset(string $school): ?string
{
    $pointer=CBT_HOST_DIR.'/media/'.$school.'/logo.txt';
    if (!is_file($pointer)) return null;
    $file=file_get_contents($pointer,false,null,0,70);
    return cbtMediaFilename($file) && is_file(CBT_HOST_DIR.'/media/'.$school.'/'.$file.'.bin') ? $file : null;
}

function cbtMediaSignature(array $settings,string $school,string $asset,int $expires): string
{
    return hash_hmac('sha256','cbt-image|'.$school.'|'.$asset.'|'.$expires,$settings['password']);
}

function cbtImageLinks(CbtApp $app,array $settings,string $school,string $method,array $args): string|object
{
    $single=$method==='getImageBase64';
    $refs=$single?[$args[0] ?? null]:($args[0] ?? null);
    $auth=$args[1] ?? null;
    $empty=$single?'':(object)[];
    if (!is_array($auth) || !is_array($refs) || count($refs)>100 || ($single && !is_string($refs[0]))) return $empty;
    $role=$auth['role'] ?? '';
    if ($role!=='admin' && $role!=='student') return $empty;
    $session=$app->session($auth['token'] ?? null,$school,$role);
    if (!$session) return $empty;
    if ($role==='student') {
        $attempt=cbtAttempt($app,$session);
        if (!$attempt || $attempt['receipt'] || (int)$attempt['deadline']<=cbtNow()) return $empty;
        $questions=json_decode($attempt['questions'],true,64,JSON_THROW_ON_ERROR);
    } else {
        $questions=$app->questionList($school);
    }
    $allowed=[];
    foreach ($questions as $q) {
        foreach (cbtImageRefs([$q['url_gambar'] ?? '',$q['opsi_gambar'] ?? []]) as $ref) $allowed[$ref]=true;
    }
    $expires=time()+600;
    $links=[];
    foreach ($refs as $ref) {
        if (!is_string($ref) || strlen($ref)>500) continue;
        $key=trim($ref);
        $asset=isset($allowed[$key]) ? cbtImageAsset($school,$key) : null;
        $links[$ref]=$asset ? 'portal.php?'.http_build_query(['s'=>$school,'asset'=>$asset,'until'=>$expires,
            'sig'=>cbtMediaSignature($settings,$school,$asset,$expires)],'','&',PHP_QUERY_RFC3986) : '';
    }
    return $single?($links[$refs[0] ?? ''] ?? ''):(object)$links;
}

function cbtServeImage(array $settings,string $school,array $request): never
{
    $file=$request['logo'] ?? null;
    if (cbtMediaFilename($file) && $file===cbtLogoAsset($school)) $asset=$school.'/'.$file;
    else {
        $asset=$request['asset'] ?? '';
        $until=$request['until'] ?? '';
        $signature=$request['sig'] ?? '';
        if (!is_string($asset) || !is_string($until) || !ctype_digit($until) || !is_string($signature) ||
            (int)$until<time() || (int)$until>time()+600 ||
            !hash_equals(cbtMediaSignature($settings,$school,$asset,(int)$until),$signature)) {
            http_response_code(404); exit;
        }
        [$folder,$file]=array_pad(explode('/',$asset,2),2,null);
        if (($folder!==$school && $folder!=='migrated') || !cbtMediaFilename($file)) {
            http_response_code(404); exit;
        }
    }
    $path=CBT_HOST_DIR.'/media/'.$asset.'.bin';
    if (!is_file($path)) { http_response_code(404); exit; }
    header('Content-Type: '.CBT_IMAGE_TYPES[pathinfo($asset,PATHINFO_EXTENSION)]);
    header('Cache-Control: private, max-age=300');
    readfile($path);
    exit;
}

function cbtSaveImage(string $school,mixed $value,bool $logo): array
{
    $mimePattern='~\Adata:(image/(?:png|jpeg|webp));base64,~';
    if (!is_string($value) || strlen($value)>2_800_000 || !preg_match($mimePattern,$value,$prefix)) {
        return cbtFailure('Gunakan gambar PNG, JPG, atau WebP maksimal 2 MB.');
    }
    $bytes=base64_decode(substr($value,strlen($prefix[0])),true);
    $info=$bytes ? @getimagesizefromstring($bytes) : false;
    $extension=$info ? array_search($info['mime'],CBT_IMAGE_TYPES,true) : false;
    if ($extension===false || $info['mime']!==$prefix[1] || strlen($bytes)>2*1024*1024) {
        return cbtFailure('Isi atau ukuran gambar tidak valid.');
    }
    $directory=CBT_HOST_DIR.'/media/'.$school;
    if (!is_dir($directory) && !@mkdir($directory,0755) && !is_dir($directory)) {
        return cbtFailure('Folder gambar belum tersedia.');
    }
    $file=hash('sha256',$bytes).'.'.$extension;
    $target=$directory.'/'.$file.'.bin';
    if (!is_file($target)) {
        $temporary=$directory.'/'.bin2hex(random_bytes(12)).'.tmp';
        if (file_put_contents($temporary,$bytes)!==strlen($bytes) || !rename($temporary,$target)) {
            if (is_file($temporary)) unlink($temporary);
            return cbtFailure('Gambar gagal disimpan.');
        }
    }
    if ($logo) {
        $pointer=$directory.'/'.bin2hex(random_bytes(12)).'.txt';
        if (file_put_contents($pointer,$file)!==strlen($file) || !rename($pointer,$directory.'/logo.txt')) {
            if (is_file($pointer)) unlink($pointer);
            return cbtFailure('Logo gagal disimpan.');
        }
        return ['success'=>true,'url'=>'portal.php?s='.$school.'&logo='.$file];
    }
    return ['success'=>true,'url'=>'CBT_MEDIA:'.$school.':'.$file];
}

function cbtRemapImages(mixed $value,array $map): mixed
{
    if (is_string($value)) return $map[trim($value)] ?? $value;
    if (is_array($value)) return array_map(fn($item)=>cbtRemapImages($item,$map),$value);
    if ($value instanceof stdClass) return (object)array_map(fn($item)=>cbtRemapImages($item,$map),(array)$value);
    return $value;
}

function cbtImportDriveImage(string $school,string $ref,int $deadline): ?string
{
    if (!preg_match('/\ADRIVE_ID:([A-Za-z0-9_-]{10,100})\z/D',$ref,$match)) return null;
    $pointer=CBT_HOST_DIR.'/media/'.$school.'/drive-'.hash('sha256',$ref).'.txt';
    if (is_file($pointer)) {
        $cached=file_get_contents($pointer,false,null,0,96);
        if (is_string($cached) && cbtImageAsset($school,$cached)) return $cached;
    }
    $remaining=$deadline-cbtNow();
    if ($remaining<=0 || !function_exists('curl_init')) return null;
    $url='https://drive.usercontent.google.com/download?id='.rawurlencode($match[1]).'&export=download';
    $curl=curl_init($url);
    $bytes='';
    curl_setopt_array($curl,[
        CURLOPT_CONNECTTIMEOUT_MS=>min(2500,$remaining),CURLOPT_TIMEOUT_MS=>min(5000,$remaining),
        CURLOPT_FOLLOWLOCATION=>false,
        CURLOPT_WRITEFUNCTION=>function($handle,string $chunk) use (&$bytes): int {
            if (strlen($bytes)+strlen($chunk)>2*1024*1024) return 0;
            $bytes.=$chunk;
            return strlen($chunk);
        }
    ]);
    $ok=curl_exec($curl);
    $status=curl_getinfo($curl,CURLINFO_RESPONSE_CODE);
    if (!$ok || $status!==200 || !$bytes) return null;
    $info=@getimagesizefromstring($bytes);
    if (!$info || !in_array($info['mime'],CBT_IMAGE_TYPES,true)) return null;
    $saved=cbtSaveImage($school,'data:'.$info['mime'].';base64,'.base64_encode($bytes),false);
    if (!$saved['success']) return null;
    file_put_contents($pointer,$saved['url'],LOCK_EX);
    return $saved['url'];
}
