import { NextResponse } from 'next/server';
import { AirwallexRest } from '../../../../src/airwallex/rest';
import { airwallexPayCheck } from '../../../../src/checks/airwallexPay';
import { liveCodeOk } from '../../../../src/web/server';

// Live Airwallex Pay check (branch airwallex-pay). Moves USD 1.00 of sandbox test money.
// Needs the live access code, and refuses to run if no code is configured.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  const { code, toAccountNumber, toAccountName } = (await req.json().catch(() => ({}))) as { code?: string; toAccountNumber?: string; toAccountName?: string };
  if (!process.env.RECKON_LIVE_CODE || !liveCodeOk(process.env.RECKON_LIVE_CODE, code)) {
    return NextResponse.json({ error: 'That access code is not right.' }, { status: 401 });
  }
  const baseUrl = process.env.AWX_BASE_URL ?? 'https://api.sandbox.airwallex.com';
  let awx: AirwallexRest;
  try {
    awx = AirwallexRest.fromEnv();
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
  // Recipient: a second sandbox account (Airwallex refuses payments to yourself, code 103).
  const n = (toAccountNumber ?? process.env.AWX_PAY_TEST_ACCOUNT_NUMBER)?.trim();
  const name = (toAccountName ?? process.env.AWX_PAY_TEST_ACCOUNT_NAME)?.trim();
  if (n && !/^[A-Za-z0-9]{1,127}$/.test(n)) return NextResponse.json({ error: 'Account number must be 1 to 127 letters or digits.' }, { status: 400 });
  try {
    const result = await airwallexPayCheck(awx, baseUrl, n && name ? { accountNumber: n, accountName: name } : undefined);
    return NextResponse.json({ ranAt: new Date().toISOString(), baseUrl, ...result });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}
