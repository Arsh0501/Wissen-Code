import assert from 'node:assert/strict';
import test from 'node:test';
import { GENERIC_STARTERS, MOCK_QUESTIONS } from '../database/mock-data';
import { executionSource, visibleStarters } from '../services/questions/function-starter';

test('all seeded coding questions return functions only in all four languages', () => {
  for (const q of MOCK_QUESTIONS) {
    const def = {
      title: q.title,
      questionType: 'coding',
      starterCodes: Object.entries({ ...GENERIC_STARTERS, ...q.starterCodes }).map(
        ([id, code]) => ({ languageId: Number(id), code }),
      ),
    };
    const visible = visibleStarters(def, []);
    assert.equal(visible.length, 4);
    for (const starter of visible) {
      assert.doesNotMatch(
        starter.code,
        /class Main|main\s*\(|System\.in|readFileSync|stdin|input\(|cout|print\(|solve\(/,
      );
      assert.match(starter.code, /TODO/);
      assert.ok(!('before' in starter) && !('after' in starter));
      assert.ok(executionSource(def, starter.languageId, starter.code).includes(starter.code));
    }
    assert.equal(visibleStarters(def, [62]).length, 1);
  }
});
const samples = [
  [
    71,
    'import sys\ndef square(n):\n    # BEGIN CORE LOGIC\n    pass\n    # END CORE LOGIC\nprint(square(int(input())))',
    'def square(n):\n    return n*n',
    'print(square',
  ],
  [
    62,
    'public class Main {\n    static int square(int n) {\n        // BEGIN CORE LOGIC\n        return 0;\n        // END CORE LOGIC\n    }\n    public static void main(String[] args){System.out.println(square(2));}\n}',
    'static int square(int n){return n*n;}',
    'void main',
  ],
  [
    54,
    '#include <iostream>\nint square(int n) {\n    // BEGIN CORE LOGIC\n    return 0;\n    // END CORE LOGIC\n}\nint main(){std::cout<<square(2);}',
    'int square(int n){return n*n;}',
    'int main',
  ],
  [
    63,
    'function square(n) {\n  // BEGIN CORE LOGIC\n  return 0;\n  // END CORE LOGIC\n}\nconsole.log(square(2));',
    'function square(n){return n*n;}',
    'console.log',
  ],
] as const;
for (const [languageId, code, answer, driver] of samples)
  test('keeps the original driver server-side for ' + languageId, () => {
    const q = { title: 'Square', questionType: 'coding', starterCodes: [{ languageId, code }] };
    const visible = visibleStarters(q, [languageId])[0];
    assert.match(visible.code, /square\(/);
    assert.doesNotMatch(visible.code, /CORE LOGIC|main|console\.log|print\(/);
    const result = executionSource(q, languageId, answer);
    assert.ok(result.includes(driver) && result.includes(answer));
    assert.doesNotMatch(result, /CORE LOGIC/);
    assert.equal(executionSource(q, languageId, code), code);
  });
test('main-only and empty starters receive a string function contract, SQL is unchanged', () => {
  for (const languageId of [62, 71, 54, 63]) {
    const q = {
      title: 'New',
      questionType: 'coding',
      starterCodes: [{ languageId, code: GENERIC_STARTERS[languageId] }],
    };
    const s = visibleStarters(q, [languageId])[0];
    assert.match(s.code, /solve\(.*inputText/);
    assert.doesNotMatch(s.code, /main\(/);
    assert.equal(executionSource(q, languageId, ''), '');
  }
  const sql = {
    title: 'SQL',
    questionType: 'sql',
    starterCodes: [{ languageId: 82, code: 'SELECT 1;' }],
  };
  assert.deepEqual(visibleStarters(sql, []), sql.starterCodes);
  assert.equal(executionSource(sql, 82, 'SELECT 1;'), 'SELECT 1;');
});
