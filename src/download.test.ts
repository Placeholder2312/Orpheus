import { describe, expect, it } from 'vitest';
import { looksLikeMp3 } from './data';

describe('looksLikeMp3', () => {
  it('accepts an ID3 tag or a frame sync', () => {
    expect(looksLikeMp3(new Uint8Array([0x49, 0x44, 0x33, 3, 0]))).toBe(true);
    expect(looksLikeMp3(new Uint8Array([0xff, 0xfb, 0x90, 0x00]))).toBe(true);
  });
  it('rejects html, empty and short data', () => {
    expect(looksLikeMp3(new TextEncoder().encode('<!doctype html>'))).toBe(false);
    expect(looksLikeMp3(new Uint8Array())).toBe(false);
    expect(looksLikeMp3(new Uint8Array([0xff, 0xfb]))).toBe(false);
  });
});
