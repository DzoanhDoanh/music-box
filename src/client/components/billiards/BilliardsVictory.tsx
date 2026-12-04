import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Sparkles, Trophy, X } from 'lucide-react';
import type { BilliardsState } from '../../../shared/billiards/contracts';
import { playTableVictory } from '../../lib/billiards-sound';
import { Button } from '../ui';
import './victory.css';

const confetti = Array.from(
  { length: 36 },
  (_, i) =>
    ({
      '--x': `${(i * 37) % 100}%`,
      '--drift': `${((i * 53) % 160) - 80}px`,
      '--delay': `${(i % 9) * 90}ms`,
      '--fall': `${2400 + (i % 5) * 220}ms`,
      '--color': ['#f8d886', '#8ce8c3', '#fff3cd', '#b1a2f5'][i % 4],
      '--spin': `${i % 2 ? 540 : -420}deg`,
    }) as CSSProperties,
);

/** Receives the displayed state, which only advances when the last ball has stopped. */
export default function BilliardsVictory({
  state,
  me,
  sound,
  summary,
}: {
  state: BilliardsState;
  me: string;
  sound: boolean;
  summary: string;
}) {
  const side = state.status === 'FINISHED' ? state.result?.winner : null;
  const winner = side ? state.seats[side] : null;
  const resultKey = side
    ? `${state.id}:${state.seq}:${side}:${Object.values(state.score).reduce((a, b) => a + b, 0)}`
    : null;
  // Reopening an old result shows its summary without replaying the celebration.
  const seen = useRef(resultKey);
  const [burst, setBurst] = useState(0);
  useEffect(() => {
    if (seen.current === resultKey) return;
    seen.current = resultKey;
    setBurst(resultKey ? (value) => value + 1 : 0);
  }, [resultKey]);
  useEffect(() => {
    if (!burst) return;
    const timer = window.setTimeout(() => setBurst(0), 4600);
    return () => window.clearTimeout(timer);
  }, [burst]);
  useEffect(() => {
    if (!burst || !sound || !resultKey) return;
    return playTableVictory();
  }, [burst, sound, resultKey]);

  if (!side) return null;
  const ownWin = winner?.id === me && !winner.bot;
  return (
    <div className="bi-victory">
      {burst > 0 && (
        <div className="bi-victory-show" key={burst} data-testid="billiards-celebration">
          <div className="bi-victory-effects" aria-hidden="true">
            <div className="bi-victory-aura" />
            <div className="bi-victory-ring" />
            <div className="bi-victory-ring second" />
            {confetti.map((style, i) => (
              <i className="bi-confetti" key={i} style={style} />
            ))}
          </div>
          <div className="bi-victory-card">
            <Button
              variant="ghost"
              size="icon"
              className="bi-victory-close"
              aria-label="Thu gọn hiệu ứng chiến thắng"
              onClick={() => setBurst(0)}
            >
              <X size={17} />
            </Button>
            <span className="bi-victory-kicker">ROOMTUNE · BI-A</span>
            <div className="bi-victory-medal" aria-hidden="true">
              <Trophy size={44} strokeWidth={1.5} />
            </div>
            <span className="bi-victory-title">{ownWin ? 'Bạn chiến thắng!' : 'Chiến thắng!'}</span>
            <strong className="bi-victory-name">{winner?.name ?? 'Người chơi'}</strong>
            <span className="bi-victory-rule" />
            <p>{summary}</p>
          </div>
        </div>
      )}
      <div className={'bi-victory-summary' + (burst ? ' is-celebrating' : '')}>
        <Trophy size={22} aria-hidden="true" />
        <div>
          <span>NGƯỜI THẮNG</span>
          <strong>
            {winner?.name ?? 'Người chơi'}
            {ownWin ? ' · Bạn' : ''}
          </strong>
        </div>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Xem lại hiệu ứng chiến thắng"
          onClick={() => setBurst((value) => value + 1)}
          disabled={burst > 0}
        >
          <Sparkles size={19} />
        </Button>
      </div>
    </div>
  );
}
