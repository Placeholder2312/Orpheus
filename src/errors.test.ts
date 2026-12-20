import { describe, expect, it } from 'vitest';
import { AppError, errorCode, errorMessage } from './errors';

describe('error codes', () => {
  it('appends our own code', () => {
    expect(errorMessage(new AppError('D-404', 'Download failed (404).'))).toBe('Download failed (404). [D-404]');
  });
  it('uses the browser error name', () => {
    expect(errorMessage(new DOMException('Unable to decode audio data', 'EncodingError'))).toBe('Unable to decode audio data [EncodingError]');
  });
  it('falls back to E-GEN and leaves coded strings alone', () => {
    expect(errorCode(new Error('x'))).toBe('E-GEN');
    expect(errorMessage(null, 'Save failed.')).toBe('Save failed. [E-GEN]');
    expect(errorMessage('Already coded [P-OFFLINE]')).toBe('Already coded [P-OFFLINE]');
  });
});
