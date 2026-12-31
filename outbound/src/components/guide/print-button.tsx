"use client";

export function PrintButton({ icon }: { icon: React.ReactNode }) {
  return (
    <button onClick={() => window.print()} className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-white px-3.5 py-2 text-sm font-medium hover:bg-canvas print:hidden">{icon} Print or save as PDF</button>
  );
}
