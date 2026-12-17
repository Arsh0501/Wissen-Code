import { useRef, useState } from 'react';
import { ChevronDown, FileText, Sparkles, Upload } from 'lucide-react';
import type { Question, AssessmentInput } from '../../types';
import api, { apiError } from '../../services/api';
import JDWorkflow from './JDWorkflow';

export default function JDPlanner({ bank, form }: { bank: Question[]; form: AssessmentInput }) {
  const [open, setOpen] = useState(false);
  const [review, setReview] = useState(false);
  const upload = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [experience, setExperience] = useState('');
  const [domain, setDomain] = useState('');
  const [role, setRole] = useState('');
  const [skills, setSkills] = useState('');
  const [minutes, setMinutes] = useState(60);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function analyze(file?: File) {
    setBusy(true);
    setError('');
    try {
      const url = '/assessments/job-description';
      if (file) {
        const body = new FormData();
        body.append('file', file);
        const { data } = await api.post(url, body, {
          headers: { 'Content-Type': 'multipart/form-data' },
        });
        setText(data.text);
        setExperience('');
        setDomain('');
        setRole('');
        setSkills('');
      } else {
        const { data } = await api.post(url, { text });
        setExperience(data.experience || '');
        setDomain(data.domain || '');
        setRole(data.role);
        setSkills(data.skills.join(', '));
      }
    } catch (e) {
      setError(apiError(e, 'Could not read job description. Enter skills below.'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="border-b border-surface-800 pb-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 font-semibold text-surface-100">
          <FileText size={18} className="text-primary-400" aria-hidden="true" />
          Assessment details
        </h2>
        <button
          type="button"
          className="btn border border-primary-500/40 bg-primary-600/10 text-primary-300 hover:bg-primary-600/20 focus-visible:ring-2 focus-visible:ring-primary-500 w-full sm:w-auto"
          aria-expanded={open}
          aria-controls="jd-fields"
          onClick={() => setOpen(!open)}
        >
          <Sparkles size={16} aria-hidden="true" /> Build from job description
          <ChevronDown size={16} aria-hidden="true" className={open ? 'rotate-180' : ''} />
        </button>
      </div>
      <div id="jd-fields" hidden={!open} className="space-y-4 mt-5">
        <div hidden={review} className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="label mb-0" htmlFor="jd-text">
              Job description
            </label>
            <button
              type="button"
              className="btn-outline"
              disabled={busy}
              onClick={() => upload.current?.click()}
            >
              <Upload size={15} aria-hidden="true" />
              Upload file
            </button>
          </div>
          <input
            hidden
            ref={upload}
            type="file"
            aria-label="Job description file"
            disabled={busy}
            accept=".pdf,.md,.txt"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void analyze(file);
              e.target.value = '';
            }}
          />
          <textarea
            id="jd-text"
            className="input"
            rows={5}
            aria-label="Job description"
            disabled={busy}
            value={text}
            maxLength={20000}
            placeholder="Paste the job description or upload a file"
            onChange={(e) => setText(e.target.value)}
          />
          <div className="flex flex-wrap gap-3 items-center justify-between">
            <p className="text-xs text-surface-400">
              PDF (first 12 pages), Markdown or TXT up to 5 MB. Review the text before sending it to
              AI.
            </p>
            <button
              type="button"
              className="btn-primary"
              disabled={busy || text.trim().length < 20}
              onClick={() => void analyze()}
            >
              <Sparkles size={16} aria-hidden="true" />
              {busy ? 'Processing...' : 'Extract skills with AI'}
            </button>
          </div>
          {error && (
            <p role="alert" className="text-amber-300">
              {error}
            </p>
          )}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <label className="label">
              Role
              <input
                className="input"
                disabled={busy}
                value={role}
                onChange={(e) => setRole(e.target.value)}
              />
            </label>
            <label className="label lg:col-span-2">
              Skills (comma separated)
              <input
                className="input"
                disabled={busy}
                value={skills}
                placeholder="Java, SQL, Spring Boot"
                onChange={(e) => setSkills(e.target.value)}
              />
            </label>
            <label className="label">
              Duration (min)
              <input
                className="input"
                type="number"
                min={1}
                max={600}
                value={minutes}
                onChange={(e) => setMinutes(+e.target.value)}
              />
            </label>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="label">
              Experience
              <input
                className="input mt-1"
                maxLength={100}
                disabled={busy}
                value={experience}
                placeholder="e.g. 3-5 years"
                onChange={(e) => setExperience(e.target.value)}
              />
            </label>
            <label className="label">
              Domain
              <input
                className="input mt-1"
                maxLength={100}
                disabled={busy}
                value={domain}
                placeholder="e.g. Banking"
                onChange={(e) => setDomain(e.target.value)}
              />
            </label>
          </div>
        </div>
        {open && (
          <JDWorkflow
            onReview={setReview}
            bank={bank}
            form={form}
            busy={busy}
            experience={experience}
            domain={domain}
            role={role}
            skills={skills}
            minutes={minutes}
          />
        )}
      </div>
    </section>
  );
}
