// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/** Validate PDF/A (archiving) or PDF/UA (accessibility) with veraPDF on the conversion server. */
import { useState } from 'react';
import type { ValidationProfile, ValidationReport } from '@casualoffice/pdf/convert';
import type { ToolDef, ToolPanelProps } from './types';
import { useToolRun, CancellableProgress, plural } from './run-ui';
import { useBackends, WhereItRuns, EnableConversion, ServiceSettings, Checking, phaseLabel, convertErrorMessage } from './convert-ui';

const PROFILES: { id: ValidationProfile; title: string; hint: string; badge?: string }[] = [
  { id: 'auto', title: 'PDF/A (detect level)', hint: 'Checks against the level the file claims', badge: 'Recommended' },
  { id: '2b', title: 'PDF/A-2b', hint: 'Most common archive level' },
  { id: '1b', title: 'PDF/A-1b', hint: 'Strict, older archive level' },
  { id: '3b', title: 'PDF/A-3b', hint: 'Archive with attached files' },
  { id: 'ua1', title: 'PDF/UA-1 (accessibility)', hint: 'Screen-reader accessibility (ISO 14289-1)' },
];

export function ValidationReportView({ report }: { report: ValidationReport }) {
  if (report.error) {
    return <div className="tool-error" role="alert" data-testid="validation-report">The validator couldn’t check this file: {report.error}</div>;
  }
  return (
    <div className="cv-report" data-testid="validation-report">
      <div className={`cv-verdict cv-verdict--${report.compliant ? 'pass' : 'fail'}`} role="status">
        <strong data-testid="validation-verdict">{report.compliant ? 'Passes' : 'Does not pass'}</strong> {report.profileName.replace(/ validation profile$/i, '')}
        <div className="cv-hint">
          {report.compliant
            ? `All ${report.passedRules} rules checked passed.`
            : `${plural(report.failedRules, 'rule')} failed (${plural(report.failedChecks, 'problem')}); ${report.passedRules} passed.`}
        </div>
      </div>
      {report.groups.length > 0 && (
        <ul className="cv-groups">
          {report.groups.map((g) => (
            <li key={`${g.specification}|${g.clause}`} className="cv-group" data-testid="validation-group">
              <details>
                <summary>
                  <span className="cv-group__title">{g.title}</span>
                  <span className="cv-group__meta">Clause {g.clause} · {plural(g.failedChecks, 'problem')}</span>
                </summary>
                {g.explanation && <p>{g.explanation}</p>}
                {g.fix && <p><strong>How to fix:</strong> {g.fix}</p>}
                <ul className="cv-rules">
                  {g.rules.map((r) => (
                    <li key={r.testNumber}>
                      <span className="cv-hint">Rule {g.clause}-{r.testNumber}: {r.description}</span>
                      {r.locations.length > 0 && <div className="cv-hint">Where: {r.locations.join('; ')}{r.failedChecks > r.locations.length ? ' …' : ''}</div>}
                    </li>
                  ))}
                </ul>
              </details>
            </li>
          ))}
        </ul>
      )}
      <p className="cv-hint">Checked by veraPDF, the industry-supported open-source validator.</p>
    </div>
  );
}

function ValidatePanel({ ctx, signal, setBusy }: ToolPanelProps) {
  const backends = useBackends();
  const [profile, setProfile] = useState<ValidationProfile>('auto');
  const run = useToolRun<ValidationReport>(signal, setBusy, 'The document couldn’t be validated.');
  const backend = backends.pick('validate', profile);

  const start = () => {
    if (!backend) return;
    void run.start('Preparing the document…', async (sig, report) => {
      const pdf = await ctx.getBytes();
      try {
        const raw = await backend.validate(pdf, profile, { signal: sig, onPhase: (p) => report({ label: p === 'sending' ? 'Validating…' : phaseLabel(p) }) });
        const { normalizeVeraPdf } = await import('@casualoffice/pdf/convert');
        return normalizeVeraPdf(raw);
      } catch (e) {
        if ((e as { code?: string })?.code === 'cancelled') throw new DOMException('cancelled', 'AbortError');
        throw new Error(convertErrorMessage(e));
      }
    });
  };

  if (backends.loading) return <div className="tool-panel"><Checking /></div>;
  if (!backend) {
    return (
      <div className="tool-panel">
        {backends.desktop && !backends.service && <p className="cv-where">Validation uses veraPDF, which runs on a conversion server rather than in the desktop app.</p>}
        <EnableConversion backends={backends} what="Validation" />
      </div>
    );
  }

  if (run.phase === 'done' && run.result) {
    return (
      <div className="tool-panel">
        <ValidationReportView report={run.result} />
        <div className="tool-actions">
          <button type="button" className="signdlg__btn" onClick={run.reset}>Check against another standard</button>
          <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={ctx.close}>Done</button>
        </div>
      </div>
    );
  }

  return (
    <div className="tool-panel">
      <fieldset className="tool-options" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="sr-only" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>Standard</legend>
        {PROFILES.map((p, i) => (
          <label key={p.id} className="tool-option">
            <span><input type="radio" name="cv-profile" checked={profile === p.id} onChange={() => setProfile(p.id)} autoFocus={i === 0} /> <strong>{p.title}</strong></span>
            <span className="cv-hint">{p.hint}</span>
            {p.badge && <span className="tool-option__badge">{p.badge}</span>}
          </label>
        ))}
      </fieldset>
      <WhereItRuns backend={backend} />
      {run.error && <div className="tool-error" role="alert">{run.error}</div>}
      {run.phase === 'working' && run.progress ? (
        <CancellableProgress progress={run.progress} onCancel={run.cancel} />
      ) : (
        <div className="tool-actions">
          <ServiceSettings compact onSaved={backends.reload} />
          <button type="button" className="signdlg__btn signdlg__btn--primary" onClick={start}>Validate</button>
        </div>
      )}
    </div>
  );
}

export const tool: ToolDef = {
  id: 'validate-pdf',
  title: 'Validate PDF/A / accessibility',
  description: 'Check archiving (PDF/A) or accessibility (PDF/UA) conformance, with a plain-language report',
  icon: 'check',
  category: 'convert',
  runsOn: 'converter',
  Panel: ValidatePanel,
};
