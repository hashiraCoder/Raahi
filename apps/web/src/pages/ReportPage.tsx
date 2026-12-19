import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, ApiClientError, newIdempotencyKey } from '../api/client.ts';
import type { Extraction, Zone } from '@raahi/contracts';
import { formatGroupBreakdown, formatZone } from '../utils/format.ts';

const DEMO_HINDI_SAMPLE = 'Kashmere Gate par ek maa aur do bachche hain';

export function ReportPage({ onAnnounce }: { onAnnounce: (msg: string) => void }) {
  const navigate = useNavigate();
  const [rawText, setRawText] = useState('');
  const [extraction, setExtraction] = useState<Extraction | null>(null);
  const [extractBusy, setExtractBusy] = useState(false);

  const [zone, setZone] = useState<Zone>('KASHMERE_GATE');
  const [adults, setAdults] = useState<string>('');
  const [children, setChildren] = useState<string>('0');
  const [stepFree, setStepFree] = useState<boolean>(false);
  const [consent, setConsent] = useState<boolean>(false);

  const [submitKey, setSubmitKey] = useState<string>(() => newIdempotencyKey());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsedAdults = Number.parseInt(adults, 10);
  const parsedChildren = Number.parseInt(children, 10);
  const validAdults = Number.isInteger(parsedAdults) && parsedAdults >= 1 ? parsedAdults : 0;
  const validChildren = Number.isInteger(parsedChildren) && parsedChildren >= 0 ? parsedChildren : 0;
  const totalPeople = validAdults + validChildren;
  const isValidGroup = validAdults >= 1 && totalPeople >= 1 && totalPeople <= 20;

  function stepAdults(delta: number) {
    const base = Number.isInteger(parsedAdults) ? parsedAdults : 0;
    const next = Math.max(1, Math.min(20 - validChildren, base + delta));
    setAdults(String(next));
    setSubmitKey(newIdempotencyKey());
  }

  function stepChildren(delta: number) {
    const base = Number.isInteger(parsedChildren) ? parsedChildren : 0;
    const maxChild = Math.max(0, 20 - Math.max(1, validAdults));
    const next = Math.max(0, Math.min(maxChild, base + delta));
    setChildren(String(next));
    setSubmitKey(newIdempotencyKey());
  }

  async function handleExtract() {
    if (!rawText.trim()) return;
    setExtractBusy(true);
    setError(null);
    try {
      const res = await api.extract(rawText.trim());
      setExtraction(res);
      if (res.zone) setZone(res.zone);
      if (res.adults !== null) setAdults(String(res.adults));
      if (res.children !== null) setChildren(String(res.children));
      if (res.stepFree !== null) setStepFree(res.stepFree);
      setRawText('');
      setSubmitKey(newIdempotencyKey());
      onAnnounce('Extracted details loaded. Review all fields before sending.');
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'Drafting assistant unavailable; please fill the structured form.'
      );
    } finally {
      setExtractBusy(false);
    }
  }

  function handleAbandon() {
    setRawText('');
    setExtraction(null);
    setAdults('');
    setChildren('0');
    setStepFree(false);
    setConsent(false);
    setError(null);
    setSubmitKey(newIdempotencyKey());
    onAnnounce('Draft cleared without saving.');
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!isValidGroup) {
      setError('Enter at least 1 adult and a total group size of 1–20.');
      return;
    }
    if (!consent) {
      setError('Explicit group consent is required before sending to coordinator.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const receipt = await api.createCase(
        {
          zone,
          adults: parsedAdults,
          children: parsedChildren,
          stepFree,
          consent: true,
        },
        submitKey
      );
      setRawText('');
      onAnnounce(`Request ${receipt.id} sent to coordinator.`);
      navigate(`/cases/${receipt.id}`);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Network error. Retry with the same form to avoid duplicate cases.');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ maxWidth: 680, margin: '0 auto' }} className="stack-md">
      <div className="row-between">
        <div>
          <h1 className="page-title">Who needs shelter tonight?</h1>
          <p className="muted" style={{ margin: '4px 0 0' }}>
            Record group size, nearby area, and access needs. Never enter names, phone numbers, or
            exact street addresses.
          </p>
        </div>
        {totalPeople > 0 && (
          <span className="badge badge-teal tabular" style={{ fontSize: '0.875rem', padding: '6px 12px' }}>
            Keep all {totalPeople} together
          </span>
        )}
      </div>

      {/* Compact optional Hindi/Hinglish note prefill */}
      <section className="panel-subtle stack-sm">
        <div className="row-between">
          <label htmlFor="hindi-draft" style={{ fontWeight: 600, fontSize: '0.875rem' }}>
            Optional Hindi / Hinglish note (prefill only)
          </label>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              setRawText(DEMO_HINDI_SAMPLE);
              setExtraction(null);
            }}
          >
            Use example
          </button>
        </div>
        <textarea
          id="hindi-draft"
          className="textarea"
          rows={2}
          maxLength={600}
          placeholder="e.g. Kashmere Gate par ek maa aur do bachche hain"
          value={rawText}
          onChange={(e) => setRawText(e.target.value)}
        />
        <div className="row-gap">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={extractBusy || !rawText.trim()}
            onClick={handleExtract}
          >
            {extractBusy ? 'Reviewing...' : 'Review extracted details'}
          </button>
          {extraction && (
            <span className="meta-sm">
              {extraction.questions.length > 0
                ? extraction.questions.join(' · ')
                : 'Prefilled below — verify every field and confirm consent.'}
            </span>
          )}
        </div>
        {extraction?.review && (
          <div className="banner banner-amber" role="alert">
            Flagged for human safeguarding review (unclear guardianship). Confirm with your
            coordinator before matching.
          </div>
        )}
      </section>

      {error && (
        <div className="banner banner-red" role="alert">
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="panel stack-md">
        <div className="field">
          <label htmlFor="zone">Nearby area</label>
          <select
            id="zone"
            className="select"
            value={zone}
            onChange={(e) => {
              setZone(e.target.value as Zone);
              setSubmitKey(newIdempotencyKey());
            }}
          >
            <option value="KASHMERE_GATE">Kashmere Gate</option>
          </select>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 16 }}>
          <div className="field">
            <label htmlFor="adults">Adults (1–20)</label>
            <div className="stepper">
              <button
                type="button"
                className="stepper-btn"
                aria-label="Decrease adults"
                disabled={validAdults <= 1}
                onClick={() => stepAdults(-1)}
              >
                −
              </button>
              <input
                id="adults"
                type="number"
                min={1}
                max={20}
                className="input tabular"
                style={{ textAlign: 'center', fontWeight: 700 }}
                value={adults}
                onChange={(e) => {
                  setAdults(e.target.value);
                  setSubmitKey(newIdempotencyKey());
                }}
                required
              />
              <button
                type="button"
                className="stepper-btn"
                aria-label="Increase adults"
                disabled={totalPeople >= 20}
                onClick={() => stepAdults(1)}
              >
                +
              </button>
            </div>
          </div>

          <div className="field">
            <label htmlFor="children">Children (0–19)</label>
            <div className="stepper">
              <button
                type="button"
                className="stepper-btn"
                aria-label="Decrease children"
                disabled={validChildren <= 0}
                onClick={() => stepChildren(-1)}
              >
                −
              </button>
              <input
                id="children"
                type="number"
                min={0}
                max={19}
                className="input tabular"
                style={{ textAlign: 'center', fontWeight: 700 }}
                value={children}
                onChange={(e) => {
                  setChildren(e.target.value);
                  setSubmitKey(newIdempotencyKey());
                }}
                required
              />
              <button
                type="button"
                className="stepper-btn"
                aria-label="Increase children"
                disabled={totalPeople >= 20}
                onClick={() => stepChildren(1)}
              >
                +
              </button>
            </div>
          </div>
        </div>

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={stepFree}
            onChange={(e) => {
              setStepFree(e.target.checked);
              setSubmitKey(newIdempotencyKey());
            }}
          />
          <span>Step-free entrance required (wheelchair, mobility aid, or difficulty with stairs)</span>
        </label>

        {isValidGroup && (
          <div className="panel-subtle stack-xs">
            <div style={{ fontWeight: 600, fontSize: '0.875rem' }}>Review before sending</div>
            <div className="muted tabular">
              {formatGroupBreakdown({ adults: validAdults, children: validChildren })} ·{' '}
              {formatZone(zone)} · {stepFree ? 'Step-free required' : 'Standard access OK'} · Keep
              all {totalPeople} together
            </div>
          </div>
        )}

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={consent}
            onChange={(e) => {
              setConsent(e.target.checked);
              setSubmitKey(newIdempotencyKey());
            }}
          />
          <span>
            <strong>Group agreed to seek shelter</strong> (explicit verbal consent confirmed)
          </span>
        </label>

        <div className="row-between">
          <button type="button" className="btn btn-secondary" onClick={handleAbandon}>
            Clear draft
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || !consent || !isValidGroup}>
            {busy ? 'Sending...' : 'Send to coordinator'}
          </button>
        </div>
      </form>
    </div>
  );
}
