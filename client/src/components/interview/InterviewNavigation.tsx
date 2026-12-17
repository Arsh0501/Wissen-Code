import { useIndicator } from '../ui/motion';
import { NavLink } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';

export default function InterviewNavigation() {
  const rail = useIndicator<HTMLElement>();
  const { role } = useAuth();
  if (role !== 'admin') return null;
  return (
    <nav aria-label="Interview sections" ref={rail} className="tab-rail mb-6">
      {[
        { to: '/admin/interviews', label: 'Interviews', end: true },
        { to: '/admin/interviews/question-sets', label: 'Question Sets', end: false },
      ].map((item) => (
        <NavLink key={item.to} to={item.to} end={item.end} className="filter-tab">
          {item.label}
        </NavLink>
      ))}
    </nav>
  );
}
