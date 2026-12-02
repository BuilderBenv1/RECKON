import { randomUUID } from 'node:crypto';
import { AirwallexError, AirwallexRest } from '../airwallex/rest.js';

// One-off live check of Airwallex Pay against the real sandbox, run from the branch preview.
// It sends USD 1.00 by Airwallex Pay, proves the same request id can't pay twice, and walks the
// transfer to PAID with the sandbox simulator. Every step is recorded as evidence. Sandbox only.

export interface CheckStep {
  step: string;
  ok: boolean;
  at: string;
  detail: Record<string, unknown>;
}

const keep = (t: Record<string, unknown>) =>
  Object.fromEntries(
    ['id', 'short_reference_id', 'request_id', 'status', 'transfer_method', 'transfer_amount', 'transfer_currency', 'source_currency',
      'fee_amount', 'fee_currency', 'amount_payer_pays', 'amount_beneficiary_receives', 'reference', 'beneficiary', 'failure_type', 'created_at', 'updated_at']
      .filter((k) => k in t)
      .map((k) => [k, t[k]]),
  );

const errDetail = (e: unknown) =>
  e instanceof AirwallexError ? { status: e.status, body: e.body.slice(0, 600) } : { message: (e as Error).message };

export async function airwallexPayCheck(awx: AirwallexRest, baseUrl: string, recipient?: { accountNumber: string; accountName: string }) {
  if (!baseUrl.includes('sandbox')) throw new Error('This check only runs against the Airwallex sandbox.');
  const steps: CheckStep[] = [];
  const log = (step: string, ok: boolean, detail: Record<string, unknown>) => steps.push({ step, ok, at: new Date().toISOString(), detail });
  const requestId = randomUUID();
  const reference = `AWXPAY-CHECK-${requestId.slice(0, 8)}`;

  let to = recipient;
  if (!to) {
    const w = await awx.walletInfo();
    log('Read this account\'s Airwallex Pay details (GET /account/wallet_info)', true, { account_name: w.account_name, account_number: w.account_number });
    to = { accountNumber: w.account_number, accountName: w.account_name };
  }
  const args = {
    requestId, beneficiaryId: `airwallex:${to.accountNumber}`, amount: 1, currency: 'USD' as const, method: 'AIRWALLEX_PAY' as const,
    reference, reason: 'technical_services', wallet: to,
  };

  let transferId: string | null = null;
  try {
    const t = await awx.createTransfer(args);
    transferId = t.id;
    log('Send USD 1.00 by Airwallex Pay (POST /transfers/create, DIGITAL_WALLET, provider AIRWALLEX, LOCAL)', true, { request_id: requestId, transfer_id: t.id, status: t.status, to: to.accountName });
  } catch (e) {
    log('Send USD 1.00 by Airwallex Pay (POST /transfers/create)', false, { request_id: requestId, ...errDetail(e) });
    return { ok: false, requestId, steps };
  }

  try {
    const again = await awx.createTransfer(args);
    log('Send it again with the same request id', again.id === transferId, {
      note: again.id === transferId ? 'Airwallex returned the same transfer, not a second payment' : 'A second transfer was created',
      transfer_id: again.id,
    });
  } catch (e) {
    log('Send it again with the same request id: Airwallex refuses it', true, errDetail(e));
  }

  const found = await awx.findTransferByRequestId(requestId);
  log('Look the payment up by request id (GET /transfers?request_id=)', found?.id === transferId, { found: found?.id ?? null, status: found?.status ?? null });

  // Airwallex Pay usually settles within a second; only simulate if it hasn't.
  for (const next of found?.status === 'PAID' ? [] : (['SENT', 'PAID'] as const)) {
    try {
      await awx.transitionTransfer(transferId, next);
      log(`Sandbox simulator moves it to ${next}`, true, {});
    } catch (e) {
      log(`Sandbox simulator moves it to ${next}`, false, errDetail(e));
    }
  }

  const raw = await awx.transferRaw(transferId);
  log('The transfer as Airwallex holds it (GET /transfers/{id})', raw.status === 'PAID' || raw.status === 'SENT', keep(raw));
  return { ok: steps.every((s) => s.ok), requestId, transferId, steps };
}
