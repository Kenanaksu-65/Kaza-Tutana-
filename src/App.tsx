/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useEffect } from 'react';

export default function App() {
  useEffect(() => {
    window.location.replace('/kaza_tutanagi_app.html');
  }, []);

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#f2f5fb] p-6 text-center text-[#0b1f4d]">
      <div>
        <p className="text-base font-semibold">Kaza Tutanağı yükleniyor…</p>
        <a
          href="/kaza_tutanagi_app.html"
          className="mt-3 inline-block rounded-xl bg-[#0b1f4d] px-4 py-2 text-sm font-semibold text-white"
        >
          Uygulamayı Aç
        </a>
      </div>
    </div>
  );
}
