import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  requestSchema,
  generateItem,
  checkProgram,
  choiceSettings,
  type Item,
  type Plan,
} from '../services/assessments/jd-generation';
import { scoreChoices, candidatePayload } from '../services/questions/candidate-payload';
import { executeCode } from '../services/execution/judge0';
import { runAgent } from '../ai/gateway';

const mcq = {
  title: 'One',
  statement: 'Which option?',
  options: ['A', 'B', 'C', 'D'],
  answerIndex: 1,
  explanation: 'Reason',
};
const item: Item = {
  type: 'mcq',
  minutes: 2,
  status: 'pending',
  attempts: 0,
  skill: 'Java',
  difficulty: 'medium',
};
const plan: Plan = {
  mode: 'ai',
  role: 'Engineer',
  skills: ['Java'],
  minutes: 2,
  language: 62,
  items: [item],
};
test('rejects invalid budgets, modes and duplicate bank IDs', () => {
  assert(requestSchema.safeParse(plan).success);
  for (const change of [
    { minutes: 1 },
    { mode: 'bank' },
    { items: [{ ...item, bankId: 1 }] },
    {
      mode: 'bank',
      minutes: 4,
      items: [
        { ...item, bankId: 1 },
        { ...item, bankId: 1 },
      ],
    },
  ])
    assert(!requestSchema.safeParse({ ...plan, ...change }).success);
});
test('choice keys score correctly and remain private', () => {
  const settings = choiceSettings(mcq);
  assert.equal(scoreChoices('["1"]', settings), 100);
  assert.equal(scoreChoices('["0"]', settings), 0);
  assert.deepEqual(Object.keys(candidatePayload({ settings }).settings).sort(), [
    'multiple',
    'options',
  ]);
  assert.throws(() => choiceSettings({ ...mcq, options: ['same', 'SAME', 'B', 'C'] }));
});
test('reviewer gets no answer key, disagreement triggers repair', async () => {
  let count = 0;
  const ask = async (name: string, _schema: unknown, _prompt: string, input: any) => {
    if (name === 'jd_mcq') return mcq;
    assert.equal(input.question.answerIndex, undefined);
    assert.equal(input.question.explanation, undefined);
    return { approved: true, answerIndex: count++, reason: 'verified' };
  };
  const row = { ...item };
  await generateItem(row, plan, [], async () => {}, ask as typeof runAgent);
  assert.equal(row.status, 'ready');
  assert.equal(row.attempts, 2);
});
test('failed items are bounded to three repairs', async () => {
  const row = { ...item };
  await generateItem(
    row,
    plan,
    ['One'],
    async () => {},
    (async () => mcq) as unknown as typeof runAgent,
  );
  assert.equal(row.status, 'failed');
  assert.equal(row.attempts, 4);
  assert.equal(row.content, undefined);
});
const program = {
  title: 'Fix',
  statement: 'Task',
  starter: 'bug',
  solution: 'correct',
  tests: ['a', 'b', 'c', 'd'].map((input, i) => ({
    input,
    expectedOutput: 'ok',
    isSample: i === 0,
  })),
};
const exec: typeof executeCode = async ({ sourceCode }) => ({
  status: { id: 3, description: 'ok' },
  stderr: null,
  compile_output: null,
  message: null,
  time: null,
  memory: null,
  stdout: sourceCode === 'bug' ? 'wrong' : 'ok',
});
test('mock mode, bad references and ineffective debug tests fail closed', async () => {
  await assert.rejects(checkProgram(program, 'coding', 71, exec, true), /Live Judge0/);
  await assert.rejects(
    checkProgram({ ...program, solution: 'bug', starter: 'other' }, 'coding', 71, exec, false),
    /Reference failed/,
  );
  await assert.rejects(
    checkProgram({ ...program, starter: 'other' }, 'debugging', 71, exec, false),
    /expose/,
  );
  await checkProgram(program, 'debugging', 71, exec, false);
});
test('SQL verification runs each fixture separately with SQLite', async () => {
  const calls: string[] = [];
  await checkProgram(
    program,
    'sql',
    62,
    async (p) => {
      assert.equal(p.languageId, 82);
      assert.equal(p.stdin, '');
      calls.push(p.sourceCode);
      return exec(p);
    },
    false,
  );
  assert.deepEqual(
    calls,
    program.tests.map((t) => t.input + '\ncorrect'),
  );
});
