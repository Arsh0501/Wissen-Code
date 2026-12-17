import path from 'node:path';
import AdmZip from 'adm-zip';
import { PDFParse } from 'pdf-parse';

export interface ImportedTestCase {
  input: string;
  expectedOutput: string;
  isSample: boolean;
}

export interface ImportedStarterCode {
  languageId: number;
  languageName: string;
  code: string;
}

export interface ImportedQuestion {
  title: string;
  statement: string;
  difficulty: 'easy' | 'medium' | 'hard';
  questionType: 'coding';
  tags: string[];
  timeLimit: number;
  memoryLimit: number;
  starterCodes: ImportedStarterCode[];
  testCases: ImportedTestCase[];
  sourceFile: string;
}

const LANGUAGE_META: Record<string, { languageId: number; languageName: string }> = {
  python: { languageId: 71, languageName: 'Python' },
  java: { languageId: 62, languageName: 'Java' },
  cpp: { languageId: 54, languageName: 'C++' },
  'c++': { languageId: 54, languageName: 'C++' },
  javascript: { languageId: 63, languageName: 'JavaScript' },
  js: { languageId: 63, languageName: 'JavaScript' },
  sql: { languageId: 82, languageName: 'SQL' },
};

function normalizeDifficulty(raw?: string): 'easy' | 'medium' | 'hard' {
  const val = (raw || '').trim().toLowerCase();
  if (val === 'easy' || val === 'medium' || val === 'hard') return val;
  return 'medium';
}

function parseTags(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(/[,;|]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 20);
}

/** RFC-4180 CSV parser supporting multi-line quoted fields and "" escapes. */
export function parseCsvRows(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' && clean[i + 1] === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => cell.trim() !== ''));
}

export function parseCsvQuestions(text: string, sourceFile: string): ImportedQuestion[] {
  const rows = parseCsvRows(text);
  if (rows.length < 2) return [];

  const headers = rows[0].map((h) => h.trim().toLowerCase());
  const idx = (name: string) => headers.indexOf(name);

  const titleCol = idx('title');
  const stmtCol = idx('problem_statement') !== -1 ? idx('problem_statement') : idx('statement');
  if (titleCol === -1 || stmtCol === -1) {
    throw new Error(`CSV "${sourceFile}" must include "title" and "problem_statement" (or "statement") columns.`);
  }

  const results: ImportedQuestion[] = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const get = (colName: string) => {
      const c = idx(colName);
      return c >= 0 ? (row[c] ?? '') : '';
    };
    const title = (row[titleCol] ?? '').trim();
    if (!title) continue;

    const baseStmt = (row[stmtCol] ?? '').trim();
    const inputFmt = get('input_format').trim();
    const outputFmt = get('output_format').trim();
    const parts = [baseStmt];
    if (inputFmt) parts.push(`**Input:** ${inputFmt}`);
    if (outputFmt) parts.push(`**Output:** ${outputFmt}`);
    const statement = parts.filter(Boolean).join('\n\n');

    const testCases: ImportedTestCase[] = [];
    for (let i = 1; i <= 50; i++) {
      const sInCol = idx(`sample_${i}_input`);
      const sOutCol = idx(`sample_${i}_output`);
      if (sInCol >= 0 && sOutCol >= 0 && (row[sInCol] !== undefined || row[sOutCol] !== undefined)) {
        if (row[sInCol] !== '' || row[sOutCol] !== '') {
          testCases.push({ input: row[sInCol] ?? '', expectedOutput: row[sOutCol] ?? '', isSample: true });
        }
      }
      const hInCol = idx(`hidden_${i}_input`);
      const hOutCol = idx(`hidden_${i}_output`);
      if (hInCol >= 0 && hOutCol >= 0 && (row[hInCol] !== undefined || row[hOutCol] !== undefined)) {
        if (row[hInCol] !== '' || row[hOutCol] !== '') {
          testCases.push({ input: row[hInCol] ?? '', expectedOutput: row[hOutCol] ?? '', isSample: false });
        }
      }
    }

    const starterCodes: ImportedStarterCode[] = [];
    for (const [langKey, meta] of Object.entries(LANGUAGE_META)) {
      const col = idx(`starter_code_${langKey}`);
      if (col >= 0 && (row[col] ?? '').trim()) {
        starterCodes.push({ ...meta, code: row[col].trimEnd() });
      }
    }

    const timeLimit = Number(get('cpu_time_limit_seconds') || get('time_limit')) || 2;
    const memoryLimit = Number(get('memory_limit_kb') || get('memory_limit')) || 256000;

    results.push({
      title,
      statement,
      difficulty: normalizeDifficulty(get('difficulty')),
      questionType: 'coding',
      tags: parseTags(get('tags')),
      timeLimit: Math.min(20, Math.max(0.1, timeLimit)),
      memoryLimit: Math.min(512000, Math.max(16000, Math.round(memoryLimit))),
      starterCodes,
      testCases,
      sourceFile,
    });
  }
  return results;
}

function extractFencedBlocks(section: string): Array<{ label: string; code: string }> {
  const blocks: Array<{ label: string; code: string }> = [];
  const re = /(?:^|\n)\*\*([^*]+):\*\*\s*\r?\n```[^\n]*\r?\n([\s\S]*?)```/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(section)) !== null) {
    blocks.push({ label: m[1].trim().toLowerCase(), code: m[2].replace(/\r?\n$/, '') });
  }
  return blocks;
}

export function parseMarkdownQuestions(text: string, sourceFile: string): ImportedQuestion[] {
  const normalized = text.replace(/\r\n/g, '\n').replace(/^\uFEFF/, '');
  // Split on top-level "# Title" headings
  const chunks = normalized.split(/(?=^#\s+[^\n]+)/m).filter((c) => /^#\s+/.test(c.trim()));
  const results: ImportedQuestion[] = [];

  for (const chunk of chunks) {
    const titleMatch = chunk.match(/^#\s+(.+)/);
    if (!titleMatch) continue;
    const title = titleMatch[1].trim();

    const diffMatch = chunk.match(/\*\*Difficulty:\*\*\s*(.+)/i);
    const tagsMatch = chunk.match(/\*\*Tags:\*\*\s*(.+)/i);
    const timeMatch = chunk.match(/\*\*CPU Time Limit(?:\s*\([^)]*\))?:\*\*\s*([\d.]+)/i);
    const memMatch = chunk.match(/\*\*Memory Limit(?:\s*\([^)]*\))?:\*\*\s*(\d+)/i);

    const stmtMatch = chunk.match(/##\s+Problem Statement\s*\n([\s\S]*?)(?=\n##\s+|$)/i);
    const statement = (stmtMatch ? stmtMatch[1] : chunk)
      .replace(/^#\s+.+\n?/, '')
      .trim();

    const testCases: ImportedTestCase[] = [];
    const sampleSec = chunk.match(/##\s+Sample Test Cases\s*\n([\s\S]*?)(?=\n##\s+|$)/i)?.[1] || '';
    for (const sub of sampleSec.split(/(?=^###\s+)/m)) {
      const blocks = extractFencedBlocks(sub);
      const inp = blocks.find((b) => b.label.includes('input'));
      const out = blocks.find((b) => b.label.includes('output'));
      if (inp && out) testCases.push({ input: inp.code, expectedOutput: out.code, isSample: true });
    }

    const hiddenSec = chunk.match(/##\s+Hidden Test Cases\s*\n([\s\S]*?)(?=\n##\s+|$)/i)?.[1] || '';
    for (const sub of hiddenSec.split(/(?=^###\s+)/m)) {
      const blocks = extractFencedBlocks(sub);
      const inp = blocks.find((b) => b.label.includes('input'));
      const out = blocks.find((b) => b.label.includes('output'));
      if (inp && out) testCases.push({ input: inp.code, expectedOutput: out.code, isSample: false });
    }

    const starterCodes: ImportedStarterCode[] = [];
    const starterSec = chunk.match(/##\s+Starter Code\s*\n([\s\S]*?)(?=\n---\s*$|\n#\s+|$)/i)?.[1] || '';
    for (const sub of starterSec.split(/(?=^###\s+)/m)) {
      const langHeader = sub.match(/^###\s+([^\n]+)/)?.[1]?.trim().toLowerCase();
      const codeMatch = sub.match(/```([^\n]*)\n([\s\S]*?)```/);
      const langKey = langHeader || codeMatch?.[1]?.trim().toLowerCase();
      if (langKey && codeMatch && LANGUAGE_META[langKey]) {
        starterCodes.push({ ...LANGUAGE_META[langKey], code: codeMatch[2].replace(/\r?\n$/, '') });
      }
    }

    if (!statement && testCases.length === 0) continue;

    results.push({
      title,
      statement: statement || title,
      difficulty: normalizeDifficulty(diffMatch?.[1]),
      questionType: 'coding',
      tags: parseTags(tagsMatch?.[1]),
      timeLimit: Math.min(20, Math.max(0.1, Number(timeMatch?.[1]) || 2)),
      memoryLimit: Math.min(512000, Math.max(16000, Number(memMatch?.[1]) || 256000)),
      starterCodes,
      testCases,
      sourceFile,
    });
  }

  // Fallback for plain .txt single-question files without "# Title" heading
  if (results.length === 0 && normalized.trim().length > 20) {
    const firstLine = normalized.trim().split('\n')[0].replace(/^[#\d.\s]+/, '').trim();
    if (firstLine) {
      results.push({
        title: firstLine.slice(0, 150),
        statement: normalized.trim(),
        difficulty: 'medium',
        questionType: 'coding',
        tags: [],
        timeLimit: 2,
        memoryLimit: 256000,
        starterCodes: [],
        testCases: [],
        sourceFile,
      });
    }
  }

  return results;
}

function cleanPdfText(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/^--\s*\d+\s*of\s*\d+\s*--$/gm, '')
    .replace(/^.*Page\s+\d+\s*$/gm, '')
    .replace(/\n{3,}/g, '\n\n');
}

function parsePdfTestCases(section: string, isSample: boolean): ImportedTestCase[] {
  const cases: ImportedTestCase[] = [];
  const label = isSample ? 'Sample' : 'Hidden';
  const headerRe = new RegExp(
    `(${label}\\s+\\d+\\s*-\\s*Input)\\s+(${label}\\s+\\d+\\s*-\\s*Output)\\s*\\n([\\s\\S]*?)(?=\\n${label}\\s+\\d+\\s*-\\s*Input|\\nHidden Test Cases|\\nStarter Code|$)`,
    'gi',
  );
  let m: RegExpExecArray | null;
  while ((m = headerRe.exec(section)) !== null) {
    const body = m[3].trim();
    const lines = body.split('\n').map((l) => l.trimEnd());
    if (lines.length === 0) continue;

    // Handle single-line pair like "() true" or "(empty) true"
    if (lines.length === 1) {
      const parts = lines[0].trim().split(/\s{2,}|\t/);
      if (parts.length >= 2) {
        const inp = parts.slice(0, -1).join(' ') === '(empty)' ? '' : parts.slice(0, -1).join(' ');
        cases.push({ input: inp, expectedOutput: parts[parts.length - 1], isSample });
        continue;
      }
      const sp = lines[0].trim().split(/\s+/);
      if (sp.length === 2) {
        cases.push({ input: sp[0] === '(empty)' ? '' : sp[0], expectedOutput: sp[1], isSample });
        continue;
      }
    }

    // Multi-line table cell: input lines followed by output lines (last line or trailing block)
    const cleanLines = lines.map((l) => (l.trim() === '(empty)' ? '' : l));
    const expectedOutput = cleanLines[cleanLines.length - 1].trim();
    const input = cleanLines.slice(0, -1).join('\n').trim();
    cases.push({ input, expectedOutput, isSample });
  }
  return cases;
}

export async function parsePdfQuestions(buffer: Buffer, sourceFile: string): Promise<ImportedQuestion[]> {
  const parser = new PDFParse({ data: buffer });
  let rawText = '';
  try {
    const out = await parser.getText();
    rawText = out.text || '';
  } finally {
    await parser.destroy().catch(() => {});
  }

  const text = cleanPdfText(rawText);
  // Split at numbered headings that are followed shortly by "Difficulty"
  const headingMatches = [...text.matchAll(/^(\d+)\.\s+([^\n]+)\n(?=[\s\S]{0,160}Difficulty)/gm)];
  if (headingMatches.length === 0) {
    return parseMarkdownQuestions(text, sourceFile);
  }

  const results: ImportedQuestion[] = [];
  for (let i = 0; i < headingMatches.length; i++) {
    const start = headingMatches[i].index!;
    const end = i + 1 < headingMatches.length ? headingMatches[i + 1].index! : text.length;
    const block = text.slice(start, end);
    const title = headingMatches[i][2].trim();

    const metaLine = block.match(/^(Easy|Medium|Hard)\s+([^\n]+?)\s+(\d+(?:\.\d+)?)\s+(\d+)/im);
    const difficulty = normalizeDifficulty(metaLine?.[1]);
    const tags = parseTags(metaLine?.[2]);
    const timeLimit = Number(metaLine?.[3]) || 2;
    const memoryLimit = Number(metaLine?.[4]) || 256000;

    const stmtMatch = block.match(/Problem Statement\s*\n([\s\S]*?)(?=\nExample\b|\nSample Test Cases\b|$)/i);
    const statement = (stmtMatch?.[1] || '').trim() || title;

    const sampleSec = block.match(/Sample Test Cases\s*\n([\s\S]*?)(?=\nHidden Test Cases\b|\nStarter Code\b|$)/i)?.[1] || '';
    const hiddenSec = block.match(/Hidden Test Cases\s*\n([\s\S]*?)(?=\nStarter Code\b|$)/i)?.[1] || '';
    const testCases = [...parsePdfTestCases(sampleSec, true), ...parsePdfTestCases(hiddenSec, false)];

    const starterCodes: ImportedStarterCode[] = [];
    const starterMatch = block.match(/Starter Code\s*-\s*([A-Za-z+#]+)\s*\n([\s\S]*)$/i);
    if (starterMatch) {
      const langKey = starterMatch[1].trim().toLowerCase();
      const code = starterMatch[2].trim();
      if (LANGUAGE_META[langKey] && code) {
        starterCodes.push({ ...LANGUAGE_META[langKey], code });
      }
    }

    results.push({
      title,
      statement,
      difficulty,
      questionType: 'coding',
      tags,
      timeLimit: Math.min(20, Math.max(0.1, timeLimit)),
      memoryLimit: Math.min(512000, Math.max(16000, memoryLimit)),
      starterCodes,
      testCases,
      sourceFile,
    });
  }
  return results;
}

export async function parseQuestionFiles(
  files: Array<{ originalname: string; buffer: Buffer }>,
): Promise<{ questions: ImportedQuestion[]; warnings: string[]; fileCount: number }> {
  const expanded: Array<{ name: string; buffer: Buffer }> = [];
  const warnings: string[] = [];

  for (const file of files) {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ext === '.zip') {
      const zip = new AdmZip(file.buffer);
      for (const entry of zip.getEntries()) {
        if (entry.isDirectory) continue;
        const base = path.basename(entry.entryName);
        if (base.startsWith('.') || entry.entryName.includes('__MACOSX')) continue;
        const entryExt = path.extname(base).toLowerCase();
        if (['.csv', '.md', '.markdown', '.txt', '.pdf'].includes(entryExt)) {
          expanded.push({ name: base, buffer: entry.getData() });
        } else {
          warnings.push(`Skipped unsupported file in ${file.originalname}: ${base}`);
        }
      }
    } else if (['.csv', '.md', '.markdown', '.txt', '.pdf'].includes(ext)) {
      expanded.push({ name: path.basename(file.originalname), buffer: file.buffer });
    } else {
      warnings.push(`Skipped unsupported file: ${file.originalname}`);
    }
  }

  const allQuestions: ImportedQuestion[] = [];
  const seenTitles = new Set<string>();

  for (const item of expanded) {
    const ext = path.extname(item.name).toLowerCase();
    try {
      let parsed: ImportedQuestion[] = [];
      if (ext === '.csv') {
        parsed = parseCsvQuestions(item.buffer.toString('utf8'), item.name);
      } else if (ext === '.pdf') {
        parsed = await parsePdfQuestions(item.buffer, item.name);
      } else {
        parsed = parseMarkdownQuestions(item.buffer.toString('utf8'), item.name);
      }
      if (parsed.length === 0) {
        warnings.push(`No questions detected in ${item.name}`);
      }
      for (const q of parsed) {
        const key = q.title.toLowerCase();
        if (seenTitles.has(key)) continue;
        seenTitles.add(key);
        allQuestions.push(q);
      }
    } catch (err: any) {
      warnings.push(`Failed to parse ${item.name}: ${err?.message || 'Unknown error'}`);
    }
  }

  return { questions: allQuestions, warnings, fileCount: expanded.length };
}
