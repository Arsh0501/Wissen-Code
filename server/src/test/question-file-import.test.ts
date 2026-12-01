import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import AdmZip from 'adm-zip';
import {
  parseCsvQuestions,
  parseMarkdownQuestions,
  parseQuestionFiles,
} from '../services/questions/question-file-import';

describe('question-file-import', () => {
  it('parses CSV questions with multi-line cells, sample/hidden tests, and Java starter code', () => {
    const csv = [
      'title,difficulty,tags,cpu_time_limit_seconds,memory_limit_kb,problem_statement,input_format,output_format,sample_1_input,sample_1_output,hidden_1_input,hidden_1_output,starter_code_java',
      '"Two Sum",Easy,"arrays;hash-map",2,262144,"Given an array of integers nums and an integer target.","Line 1: n\nLine 2: nums","Indices of two numbers","4\n2 7 11 15\n9","0 1","3\n3 2 4\n6","1 2","import java.util.*;\npublic class Main {\n  public static void main(String[] args) {}\n}"',
    ].join('\n');

    const questions = parseCsvQuestions(csv, 'questions.csv');
    assert.equal(questions.length, 1);
    const q = questions[0];
    assert.equal(q.title, 'Two Sum');
    assert.equal(q.difficulty, 'easy');
    assert.deepEqual(q.tags, ['arrays', 'hash-map']);
    assert.equal(q.timeLimit, 2);
    assert.equal(q.memoryLimit, 262144);
    assert.match(q.statement, /\*\*Input:\*\*/);
    assert.equal(q.testCases.length, 2);
    assert.equal(q.testCases[0].isSample, true);
    assert.equal(q.testCases[1].isSample, false);
    assert.equal(q.starterCodes.length, 1);
    assert.equal(q.starterCodes[0].languageId, 62);
    assert.equal(q.starterCodes[0].languageName, 'Java');
  });

  it('parses Markdown and TXT questions with sample/hidden test cases and starter code', () => {
    const md = `# 1. Valid Parentheses

**Difficulty:** Medium
**Tags:** stack, strings
**Time Limit:** 2s | **Memory Limit:** 256 MB

## Problem Statement
Determine if the input string has valid parentheses.

## Sample Test Cases
### Sample 1
**Input:**
\`\`\`
()[]{}
\`\`\`
**Output:**
\`\`\`
true
\`\`\`

## Hidden Test Cases
### Hidden 1
**Input:**
\`\`\`
([)]
\`\`\`
**Output:**
\`\`\`
false
\`\`\`

## Starter Code
\`\`\`java
public class Main {
  public static void main(String[] args) {}
}
\`\`\`
`;

    const questions = parseMarkdownQuestions(md, 'valid_parens.md');
    assert.equal(questions.length, 1);
    const q = questions[0];
    assert.equal(q.title, '1. Valid Parentheses');
    assert.equal(q.difficulty, 'medium');
    assert.deepEqual(q.tags, ['stack', 'strings']);
    assert.equal(q.testCases.length, 2);
    assert.equal(q.testCases[0].isSample, true);
    assert.equal(q.testCases[0].expectedOutput, 'true');
    assert.equal(q.testCases[1].isSample, false);
    assert.equal(q.testCases[1].expectedOutput, 'false');
    assert.equal(q.starterCodes.length, 1);
    assert.equal(q.starterCodes[0].languageId, 62);
  });

  it('extracts multiple files from a .zip archive and ignores __MACOSX / unsupported entries', async () => {
    const zip = new AdmZip();
    zip.addFile(
      'folder/q1.md',
      Buffer.from(
        '# Reverse String\n**Difficulty:** Easy\n\n## Problem Statement\nReverse it.\n\n## Sample Test Cases\n### Sample 1\n**Input:**\n```\nabc\n```\n**Output:**\n```\ncba\n```\n',
        'utf-8',
      ),
    );
    zip.addFile(
      'q2.txt',
      Buffer.from(
        '# Sum Two\n**Difficulty:** Hard\n\n## Problem Statement\nAdd two numbers.\n\n## Sample Test Cases\n### Sample 1\n**Input:**\n```\n1 2\n```\n**Output:**\n```\n3\n```\n',
        'utf-8',
      ),
    );
    zip.addFile('__MACOSX/._q1.md', Buffer.from('garbage'));
    zip.addFile('notes.png', Buffer.from('binary'));

    const result = await parseQuestionFiles([
      { originalname: 'bundle.zip', buffer: zip.toBuffer() },
    ]);

    assert.equal(result.fileCount, 2);
    assert.equal(result.questions.length, 2);
    assert.equal(result.questions[0].title, 'Reverse String');
    assert.equal(result.questions[0].sourceFile, 'q1.md');
    assert.equal(result.questions[1].title, 'Sum Two');
    assert.equal(result.questions[1].difficulty, 'hard');
    assert.ok(result.warnings.some((w) => w.includes('notes.png')));
  });
});
