import { useIndicator } from '../../components/ui/motion';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import AdminLayout from '../../components/layout/AdminLayout';
import CodingQuestionWizard from '../../components/questions/CodingQuestionWizard';
import MCQQuestionsStudio from './MCQQuestionsStudio';
export default function AIQuestions() {
  const rail = useIndicator<HTMLDivElement>();
  const [type, setType] = useState<'coding' | 'mcq'>('coding');
  return (
    <AdminLayout
      title="AI Questions"
      eyebrow={null}
      actions={
        <div className="flex flex-wrap items-center gap-3 sm:gap-4">
          <div
            ref={rail}
            className="ai-question-studio tab-rail"
            role="tablist"
            aria-label="Question type"
          >
            {(['coding', 'mcq'] as const).map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={type === t}
                className="filter-tab"
                onClick={() => setType(t)}
              >
                {t === 'coding' ? 'Coding' : 'MCQ'}
              </button>
            ))}
          </div>
          <Link to="/admin/questions" className="btn-outline">
            Question Bank
          </Link>
        </div>
      }
    >
      {type === 'coding' ? <CodingQuestionWizard /> : <MCQQuestionsStudio />}
    </AdminLayout>
  );
}
