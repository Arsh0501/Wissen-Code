import { useEffect, useState } from 'react';
import api from '../../services/api';

type Frame = { ms: number; label: string; languageId: number; code: string };
const timestamp = (ms: number) =>
  Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0');
export default function CodeReplay({ id }: { id: number }) {
  const [frames, setFrames] = useState<Frame[]>([]);
  const [index, seek] = useState(0);
  const [playing, play] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [delay, setDelay] = useState(1200);
  const [after, setAfter] = useState<number | null>(null);
  const frame = frames[index];
  async function load() {
    setBusy(true);
    setError(false);
    try {
      const { data } = await api.get('/admin/reports/replay/' + id, {
        params: { after: after ?? undefined },
      });
      setFrames(data.items);
      seek(0);
      setAfter(data.after);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!playing) return;
    if (index >= frames.length - 1) {
      play(false);
      return;
    }
    const timer = setTimeout(() => seek(index + 1), delay);
    return () => clearTimeout(timer);
  }, [index, frames, playing, delay]);
  return (
    <section
      aria-label="Code evolution"
      className="space-y-3 rounded-xl border border-surface-700 p-4"
    >
      <div className="flex gap-3 items-center flex-wrap">
        <strong>Code evolution</strong>
        {(!frame || after !== null) && (
          <button
            type="button"
            className="btn-secondary"
            disabled={busy}
            onClick={() => {
              play(false);
              void load();
            }}
          >
            {busy ? 'Loading?' : frame ? 'Next 100 revisions' : 'Open replay'}
          </button>
        )}
        {error && <span role="alert">Unable to load revisions. Try again.</span>}
      </div>
      {frame && (
        <>
          <p className="text-xs text-surface-400">
            Saved checkpoints ? {frames.length} in this page ? times from assessment start
          </p>
          <div className="flex gap-3 items-center flex-wrap">
            <button
              type="button"
              className="btn-secondary"
              disabled={frames.length < 2}
              onClick={() => {
                if (index === frames.length - 1) seek(0);
                play(!playing);
              }}
            >
              {playing ? 'Pause' : 'Play'}
            </button>
            <input
              className="flex-1"
              type="range"
              aria-label="Revision"
              min={0}
              max={frames.length - 1}
              value={index}
              onChange={(e) => {
                play(false);
                seek(+e.target.value);
              }}
            />
            <select
              aria-label="Playback speed"
              className="input w-auto"
              value={delay}
              onChange={(e) => setDelay(+e.target.value)}
            >
              <option value={1200}>1?</option>
              <option value={600}>2?</option>
              <option value={300}>4?</option>
            </select>
          </div>
          <select
            aria-label="Jump to checkpoint"
            className="input"
            value={index}
            onChange={(e) => {
              play(false);
              seek(+e.target.value);
            }}
          >
            {frames.map((f, i) => (
              <option key={i} value={i}>
                {timestamp(f.ms)} ? {f.label} ?{' '}
                {(
                  { 62: 'Java', 71: 'Python', 54: 'C++', 63: 'JavaScript', 82: 'SQL' } as Record<
                    number,
                    string
                  >
                )[f.languageId] ?? f.languageId}
              </option>
            ))}
          </select>
          <pre className="overflow-auto max-h-96 bg-surface-950 p-4 rounded-lg text-xs">
            {frame.code || 'Empty editor'}
          </pre>
        </>
      )}
    </section>
  );
}
