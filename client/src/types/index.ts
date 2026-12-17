// TypeScript interfaces matching the Prisma schema

export interface Question {
  languageIds?: number[];
  id: number;
  title: string;
  statement: string;
  questionType?: 'coding' | 'debugging' | 'mcq' | 'sql' | 'written' | 'project';
  settings?: {
    options?: { id: string; text: string }[];
    correctOptionIds?: string[];
    multiple?: boolean;
    explanation?: string;
    rubric?: string;
    sqlSchema?: string;
    files?: { path: string; content: string }[];
  };
  difficulty: 'easy' | 'medium' | 'hard';
  tags: string; // JSON string
  timeLimit: number;
  memoryLimit: number;
  createdAt: string;
  updatedAt: string;
  starterCodes?: StarterCode[];
  testCases?: TestCase[];
  _count?: {
    testCases: number;
    starterCodes: number;
    assessments?: number;
  };
}

export interface StarterCode {
  fallback?: boolean;
  hint?: string;
  id: number;
  questionId: number;
  languageId: number;
  languageName: string;
  code: string;
}

export interface TestCase {
  id: number;
  questionId: number;
  input: string;
  expectedOutput: string;
  isSample: boolean;
}

export type AssessmentStatus = 'draft' | 'published' | 'archived';
// 'open' | 'upcoming' | 'closed' apply to published assessments
export type Availability = 'open' | 'upcoming' | 'closed' | 'draft' | 'archived';

export interface AssessmentStats {
  candidatesStarted: number;
  candidatesCompleted: number;
  inProgress: number;
  averageScore: number | null;
  passRate: number | null;
  highestScore: number | null;
}

export interface CandidateSummary {
  candidateUserId?: number | null;
  sessionId?: number | null;
  isProvisional?: boolean;
  name: string;
  status: 'in-progress' | 'completed';
  startedAt: string | null;
  submittedAt: string | null;
  totalQuestions: number;
  attemptedQuestions: number;
  marksObtained: number;
  totalMarks: number;
  overallScore: number;
  passed: boolean;
}

export interface Assessment {
  questionsLocked?: boolean;
  questionCount?: number;
  difficulty?: 'mixed' | 'easy' | 'medium' | 'hard';
  questionTypes?: string;
  topics?: string;
  requiredSkills?: string;
  allowedEmails?: string;
  allowedDomains?: string;
  maxAttempts?: number;
  attemptsUsed?: number;
  canRetake?: boolean;
  candidateCount?: number;

  id: number;
  name: string;
  description: string;
  instructions: string;
  timeLimitMinutes: number;
  passingScore: number;
  status: AssessmentStatus;
  startAt: string | null;
  endAt: string | null;
  recordReplay?: boolean;
  shuffleQuestions: boolean;
  allowedLanguages: string; // JSON array of language IDs; empty = all
  showResults: boolean;
  createdAt: string;
  updatedAt: string;
  questions: AssessmentQuestion[];
  availability?: Availability;
  stats?: AssessmentStats;
  candidates?: CandidateSummary[];
  // Candidate listing only
  candidateStatus?: 'not-started' | 'in-progress' | 'completed';
  startedAt?: string | null;
  finishedAt?: string | null;
  remainingSeconds?: number | null; // time left on an in-progress attempt
  // Candidate's own result; null when not finished, nothing submitted, or results are hidden by the admin
  result?: {
    percentage: number;
    passed: boolean;
    marksObtained: number;
    totalMarks: number;
    timeTakenSeconds: number | null;
  } | null;
  _count?: {
    questions: number;
  };
}

export interface AssessmentQuestion {
  id: number;
  assessmentId: number;
  questionId: number;
  orderIndex: number;
  marks: number;
  question: Question;
}

export interface UploadedAssessmentQuestion {
  tempId: number;
  title: string;
  statement: string;
  difficulty: 'easy' | 'medium' | 'hard';
  questionType: 'coding';
  tags: string[];
  timeLimit: number;
  memoryLimit: number;
  starterCodes: { languageId: number; languageName: string; code: string }[];
  testCases: { input: string; expectedOutput: string; isSample: boolean }[];
  sourceFile?: string;
}

// Payload for creating/updating an assessment
export interface AssessmentInput {
  questionCount?: number;
  difficulty?: 'mixed' | 'easy' | 'medium' | 'hard';
  questionTypes?: string[];
  topics?: string[];
  requiredSkills?: string[];
  allowedEmails?: string[];
  allowedDomains?: string[];
  maxAttempts?: number;

  name: string;
  description: string;
  instructions: string;
  timeLimitMinutes: number;
  passingScore: number;
  status: AssessmentStatus;
  startAt: string | null;
  endAt: string | null;
  recordReplay?: boolean;
  shuffleQuestions: boolean;
  allowedLanguages: number[];
  showResults: boolean;
  questions: { questionId: number; marks: number }[];
  uploadedQuestions?: UploadedAssessmentQuestion[];
}

export interface DashboardData {
  totals: AssessmentStats & {
    assessments: number;
    published: number;
    drafts: number;
    questions: number;
  };
  assessments: Assessment[];
  scoreDistribution: { range: string; count: number }[];
  recentActivity: {
    candidateUserId?: number | null;
    candidateName: string;
    assessmentId: number;
    assessmentName: string;
    startedAt: string;
    finishedAt: string | null;
    status: 'in-progress' | 'completed';
    overallScore: number | null;
    passed: boolean | null;
  }[];
}

export interface Submission {
  id: number;
  assessmentId: number;
  questionId: number;
  candidateName: string;
  languageId: number;
  languageName: string;
  code: string;
  status: 'submitted' | 'grading' | 'graded' | 'pending_review' | 'execution_failed';
  score: number;
  createdAt: string;
  question?: { id: number; title: string };
  testCaseResults?: TestCaseResult[];
}

export interface TestCaseResult {
  id: number;
  submissionId: number;
  testCaseId: number;
  passed: boolean;
  actualOutput: string;
  statusDesc: string;
  executionTime: number | null;
  memoryUsed: number | null;
  testCase?: { id: number; isSample: boolean };
}

export interface RunCodeResponse {
  stdout: string;
  stderr: string;
  compileOutput: string;
  message: string;
  statusId: number;
  statusDescription: string;
  executionTime: string | null;
  memoryUsed: number | null;
  isError: boolean;
}

export interface TestCaseVerdict {
  testCaseIndex: number;
  input: string;
  expectedOutput: string;
  actualOutput: string;
  passed: boolean;
  statusId: number;
  statusDescription: string;
  stderr: string;
  compileOutput: string;
  message: string;
  executionTime: string | null;
  memoryUsed: number | null;
}

export interface RunTestsResponse {
  verdicts: TestCaseVerdict[];
  totalTestCases: number;
  passedCount: number;
  allPassed: boolean;
  message?: string;
}

export interface QuestionEvaluation {
  questionId: number;
  title: string;
  difficulty: 'easy' | 'medium' | 'hard';
  marks: number;
  marksObtained: number;
  score: number;
  attempted: boolean;
  passedTestCases: number;
  totalTestCases: number;
  submission: Submission | null;
}

export interface Evaluation {
  pendingReview?: boolean;
  assessment: {
    id: number;
    name: string;
    timeLimitMinutes: number;
    passingScore: number;
    showResults: boolean;
  };
  candidateName: string;
  startedAt?: string | null;
  finishedAt: string | null;
  timeTakenSeconds: number | null;
  totalMarks?: number;
  marksObtained?: number;
  percentage?: number;
  passed?: boolean;
  questions?: QuestionEvaluation[];
}

export interface SubmissionResult {
  sessionId?: number;
  resultsPending?: boolean;
  gradingFailed?: boolean;
  assessmentId: number;
  candidateName: string;
  resultsHidden?: boolean;
  submissions?: Submission[];
  overallScore?: number;
  evaluation: Evaluation;
}

export interface Language {
  key: string;
  id: number;
  name: string;
  monacoLang: string;
}

// Per-question state during exam
export interface QuestionState {
  questionId: number;
  code: string;
  languageId: number;
  languageName: string;
  monacoLang: string;
  isAnswered: boolean;
  isFlagged: boolean;
  output: string;
  isError: boolean;
  customInput: string;
  runMode: 'none' | 'custom' | 'testcases';
  testVerdicts: TestCaseVerdict[];
}
