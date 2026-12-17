# API reference

Local base URL: `http://localhost:4001/api`.

Protected routes require `Authorization: Bearer <accessToken>`. Candidates have one active login session. Refresh tokens expire after seven days; logout revokes the session and its authenticated sockets.

## Authentication and accounts

| Method    | Route              | Purpose                                      |
| --------- | ------------------ | -------------------------------------------- |
| POST      | `/auth/register`   | Register a candidate                         |
| POST      | `/auth/login`      | Return access token, refresh token and user  |
| POST      | `/auth/refresh`    | Exchange a refresh token for an access token |
| POST      | `/auth/logout`     | Revoke the current session                   |
| GET / PUT | `/auth/me`         | Read or update the profile                   |
| PUT       | `/auth/password`   | Change the password                          |
| GET       | `/users`, `/roles` | Administrator account directory and roles    |
| PUT       | `/users/:id/role`  | Change a role and revoke the user's sessions |
| GET       | `/candidates`      | Search candidates                            |

## Questions and assessments

| Method             | Route                                       | Purpose                                    |
| ------------------ | ------------------------------------------- | ------------------------------------------ |
| GET / POST         | `/questions`                                | List or create questions                   |
| GET / PUT / DELETE | `/questions/:id`                            | Read, edit or delete a question            |
| GET / POST         | `/assessments`                              | List or create assessments                 |
| GET / PUT / DELETE | `/assessments/:id`                          | Read, edit or delete an assessment         |
| GET                | `/assessments/dashboard`                    | Dashboard totals, assessments and activity |
| POST               | `/assessments/:id/start`                    | Start or resume an attempt                 |
| GET                | `/attempts/:id`                             | Read an owned attempt                      |
| PUT                | `/attempts/:id/answer`                      | Save a question's draft answer             |
| POST               | `/attempts/:id/save-all-drafts`             | Save all draft answers                     |
| POST               | `/attempts/:id/submit`                      | Accept saved answers and queue grading           |
| GET                | `/assessments/:id/candidates`               | Assessment participants and statistics     |
| GET                | `/candidates/:id/report?assessmentId=:id`   | Candidate report                           |
| GET                | `/submissions/:assessmentId/:candidateName` | Candidate results                          |
| POST               | `/judge/run`                                | Run code using the configured judge        |

Candidate attempts enforce ownership, question membership, permitted languages, attempt limits and time limits. A retake uses `{ "retake": true }` with the assessment start endpoint.

Invitation metadata and joining are public at `/public/invite/:token` and `/public/invite/:token/join`. New invitees create a password (stored as a bcrypt hash) and remain `isGuest=true, guestPasswordSet=true` until an assessment submission is accepted. They can sign in with that password to resume, subject to the existing one-active-session rule and invited-assessment access checks. Reusing an invitation never replaces their credentials. Manual, timer, and third-tab-switch submissions convert credential guests into regular candidates in the submission transaction, preserve the password hash and existing login, and clear its assessment-only scope. Conversion does not wait for background grading. Legacy guests with `guestPasswordSet=false` can authenticate only by matching their existing bcrypt password. After a successful login passes the one-device check, credential setup is recognized; a non-invalidated submitted attempt also converts them to regular candidates. Wrong passwords and blocked concurrent logins do not change guest flags, stored credentials, or active sessions. Legacy guests who do not know their stored password can use Forgot password. Recovery emails support guest accounts; a valid, single-use reset token records their chosen password and converts submitted accounts to regular candidates, preserving assessment history. Unfinished accounts remain guests with reusable credentials. Invitation entry never silently ignores a password supplied for an older account: it directs the candidate to recovery instead. Existing regular accounts are unchanged. Expired and revoked invitations cannot grant access.

## Interviews

Create and list interviews with `POST` and `GET /interviews`. Read an assigned interview at `/interviews/:id`. Interviewer actions are restricted to the assigned owner.

- `POST /interviews/:id/start` and `/interviews/:id/end`.
- `PUT /interviews/:id/current-question`.
- `POST /interviews/:id/execute`, `/interviews/:id/submit`, `/interviews/:id/notes`.
- `GET /interviews/:id/notes`.
- `GET /public/interview/:roomToken` and `PUT /public/interview/:roomToken/answer` for the candidate room.
- `GET` and `PUT /interview-workflows/:id/evaluations` for saved skill ratings and evidence.

Connect Socket.IO to the backend origin with `{ token }` or `{ roomToken }` in its auth payload. Emit `JOIN_INTERVIEW` with an interview ID or room token after connection. The server checks room assignment before joining.

Client events: `START_INTERVIEW`, `CHANGE_QUESTION`, `UPDATE_CODE`, `EXECUTE_CODE`, `SUBMIT_CODE`, `ADD_NOTE`, `END_INTERVIEW`.

Server events: `SYNC_STATE`, `CANDIDATE_JOINED`, `INTERVIEWER_JOINED`, `INTERVIEW_STARTED`, `QUESTION_CHANGED`, `CODE_CHANGED`, `CODE_EXECUTED`, `CODE_SUBMITTED`, `NOTE_ADDED`, `INTERVIEW_ENDED`, `ERROR`.

## AI workflows

Generated questions stay in the draft queue until human approval.

- `GET /ai/status`, `GET /ai/drafts` list configuration and saved drafts.
- Coding stages: `POST /ai/coding/generate-question`, `/generate-starter`, `/generate-tests`, `/generate-solution`. Each body includes a stable UUID `requestId`; subsequent stages include `draftId` and `revision`. Starters/solutions take one `languageId` per request; test cases take `sampleCount` and `hiddenCount` and return inputs plus expected outputs.
- `PUT /ai/coding/:id` saves `{revision, stage, data}`, where stage is `question`, `starter`, `tests`, or `solution`. Contract changes reset dependent stages.
- `POST /ai/drafts/:id/verify-case` accepts `{revision, index, testCase: {input, expectedOutput}}` for a coding draft. Runs the saved solution exactly once against the supplied case (including unsaved edits), returns `{revision, execution}` with expected/actual output and diagnostics, and never changes saved tests or full-draft verification. Stale or finalized drafts are rejected before and after execution. Requires admin access and live execution.
- `POST /ai/drafts/:id/verify-reference` accepts `{revision, mode: "generated"}` for coding wizard drafts. It executes the saved solution against all generated expected answers and checks starter drivers. Missing outputs or mismatches block verification without changing the draft. Failed generated runs return `{error, revision, executions}` with indexed input, expected output, actual output, pass/fail, status and compiler/runtime details. Successful runs save `executions` in `referenceVerification`; stale runs are rejected. Successful verification records method `generated-case-execution` and binds results to the content hash and revision. The legacy independent-review payload `{revision, reviewedIndependently: true, sourceNote, trustedCases}` remains supported for existing integrations; generated-case verification never claims independent human review.
- `POST /ai/coding/:id/diagnose-case` takes `{revision, index}` (zero-based). Admin-only, read-only review of one saved case: re-executes the saved solution and returns `{revision, index, execution, diagnosis}`. Diagnosis includes verdict, confidence, evidence, suggested action, and nullable suggested expected output. It does not modify expected outputs, code, verification or approval. Stale revisions are rejected before and after analysis.
- `POST /ai/drafts/:id/test-solution` runs reviewer code against the verified saved cases.
- `POST /ai/coding/:id/approve` takes `{revision}` and requires execution verification. It saves only empty candidate starters and verified test outputs to the bank.
- `POST /ai/generate`, `POST /ai/drafts`, `PUT /ai/drafts/:id`, `/validate`, and `/approve` are MCQ-only. Coding requests to the superseded endpoints return 410. `DELETE /ai/drafts/:id` rejects either unapproved question type with revision checks.

Background jobs use `POST /ai/jobs` with `{kind, interviewId?, input}`. `question-generation` and `question-validation` now accept MCQs only. Interview jobs remain `interview-assistant`, `note-writer`, and `evaluation`.

Read owned jobs with `GET /ai/jobs` or `/ai/jobs/:id`; retry failed jobs with `POST /ai/jobs/:id/retry`. Interview evaluation requires a completed interview.

Review a suggestion with `POST /ai/jobs/:id/review` and `{ itemId, decision, content? }`. Decisions are `ask`/`dismiss` for follow-ups or `accept`/`reject` for notes. Accepting notes saves a private interviewer note; repeated acceptance does not create duplicates.

`GET /interview-workflows/:id/ai-results` returns persisted results, jobs and configuration status. Interviewer-only `AI_RESULTS` socket events contain `interviewId`, `followUps`, `notes` and `evaluation`. Rejoining restores these through `SYNC_STATE.aiResults`.

OpenAI responses are schema-validated. Observation quotes must match recorded source text. Legacy `/agents` APIs and direct `POST /submissions` return 410.

## Shared production services

Bulk assessment email endpoints (administrator only):

- `GET /api/invites/candidates?search=...`: up to 100 matching database candidates, with `hasMore` for narrowing the search.
- `POST /api/invites/bulk-assessment`: `{ assessmentId, requestId, recipients: [{name,email}], candidateIds: [] }`. Validates published/non-closed assessments, resolves database candidates, deduplicates normalized emails, and transactionally creates single-use links and outbox messages. Maximum 500 unique recipients; a stable UUID requestId makes retries idempotent. Returns 202 for a new batch or 200 for a repeat.
- `GET /api/invites/bulk-assessment/status?assessmentId=...&requestId=...`: current administrator's batch email status. CSV/XLSX files are parsed locally for preview; only selected name/email records and database candidate IDs are submitted.

Hiring Operations endpoints for analytics, integrity decisions, manual scoring, accommodations, bulk email invitations, templates, email inspection/retry, readiness UI and audit history have been removed. Their dedicated database tables are removed by migration.

The shared `/api/platform/interviews/:id/calendar` and `/api/platform/interviews/:id/invitation` endpoints remain for assigned interviewers. API health/ready/metrics endpoints remain for deployment monitoring. Core assessment invitation links, reports and activity records are unchanged.

`POST /api/users/invite` onboards staff through an emailed password-setup link. Role updates support `admin`, `interviewer`, and `candidate`; they revoke existing sessions. The `role` field in authentication responses remains `admin` for staff UI compatibility, while `accessRole` carries the actual server-enforced team permission.

Account routes: `POST /api/auth/forgot-password`, `/reset-password`, `/request-verification`, `/verify-email`. Company SSO routes are `/api/auth/sso/config`, `/start`, `/callback`, and `/session`. Single-use handoff tokens travel in HttpOnly cookies, not query strings.

Questions support `coding`, `debugging`, `mcq`, `sql`, `written`, and `project`. The `settings` object holds MCQ choices/answer keys, a public SQL schema, rubric text, or project files. Candidate responses omit answer keys and private explanations. The question-bank endpoints require staff access. Assessment question content remains locked until the candidate starts a server-timed attempt, and candidate sample execution requires an active eligible attempt. MCQ answers use a JSON array of choice IDs in the existing draft `code` field. Written answers use text; project answers use a JSON array of `{path, content}` files. SQL test inputs hold fixture setup executed in the isolated SQLite runtime before the query.

Background grading is enabled by default (`ASYNC_GRADING=1`; explicit `0` retains the synchronous compatibility path). Attempt submission returns HTTP 202 after the database records the submission boundary; it never waits for Judge0. Queue dispatch failure does not undo or reject a stored submission. Results return `resultsPending: true` until grading completes; `gradingFailed: true` means the last execution attempt needs retry, not that the candidate failed. The grading worker makes six attempts with exponential backoff starting at `GRADING_RETRY_DELAY_MS` (default 60 seconds). Every 30 seconds it recovers missing queued work, stale grading leases, and failed submissions after a 15-minute cooldown; reset attempts are excluded. Recovery uses PostgreSQL records and survives browser closure, Redis interruption and worker restarts. A provider outage stops the current question after its first infrastructure error, without publishing a zero-score result. Reposting an accepted attempt only acknowledges the existing submission; manual grading requests are admin-only and drafts remain immutable. The candidate results page continues polling while grading is pending or retrying. Keep `npm run worker:grading` running, or deploy the existing grading-worker service.

Realtime additions: `UPDATE_CODE` requires `baseRevision`; stale edits return the latest saved state for conflict resolution. `CODE_CHANGED` includes `revision`, `authorRole`, and `authorName`. `CURSOR_CHANGED`, `CHAT_MESSAGE`, `WHITEBOARD_STROKE`, `WHITEBOARD_CLEARED`, `ROOM_TOOLS`, and `RTC_SIGNAL` require an authorized room. Private notes and AI results remain private. Chat, board strokes, and code snapshots are retained as interview events; video/audio are not recorded.

See [production setup](production.md) for deployment and external service requirements.

Interview planning has been removed. Prepare interview questions supports question-bank entries, question sets, and reviewed questions generated from the interview's attached resume.

Question conversations use `GET /api/interviews/:id/questions/:questionId/conversation` and `POST` to the same path. Only the assigned interviewer can read them; updates require the question to be current in an ongoing interview. Each update includes the last `revision`; stale requests return 409. Actions are `start`, `save`, `send`, `ask`, `dismiss`, `feedback`, and `save-feedback`. Transcript actions include `turnId`, reviewed `text`, and optional `segmentIds`; `ask`/`dismiss` include `suggestionId`. Asking a suggestion archives the previous turn, clears all alternative suggestions, and opens a new empty turn. Live audio is limited to segments starting within that turn. `send` saves the current answer and generates transcript-grounded follow-ups for that question. `feedback` saves the current answer, when present, and sends every main/follow-up question and reviewed answer in this conversation to AI. Its returned feedback is an editable draft; `save-feedback` explicitly saves the interviewer's reviewed feedback. Conversations are retained privately in interview-question notes, and asked follow-ups are also retained for interview reports. No schema migration is required.


### Admin-requested assessment evaluation

`POST /api/assessments/:id/evaluate` is restricted to administrators (including the actual access role). Send `{}` to queue the current submitted pending/failed attempts for all candidates, or `{sessionId}` for one candidate's current attempt. Completed evaluations, unfinished attempts, invalidated or superseded attempts, queued work, and actively grading work are not rerun. A delayed existing retry can be promoted to waiting. The response summarizes `queued`, `alreadyQueued`, `alreadyGrading`, `completed`, and `notSubmitted`; 202 indicates work was queued. The action uses the existing grader for MCQ scoring, coding test execution, and final marks. It does not change the background worker, retry schedule or recovery scan.

An already-submitted candidate calling `POST /api/attempts/:id/submit` receives only an idempotent acknowledgement; it cannot requeue grading or bypass automatic backoff. Candidate results provide read-only status refresh, without manual evaluation/retry controls. Admin result pages include `session.gradingStatus` and refresh pending evaluations every five seconds.
