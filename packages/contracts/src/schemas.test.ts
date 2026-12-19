import test from 'node:test';
import assert from 'node:assert/strict';
import {
  IntakeSchema,
  ExtractionSchema,
  AcceptCaseBodySchema,
  CancelCaseBodySchema,
} from './schemas.js';

test('IntakeSchema rejects missing consent, 0 adults, >20 total, and unknown properties', () => {
  assert.equal(
    IntakeSchema.safeParse({
      zone: 'KASHMERE_GATE',
      adults: 1,
      children: 2,
      stepFree: false,
      consent: false,
    }).success,
    false
  );
  assert.equal(
    IntakeSchema.safeParse({
      zone: 'KASHMERE_GATE',
      adults: 0,
      children: 2,
      stepFree: false,
      consent: true,
    }).success,
    false
  );
  assert.equal(
    IntakeSchema.safeParse({
      zone: 'KASHMERE_GATE',
      adults: 15,
      children: 6,
      stepFree: false,
      consent: true,
    }).success,
    false
  );
  assert.equal(
    IntakeSchema.safeParse({
      zone: 'KASHMERE_GATE',
      adults: 1,
      children: 2,
      stepFree: false,
      consent: true,
      extra: 'nope',
    }).success,
    false
  );
  assert.equal(
    IntakeSchema.safeParse({
      zone: 'KASHMERE_GATE',
      adults: 1,
      children: 2,
      stepFree: false,
      consent: true,
    }).success,
    true
  );
});

test('ExtractionSchema validates strict nullables and rejects unknown fields', () => {
  assert.equal(
    ExtractionSchema.safeParse({
      zone: 'KASHMERE_GATE',
      adults: 1,
      children: 2,
      stepFree: null,
      review: false,
      questions: ['Step-free access needed?'],
    }).success,
    true
  );
  assert.equal(
    ExtractionSchema.safeParse({
      zone: 'UNKNOWN',
      adults: 1,
      children: 2,
      stepFree: null,
      review: false,
      questions: [],
    }).success,
    false
  );
});

test('AcceptCaseBodySchema requires checked=true', () => {
  assert.equal(
    AcceptCaseBodySchema.safeParse({ caseVersion: 1, siteVersion: 1, checked: false }).success,
    false
  );
  assert.equal(
    AcceptCaseBodySchema.safeParse({ caseVersion: 1, siteVersion: 1, checked: true }).success,
    true
  );
});

test('CancelCaseBodySchema validates reasonCode enum', () => {
  assert.equal(
    CancelCaseBodySchema.safeParse({
      caseVersion: 1,
      reasonCode: 'CONSENT_WITHDRAWN',
      followUpConfirmed: false,
    }).success,
    true
  );
  assert.equal(
    CancelCaseBodySchema.safeParse({
      caseVersion: 1,
      reasonCode: 'INVALID',
      followUpConfirmed: false,
    }).success,
    false
  );
});
