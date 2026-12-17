import { ArrowRight } from 'lucide-react';
import './DashboardCommandCenter.css';
export default function DashboardCommandCenter({
  onExplore,
}: {
  active: number;
  inProgress: number;
  completed: number;
  onExplore: () => void;
}) {
  return (
    <section className="command-center" aria-label="Assessment command center">
      <h2>
        Every assessment. <span className="text-primary-600">One clear view.</span>
      </h2>
      <button className="btn-primary" onClick={onExplore}>
        Explore active assessments <ArrowRight className="w-4 h-4" />
      </button>
    </section>
  );
}
