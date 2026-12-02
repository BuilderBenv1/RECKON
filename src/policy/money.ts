import type { Balances, Currency, Payable, Policy, Rail, Rates } from '../domain/types.js';

export const round2 = (n: number) => Math.round(n * 100) / 100;

export const toUSD = (amount: number, currency: Currency, rates: Rates) => round2(amount * rates[currency]);

export const cashUSD = (balances: Balances, rates: Rates) =>
  round2((Object.keys(balances) as Currency[]).reduce((s, c) => s + balances[c] * rates[c], 0));

/**
 * The rail a payment goes by. A supplier on Airwallex is paid account to account by Airwallex Pay
 * (no fee, any hour) unless the policy turns that off; everyone else by their bank rail.
 */
export const payoutRail = (p: Pick<Payable, 'method' | 'airwallexPay'>, policy: Policy): Rail =>
  p.airwallexPay && policy.useAirwallexPay !== false ? 'AIRWALLEX_PAY' : p.method;

/** SWIFT payouts cost a flat EUR fee from the same wallet; LOCAL and Airwallex Pay payouts are free. */
export const payoutFeeEUR = (p: Pick<Payable, 'method' | 'airwallexPay'>, policy: Policy) =>
  payoutRail(p, policy) === 'SWIFT' ? policy.swiftFeeEUR : 0;

/** Full USD cost of settling a payable now, including any SWIFT fee. */
export const obligationUSD = (p: Payable, rates: Rates, policy: Policy) =>
  round2(p.amount * rates[p.currency] + payoutFeeEUR(p, policy) * rates.EUR);

export const fmt = (amount: number, currency: Currency) =>
  `${currency} ${amount.toLocaleString('en-GB', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
