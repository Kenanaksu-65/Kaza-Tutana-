/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export default function App() {
  return (
    <iframe
      src="/kaza_tutanagi_app.html"
      title="Kaza Tutanağı"
      className="fixed inset-0 h-full w-full border-0 bg-[#f2f5fb]"
      allow="camera; microphone; geolocation; clipboard-read; clipboard-write"
    />
  );
}
