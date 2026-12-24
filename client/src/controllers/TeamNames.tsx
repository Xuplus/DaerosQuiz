import { useState, type CSSProperties } from 'react';
import { MAX_SEATS, SEAT_COLOURS } from '../../../shared/controllers';
import { NAME_MAX, cleanName, type HostGameState } from '../../../shared/protocol';
import { useT } from '../i18n';
import { socket } from '../socket';

const seatStyle = (seat: number) => ({ '--seat': `#${SEAT_COLOURS[seat - 1]}` }) as CSSProperties;

/** One controller's team name, saved on leaving the box (Enter goes to the next one). Empty = its colour. */
export function SeatNameInput({ g, seat }: { g: HostGameState; seat: number }) {
  const t = useT();
  const colour = t(`seat_colour_${seat}`);
  const saved = g.seatNames[seat] ?? '';
  /** What's being typed, until the game's state has it. */
  const [draft, setDraft] = useState<string | null>(null);
  const save = () => {
    if (draft === null) return;
    const name = cleanName(draft);
    if (name === saved) return setDraft(null);
    const drop = () => setDraft((d) => (d === draft ? null : d));
    // The new state comes a moment after the ack (broadcasts are batched).
    socket.emit('host:seatName', { seat, name: name || colour, own: !!name }, (r) => (r.ok ? setTimeout(drop, 600) : drop()));
  };
  return (
    <input
      className="seat-name-input"
      style={seatStyle(seat)}
      value={draft ?? saved}
      placeholder={colour}
      aria-label={t('team_name_for', { seat: colour })}
      maxLength={NAME_MAX}
      autoComplete="off"
      onChange={(e) => setDraft(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
        const all = [...document.querySelectorAll<HTMLInputElement>('.seat-name-input')];
        const next = all[all.indexOf(e.currentTarget) + 1];
        if (next) next.focus();
        else e.currentTarget.blur();
      }}
    />
  );
}

/** In the lobby, on the host's control screen: a funny name for each controller's team, before or after it joins. */
export function TeamNames({ g }: { g: HostGameState }) {
  const t = useT();
  return (
    <details className="team-names">
      <summary>🎮 {t('team_names')}</summary>
      <p className="hint">{t('team_names_hint')}</p>
      <div className="team-names-grid">
        {Array.from({ length: MAX_SEATS }, (_, i) => (
          <SeatNameInput key={i + 1} g={g} seat={i + 1} />
        ))}
      </div>
    </details>
  );
}
