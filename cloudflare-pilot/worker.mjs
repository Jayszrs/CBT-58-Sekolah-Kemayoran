import {schools} from './generated/schools.mjs';
import {autoGrade} from './generated/grading.mjs';
import {matchesMac, passwordMac, randomHex, sessionHash} from './credentials.mjs';

const studentIdPattern = /^[A-Za-z0-9_-]{1,32}$/;
const sessionTokenPattern = /^[0-9a-f]{72}$/;
const maxBodyBytes = 300000;
const submitGraceMs = 300000;

function wire(data, status = 200) {
  return Response.json(data, {status, headers: {'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff'}});
}

const success = data => ({success:true, ...data});
const rejected = message => ({success:false, message});
const expired = () => ({...rejected('Sesi siswa tidak valid atau berakhir. Silakan login kembali.'),sessionExpired:true});
const escape = value => value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');

async function login(env, schoolId, [id,password,attempt]) {
  if (typeof id !== 'string' || !studentIdPattern.test(id) || typeof password !== 'string' || !password || password.length > 256) {
    return rejected('NISN dan password atau token tidak valid.');
  }
  const rate = await env.LOGIN_LIMIT.limit({key:schoolId+':'+id});
  if (!rate.success) return rejected('Percobaan login terlalu banyak. Coba lagi dalam satu menit.');

  const entry = await env.DB.prepare(`
    SELECT e.id AS exam_id, e.opens_at, e.closes_at, s.name, s.class_name, s.password_mac
    FROM current_exams c JOIN exams e ON (e.school_id, e.id) = (c.school_id, c.exam_id)
    LEFT JOIN students s ON (s.school_id, s.exam_id, s.id) = (e.school_id, e.id, ?)
    WHERE c.school_id = ?`).bind(id,schoolId).first();
  if (!entry) return rejected('Ujian sedang tidak aktif.');
  const now = Date.now();
  if (now < entry.opens_at) return rejected('Gagal login. Ujian belum dimulai.');
  if (now > entry.closes_at) return rejected('Gagal login. Waktu ujian telah berakhir.');
  const confirmation = await passwordMac(env.PASSWORD_PEPPER,schoolId,entry.exam_id,id,password);
  if (!matchesMac(confirmation,entry.password_mac || '0'.repeat(64))) return rejected('NISN atau password tidak valid.');

  const token = typeof attempt === 'string' && sessionTokenPattern.test(attempt) ? attempt : randomHex(36);
  const hash = await sessionHash(token,schoolId);
  const claim = await env.DB.prepare(`
    INSERT INTO sessions(school_id,exam_id,student_id,token_hash)
    VALUES (?,?,?,?) ON CONFLICT DO NOTHING RETURNING token_hash`).bind(schoolId,entry.exam_id,id,hash).first();
  if (!claim) {
    const existing = await env.DB.prepare(`
      SELECT token_hash, submitted_at FROM sessions WHERE (school_id,exam_id,student_id) = (?,?,?)`
    ).bind(schoolId,entry.exam_id,id).first();
    if (existing?.token_hash !== hash) return rejected('Akun sedang digunakan di perangkat lain.');
    if (existing.submitted_at) return rejected('Anda sudah menyelesaikan ujian ini.');
  }
  return success({data:{nisn:id,nama:escape(entry.name),kelas:escape(entry.class_name),examId:entry.exam_id,sessionToken:token}});
}

async function session(env, schoolId, studentId, token, fields) {
  if (typeof studentId !== 'string' || !studentIdPattern.test(studentId) || typeof token !== 'string' || !sessionTokenPattern.test(token)) return null;
  const hash = await sessionHash(token,schoolId);
  return env.DB.prepare(`SELECT ${fields} FROM sessions s
    JOIN exams e ON (e.school_id,e.id) = (s.school_id,s.exam_id)
    WHERE s.school_id = ? AND s.student_id = ? AND s.token_hash = ?`
  ).bind(schoolId,studentId,hash).first();
}

async function start(env, schoolId, [studentId,token]) {
  const row = await session(env,schoolId,studentId,token,`s.started_at, s.deadline_at, s.token_hash,
    s.submitted_at, s.draft, e.opens_at, e.closes_at, e.duration_ms, e.title, e.questions`);
  if (!row || row.submitted_at) return expired();
  const now = Date.now();
  if (now < row.opens_at) return rejected('Gagal memulai. Ujian belum dimulai.');
  if (!row.started_at && now >= row.closes_at) return rejected('Gagal memulai. Waktu ujian telah berakhir.');
  if (row.deadline_at && now > row.deadline_at+submitGraceMs) return rejected('Waktu ujian telah berakhir.');
  let deadline = row.deadline_at;
  if (!deadline) {
    const started = await env.DB.prepare(`UPDATE sessions SET started_at = ?, deadline_at = ?
      WHERE token_hash = ? AND started_at IS NULL AND submitted_at IS NULL RETURNING deadline_at`
    ).bind(now,Math.min(row.closes_at,now+row.duration_ms),row.token_hash).first();
    deadline = started?.deadline_at || (await env.DB.prepare('SELECT deadline_at FROM sessions WHERE token_hash = ?').bind(row.token_hash).first())?.deadline_at;
  }
  const questions = JSON.parse(row.questions).map(({id,tipe,pertanyaan,opsi,bobot,petunjuk,teks_pendukung}) =>
    ({id,tipe,pertanyaan,opsi,bobot,petunjuk,teks_pendukung}));
  return success({data:{namaUjian:row.title,soal:questions,serverTime:now,deadlineAt:deadline,
    durasiMenit:row.duration_ms/60000,acakSoal:false,answersDraft:row.draft}});
}

function readAnswers(input) {
  if (typeof input !== 'string' || input.length > 200000) return null;
  try {
    const answers = JSON.parse(input);
    return answers && typeof answers === 'object' && !Array.isArray(answers) ? answers : null;
  } catch { return null; }
}

async function save(env, schoolId, [studentId,input,token]) {
  if (!readAnswers(input)) return rejected('Format jawaban tidak valid.');
  const row = await session(env,schoolId,studentId,token,'s.token_hash, s.deadline_at, s.draft, s.last_save_at, s.submitted_at');
  if (!row || row.submitted_at) return expired();
  const now = Date.now();
  if (!row.deadline_at || now > row.deadline_at) return rejected('Waktu ujian telah berakhir.');
  if (row.draft === input) return success();
  if (row.last_save_at && now-row.last_save_at < 60000) return rejected('Jawaban tersimpan di perangkat. Sinkronisasi berikutnya segera dilakukan.');
  const written = await env.DB.prepare(`UPDATE sessions SET draft = ?,last_save_at = ?
    WHERE token_hash = ? AND submitted_at IS NULL AND (last_save_at IS NULL OR last_save_at <= ?)
    RETURNING token_hash`).bind(input,now,row.token_hash,now-60000).first();
  return written ? success() : rejected('Sinkronisasi jawaban sedang berjalan.');
}

async function submit(env, schoolId, [studentId,input,log,order,token]) {
  const answers = readAnswers(input);
  if (!answers) return rejected('Format jawaban tidak valid.');
  if (typeof log !== 'string' || log.length > 20000 || typeof order !== 'string' || order.length > 50000) return rejected('Metadata kiriman tidak valid.');
  const row = await session(env,schoolId,studentId,token,'s.token_hash,s.deadline_at,s.receipt,e.questions,e.closes_at');
  if (!row || Date.now() > row.closes_at+86400000) return expired();
  if (row.receipt) return JSON.parse(row.receipt);
  const now = Date.now();
  if (!row.deadline_at || now > row.deadline_at+submitGraceMs) return rejected('Batas waktu pengiriman telah berakhir.');

  const questions = JSON.parse(row.questions);
  const grade = autoGrade(answers,questions);
  const receipt = success({nilaiAkhir:grade.nilaiAkhir,skorObjektif:grade.skorObjektif,
    butuhKoreksiEsai:grade.butuhKoreksiEsai,totalSoal:questions.length});
  const written = await env.DB.prepare(`UPDATE sessions SET submitted_at = ?,answers = ?,receipt = ?,draft = NULL,
    submission_log = ?,question_order = ?,grading_details = ?
    WHERE token_hash = ? AND submitted_at IS NULL RETURNING receipt`
  ).bind(now,input,JSON.stringify(receipt),log,order,JSON.stringify(grade.detailSkor),row.token_hash).first();
  return JSON.parse(written?.receipt || (await env.DB.prepare('SELECT receipt FROM sessions WHERE token_hash = ?').bind(row.token_hash).first()).receipt);
}

const methods = new Map([['loginSiswa',login],['startUjian',start],['pingSimpanJawaban',save],['submitUjian',submit]]);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const match = /^\/api\/school\/([a-z0-9-]+)$/.exec(url.pathname);
    const schoolId = match && schools.get(match[1]);
    if (!schoolId) return wire({ok:false,error:'Sekolah tidak ditemukan.'},404);
    if (request.method !== 'POST') return wire({ok:false,error:'Gunakan POST.'},405);
    if (request.headers.get('origin') && request.headers.get('origin') !== url.origin) return wire({ok:false,error:'Asal permintaan tidak diizinkan.'},403);
    if (!request.headers.get('content-type')?.startsWith('application/json')) return wire({ok:false,error:'Gunakan JSON.'},415);
    if (Number(request.headers.get('content-length')) > maxBodyBytes) return wire({ok:false,error:'Permintaan terlalu besar.'},413);

    const reader = request.body?.getReader();
    if (!reader) return wire({ok:false,error:'Permintaan tidak valid.'},400);
    const decoder = new TextDecoder();
    let size = 0, text = '';
    let input;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > maxBodyBytes) {
          await reader.cancel();
          return wire({ok:false,error:'Permintaan terlalu besar.'},413);
        }
        text += decoder.decode(chunk.value,{stream:true});
      }
      input = JSON.parse(text+decoder.decode());
    } catch { return wire({ok:false,error:'Permintaan tidak valid.'},400); }
    const run = methods.get(input?.method);
    if (!run || !Array.isArray(input.args) || input.args.length > 5) return wire({ok:false,error:'Operasi tidak tersedia.'},400);
    try {
      if (typeof env.PASSWORD_PEPPER !== 'string' || env.PASSWORD_PEPPER.length < 64) throw Error('Missing pilot secret');
      return wire({ok:true,result:await run(env,schoolId,input.args)});
    } catch {
      console.error('Operasi pilot CBT gagal', {schoolId,method:input.method});
      return wire({ok:false,retryable:true,error:'Server ujian belum bisa memproses permintaan. Coba lagi sebentar.'},503);
    }
  }
};
