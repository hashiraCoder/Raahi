import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, ApiClientError, newIdempotencyKey } from '../api/client.ts';
import type { Extraction, Zone } from '@raahi/contracts';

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
  const totalPeople =
    Number.isInteger(parsedAdults) && Number.isInteger(parsedChildren)
      ? parsedAdults + parsedChildren
      : 0;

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
      setSubmitKey(newIdempotencyKey());
      onAnnounce('Drafting assistant finished. Review all fields before sending.');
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
    onAnnounce('Draft abandoned without saving.');
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!consent) {
      setError('Explicit consent is required before creating a case.');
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
      onAnnounce(`Case ${receipt.id} sent to coordinator.`);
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
    <div className="stack-md">
      <section className="panel stack-md">
        <div className="row-between">
          <div>
            <h1 style={{ margin: 0, fontSize: '1.375rem' }}>Record group shelter request</h1>
            <p className="muted" style={{ marginTop: 4 }}>
              No personal names, phone numbers, or exact street locations. Consent is required.
            </p>
          </div>
          {totalPeople > 0 && (
            <span className="badge badge-teal tabular">Keep all {totalPeople} together</span>
          )}
        </div>

        <div
          style={{
            background: 'var(--bg-canvas)',
            padding: 16,
            borderRadius: 8,
            border: '1px solid var(--border)',
          }}
          className="stack-sm"
        >
          <div className="row-between">
            <label htmlFor="hindi-draft" style={{ fontWeight: 600 }}>
              Optional Hindi / Hinglish note (prefill only)
            </label>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                setRawText(DEMO_HINDI_SAMPLE);
                setExtraction(null);
              }}
            >
              Load demo example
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
              className="btn btn-secondary"
              disabled={extractBusy || !rawText.trim()}
              onClick={handleExtract}
            >
              {extractBusy ? 'Extracting...' : 'Prefill from note'}
            </button>
            {extraction && (
              <span className="muted">
                {extraction.questions.length > 0
                  ? extraction.questions.join(' · ')
                  : 'Review prefilled fields below.'}
              </span>
            )}
          </div>
          {extraction?.review && (
            <div className="banner banner-amber" role="alert">
              Flagged for human safeguarding review. Follow local outreach procedures before
              continuing.
            </div>
          )}
        </div>

        {error && (
          <div className="banner banner-red" role="alert">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="stack-md">
          <div className="field">
            <label htmlFor="zone">Coarse zone</label>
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

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div className="field">
              <label htmlFor="adults">Adults (1–20)</label>
              <input
                id="adults"
                type="number"
                min={1}
                max={20}
                className="input tabular"
                value={adults}
                onChange={(e) => {
                  setAdults(e.target.value);
                  setSubmitKey(newIdempotencyKey());
                }}
                required
              />
            </div>

            <div className="field">
              <label htmlFor="children">Children (0–19)</label>
              <input
                id="children"
                type="number"
                min={0}
                max={19}
                className="input tabular"
                value={children}
                onChange={(e) => {
                  setChildren(e.target.value);
                  setSubmitKey(newIdempotencyKey());
                }}
                required
              />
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
            <span>Step-free entrance required</span>
          </label>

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
              <strong>Group agreed to seek shelter</strong> — I have explained the request and
              the group consents to shelter coordination.
            </span>
          </label>

          <div className="row-between">
            <button type="button" className="btn btn-secondary" onClick={handleAbandon}>
              Abandon without saving
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={busy || !consent || totalPeople < 1 || totalPeople > 20}
            >
              {busy ? 'Sending...' : 'Send to coordinator'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
