import type { Question } from '../../types';

export function buildPlan(bank: Question[], input: string, minutes: number) {
  const skills = [
    ...new Set(
      input
        .toLowerCase()
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  const missing = new Set(skills);
  let remaining = minutes;
  const choices = bank.flatMap((q) => {
    const type = q.questionType ?? 'coding';
    if (
      !['coding', 'debugging', 'mcq', 'sql'].includes(type) ||
      (type !== 'mcq' && (q._count?.testCases ?? q.testCases?.length) === 0)
    )
      return [];
    let tags: string[] = [];
    try {
      const parsed = JSON.parse(q.tags);
      if (Array.isArray(parsed)) tags = parsed.map(String);
    } catch {
      /* legacy tags */
    }
    const terms = [q.title, ...tags].map(
      (t) => ' ' + t.toLowerCase().replace(/[^a-z0-9+#.]+/g, ' ') + ' ',
    );
    const hits = skills.filter((s) => terms.some((t) => t.includes(' ' + s + ' ')));
    if (type === 'sql' && skills.includes('sql') && !hits.includes('sql')) hits.push('sql');
    const compatible =
      type === 'coding' || type === 'debugging'
        ? skills.filter((s) => q.languageIds?.includes(languages[s]) && !hits.includes(s))
        : [];
    const time =
      type === 'mcq'
        ? 2
        : type === 'sql'
          ? 10
          : type === 'debugging'
            ? 15
            : { easy: 10, medium: 20, hard: 30 }[q.difficulty];
    return hits.length || compatible.length ? [{ q, type, time, hits, compatible }] : [];
  });
  const selected: typeof choices = [];
  const score = (item: (typeof choices)[number]) =>
    200 * Number(item.hits.length > 0) +
    item.hits.filter((h) => missing.has(h)).length * 100 +
    item.hits.length +
    Number(!selected.some((i) => i.type === item.type)) * 5;
  while (selected.length < 20) {
    const next = choices
      .filter((c) => c.time <= remaining && !selected.includes(c))
      .sort((a, b) => score(b) - score(a) || a.q.id - b.q.id)[0];
    if (!next) break;
    selected.push(next);
    remaining -= next.time;
    next.hits.forEach((h) => missing.delete(h));
  }
  return { selected, skills, missing: [...missing], used: minutes - remaining };
}

export const languages: Record<string, number> = {
  java: 62,
  python: 71,
  'c++': 54,
  javascript: 63,
};
export type Mode = 'hybrid' | 'bank' | 'ai';
export type Format = 'coding' | 'debugging' | 'mcq' | 'sql';
export type Slot = {
  type: Format;
  skill: string;
  difficulty: Question['difficulty'];
  minutes: number;
  bankId?: number;
  compatible?: boolean;
};
export function propose(
  bank: Question[],
  input: string,
  minutes: number,
  mode: Mode,
  language: number,
  difficulty: Question['difficulty'],
) {
  const { skills, selected } = buildPlan(bank, input, minutes);
  const items: Slot[] = [];
  let left = minutes;
  const remaining = new Set(skills);
  const add = (item: Slot) => {
    if (item.minutes > left || items.length >= 20) return false;
    items.push(item);
    left -= item.minutes;
    if (!item.compatible) remaining.delete(item.skill);
    return true;
  };
  if (!skills.length || !Number.isInteger(minutes) || minutes < 1 || minutes > 600) return items;
  if (mode !== 'ai') {
    for (const match of selected) {
      const { q, type, time, hits, compatible } = match;
      const skill =
        hits.find((h) => remaining.has(h)) ??
        hits[0] ??
        compatible.find((s) => languages[s] === language);
      if (!skill) continue;
      if (
        mode === 'hybrid' &&
        ((!hits.length &&
          (items.some((i) => i.type === 'coding') ||
            left - time < Math.min(10, skills.length * 2))) ||
          (hits.length && !remaining.has(skill)))
      )
        continue;
      add({
        type: type as Format,
        skill,
        difficulty: q.difficulty,
        minutes: time,
        bankId: q.id,
        compatible: !hits.length,
      });
    }
  }
  if (mode === 'bank') return items;
  const primary = skills.find((s) => languages[s] === language) ?? skills[0];
  const fill = (type: Format, skill: string, time: number) =>
    add({ type, skill, difficulty, minutes: time });
  if (remaining.has('sql') && left >= 10) fill('sql', 'sql', 10);
  if (left >= 20 && !items.some((i) => i.type === 'coding') && languages[primary])
    fill('coding', primary, 20);
  if (
    left >= 20 &&
    languages[primary] &&
    !items.some((i) => i.type === 'debugging') &&
    left - 15 >= remaining.size * 2
  )
    fill('debugging', primary, 15);
  for (const skill of remaining) if (left >= 2) fill('mcq', skill, 2);
  let index = 0;
  while (left >= 2 && items.length < 20) {
    if (left >= 20 && languages[primary]) fill('coding', primary, 20);
    else if (left >= 15 && languages[primary]) fill('debugging', primary, 15);
    else fill('mcq', skills[index++ % skills.length], 2);
  }
  if (left === 1 && items.length > 0) items[items.length - 1].minutes++;
  return items;
}
