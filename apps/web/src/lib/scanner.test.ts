import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from '@testing-library/react';
import { createElement, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createBarcodeInputKeyDownHandler,
  createScannerBufferState,
  processScannerKey,
  submitBarcodeValue,
  useBarcodeScanner,
} from './scanner.ts';

function ScannerFormHarness({
  onScan,
  onFormSubmit,
}: {
  onScan: (barcode: string) => void;
  onFormSubmit: () => void;
}) {
  const [value, setValue] = useState('');
  return createElement(
    'form',
    {
      onSubmit: (e: Event) => {
        e.preventDefault();
        onFormSubmit();
      },
    },
    createElement('input', {
      'aria-label': 'barcode-input',
      value,
      onChange: (e: { target: { value: string } }) => setValue(e.target.value),
      onKeyDown: createBarcodeInputKeyDownHandler(onScan),
    }),
    createElement('button', { type: 'submit' }, 'submit'),
  );
}

describe('barcode scanner helper & hook', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('captures a fast keyboard-wedge burst ending in Enter', () => {
    let state = createScannerBufferState();
    const digits = '6221001000123';
    let t = 1000;

    for (const ch of digits) {
      const step = processScannerKey(
        state,
        { key: ch, timestampMs: t },
        { maxInterKeyMs: 80, minLength: 4 },
      );
      state = step.nextState;
      expect(step.scannedBarcode).toBeNull();
      t += 12;
    }

    const enterStep = processScannerKey(
      state,
      { key: 'Enter', timestampMs: t },
      { maxInterKeyMs: 80, minLength: 4 },
    );

    expect(enterStep.scannedBarcode).toBe(digits);
    expect(enterStep.consumed).toBe(true);
    expect(enterStep.nextState).toEqual(createScannerBufferState());
  });

  it('clears stale buffer characters when inter-key gap exceeds timeout', () => {
    let state = createScannerBufferState();
    state = processScannerKey(
      state,
      { key: '9', timestampMs: 1000 },
      { maxInterKeyMs: 80, minLength: 4 },
    ).nextState;
    state = processScannerKey(
      state,
      { key: '8', timestampMs: 1015 },
      { maxInterKeyMs: 80, minLength: 4 },
    ).nextState;

    // 250ms later -> stale prefix "98" must be dropped and replaced by "6"
    const afterGap = processScannerKey(
      state,
      { key: '6', timestampMs: 1265 },
      { maxInterKeyMs: 80, minLength: 4 },
    );
    expect(afterGap.nextState.buffer).toBe('6');

    // If Enter arrives after timeout without fresh burst, nothing emits
    const staleEnter = processScannerKey(
      afterGap.nextState,
      { key: 'Enter', timestampMs: 1400 },
      { maxInterKeyMs: 80, minLength: 4 },
    );
    expect(staleEnter.scannedBarcode).toBeNull();
    expect(staleEnter.consumed).toBe(false);
  });

  it('ignores keystrokes with Ctrl, Alt, or Meta modifiers held', () => {
    let state = createScannerBufferState();
    state = processScannerKey(state, {
      key: '6',
      timestampMs: 1000,
    }).nextState;

    const withCtrl = processScannerKey(state, {
      key: 'j',
      timestampMs: 1010,
      ctrlKey: true,
    });
    expect(withCtrl.nextState.buffer).toBe('6');
    expect(withCtrl.scannedBarcode).toBeNull();

    const withAlt = processScannerKey(state, {
      key: '2',
      timestampMs: 1020,
      altKey: true,
    });
    expect(withAlt.nextState.buffer).toBe('6');
  });

  it('triggers onScan from window burst via useBarcodeScanner and clears on timeout', () => {
    vi.useFakeTimers();
    const onScan = vi.fn();
    renderHook(() =>
      useBarcodeScanner({ onScan, maxInterKeyMs: 80, minLength: 4 }),
    );

    // Stale partial keys
    fireEvent.keyDown(window, { key: '1' });
    fireEvent.keyDown(window, { key: '2' });
    vi.advanceTimersByTime(150);

    // Real fast scanner burst
    for (const ch of '2012345007503') {
      vi.advanceTimersByTime(10);
      fireEvent.keyDown(window, { key: ch });
    }
    vi.advanceTimersByTime(10);
    fireEvent.keyDown(window, { key: 'Enter' });

    expect(onScan).toHaveBeenCalledTimes(1);
    expect(onScan).toHaveBeenCalledWith('2012345007503');
  });

  it('supports manual barcode input + Enter without submitting outer form', () => {
    const onScan = vi.fn();
    const onFormSubmit = vi.fn();
    render(createElement(ScannerFormHarness, { onScan, onFormSubmit }));

    const input = screen.getByLabelText('barcode-input');
    fireEvent.change(input, { target: { value: '  6221111222233  ' } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });

    expect(onScan).toHaveBeenCalledTimes(1);
    expect(onScan).toHaveBeenCalledWith('6221111222233');
    expect(onFormSubmit).not.toHaveBeenCalled();

    expect(submitBarcodeValue('   ', onScan)).toBe(false);
    expect(onScan).toHaveBeenCalledTimes(1);
  });
});
