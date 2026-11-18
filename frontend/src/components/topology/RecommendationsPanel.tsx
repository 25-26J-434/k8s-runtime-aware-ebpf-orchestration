import { useState } from 'react';
import { FiCrosshair, FiSliders, FiX } from 'react-icons/fi';
import { formatMs } from './model';
import { THRESHOLD_FIELDS, type Recommendation, type ThresholdConfig } from './recommendations';

interface Props {
    suggestions: Recommendation[];
    thresholds: ThresholdConfig;
    onSaveThresholds: (next: ThresholdConfig) => void;
    onLocate: (podId: string) => void;
    onClose: () => void;
}

export function RecommendationsPanel({ suggestions, thresholds, onSaveThresholds, onLocate, onClose }: Props) {
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState<ThresholdConfig>(thresholds);

    const openEditor = () => {
        setDraft(thresholds);
        setEditing(true);
    };

    return (
        <aside className="tp-drawer" aria-label="Pod recommendations">
            <header className="tp-drawer-header">
                <div>
                    <h3>Pod recommendations</h3>
                    <p>Rule-based advice from live eBPF metrics across every node.</p>
                </div>
                <div className="tp-drawer-actions">
                    <button type="button" className={`tp-btn${editing ? ' is-active' : ''}`} onClick={() => (editing ? setEditing(false) : openEditor())}>
                        <FiSliders /> Thresholds
                    </button>
                    <button type="button" className="tp-icon-btn" onClick={onClose} aria-label="Close recommendations"><FiX /></button>
                </div>
            </header>

            {editing && (
                <form
                    className="tp-thresholds"
                    onSubmit={(e) => {
                        e.preventDefault();
                        onSaveThresholds(draft);
                        setEditing(false);
                    }}
                >
                    <div className="tp-thresholds-grid">
                        {THRESHOLD_FIELDS.map((field) => (
                            <label key={field.key} className="tp-field">
                                <span>{field.label}{field.unit ? ` (${field.unit})` : ''}</span>
                                <input
                                    type="number"
                                    min={0}
                                    value={draft[field.key]}
                                    onChange={(e) => setDraft({ ...draft, [field.key]: Number(e.target.value) })}
                                />
                            </label>
                        ))}
                    </div>
                    <div className="tp-thresholds-actions">
                        <button type="button" className="tp-btn" onClick={() => setEditing(false)}>Cancel</button>
                        <button type="submit" className="tp-btn is-primary">Save thresholds</button>
                    </div>
                </form>
            )}

            <div className="tp-drawer-body">
                {suggestions.length === 0 ? (
                    <div className="tp-empty-note">
                        <strong>All pods within thresholds</strong>
                        <span>No recommendations right now.</span>
                    </div>
                ) : (
                    suggestions.map((s) => (
                        <article key={s.podId} className={`tp-rec sev-${s.severity}`}>
                            <header>
                                <div>
                                    <h4>{s.pod}</h4>
                                    <span>{s.namespace} · {s.node}</span>
                                </div>
                                <span className={`tp-badge sev-${s.severity}`}>{s.severity}</span>
                            </header>
                            <ul className="tp-rec-issues">
                                {s.issues.map((issue) => <li key={issue}>{issue}</li>)}
                            </ul>
                            <p className="tp-rec-explanation">{s.explanation}</p>
                            <div className="tp-rec-metrics">
                                <span>DNS {formatMs(s.metrics.dnsUs)}</span>
                                <span>Retrans {s.metrics.retransmissions}</span>
                                <span>Loss {s.metrics.packetLoss}</span>
                                {s.metrics.cpuUs > 0 && <span>CPU {formatMs(s.metrics.cpuUs)}</span>}
                            </div>
                            <footer>
                                <span className="tp-rec-action">Suggested: {s.action}</span>
                                <button type="button" className="tp-btn tp-btn-sm" onClick={() => onLocate(s.podId)}>
                                    <FiCrosshair /> Show on map
                                </button>
                            </footer>
                        </article>
                    ))
                )}
            </div>
        </aside>
    );
}
