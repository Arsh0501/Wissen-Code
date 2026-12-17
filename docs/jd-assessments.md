# Create an assessment from a job description

Open **Assessments ? Create Assessment ? Build from job description** on a new assessment before selecting questions. Paste text, upload a text-based PDF (first 12 pages), Markdown or TXT, or enter a role and skills directly. Uploads are limited to 5 MB. Extraction accepts 20 to 20,000 characters.

**Extract skills with AI** sends the reviewed text to the configured AI provider. Check the role, experience, domain and skills before generating. Initial planning uses local rules. **Rebalance with AI** sends the edited role details, skills, time budget and proposed slots to the provider. It preserves fixed bank entries and rejects results that lose a planned AI skill or exceed the time budget.

- Hybrid combines existing questions with AI slots. Starter language support is marked separately from title or tag matches.
- Question bank only uses existing questions. Manual skill entry and bank-only planning work without AI calls.
- AI generated only creates all questions from new requests.

The initial suggestion contains up to 20 questions. Adjust durations, types, skills and difficulty before generation, up to 30 items. A minute initially corresponds to one mark. Edit marks in the normal draft editor. Changing source, skills, language, duration or default difficulty rebuilds the suggestion.

## Review

**Generate and verify** creates a saved plan for the signed-in administrator. Use **Resume a saved plan** to return to one of the latest ten open plans. Cancelling stops future work after in-flight calls return. Failed items can be retried or removed if another item remains.

A separate model request reviews each generated question. MCQ review omits the answer key. Practical verification sends the reference and test inputs to the configured live Judge0 endpoint. Debugging also checks that the starter runs and fails at least one case. Provider outages block approval. A retry can reuse a previously reviewed program. A content defect permits three automatic repairs. Existing bank entries are reused without rerunning reference verification.

Review answers, coverage and examples before approval. **Approve and create draft** saves a draft for the normal assessment editor. Generated questions are assessment-private unless the shared-bank checkbox is selected. Reference solutions stay in the administrator's generation record. Publication and invitations are separate operations.

## Runtime

Use the same PostgreSQL database and Redis instance for the API and AI worker. The existing AI worker also starts a dedicated BullMQ consumer for `wissen-jd`. Run `npm run worker` in `server` or use the project's full launcher. Restart the worker after updating its code. Without Redis, the API processes jobs locally and a server restart may interrupt them. Configure the existing Groq or OpenAI provider and a live Judge0 endpoint for generated practical questions. The workflow uses the existing AIJob table.
