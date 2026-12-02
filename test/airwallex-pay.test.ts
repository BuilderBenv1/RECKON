import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultPolicy, seedBalances, seedBook, seedRates } from '../src/domain/seed.js';
import { payees } from '../src/domain/payees.js';
import type { FinanceBook, Policy } from '../src/domain/types.js';
import { FakeAirwallex } from '../src/airwallex/fake.js';
import { AirwallexRest } from '../src/airwallex/rest.js';
import { FixtureReader } from '../src/agent/reader.js';
import { Reckon } from '../src/agent/reckon.js';
import { payoutFeeEUR, payoutRail } from '../src/policy/money.js';
import { plan } from '../src/policy/plan.js';
import { initialState } from '../src/policy/state.js';
import { readBook, writeBook } from '../src/sheet/workbook.js';

// Airwallex Pay: when a supplier also banks with Airwallex, pay them account to account.
// No SWIFT fee, any hour. The rail is chosen in code from the book and the policy.

const FREIGHT = 'PAY-114-FREIGHT';
const RHEIN = 'Rheinfracht Logistik GmbH';
const WALLET = { account_number: 'AWX-DE-0001', account_name: 'Rheinfracht Logistik GmbH' };

/** The seed book with the freight forwarder on Airwallex. */
const bookWithFreightOnAirwallex = (): FinanceBook => {
  const book = structuredClone(seedBook);
  book.payables.find((p) => p.id === FREIGHT)!.airwallexPay = true;
  return book;
};

const reckonFor = (book: FinanceBook, policy: Policy = defaultPolicy) => {
  let t = 0;
  let n = 0;
  const awx = new FakeAirwallex({ ...seedBalances }, seedRates);
  const reckon = new Reckon(
    initialState(book, { ...seedBalances }, seedRates),
    policy,
    awx,
    new FixtureReader(),
    () => `2026-11-02T09:${String(++t).padStart(2, '0')}:00Z`,
    () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
  );
  return { awx, reckon };
};
const delayEmail = { id: 'EM-01', from: 'accounts@westfield-academy.example', subject: 'Re: Invoice', body: 'next Tuesday' };

afterEach(() => {
  delete payees[RHEIN]!.airwallex;
});

describe('choosing the rail', () => {
  const freight = seedBook.payables.find((p) => p.id === FREIGHT)!;

  it('pays a SWIFT supplier by SWIFT, fee included, when they are not on Airwallex', () => {
    expect(payoutRail(freight, defaultPolicy)).toBe('SWIFT');
    expect(payoutFeeEUR(freight, defaultPolicy)).toBe(defaultPolicy.swiftFeeEUR);
  });

  it('pays a supplier on Airwallex by Airwallex Pay, with no fee', () => {
    const p = { ...freight, airwallexPay: true };
    expect(payoutRail(p, defaultPolicy)).toBe('AIRWALLEX_PAY');
    expect(payoutFeeEUR(p, defaultPolicy)).toBe(0);
  });

  it('falls back to the bank rail when the policy turns Airwallex Pay off', () => {
    const p = { ...freight, airwallexPay: true };
    expect(payoutRail(p, { ...defaultPolicy, useAirwallexPay: false })).toBe('SWIFT');
  });
});

describe('the plan with a supplier on Airwallex', () => {
  const state = (book: FinanceBook) => initialState(book, { ...seedBalances }, seedRates);

  it('leaves the plan exactly as it was when no supplier is on Airwallex', () => {
    const before = plan(state(structuredClone(seedBook)), defaultPolicy);
    expect(before.decisions.some((d) => 'rail' in d)).toBe(false);
  });

  it('marks the payment as Airwallex Pay and says so in the reason', () => {
    const p = plan(state(bookWithFreightOnAirwallex()), defaultPolicy);
    const pay = p.decisions.find((d) => d.id === `pay:${FREIGHT}`)!;
    expect(pay.rail).toBe('AIRWALLEX_PAY');
    if (pay.status === 'now') expect(pay.reason).toContain('by Airwallex Pay');
  });

  it('saves the SWIFT fee: the payment costs less and the EUR to buy drops by the fee', () => {
    const swift = plan(state(structuredClone(seedBook)), defaultPolicy);
    const awxPay = plan(state(bookWithFreightOnAirwallex()), defaultPolicy);
    const payUSD = (pl: typeof swift) => pl.decisions.find((d) => d.id === `pay:${FREIGHT}`)!.amountUSD;
    expect(payUSD(swift) - payUSD(awxPay)).toBeCloseTo(defaultPolicy.swiftFeeEUR * seedRates.EUR, 2);
    const eur = (pl: typeof swift) => pl.decisions.find((d) => d.id === 'convert:EUR')?.amount ?? 0;
    if (eur(swift) > 0) expect(eur(swift) - eur(awxPay)).toBeCloseTo(defaultPolicy.swiftFeeEUR, 2);
  });

  it('is still pure: the same inputs give the same plan', () => {
    const a = plan(state(bookWithFreightOnAirwallex()), defaultPolicy);
    const b = plan(state(bookWithFreightOnAirwallex()), defaultPolicy);
    expect(a).toEqual(b);
  });
});

describe('sending an Airwallex Pay transfer', () => {
  it('pays the supplier account to account, with no saved beneficiary and no fee', async () => {
    payees[RHEIN]!.airwallex = WALLET;
    const { awx, reckon } = reckonFor(bookWithFreightOnAirwallex());
    await reckon.ingestEmail(delayEmail);
    await reckon.run();
    reckon.approve('convert:EUR', 'MD');
    const r = await reckon.run();
    expect(r.executed).toContain(`pay:${FREIGHT}`);
    const attempt = reckon.ledger.attemptsFor(FREIGHT).at(-1)!;
    expect(attempt.details?.method).toBe('AIRWALLEX_PAY');
    expect(attempt.details?.beneficiaryId).toBe(`airwallex:${WALLET.account_number}`);
    expect(awx.rails.get(attempt.transferId!)).toBe('AIRWALLEX_PAY');
    const sent = (awx.snapshot().transfers as [string, { reference: string; fee: number }][]).find(([, t]) => t.reference === FREIGHT)!;
    expect(sent[1].fee).toBe(0);
  });

  it('refuses to send if the supplier is marked on Airwallex but no account is on file', async () => {
    const { reckon } = reckonFor(bookWithFreightOnAirwallex());
    const freight = bookWithFreightOnAirwallex().payables.find((p) => p.id === FREIGHT)!;
    await expect(reckon.pay(freight)).rejects.toThrow('No Airwallex account on file');
    expect(reckon.ledger.attemptsFor(FREIGHT)).toHaveLength(0);
  });

  it('never pays twice: a replacement for a failed Airwallex Pay transfer goes the same way, once', async () => {
    payees[RHEIN]!.airwallex = WALLET;
    const { awx, reckon } = reckonFor(bookWithFreightOnAirwallex());
    const freight = bookWithFreightOnAirwallex().payables.find((p) => p.id === FREIGHT)!;
    await awx.deposit(10000, 'EUR');
    const t = await reckon.pay(freight);
    expect((await reckon.handleNotReceived(FREIGHT)).outcome).toBe('in_flight');
    await awx.transitionTransfer(t.id, 'SENT');
    await awx.transitionTransfer(t.id, 'FAILED', 'ACCOUNT_CLOSED');
    const out = await reckon.handleNotReceived(FREIGHT);
    expect(out.outcome).toBe('replaced');
    const attempts = reckon.ledger.attemptsFor(FREIGHT);
    expect(attempts).toHaveLength(2);
    expect(attempts.every((a) => a.details?.method === 'AIRWALLEX_PAY')).toBe(true);
    expect((await reckon.handleNotReceived(FREIGHT)).outcome).toBe('in_flight');
  });
});

describe('the REST call', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends the supplier inline as an Airwallex digital wallet, by LOCAL, with our request id', async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/authentication/login')) return new Response(JSON.stringify({ token: 't', expires_at: '2099-01-01T00:00:00Z' }));
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ id: 'tfr_1', request_id: 'req-1', status: 'CREATED', transfer_amount: 5400, transfer_currency: 'EUR', reference: FREIGHT }));
    });
    const rest = new AirwallexRest({ clientId: 'c', apiKey: 'k', baseUrl: 'https://api.sandbox.airwallex.com' });
    await rest.createTransfer({
      requestId: 'req-1', beneficiaryId: 'airwallex:AWX-DE-0001', amount: 5400, currency: 'EUR', method: 'AIRWALLEX_PAY',
      reference: FREIGHT, reason: 'freight', wallet: { accountNumber: 'AWX-DE-0001', accountName: RHEIN },
    });
    expect(bodies[0]).toMatchObject({
      request_id: 'req-1',
      transfer_method: 'LOCAL',
      beneficiary: { type: 'DIGITAL_WALLET', digital_wallet: { provider: 'AIRWALLEX', id_type: 'account_number', id_value: 'AWX-DE-0001', account_name: RHEIN } },
    });
    expect(bodies[0]).not.toHaveProperty('beneficiary_id');
  });

  it('keeps the saved beneficiary for bank rails', async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/authentication/login')) return new Response(JSON.stringify({ token: 't', expires_at: '2099-01-01T00:00:00Z' }));
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ id: 'tfr_2', request_id: 'req-2', status: 'CREATED', transfer_amount: 5400, transfer_currency: 'EUR', reference: FREIGHT }));
    });
    const rest = new AirwallexRest({ clientId: 'c', apiKey: 'k', baseUrl: 'https://api.sandbox.airwallex.com' });
    await rest.createTransfer({ requestId: 'req-2', beneficiaryId: 'ben_1', amount: 5400, currency: 'EUR', method: 'SWIFT', reference: FREIGHT, reason: 'freight' });
    expect(bodies[0]).toMatchObject({ beneficiary_id: 'ben_1', transfer_method: 'SWIFT' });
    expect(bodies[0]).not.toHaveProperty('beneficiary');
  });
});

describe('the finance sheet', () => {
  it('reads and writes the optional Airwallex Pay column', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'reckon-awxpay-'));
    const path = join(dir, 'book.xlsx');
    await writeBook(path, bookWithFreightOnAirwallex());
    const back = await readBook(path, seedBook.asOf);
    expect(back.payables.find((p) => p.id === FREIGHT)!.airwallexPay).toBe(true);
    expect(back.payables.filter((p) => p.airwallexPay)).toHaveLength(1);
  });
});
