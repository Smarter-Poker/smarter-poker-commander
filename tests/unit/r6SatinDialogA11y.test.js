// @vitest-environment jsdom
/**
 * R6-4 SatinDialog Keyboard, Focus-Trap & Focus-Restore Contract Tests
 *
 * Verifies every WCAG modal interaction guaranteed by SatinDialog:
 *  - Initial focus moves into the dialog sheet (first focusable or sheet container tabIndex=-1)
 *  - Child autoFocus is preserved while trigger focus is still captured before commit
 *  - Tab / Shift+Tab wrap cleanly within the topmost dialog sheet
 *  - Escape dismisses only the topmost dialog, respects disableEscape, and restores trigger focus
 *  - Re-rendering with a fresh inline onDismiss closure does not yank focus away from inputs
 */
import { describe, it, expect, afterEach } from 'vitest';
import * as React from 'react';
import { render, fireEvent, cleanup } from '@testing-library/react';
import { SatinDialog, SatinButton } from '../../src/components/commander/shared/Satin.jsx';

const h = React.createElement;
const { useState } = React;

afterEach(() => {
  cleanup();
});

function PatternAHarness({ disableEscape = false, withAutoFocus = false, emptyBody = false }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  return h(
    'div',
    null,
    h('button', { type: 'button', 'data-testid': 'trigger', onClick: () => setOpen(true) }, 'Open Dialog'),
    h('button', { type: 'button', 'data-testid': 'outside' }, 'Outside Control'),
    open
      ? h(
          SatinDialog,
          {
            id: 'confirm-action',
            label: 'Test Dialog',
            disableEscape,
            onDismiss: () => setOpen(false),
          },
          emptyBody
            ? h('p', null, 'Static Notice Only')
            : h(
                'div',
                null,
                h(SatinButton, { 'data-testid': 'first-btn', onClick: () => {} }, 'First Action'),
                h('input', {
                  'data-testid': 'text-input',
                  value: text,
                  autoFocus: withAutoFocus,
                  onChange: (e) => setText(e.target.value),
                  'aria-label': 'Notes',
                }),
                h(SatinButton, { 'data-testid': 'last-btn', onClick: () => setOpen(false) }, 'Close Action'),
              ),
        )
      : null,
  );
}

function PatternBHarness() {
  const [open, setOpen] = useState(false);
  return h(
    'div',
    null,
    h('button', { type: 'button', 'data-testid': 'trigger-b', onClick: () => setOpen(true) }, 'Open Controlled Dialog'),
    h(
      SatinDialog,
      {
        id: 'confirm-action',
        open,
        label: 'Controlled Dialog',
        onDismiss: () => setOpen(false),
      },
      h('button', { type: 'button', 'data-testid': 'b-first' }, 'First'),
      h('button', { type: 'button', 'data-testid': 'b-last', onClick: () => setOpen(false) }, 'Done'),
    ),
  );
}

function NestedDialogsHarness() {
  const [outerOpen, setOuterOpen] = useState(false);
  const [innerOpen, setInnerOpen] = useState(false);
  return h(
    'div',
    null,
    h('button', { type: 'button', 'data-testid': 'page-trigger', onClick: () => setOuterOpen(true) }, 'Open Outer'),
    outerOpen
      ? h(
          SatinDialog,
          { id: 'confirm-action', label: 'Outer Dialog', onDismiss: () => setOuterOpen(false) },
          h('button', { type: 'button', 'data-testid': 'outer-trigger', onClick: () => setInnerOpen(true) }, 'Open Inner'),
          h('button', { type: 'button', 'data-testid': 'outer-close', onClick: () => setOuterOpen(false) }, 'Close Outer'),
          innerOpen
            ? h(
                SatinDialog,
                { id: 'confirm-action', label: 'Inner Dialog', onDismiss: () => setInnerOpen(false) },
                h('button', { type: 'button', 'data-testid': 'inner-confirm', onClick: () => setInnerOpen(false) }, 'Confirm Inner'),
              )
            : null,
        )
      : null,
  );
}

describe('SatinDialog keyboard, focus trap, and focus restoration', () => {
  it('moves initial focus to first focusable element, dismisses on Escape, and restores focus to trigger (conditional mount)', () => {
    const { getByTestId, queryByRole } = render(h(PatternAHarness));
    const trigger = getByTestId('trigger');
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    expect(queryByRole('dialog')).not.toBeNull();
    expect(document.activeElement).toBe(getByTestId('first-btn'));

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('works identically when toggling the `open` prop on a persistently mounted SatinDialog', () => {
    const { getByTestId, queryByRole } = render(h(PatternBHarness));
    const trigger = getByTestId('trigger-b');
    trigger.focus();

    fireEvent.click(trigger);
    expect(queryByRole('dialog')).not.toBeNull();
    expect(document.activeElement).toBe(getByTestId('b-first'));

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('focuses the dialog sheet container (tabIndex=-1) when no focusable descendants exist and traps Tab on it', () => {
    const { getByTestId, getByRole } = render(h(PatternAHarness, { emptyBody: true }));
    const trigger = getByTestId('trigger');
    trigger.focus();

    fireEvent.click(trigger);
    const dialog = getByRole('dialog');
    expect(dialog.getAttribute('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(dialog);

    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(dialog);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(document.activeElement).toBe(trigger);
  });

  it('preserves child autoFocus while still capturing and restoring the opener trigger on close', () => {
    const { getByTestId, queryByRole } = render(h(PatternAHarness, { withAutoFocus: true }));
    const trigger = getByTestId('trigger');
    trigger.focus();

    fireEvent.click(trigger);
    expect(document.activeElement).toBe(getByTestId('text-input'));

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('respects disableEscape={true} and does not dismiss on Escape', () => {
    const { getByTestId, queryByRole } = render(h(PatternAHarness, { disableEscape: true }));
    fireEvent.click(getByTestId('trigger'));
    expect(queryByRole('dialog')).not.toBeNull();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(queryByRole('dialog')).not.toBeNull();
  });

  it('traps Tab and Shift+Tab inside the dialog sheet boundaries', () => {
    const { getByTestId } = render(h(PatternAHarness));
    fireEvent.click(getByTestId('trigger'));

    const first = getByTestId('first-btn');
    const last = getByTestId('last-btn');
    const outside = getByTestId('outside');

    // Shift+Tab from first wraps to last
    first.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);

    // Tab from last wraps to first
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(first);

    // If focus somehow escaped outside the sheet, Tab pulls it back to first
    outside.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(first);

    // Shift+Tab from outside pulls focus back to last
    outside.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  it('does not yank focus when typing causes parent re-renders with a new inline onDismiss callback', () => {
    const { getByTestId } = render(h(PatternAHarness));
    fireEvent.click(getByTestId('trigger'));

    const input = getByTestId('text-input');
    input.focus();
    expect(document.activeElement).toBe(input);

    fireEvent.change(input, { target: { value: 'hello' } });
    expect(document.activeElement).toBe(input);
  });

  it('dismisses only the topmost dialog on Escape when SatinDialogs are nested, restoring focus step by step', () => {
    const { getByTestId, getAllByRole, queryByRole } = render(h(NestedDialogsHarness));
    const pageTrigger = getByTestId('page-trigger');
    pageTrigger.focus();

    fireEvent.click(pageTrigger);
    expect(getAllByRole('dialog')).toHaveLength(1);
    const outerTrigger = getByTestId('outer-trigger');
    expect(document.activeElement).toBe(outerTrigger);

    fireEvent.click(outerTrigger);
    expect(getAllByRole('dialog')).toHaveLength(2);
    expect(document.activeElement).toBe(getByTestId('inner-confirm'));

    // First Escape closes only the inner dialog and restores focus to outerTrigger
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(getAllByRole('dialog')).toHaveLength(1);
    expect(document.activeElement).toBe(outerTrigger);

    // Second Escape closes the outer dialog and restores focus to pageTrigger
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(pageTrigger);
  });
});
