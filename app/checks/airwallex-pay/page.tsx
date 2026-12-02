'use client';
import { useEffect, useState } from 'react';

// Branch airwallex-pay only: runs the live Airwallex Pay check against the sandbox.
export default function AirwallexPayCheck() {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<string>('');
  const [toNumber, setToNumber] = useState('');
  const [toName, setToName] = useState('');
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    setToNumber(q.get('to') ?? '');
    setToName(q.get('name') ?? '');
  }, []);
  const run = async () => {
    setBusy(true);
    setOut('Running against the Airwallex sandbox…');
    try {
      const res = await fetch('/api/checks/airwallex-pay', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, ...(toNumber && toName ? { toAccountNumber: toNumber, toAccountName: toName } : {}) }) });
      setOut(JSON.stringify(await res.json(), null, 2));
    } catch (e) {
      setOut(String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <main style={{ maxWidth: 820, margin: '40px auto', padding: '0 16px', fontFamily: 'system-ui, sans-serif' }}>
      <h1 style={{ fontSize: 24 }}>Airwallex Pay: live sandbox check</h1>
      <p>Sends USD 1.00 of sandbox test money by Airwallex Pay to another sandbox account, tries to send it again with the same request id, looks it up, and moves it to PAID with the sandbox simulator.</p>
      <div style={{ display: 'flex', gap: 8, margin: '16px 0 0' }}>
        <input placeholder="Recipient Airwallex account number (another sandbox account)" value={toNumber} onChange={(e) => setToNumber(e.target.value)} style={{ flex: 2, padding: 8 }} />
        <input placeholder="Recipient account name" value={toName} onChange={(e) => setToName(e.target.value)} style={{ flex: 1, padding: 8 }} />
      </div>
      <div style={{ display: 'flex', gap: 8, margin: '8px 0 16px' }}>
        <input type="password" placeholder="Live access code" value={code} onChange={(e) => setCode(e.target.value)} style={{ flex: 1, padding: 8 }} />
        <button onClick={run} disabled={busy || !code} style={{ padding: '8px 16px' }}>{busy ? 'Running…' : 'Run check'}</button>
      </div>
      <pre id="result" style={{ whiteSpace: 'pre-wrap', background: '#f4f4f5', color: '#111', padding: 12, borderRadius: 8, fontSize: 13 }}>{out}</pre>
    </main>
  );
}
