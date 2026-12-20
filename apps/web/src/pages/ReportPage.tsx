import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { SUPPORTED_ZONES, type Extraction, type Zone } from '@raahi/contracts';
import { api, ApiClientError, newIdempotencyKey } from '../api/client.ts';
import { formatGroupBreakdown, formatZone } from '../utils/format.ts';

type IntakeMethod = 'voice' | 'manual' | 'note';
type VoiceState =
  | 'ready'
  | 'listening'
  | 'processing'
  | 'reviewing'
  | 'error'
  | 'denied'
  | 'insecure'
  | 'no_microphone'
  | 'service_not_allowed'
  | 'unsupported';

const VOICE_ERROR_MESSAGES = {
  INSECURE_CONTEXT: 'Voice input requires HTTPS or localhost.',
  PERMISSION_DENIED: 'Allow microphone access in your browser settings.',
  UNSUPPORTED_BROWSER: 'Voice recognition is unavailable in this browser.',
  NO_MICROPHONE: 'No microphone was detected.',
  NO_SPEECH: 'No speech detected. Please try again.',
  NETWORK_ERROR: 'Speech recognition service is unavailable.',
  SERVICE_NOT_ALLOWED: 'Speech recognition is unavailable for this browser or configuration.',
} as const;
type FieldName = 'zone' | 'adults' | 'children' | 'stepFree';
type UiLang = 'en' | 'hi';

interface DraftFields {
  zone: Zone | null;
  adults: number | null;
  children: number | null;
  stepFree: boolean | null;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}
interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}
interface SpeechRecognitionEventLike {
  readonly results: {
    readonly length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}
interface SpeechRecognitionErrorEventLike {
  readonly error: string;
}
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const DEMO_SCENARIOS = [
  {
    label: 'Hinglish family (Kashmere Gate)',
    text: 'Kashmere Gate par ek maa aur do bachche hain, inhe aaj raat shelter chahiye.',
  },
  {
    label: 'Wheelchair user (Anand Vihar)',
    text: 'One woman at Anand Vihar needs wheelchair accessible step-free shelter tonight.',
  },
  {
    label: 'Adults only (Rohini)',
    text: 'Rohini mein chaar adults hain, koi bachcha nahi.',
  },
  {
    label: 'Unsupported area (Noida)',
    text: 'Noida Sector 18 mein do log hain jinhe shelter chahiye.',
  },
];

const COPY = {
  en: {
    title: 'Who needs shelter tonight?',
    subtitle:
      'Choose one method below. Never enter names, phone numbers, or exact street addresses.',
    voiceTab: 'Speak (Hindi / English)',
    manualTab: 'Enter details manually',
    noteTab: 'Paste an outreach note',
    startMic: 'Tap to speak',
    stopMic: 'Stop & extract',
    cancelMic: 'Cancel',
    retryMic: 'Retry voice',
    sendBtn: 'Confirm and send request',
  },
  hi: {
    title: 'आज रात किसे शेल्टर चाहिए?',
    subtitle: 'नीचे एक तरीका चुनें। नाम, फ़ोन नंबर या सटीक पता न लिखें।',
    voiceTab: 'बोलकर दर्ज करें (हिंदी / English)',
    manualTab: 'मैन्युअल फॉर्म भरें',
    noteTab: 'नोट पेस्ट करें',
    startMic: 'बोलने के लिए टैप करें',
    stopMic: 'रोकें और निकालें',
    cancelMic: 'रद्द करें',
    retryMic: 'फिर से बोलें',
    sendBtn: 'पुष्टि करें और भेजें',
  },
} as const;

export function ReportPage({ onAnnounce }: { onAnnounce: (msg: string) => void }) {
  const navigate = useNavigate();
  const speechCtor = useMemo(() => getSpeechRecognitionCtor(), []);
  const isSecure = typeof window !== 'undefined' ? window.isSecureContext : true;
  const voiceAvailable = isSecure && speechCtor !== null;

  const [uiLang, setUiLang] = useState<UiLang>('en');
  const t = COPY[uiLang];

  // Primary method: voice when supported & secure context, manual immediately otherwise
  const [method, setMethod] = useState<IntakeMethod>(() => (voiceAvailable ? 'voice' : 'manual'));

  // Voice recording state
  const [voiceLang, setVoiceLang] = useState<'hi-IN' | 'en-IN'>('hi-IN');
  const [voiceState, setVoiceState] = useState<VoiceState>(() =>
    !isSecure ? 'insecure' : speechCtor === null ? 'unsupported' : 'ready'
  );
  const [transcript, setTranscript] = useState('');
  const [editingTranscript, setEditingTranscript] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const transcriptRef = useRef('');
  const cancelledRef = useRef(false);

  // Note input state (unprocessed until extracted)
  const [rawText, setRawText] = useState('');
  const [extractBusy, setExtractBusy] = useState(false);

  // Structured draft & provenance
  const [draft, setDraft] = useState<DraftFields>({
    zone: null,
    adults: null,
    children: null,
    stepFree: null,
  });
  const [extraction, setExtraction] = useState<Extraction | null>(null);
  const [extractedSnapshot, setExtractedSnapshot] = useState<DraftFields | null>(null);
  const [correctedFields, setCorrectedFields] = useState<Set<FieldName>>(() => new Set());
  const [zoneQuery, setZoneQuery] = useState('');
  const [consent, setConsent] = useState(false);

  const [submitKey, setSubmitKey] = useState<string>(() => newIdempotencyKey());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      recognitionRef.current?.abort();
    };
  }, []);

  const filteredZones = useMemo(() => {
    const q = zoneQuery.trim().toLowerCase();
    if (!q) return SUPPORTED_ZONES;
    return SUPPORTED_ZONES.filter(
      (z) =>
        z.label.toLowerCase().includes(q) ||
        z.hindiLabel.toLowerCase().includes(q) ||
        z.aliases.some((a) => a.toLowerCase().includes(q))
    );
  }, [zoneQuery]);

  const validAdults = draft.adults !== null && draft.adults >= 1 ? draft.adults : 0;
  const validChildren = draft.children !== null && draft.children >= 0 ? draft.children : 0;
  const totalPeople = validAdults + validChildren;
  const isComplete =
    draft.zone !== null &&
    draft.adults !== null &&
    draft.adults >= 1 &&
    draft.children !== null &&
    draft.children >= 0 &&
    draft.stepFree !== null &&
    totalPeople >= 1 &&
    totalPeople <= 20;

  const hasReviewCard = extraction !== null && method !== 'manual';

  function updateField<K extends FieldName>(field: K, value: DraftFields[K], markCorrected = true) {
    setDraft((prev) => ({ ...prev, [field]: value }));
    if (markCorrected) {
      setCorrectedFields((prev) => new Set(prev).add(field));
    }
    setSubmitKey(newIdempotencyKey());
  }

  function applyExtractionResult(res: Extraction, preserveUserCorrections: boolean) {
    const nextSnapshot: DraftFields = {
      zone: res.zone,
      adults: res.adults,
      children: res.children,
      stepFree: res.stepFree,
    };
    setExtraction(res);
    setExtractedSnapshot(nextSnapshot);

    if (!preserveUserCorrections) {
      // Fresh extraction: replace draft completely so stale manual values never coexist
      setDraft(nextSnapshot);
      setCorrectedFields(new Set());
    } else {
      setDraft((prev) => ({
        zone: correctedFields.has('zone') ? prev.zone : nextSnapshot.zone,
        adults: correctedFields.has('adults') ? prev.adults : nextSnapshot.adults,
        children: correctedFields.has('children') ? prev.children : nextSnapshot.children,
        stepFree: correctedFields.has('stepFree') ? prev.stepFree : nextSnapshot.stepFree,
      }));
    }
    setConsent(false);
    setSubmitKey(newIdempotencyKey());
  }

  async function runExtraction(text: string, source: 'voice' | 'note') {
    const trimmed = text.trim();
    if (!trimmed) return;
    setExtractBusy(true);
    if (source === 'voice') setVoiceState('processing');
    setError(null);
    try {
      const res = await api.extract(trimmed);
      applyExtractionResult(res, false);
      if (source === 'note') setRawText('');
      if (source === 'voice') setVoiceState('reviewing');
      onAnnounce('Extracted draft ready. Review all fields and answer any missing questions.');
    } catch (err) {
      if (source === 'voice') setVoiceState('error');
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'Drafting assistant unavailable; switch to manual entry.'
      );
    } finally {
      setExtractBusy(false);
    }
  }

  async function startListening() {
    if (typeof window !== 'undefined' && !window.isSecureContext) {
      setVoiceState('insecure');
      setError(VOICE_ERROR_MESSAGES.INSECURE_CONTEXT);
      return;
    }
    if (!speechCtor) {
      setVoiceState('unsupported');
      setError(VOICE_ERROR_MESSAGES.UNSUPPORTED_BROWSER);
      return;
    }

    if (navigator.mediaDevices?.enumerateDevices) {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        if (devices.length > 0 && !devices.some((d) => d.kind === 'audioinput')) {
          setVoiceState('no_microphone');
          setError(VOICE_ERROR_MESSAGES.NO_MICROPHONE);
          return;
        }
      } catch {
        // Ignore enumerateDevices errors and let SpeechRecognition handle device check
      }
    }

    setError(null);
    setTranscript('');
    transcriptRef.current = '';
    cancelledRef.current = false;
    setEditingTranscript(false);

    const rec = new speechCtor();
    rec.lang = voiceLang;
    rec.interimResults = true;
    rec.continuous = true;

    rec.onresult = (ev) => {
      let combined = '';
      for (let i = 0; i < ev.results.length; i += 1) {
        combined += ev.results[i]?.[0]?.transcript ?? '';
      }
      transcriptRef.current = combined.trim();
      setTranscript(transcriptRef.current);
    };

    rec.onerror = (ev) => {
      if (cancelledRef.current) return;
      if (ev.error === 'not-allowed') {
        if (typeof window !== 'undefined' && !window.isSecureContext) {
          setVoiceState('insecure');
          setError(VOICE_ERROR_MESSAGES.INSECURE_CONTEXT);
        } else {
          setVoiceState('denied');
          setError(VOICE_ERROR_MESSAGES.PERMISSION_DENIED);
        }
      } else if (ev.error === 'service-not-allowed') {
        setVoiceState('service_not_allowed');
        setError(VOICE_ERROR_MESSAGES.SERVICE_NOT_ALLOWED);
      } else if (ev.error === 'audio-capture') {
        setVoiceState('no_microphone');
        setError(VOICE_ERROR_MESSAGES.NO_MICROPHONE);
      } else if (ev.error === 'no-speech') {
        setVoiceState('error');
        setError(VOICE_ERROR_MESSAGES.NO_SPEECH);
      } else if (ev.error === 'network') {
        setVoiceState('error');
        setError(VOICE_ERROR_MESSAGES.NETWORK_ERROR);
      } else {
        setVoiceState('error');
        setError(`Speech recognition error (${ev.error}). Switch to manual entry or retry.`);
      }
    };

    rec.onend = () => {
      recognitionRef.current = null;
      if (cancelledRef.current) return;
      const finalTranscript = transcriptRef.current.trim();
      if (finalTranscript) {
        void runExtraction(finalTranscript, 'voice');
      } else {
        setVoiceState((prev) => (prev === 'listening' ? 'ready' : prev));
      }
    };

    recognitionRef.current = rec;
    setVoiceState('listening');
    try {
      rec.start();
    } catch {
      recognitionRef.current = null;
      setVoiceState('error');
      setError(VOICE_ERROR_MESSAGES.SERVICE_NOT_ALLOWED);
    }
  }

  function stopListening() {
    recognitionRef.current?.stop();
  }

  function cancelListening() {
    cancelledRef.current = true;
    recognitionRef.current?.abort();
    recognitionRef.current = null;
    setTranscript('');
    transcriptRef.current = '';
    setVoiceState('ready');
  }

  function switchMethod(next: IntakeMethod) {
    if (voiceState === 'listening') {
      cancelListening();
    }
    setError(null);
    if (next === 'manual') {
      // Retain any confirmed/corrected draft values, defaulting nulls only when entering manual form
      setDraft((prev) => ({
        zone: prev.zone ?? 'KASHMERE_GATE',
        adults: prev.adults ?? 1,
        children: prev.children ?? 0,
        stepFree: prev.stepFree ?? false,
      }));
    }
    setMethod(next);
  }

  function handleAbandon() {
    cancelListening();
    setRawText('');
    setTranscript('');
    setExtraction(null);
    setExtractedSnapshot(null);
    setCorrectedFields(new Set());
    setDraft({
      zone: method === 'manual' ? 'KASHMERE_GATE' : null,
      adults: method === 'manual' ? 1 : null,
      children: method === 'manual' ? 0 : null,
      stepFree: method === 'manual' ? false : null,
    });
    setConsent(false);
    setZoneQuery('');
    setError(null);
    setSubmitKey(newIdempotencyKey());
    onAnnounce('Draft cleared without saving.');
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!isComplete || draft.zone === null || draft.adults === null || draft.children === null || draft.stepFree === null) {
      setError('Complete area, adults (1–20), children (0–19), and step-free access before sending.');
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
          zone: draft.zone,
          adults: draft.adults,
          children: draft.children,
          stepFree: draft.stepFree,
          consent: true,
        },
        submitKey
      );
      setRawText('');
      setTranscript('');
      onAnnounce(`Request ${receipt.id} sent to coordinator.`);
      navigate(`/cases/${receipt.id}`);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'Network error. Retry with the same form to avoid duplicate cases.'
      );
    } finally {
      setBusy(false);
    }
  }

  function fieldStatusBadge(field: FieldName) {
    if (correctedFields.has(field)) {
      return <span className="badge badge-teal">User-corrected</span>;
    }
    if (draft[field] === null) {
      return <span className="badge badge-amber">Missing</span>;
    }
    if (extractedSnapshot && extractedSnapshot[field] !== null) {
      return <span className="badge badge-teal">Extracted</span>;
    }
    return null;
  }

  return (
    <div style={{ maxWidth: 680, margin: '0 auto' }} className="stack-md">
      <div className="row-between">
        <div>
          <h1 className="page-title">{t.title}</h1>
          <p className="muted" style={{ margin: '4px 0 0' }}>
            {t.subtitle}
          </p>
        </div>
        <div className="row-gap">
          <button
            type="button"
            className={`btn btn-sm ${uiLang === 'en' ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setUiLang('en')}
          >
            EN
          </button>
          <button
            type="button"
            className={`btn btn-sm ${uiLang === 'hi' ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setUiLang('hi')}
          >
            हिं
          </button>
        </div>
      </div>

      {/* Three alternative input methods (one active at a time) */}
      <div className="tabs" role="tablist" aria-label="Intake method">
        <button
          type="button"
          role="tab"
          aria-selected={method === 'voice'}
          className={`tab-btn ${method === 'voice' ? 'active' : ''}`}
          onClick={() => switchMethod('voice')}
        >
          {voiceAvailable
            ? t.voiceTab
            : !isSecure
              ? 'Voice (requires HTTPS)'
              : 'Voice (unsupported)'}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={method === 'manual'}
          className={`tab-btn ${method === 'manual' ? 'active' : ''}`}
          onClick={() => switchMethod('manual')}
        >
          {t.manualTab}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={method === 'note'}
          className={`tab-btn ${method === 'note' ? 'active' : ''}`}
          onClick={() => switchMethod('note')}
        >
          {t.noteTab}
        </button>
      </div>

      {error && (
        <div className="banner banner-red row-between" role="alert">
          <span>{error}</span>
          {method === 'voice' && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => switchMethod('manual')}
            >
              Switch to manual entry
            </button>
          )}
        </div>
      )}

      {!isSecure && method === 'manual' && (
        <div className="banner banner-amber" role="status">
          {VOICE_ERROR_MESSAGES.INSECURE_CONTEXT} Manual entry and note extraction remain active.
        </div>
      )}

      {/* PRIMARY METHOD: Voice-assisted intake */}
      {method === 'voice' && !hasReviewCard && (
        <section className="panel stack-md">
          {!isSecure ? (
            <div className="banner banner-amber row-between" role="alert">
              <span>{VOICE_ERROR_MESSAGES.INSECURE_CONTEXT}</span>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => switchMethod('manual')}
              >
                Switch to manual entry
              </button>
            </div>
          ) : !speechCtor ? (
            <div className="banner banner-amber row-between" role="alert">
              <span>{VOICE_ERROR_MESSAGES.UNSUPPORTED_BROWSER}</span>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => switchMethod('manual')}
              >
                Switch to manual entry
              </button>
            </div>
          ) : null}
          <div className="row-between">
            <div>
              <strong>Speak in Hindi or English (Hinglish supported)</strong>
              <div className="meta-sm">
                Status: <strong>{voiceState}</strong> · Browser Web Speech API (audio may be processed by browser speech service; no raw audio stored)
              </div>
            </div>
            <div className="row-gap">
              <button
                type="button"
                className={`btn btn-sm ${voiceLang === 'hi-IN' ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setVoiceLang('hi-IN')}
                disabled={voiceState === 'listening'}
              >
                Hindi (IN)
              </button>
              <button
                type="button"
                className={`btn btn-sm ${voiceLang === 'en-IN' ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setVoiceLang('en-IN')}
                disabled={voiceState === 'listening'}
              >
                English (IN)
              </button>
            </div>
          </div>

          <div className="row-gap">
            {voiceState !== 'listening' ? (
              <button
                type="button"
                className="btn btn-primary"
                style={{ padding: '14px 24px', fontSize: '1rem' }}
                disabled={extractBusy || !voiceAvailable}
                onClick={() => void startListening()}
              >
                {extractBusy ? 'Processing...' : t.startMic}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ padding: '14px 24px', fontSize: '1rem' }}
                  onClick={stopListening}
                >
                  {t.stopMic}
                </button>
                <button type="button" className="btn btn-secondary" onClick={cancelListening}>
                  {t.cancelMic}
                </button>
              </>
            )}

            {(voiceState === 'error' ||
              voiceState === 'denied' ||
              voiceState === 'no_microphone' ||
              voiceState === 'service_not_allowed') && (
              <button type="button" className="btn btn-secondary" onClick={() => void startListening()}>
                {t.retryMic}
              </button>
            )}

            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => switchMethod('manual')}
            >
              Switch to manual entry
            </button>
          </div>

          {transcript && (
            <div className="panel-subtle stack-xs">
              <div className="row-between">
                <span className="badge badge-amber">Unprocessed transcript</span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setEditingTranscript((v) => !v)}
                >
                  {editingTranscript ? 'Done editing' : 'Edit transcript'}
                </button>
              </div>
              {editingTranscript ? (
                <div className="stack-xs">
                  <textarea
                    className="textarea"
                    rows={2}
                    maxLength={600}
                    value={transcript}
                    onChange={(e) => {
                      setTranscript(e.target.value);
                      transcriptRef.current = e.target.value;
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={!transcript.trim() || extractBusy}
                    onClick={() => void runExtraction(transcript, 'voice')}
                  >
                    Extract updated transcript
                  </button>
                </div>
              ) : (
                <div>{transcript}</div>
              )}
            </div>
          )}
        </section>
      )}

      {/* TERTIARY METHOD: Paste or type an existing outreach note */}
      {method === 'note' && !hasReviewCard && (
        <section className="panel stack-md">
          <div className="row-between">
            <label htmlFor="outreach-note" style={{ fontWeight: 600 }}>
              Paste or type an outreach note (English, Hindi, or Hinglish)
            </label>
            {rawText.trim() && <span className="badge badge-amber">Unprocessed input</span>}
          </div>
          <textarea
            id="outreach-note"
            className="textarea"
            rows={3}
            maxLength={600}
            placeholder="Describe who needs shelter, how many adults/children, nearby area, and any step-free access need..."
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
          />
          <div className="row-between">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => switchMethod('manual')}
            >
              Switch to manual entry
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={extractBusy || !rawText.trim()}
              onClick={() => void runExtraction(rawText, 'note')}
            >
              {extractBusy ? 'Extracting...' : 'Extract & review'}
            </button>
          </div>

          <details style={{ fontSize: '0.8125rem' }}>
            <summary style={{ cursor: 'pointer', color: 'var(--text-muted)' }}>
              Demo tools (synthetic test scenarios)
            </summary>
            <div className="stack-xs" style={{ marginTop: 8 }}>
              {DEMO_SCENARIOS.map((s) => (
                <button
                  key={s.label}
                  type="button"
                  className="btn btn-secondary btn-sm"
                  style={{ justifyContent: 'flex-start', textAlign: 'left' }}
                  onClick={() => setRawText(s.text)}
                >
                  {s.label}: “{s.text}”
                </button>
              ))}
            </div>
          </details>
        </section>
      )}

      {/* COMPACT EDITABLE REVIEW CARD + INTELLIGENT CLARIFICATION (replaces duplicate manual form after extraction) */}
      {hasReviewCard && (
        <form onSubmit={handleSubmit} className="panel stack-md">
          <div className="row-between">
            <div>
              <span className="badge badge-teal">Extracted draft</span>
              <h2 className="section-title" style={{ marginTop: 6 }}>
                {draft.adults !== null && draft.children !== null && draft.adults >= 1
                  ? draft.children > 0
                    ? `Family of ${draft.adults + draft.children}`
                    : `Group of ${draft.adults}`
                  : 'Review & clarify details'}
              </h2>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => switchMethod('manual')}
            >
              Switch to manual form
            </button>
          </div>

          {extraction?.unsupportedLocation && draft.zone === null && (
            <div className="banner banner-amber" role="alert">
              <strong>“{extraction.unsupportedLocation}” is outside supported coverage.</strong>{' '}
              Select one of the 7 supported synthetic Delhi zones below.
            </div>
          )}

          {(extraction?.review || (draft.adults === 0 && (draft.children ?? 0) > 0)) && (
            <div className="banner banner-amber" role="alert">
              <strong>Human safeguarding review required:</strong> Unclear guardianship or
              unaccompanied minor detected. Confirm an accompanying adult or escalate to your
              coordinator lead before requesting a shelter.
            </div>
          )}

          {/* Intelligent clarification for missing fields only */}
          {(draft.zone === null || draft.adults === null || draft.children === null || draft.stepFree === null) && (
            <div className="panel-subtle stack-sm" style={{ borderColor: 'var(--amber-border)' }}>
              <strong>Quick clarification needed</strong>
              {draft.zone === null && (
                <div className="stack-xs">
                  <div className="meta-sm">Aap kis area mein hain? / Which supported area?</div>
                  <input
                    type="text"
                    className="input"
                    placeholder="Search zone (e.g. Kashmere Gate, Anand Vihar, Rohini)..."
                    value={zoneQuery}
                    onChange={(e) => setZoneQuery(e.target.value)}
                  />
                  <div className="row-gap" style={{ flexWrap: 'wrap' }}>
                    {filteredZones.map((z) => (
                      <button
                        key={z.id}
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => updateField('zone', z.id)}
                      >
                        {z.label} ({z.hindiLabel})
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {(draft.adults === null || draft.children === null) && (
                <div className="stack-xs">
                  <div className="meta-sm">How many adults and children are in the group?</div>
                  <div className="row-gap">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        if (draft.adults === null) updateField('adults', 1);
                        if (draft.children === null) updateField('children', 0);
                      }}
                    >
                      1 Adult, 0 Children
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        if (draft.adults === null) updateField('adults', 1);
                        if (draft.children === null) updateField('children', 2);
                      }}
                    >
                      1 Adult, 2 Children
                    </button>
                  </div>
                </div>
              )}

              {draft.stepFree === null && (
                <div className="stack-xs">
                  <div className="meta-sm">
                    Kya kisi ko seedhiyan chadhne mein dikkat hoti hai? / Step-free access needed?
                  </div>
                  <div className="row-gap">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => updateField('stepFree', true)}
                    >
                      Yes — Step-free required
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => updateField('stepFree', false)}
                    >
                      No — Standard access OK
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Compact inline editable summary */}
          <div className="panel-subtle stack-sm">
            <div className="row-between">
              <div>
                <strong>Nearby area:</strong>{' '}
                {draft.zone ? formatZone(draft.zone) : 'Not selected'}
              </div>
              <div className="row-gap">
                {fieldStatusBadge('zone')}
                <select
                  aria-label="Edit nearby area"
                  className="select"
                  style={{ width: 'auto' }}
                  value={draft.zone ?? ''}
                  onChange={(e) => updateField('zone', (e.target.value || null) as Zone | null)}
                >
                  <option value="">Select area...</option>
                  {SUPPORTED_ZONES.map((z) => (
                    <option key={z.id} value={z.id}>
                      {z.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="row-between">
              <div>
                <strong>Adults:</strong> {draft.adults ?? '—'}
              </div>
              <div className="row-gap">
                {fieldStatusBadge('adults')}
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  aria-label="Decrease adults"
                  onClick={() => updateField('adults', Math.max(1, (draft.adults ?? 1) - 1))}
                >
                  −
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  aria-label="Increase adults"
                  onClick={() => updateField('adults', Math.min(20 - validChildren, (draft.adults ?? 0) + 1))}
                >
                  +
                </button>
              </div>
            </div>

            <div className="row-between">
              <div>
                <strong>Children:</strong> {draft.children ?? '—'}
              </div>
              <div className="row-gap">
                {fieldStatusBadge('children')}
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  aria-label="Decrease children"
                  onClick={() => updateField('children', Math.max(0, (draft.children ?? 0) - 1))}
                >
                  −
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  aria-label="Increase children"
                  onClick={() =>
                    updateField('children', Math.min(19, Math.max(0, (draft.children ?? 0) + 1)))
                  }
                >
                  +
                </button>
              </div>
            </div>

            <div>
              <strong>Family accommodation:</strong>{' '}
              {(draft.children ?? 0) > 0 ? 'Required' : 'Not required'}
            </div>

            <div className="row-between">
              <div>
                <strong>Step-free access:</strong>{' '}
                {draft.stepFree === null
                  ? 'Not specified'
                  : draft.stepFree
                    ? 'Required'
                    : 'Standard access OK'}
              </div>
              <div className="row-gap">
                {fieldStatusBadge('stepFree')}
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => updateField('stepFree', !(draft.stepFree ?? false))}
                >
                  Toggle
                </button>
              </div>
            </div>
          </div>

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
            <button type="submit" className="btn btn-primary" disabled={busy || !consent || !isComplete}>
              {busy ? 'Sending...' : t.sendBtn}
            </button>
          </div>
        </form>
      )}

      {/* SECONDARY METHOD: Manual structured entry */}
      {method === 'manual' && (
        <form onSubmit={handleSubmit} className="panel stack-md">
          <div className="field">
            <label htmlFor="zone">Nearby area (searchable)</label>
            <input
              type="text"
              className="input"
              placeholder="Filter zones (Kashmere Gate, Anand Vihar, Rohini...)"
              value={zoneQuery}
              onChange={(e) => setZoneQuery(e.target.value)}
              style={{ marginBottom: 6 }}
            />
            <select
              id="zone"
              className="select"
              value={draft.zone ?? 'KASHMERE_GATE'}
              onChange={(e) => updateField('zone', e.target.value as Zone)}
            >
              {filteredZones.map((z) => (
                <option key={z.id} value={z.id}>
                  {z.label} ({z.hindiLabel})
                </option>
              ))}
            </select>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: 16,
            }}
          >
            <div className="field">
              <label htmlFor="adults">Adults (1–20)</label>
              <div className="stepper">
                <button
                  type="button"
                  className="stepper-btn"
                  aria-label="Decrease adults"
                  disabled={validAdults <= 1}
                  onClick={() => updateField('adults', Math.max(1, validAdults - 1))}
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
                  value={draft.adults ?? 1}
                  onChange={(e) => {
                    const n = Number.parseInt(e.target.value, 10);
                    updateField('adults', Number.isNaN(n) ? null : n);
                  }}
                  required
                />
                <button
                  type="button"
                  className="stepper-btn"
                  aria-label="Increase adults"
                  disabled={totalPeople >= 20}
                  onClick={() =>
                    updateField('adults', Math.min(20 - validChildren, validAdults + 1))
                  }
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
                  onClick={() => updateField('children', Math.max(0, validChildren - 1))}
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
                  value={draft.children ?? 0}
                  onChange={(e) => {
                    const n = Number.parseInt(e.target.value, 10);
                    updateField('children', Number.isNaN(n) ? null : n);
                  }}
                  required
                />
                <button
                  type="button"
                  className="btn stepper-btn"
                  aria-label="Increase children"
                  disabled={totalPeople >= 20}
                  onClick={() =>
                    updateField(
                      'children',
                      Math.min(Math.max(0, 20 - Math.max(1, validAdults)), validChildren + 1)
                    )
                  }
                >
                  +
                </button>
              </div>
            </div>
          </div>

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={draft.stepFree ?? false}
              onChange={(e) => updateField('stepFree', e.target.checked)}
            />
            <span>
              Step-free entrance required (wheelchair, mobility aid, or difficulty with stairs)
            </span>
          </label>

          {isComplete && draft.zone && (
            <div className="panel-subtle stack-xs">
              <div style={{ fontWeight: 600, fontSize: '0.875rem' }}>Review before sending</div>
              <div className="muted tabular">
                {formatGroupBreakdown({ adults: validAdults, children: validChildren })} ·{' '}
                {formatZone(draft.zone)} · {draft.stepFree ? 'Step-free required' : 'Standard access OK'} ·
                Keep all {totalPeople} together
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
            <button type="submit" className="btn btn-primary" disabled={busy || !consent || !isComplete}>
              {busy ? 'Sending...' : t.sendBtn}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
