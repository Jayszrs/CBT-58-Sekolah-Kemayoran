import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const read = path => fs.readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const frontend = read('frontend/AdminSoalJs.html').match(/<script>([\s\S]*?)<\/script>/)[1];
const question = {
  tipe: 'PG',
  pertanyaan: 'Soal impor',
  opsi: ['Satu', 'Dua'],
  kunci_jawaban: 'Satu',
  bobot: 1
};

function importFixture() {
  const rows = [Array(11).fill('Header'), ['SOAL_LAMA']];
  let maxRows = 52;
  let locked = false;
  const sheet = {
    getLastRow: () => rows.length,
    getMaxRows: () => maxRows,
    insertRowsAfter: (position, count) => {
      assert.ok(locked);
      assert.equal(position, maxRows);
      maxRows += count;
    },
    getRange: (row, col, height = 1, width = 1) => {
      assert.ok(row + height - 1 <= maxRows, 'spreadsheet row capacity must be expanded first');
      return {
        getValue: () => rows[row - 1][col - 1],
        createTextFinder: value => ({
          matchEntireCell: () => ({
            findNext: () => rows.slice(row - 1, row - 1 + height).some(item => item[col - 1] === value)
          })
        }),
        setValues: values => {
          assert.ok(locked);
          assert.equal(row, rows.length + 1);
          assert.equal(width, 11);
          rows.push(...values);
        }
      };
    }
  };
  const context = vm.createContext({
    console,
    getOrCreateSpreadsheet_: () => ({ getSheetByName: name => name === 'Bank_Soal' ? sheet : null }),
    LockService: { getScriptLock: () => ({
      waitLock: () => { locked = true; },
      releaseLock: () => { locked = false; }
    }) },
    SpreadsheetApp: { flush: () => assert.ok(locked) },
    CacheService: { getScriptCache: () => ({ remove() {} }) },
    Utilities: { getUuid: randomUUID },
    verifyAdminCredential_: token => token === 'CENTRAL:fixture'
  });
  for (const path of ['backend/AdminService.js', 'backend/SoalService.js']) {
    vm.runInContext(read(path), context, { filename: path });
  }
  return { context, rows };
}

test('a superadmin imports more than 50 questions at once and the question sheet grows', async () => {
  const { context: backend, rows } = importFixture();
  const questions = Array.from({ length: 151 }, (_, i) => ({ ...question, pertanyaan: 'Soal ' + (i + 1) }));
  const elements = new Map();
  let refreshed = 0;
  const batchSizes = [];
  const front = vm.createContext({
    console,
    document: {
      createElement: () => ({ toDataURL: () => 'data:image/webp' }),
      getElementById: id => {
        if (!elements.has(id)) elements.set(id, { classList: { add() {}, remove() {} } });
        return elements.get(id);
      }
    },
    crypto: { randomUUID },
    AppStore: { user: { role: 'admin', data: { token: 'CENTRAL:fixture' } } },
    api: { call: async (method, token, action, args) => {
      assert.equal(method, 'executeAdminAction');
      batchSizes.push(args.dataArray.length);
      return backend.executeAdminAction(token, action, args);
    } },
    showToast: (message, type) => { assert.equal(type, 'success'); assert.match(message, /151 soal/); },
    questions
  });
  vm.runInContext(frontend, front);
  front.loadBankSoal = () => { refreshed++; };
  await vm.runInContext('parsedImportData = questions; processImportFromFile()', front);
  assert.deepEqual(batchSizes, [50, 50, 50, 1]);
  assert.equal(rows[1][0], 'SOAL_LAMA');
  assert.equal(rows.length, 153);
  assert.equal(rows.at(-1)[2], 'Soal 151');
  assert.equal(refreshed, 1);
});

test('retrying the same batch does not add rows and later errors report their position', () => {
  const { context, rows } = importFixture();
  const batchId = randomUUID();
  const firstResult = context.importSoal_([question, question], batchId, 0);
  const retryResult = context.importSoal_([question, question], batchId, 0);
  assert.equal(firstResult.count, 2);
  assert.equal(retryResult.count, 2);
  assert.equal(rows.length, 4);
  const invalid = context.importSoal_([{ ...question, bobot: -1 }], randomUUID(), 50);
  assert.equal(invalid.success, false);
  assert.match(invalid.message, /Baris import ke-51/);
  assert.equal(rows.length, 4);
});
