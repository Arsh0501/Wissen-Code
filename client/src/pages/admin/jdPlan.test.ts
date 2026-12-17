import { expect, it } from 'vitest';
import type { Question } from '../../types';
import { buildPlan, propose } from './jdPlan';
const question = (id: number, title: string, questionType: string, count = 1) =>
  ({
    id,
    title,
    questionType,
    tags: '[]',
    difficulty: 'medium',
    _count: { testCases: count },
  }) as Question;
it('matches distinct skills without treating JavaScript as Java or counting duplicates', () => {
  const plan = buildPlan(
    [
      question(1, 'JavaScript', 'mcq'),
      question(2, 'Java streams', 'coding'),
      question(3, 'SQL joins', 'sql'),
    ],
    'Java, SQL,java, Kafka',
    30,
  );
  expect(plan.selected.map((i) => i.q.id)).toEqual([2, 3]);
  expect(plan.missing).toEqual(['kafka']);
  expect(plan.used).toBe(30);
});
it('excludes untested code and respects the time budget', () => {
  const plan = buildPlan(
    [question(1, 'Java', 'coding', 0), question(2, 'Java', 'mcq', 0), question(3, 'SQL', 'sql')],
    'java,sql',
    5,
  );
  expect(plan.selected.map((i) => i.q.id)).toEqual([2]);
  expect(plan.missing).toEqual(['sql']);
});

it('uses Java starter support without claiming expertise in Java', () => {
  const bank = [{ ...question(9, 'Two Sum', 'coding'), languageIds: [62, 63] }];
  const items = propose(bank, 'java, spring boot, sql', 60, 'hybrid', 62, 'medium');
  expect(items[0]).toMatchObject({ bankId: 9, compatible: true });
  expect(items.some((i) => i.skill === 'java' && !i.compatible)).toBe(true);
  expect(items.some((i) => i.skill === 'spring boot')).toBe(true);
  expect(items.some((i) => i.type === 'sql')).toBe(true);
  expect(items.reduce((a, i) => a + i.minutes, 0)).toBeLessThanOrEqual(60);
  expect(propose(bank, 'java', 60, 'bank', 62, 'easy')).toHaveLength(1);
  expect(propose(bank, 'java', 60, 'ai', 62, 'easy').every((i) => !i.bankId)).toBe(true);
});
it('builds a plan even if no existing question matches', () => {
  const items = propose([], 'angular, css3', 10, 'hybrid', 63, 'medium');
  expect(items.length).toBe(5);
  expect(items.every((i) => i.type === 'mcq')).toBe(true);
});
