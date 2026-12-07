import {
  useEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';

export interface ScannerBufferState {
  buffer: string;
  lastKeyTimeMs: number | null;
}

export interface ScannerKeyInput {
  key: string;
  timestampMs: number;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
}

export interface ScannerStepOptions {
  maxInterKeyMs?: number;
  minLength?: number;
}

export interface ScannerStepResult {
  nextState: ScannerBufferState;
  scannedBarcode: string | null;
  consumed: boolean;
}

export interface UseBarcodeScannerOptions {
  onScan: (barcode: string) => void;
  maxInterKeyMs?: number;
  minLength?: number;
  enabled?: boolean;
  ignoreInputs?: boolean;
}

const DEFAULT_MAX_INTER_KEY_MS = 80;
const DEFAULT_MIN_LENGTH = 4;

/**
 * Returns an empty scanner keystroke buffer state.
 */
export function createScannerBufferState(): ScannerBufferState {
  return { buffer: '', lastKeyTimeMs: null };
}

/**
 * Returns true if the buffer has exceeded `maxInterKeyMs` since the last keystroke.
 */
export function isScannerBufferStale(
  state: ScannerBufferState,
  nowMs: number,
  maxInterKeyMs = DEFAULT_MAX_INTER_KEY_MS,
): boolean {
  if (state.lastKeyTimeMs === null) {
    return false;
  }
  return nowMs - state.lastKeyTimeMs > maxInterKeyMs;
}

/**
 * Pure state machine step for USB HID keyboard-wedge barcode scanners.
 * Captures rapid printable keystrokes within `maxInterKeyMs` and emits a
 * trimmed barcode when `Enter` arrives. Stale buffers and modifier combos
 * are safely ignored/reset.
 */
export function processScannerKey(
  state: ScannerBufferState,
  input: ScannerKeyInput,
  options: ScannerStepOptions = {},
): ScannerStepResult {
  const maxInterKeyMs = options.maxInterKeyMs ?? DEFAULT_MAX_INTER_KEY_MS;
  const minLength = options.minLength ?? DEFAULT_MIN_LENGTH;

  if (input.ctrlKey || input.altKey || input.metaKey) {
    return { nextState: state, scannedBarcode: null, consumed: false };
  }

  if (input.key === 'Escape') {
    return {
      nextState: createScannerBufferState(),
      scannedBarcode: null,
      consumed: false,
    };
  }

  const stale = isScannerBufferStale(state, input.timestampMs, maxInterKeyMs);

  if (input.key === 'Enter') {
    const trimmed = stale ? '' : state.buffer.trim();
    if (trimmed.length >= minLength) {
      return {
        nextState: createScannerBufferState(),
        scannedBarcode: trimmed,
        consumed: true,
      };
    }
    return {
      nextState: createScannerBufferState(),
      scannedBarcode: null,
      consumed: false,
    };
  }

  if (input.key.length === 1) {
    const nextBuffer = stale ? input.key : state.buffer + input.key;
    return {
      nextState: {
        buffer: nextBuffer,
        lastKeyTimeMs: input.timestampMs,
      },
      scannedBarcode: null,
      consumed: false,
    };
  }

  // Non-character keys like Shift or CapsLock do not reset an active burst.
  return { nextState: state, scannedBarcode: null, consumed: false };
}

/**
 * Validates and dispatches a barcode string submitted from an input field
 * (either via scanner Enter or manual typing / Playwright fill + Enter).
 */
export function submitBarcodeValue(
  rawValue: string,
  onScan: (barcode: string) => void,
  minLength = 1,
): boolean {
  const trimmed = rawValue.trim();
  if (trimmed.length < minLength) {
    return false;
  }
  onScan(trimmed);
  return true;
}

/**
 * Creates an `onKeyDown` handler for dedicated barcode `<input>` elements.
 * Always calls `preventDefault()` on `Enter` so scanning inside a form/modal
 * never submits the outer form prematurely.
 */
export function createBarcodeInputKeyDownHandler(
  onScan: (barcode: string) => void,
  minLength = 1,
): (event: ReactKeyboardEvent<HTMLInputElement>) => void {
  return (event) => {
    if (event.key !== 'Enter') {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    submitBarcodeValue(event.currentTarget.value, onScan, minLength);
  };
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  return target.isContentEditable;
}

/**
 * React hook listening for global USB HID keyboard-wedge barcode bursts.
 * By default skips events originating inside editable inputs so dedicated
 * barcode inputs and normal form fields work without interference.
 */
export function useBarcodeScanner({
  onScan,
  maxInterKeyMs = DEFAULT_MAX_INTER_KEY_MS,
  minLength = DEFAULT_MIN_LENGTH,
  enabled = true,
  ignoreInputs = true,
}: UseBarcodeScannerOptions): void {
  const onScanRef = useRef(onScan);
  const bufferRef = useRef<ScannerBufferState>(createScannerBufferState());
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  useEffect(() => {
    if (!enabled) {
      bufferRef.current = createScannerBufferState();
      if (timeoutRef.current !== null) {
        clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (ignoreInputs && isEditableTarget(event.target)) {
        return;
      }

      const step = processScannerKey(
        bufferRef.current,
        {
          key: event.key,
          timestampMs: event.timeStamp || Date.now(),
          ctrlKey: event.ctrlKey,
          altKey: event.altKey,
          metaKey: event.metaKey,
        },
        { maxInterKeyMs, minLength },
      );

      bufferRef.current = step.nextState;

      if (timeoutRef.current !== null) {
        clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }

      if (step.scannedBarcode !== null) {
        event.preventDefault();
        onScanRef.current(step.scannedBarcode);
        return;
      }

      if (step.nextState.buffer.length > 0) {
        timeoutRef.current = setTimeout(() => {
          bufferRef.current = createScannerBufferState();
          timeoutRef.current = null;
        }, maxInterKeyMs + 20);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      if (timeoutRef.current !== null) {
        clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }
    };
  }, [enabled, ignoreInputs, maxInterKeyMs, minLength]);
}
