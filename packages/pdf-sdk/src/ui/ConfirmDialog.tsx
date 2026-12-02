// Copyright (c) 2026 Casual Office
// SPDX-License-Identifier: Apache-2.0

/** In-app confirmation (never `window.confirm`): themed, focus-managed via the
 *  shared dialog hook, initial focus on the SAFE choice so Enter can't destroy. */
import { useRef, type ReactNode } from 'react';
import { useModalDialog } from './use-dialog';

export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  cancelLabel = 'Cancel',
  danger,
  onConfirm,
  onCancel,
}: {
  title: string;
  children?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useModalDialog(ref, { onClose: onCancel, initialFocus: cancelRef });
  return (
    <div className="cpdf__scrim" role="presentation" onClick={onCancel}>
      <div ref={ref} className="cpdf__confirm" role="alertdialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="cpdf__confirm-head">
          <h2 className="cpdf__confirm-title">{title}</h2>
        </div>
        {children && <div className="cpdf__confirm-body">{children}</div>}
        <div className="cpdf__confirm-acts">
          <button ref={cancelRef} type="button" className="cpdf__btn" onClick={onCancel}>
            {cancelLabel}
          </button>
          <button type="button" className={`cpdf__btn${danger ? ' cpdf__btn--danger' : ' cpdf__btn--primary'}`} data-dialog-primary onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
