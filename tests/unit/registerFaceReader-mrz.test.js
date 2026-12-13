/**
 * Forensic Hardening (Shared C1): OCR Whitelist & MRZ Mode Verification
 *
 * Ensures `src/lib/idscan/registerFaceReader.js`:
 *  1. Includes `<` in `LICENCE_CHARSET` so ICAO TD3/TD1 passport & ID MRZ lines
 *     (`P<USA...<<<`) are never silently stripped during general OCR passes.
 *  2. Exports `MRZ_CHARSET` (`0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ<`) and
 *     switches `tessedit_char_whitelist` to `MRZ_CHARSET` whenever `options.mrz === true`,
 *     then restores `LICENCE_CHARSET` afterward in `finally`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const paramCalls = [];
const recognizeCalls = [];
const terminateMock = vi.fn(async () => {});
let recognizeImpl = async () => ({
  data: {
    text: 'P<USASMITH<<JOHN<<<<<<<<<<<<<<<<<<<<<<<<<<<<\n5512345670USA8501012M3001015<<<<<<<<<<<<<<04',
    confidence: 91.6,
  },
});

const mockWorker = {
  setParameters: vi.fn(async (params) => {
    paramCalls.push(params);
  }),
  recognize: vi.fn(async (source) => {
    recognizeCalls.push(source);
    return recognizeImpl(source);
  }),
  terminate: terminateMock,
};

let capturedLoader = null;

vi.mock('tesseract.js', () => ({
  createWorker: vi.fn(async () => mockWorker),
}));

vi.mock('@smarter-poker/commander-shared/lib/idscan/licenceFace.mjs', () => ({
  registerFaceReader: vi.fn((loader) => {
    capturedLoader = loader;
  }),
}));

const {
  LICENCE_CHARSET,
  MRZ_CHARSET,
  installFaceReader,
  releaseFaceReader,
  resetFaceReaderRegistrationForTests,
} = await import('../../src/lib/idscan/registerFaceReader.js');

describe('registerFaceReader OCR whitelist and MRZ mode (Shared C1)', () => {
  beforeEach(async () => {
    await releaseFaceReader();
    paramCalls.length = 0;
    recognizeCalls.length = 0;
    mockWorker.setParameters.mockClear();
    mockWorker.recognize.mockClear();
    terminateMock.mockClear();
    recognizeImpl = async () => ({
      data: {
        text: 'P<USASMITH<<JOHN<<<<<<<<<<<<<<<<<<<<<<<<<<<<\n5512345670USA8501012M3001015<<<<<<<<<<<<<<04',
        confidence: 91.6,
      },
    });
    resetFaceReaderRegistrationForTests();
    installFaceReader();
  });

  it('includes < in LICENCE_CHARSET and defines strict ICAO 9303 MRZ_CHARSET', () => {
    expect(LICENCE_CHARSET.includes('<')).toBe(true);
    expect(MRZ_CHARSET).toBe('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ<');
    expect(MRZ_CHARSET).not.toMatch(/[a-z ]/);
  });

  it('switches to MRZ_CHARSET when options.mrz === true and restores LICENCE_CHARSET afterward', async () => {
    expect(typeof capturedLoader).toBe('function');
    const read = await capturedLoader();

    // Initial worker configuration sets LICENCE_CHARSET (which contains '<') and PSM 3
    expect(paramCalls).toHaveLength(1);
    expect(paramCalls[0]).toMatchObject({
      tessedit_char_whitelist: LICENCE_CHARSET,
      tessedit_pageseg_mode: '3',
    });

    // MRZ pass switches whitelist to MRZ_CHARSET (+ requested PSM 6), recognizes, and restores LICENCE_CHARSET
    const mrzRes = await read('fake-mrz-canvas', { mrz: true, psm: '6' });
    expect(mrzRes.text).toContain('P<USASMITH<<JOHN');
    expect(mrzRes.confidence).toBe(92);
    expect(recognizeCalls).toEqual(['fake-mrz-canvas']);

    // paramCalls[1] switches to MRZ_CHARSET + PSM 6, paramCalls[2] restores LICENCE_CHARSET in finally
    expect(paramCalls).toHaveLength(3);
    expect(paramCalls[1]).toEqual({
      tessedit_pageseg_mode: '6',
      tessedit_char_whitelist: MRZ_CHARSET,
    });
    expect(paramCalls[2]).toEqual({
      tessedit_char_whitelist: LICENCE_CHARSET,
    });

    // Next normal licence pass does NOT redundantly re-set LICENCE_CHARSET since it was restored
    await read('fake-licence-canvas', { psm: '3' });
    expect(paramCalls).toHaveLength(4);
    expect(paramCalls[3]).toEqual({ tessedit_pageseg_mode: '3' });
  });

  it('terminates worker cleanly if MRZ recognition throws without leaking dirty whitelist state', async () => {
    const read = await capturedLoader();
    recognizeImpl = async () => {
      throw new Error('simulated wasm crash');
    };
    await expect(read('bad-canvas', { mrz: true, psm: '6' })).rejects.toThrow('simulated wasm crash');
    expect(terminateMock).toHaveBeenCalledTimes(1);
  });
});
