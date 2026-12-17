import { GENERIC_STARTERS, MOCK_QUESTIONS, LANGUAGE_NAMES } from '../../database/mock-data';

type Type = 'num' | 'text' | 'bool' | 'nums' | 'words' | 'matrix' | 'raw';
type Signature = [string, Type, ...[string, Type][]];
const signatures = new Map<string, Signature>([
  ['Two Sum', ['twoSum', 'nums', ['nums', 'nums'], ['target', 'num']]],
  ['Fizz Buzz', ['fizzBuzz', 'words', ['n', 'num']]],
  ['Reverse a String', ['reverseString', 'text', ['s', 'text']]],
  ['Valid Parentheses', ['isValid', 'bool', ['s', 'text']]],
  ['Maximum Subarray', ['maxSubArray', 'num', ['nums', 'nums']]],
  ['Climbing Stairs', ['climbStairs', 'num', ['n', 'num']]],
  ['Valid Palindrome', ['isPalindrome', 'bool', ['s', 'text']]],
  [
    'Longest Substring Without Repeating Characters',
    ['lengthOfLongestSubstring', 'num', ['s', 'text']],
  ],
  ['Number of Islands', ['numIslands', 'num', ['grid', 'words']]],
  ['Merge Intervals', ['mergeIntervals', 'matrix', ['intervals', 'matrix']]],
  ['Coin Change', ['coinChange', 'num', ['coins', 'nums'], ['amount', 'num']]],
  ['Kth Largest Element', ['findKthLargest', 'num', ['nums', 'nums'], ['k', 'num']]],
  ['Trapping Rain Water', ['trap', 'num', ['height', 'nums']]],
]);
const fallback: Signature = ['solve', 'raw', ['inputText', 'raw']];
export type Template = { code: string; before: string; after: string; hint: string };
type Definition = {
  title: string;
  questionType: string;
  starterCodes: { languageId: number; code: string }[];
};

function build(language: number, [name, result, ...params]: Signature): Template {
  const names = params.map(([arg]) => arg).join(', ');
  const types: Record<number, Record<Type, string>> = {
    71: {
      num: 'int',
      text: 'str',
      raw: 'str',
      bool: 'bool',
      nums: 'List[int]',
      words: 'List[str]',
      matrix: 'List[List[int]]',
    },
    62: {
      num: 'int',
      text: 'String',
      raw: 'String',
      bool: 'boolean',
      nums: 'int[]',
      words: 'String[]',
      matrix: 'int[][]',
    },
    54: {
      num: 'int',
      text: 'string',
      raw: 'string',
      bool: 'bool',
      nums: 'vector<int>',
      words: 'vector<string>',
      matrix: 'vector<vector<int>>',
    },
    63: {
      num: 'number',
      text: 'string',
      raw: 'string',
      bool: 'boolean',
      nums: 'number[]',
      words: 'string[]',
      matrix: 'number[][]',
    },
  };
  const type = types[language];
  const hint =
    result === 'raw'
      ? 'Return the expected output as a string. inputText contains the complete test input.'
      : 'Return ' + type[result] + '. Input and output are handled for you.';
  const signature = params
    .map(([arg, t]) => (language === 71 ? arg + ': ' + type[t] : type[t] + ' ' + arg))
    .join(', ');
  if (language === 71) {
    const fn = name.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase());
    const args = params
      .map(
        ([, t]) =>
          ({
            num: 'int(input())',
            nums: 'list(map(int,input().split()))',
            text: 'input()',
            raw: 'sys.stdin.read()',
            words: '[input() for _ in range(int(input().split()[0]))]',
            matrix: '[list(map(int,input().split())) for _ in range(int(input()))]',
            bool: '',
          })[t],
      )
      .join(', ');
    const print =
      result === 'matrix'
        ? 'for row in _answer: print(*row)'
        : result === 'words'
          ? 'print(*_answer,sep="\\n")'
          : result === 'nums'
            ? 'print(*_answer)'
            : result === 'bool'
              ? 'print(str(_answer).lower())'
              : 'print(_answer)';
    return {
      hint,
      before: 'import sys\nfrom typing import List\n',
      code:
        'def ' +
        fn +
        '(' +
        signature +
        ') -> ' +
        type[result] +
        ':\n    # TODO: implement this function\n    pass',
      after: '\n_answer = ' + fn + '(' + args + ')\n' + print,
    };
  }
  if (language === 63) {
    const args = params
      .map(
        ([, t], i) =>
          ({
            num: 'Number(lines[' + i + '])',
            nums: 'lines[0].trim().split(/\\s+/).map(Number)',
            text: 'lines[0]',
            raw: 'raw',
            words: 'lines.slice(1,1+parseInt(lines[0]))',
            matrix: 'lines.slice(1,1+Number(lines[0])).map(s=>s.trim().split(/\\s+/).map(Number))',
            bool: '',
          })[t],
      )
      .join(', ');
    const format =
      result === 'matrix'
        ? 'answer.map(a=>a.join(" ")).join("\\n")'
        : result === 'words'
          ? 'answer.join("\\n")'
          : result === 'nums'
            ? 'answer.join(" ")'
            : 'answer';
    return {
      hint,
      before: '',
      code: 'function ' + name + '(' + names + ') {\n    // TODO: implement this function\n}',
      after:
        '\n{\nconst raw=require("fs").readFileSync(0,"utf8"), lines=raw.split(/\\r?\\n/);\nconst answer=' +
        name +
        '(' +
        args +
        ');\nconsole.log(' +
        format +
        ');\n}',
    };
  }
  if (language === 62) {
    const args = params
      .map(
        ([, t]) =>
          ({
            num: 'Integer.parseInt(br.readLine().trim())',
            nums: 'row(br)',
            text: 'br.readLine()',
            raw: 'new String(System.in.readAllBytes(),java.nio.charset.StandardCharsets.UTF_8)',
            words: 'br.lines().skip(1).toArray(String[]::new)',
            matrix: 'br.lines().skip(1).map(s->parse(s)).toArray(int[][]::new)',
            bool: '',
          })[t],
      )
      .join(', ');
    const format =
      result === 'matrix'
        ? 'for(int[] a:answer) printRow(a);'
        : result === 'words'
          ? 'for(String a:answer) System.out.println(a);'
          : result === 'nums'
            ? 'printRow(answer);'
            : 'System.out.print(answer);';
    return {
      hint,
      before: 'import java.util.*;\nimport java.io.*;\npublic class Main {\n',
      code:
        'public static ' +
        type[result] +
        ' ' +
        name +
        '(' +
        signature +
        ') {\n    // TODO: implement this function\n    throw new UnsupportedOperationException();\n}',
      after:
        '\nprivate static int[] parse(String s){return Arrays.stream(s.trim().split("\\\\s+")).mapToInt(Integer::parseInt).toArray();}\nprivate static int[] row(BufferedReader r)throws IOException{return parse(r.readLine());}\nprivate static void printRow(int[] a){for(int i=0;i<a.length;i++)System.out.print((i==0?"":" ")+a[i]);System.out.println();}\npublic static void main(String[] args)throws Exception{\nBufferedReader br=new BufferedReader(new InputStreamReader(System.in));\n' +
        type[result] +
        ' answer=' +
        name +
        '(' +
        args +
        ');\n' +
        format +
        '\n}\n}',
    };
  }
  const read = params
    .map(
      ([arg, t]) =>
        type[t] +
        ' ' +
        arg +
        ';' +
        {
          num: 'cin>>' + arg + ';',
          text: 'getline(cin,' + arg + ');',
          nums:
            'getline(cin,line);{istringstream ls(line);int v;while(ls>>v)' +
            arg +
            '.push_back(v);}',
          raw: arg + '.assign(istreambuf_iterator<char>(cin),{});',
          words: 'int m,n;cin>>m>>n;' + arg + '.resize(m);for(auto &s:' + arg + ')cin>>s;',
          matrix:
            'int n;cin>>n;' +
            arg +
            '.resize(n,vector<int>(2));for(auto &p:' +
            arg +
            ')cin>>p[0]>>p[1];',
          bool: '',
        }[t],
    )
    .join('\n');
  const format =
    result === 'matrix'
      ? 'for(auto &p:answer)cout<<p.at(0)<<" "<<p.at(1)<<"\\n";'
      : result === 'words'
        ? 'for(auto &s:answer)cout<<s<<"\\n";'
        : result === 'nums'
          ? 'for(int v:answer)cout<<v<<" ";'
          : 'cout<<boolalpha<<answer;';
  return {
    hint,
    before: '#include <bits/stdc++.h>\nusing namespace std;\n',
    code:
      type[result] +
      ' ' +
      name +
      '(' +
      signature +
      ') {\n    // TODO: implement this function\n    return {};\n}',
    after:
      '\nint main(){\nstring line;\n' +
      read +
      '\nauto answer=' +
      name +
      '(' +
      names +
      ');\n' +
      format +
      '\n}',
  };
}

// Wizard starters mark the editable body. Keep the surrounding signature editable too.
function splitFunction(source: string, id: number): Template | undefined {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const marker = lines.findIndex((l) => /^\s*(?:#|\/\/) BEGIN CORE LOGIC\s*$/.test(l));
  const declaration =
    id === 71
      ? /^(\s*)def\s+(\w+)\s*\(/
      : id === 63
        ? /^(\s*)(?:async\s+)?function\s+(\w+)\s*\(/
        : /^(\s*)(?:[\w<>,\[\]:*&]+\s+)+(\w+)\s*\([^;]*\)\s*(?:throws\s+[\w., ]+)?\s*\{/;
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(declaration);
    if (!match || match[2] === 'main' || (marker !== -1 && i !== marker - 1)) continue;
    const indent = match[1];
    let end = i + 1;
    if (id === 71) {
      while (
        end < lines.length &&
        (!lines[end].trim() || /^\s/.test(lines[end].slice(indent.length)))
      )
        end++;
    } else if (!lines[i].trimEnd().endsWith('}')) {
      while (end < lines.length && lines[end].trimEnd() !== indent + '}') end++;
      if (end === lines.length) continue;
      end++;
    }
    const before = lines.slice(0, i).join('\n') + (i ? '\n' : '');
    const after = '\n' + lines.slice(end).join('\n');
    if (!new RegExp('\\b' + match[2] + '\\s*\\(').test(before + after)) continue;
    const code = lines
      .slice(i, end)
      .filter((l) => !/^\s*(?:#|\/\/) (?:BEGIN|END) CORE LOGIC\s*$/.test(l))
      .map((l) => (l.startsWith(indent) ? l.slice(indent.length) : l))
      .join('\n')
      .trimEnd();
    if (/\bmain\s*\(|\bclass\s+Main\b/.test(code)) continue;
    return {
      before,
      after,
      code,
      hint: 'Keep the function signature. Input and output are handled for you.',
    };
  }
}

export function functionTemplate(q: Definition, language: number) {
  if (!['coding', 'debugging'].includes(q.questionType) || ![71, 62, 54, 63].includes(language))
    return;
  const source = q.starterCodes.find((s) => s.languageId === language)?.code ?? '';
  if (q.questionType === 'debugging') return splitFunction(source, language);
  const seed = MOCK_QUESTIONS.find((s) => s.title === q.title);
  const signature = signatures.get(q.title);
  if (signature && seed && source === (seed.starterCodes?.[language] ?? GENERIC_STARTERS[language]))
    return build(language, signature);
  return splitFunction(source, language) ?? build(language, fallback);
}

export function visibleStarters(q: Definition, allowed: number[]) {
  if (q.questionType === 'debugging')
    return q.starterCodes
      .filter((s) => !allowed.length || allowed.includes(s.languageId))
      .map((s) => {
        const extracted = functionTemplate(q, s.languageId);
        return extracted ? { ...s, code: extracted.code, hint: extracted.hint } : s;
      });
  if (q.questionType !== 'coding')
    return allowed.length
      ? q.starterCodes.filter((s) => allowed.includes(s.languageId))
      : q.starterCodes;
  const ids = [...new Set([...q.starterCodes.map((s) => s.languageId), 71, 62, 54, 63])];
  return ids
    .filter((id) => [71, 62, 54, 63].includes(id) && (!allowed.length || allowed.includes(id)))
    .map((languageId) => {
      const { code, hint } = functionTemplate(q, languageId)!;
      return {
        languageId,
        languageName: LANGUAGE_NAMES[languageId],
        code,
        hint,
        fallback: !q.starterCodes.some((s) => s.languageId === languageId),
      };
    });
}

export function executionSource(q: Definition | null, language: number, answer: string) {
  if (!q) return answer;
  if (!answer.trim()) return answer;
  const template = functionTemplate(q, language);
  if (!template) return answer;
  // Previously saved complete programs must continue to run.
  const complete =
    language === 62
      ? /\bclass\s+Main\b/
      : language === 54
        ? /\bint\s+main\s*\(/
        : language === 71
          ? /^(?:if\s+__name__|def main\(|[^\s#].*\b(?:input\(|stdin\.read)|print\()/m
          : /^(?:[^\s/].*readFileSync|console\.log\()/m;
  if (complete.test(answer)) return answer;
  return template.before + answer + template.after;
}
