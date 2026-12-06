import { panel, secondary } from '../lib/solarUi';

export default function Evidence({ result }: { result: unknown }) {
  function download() {
    const blob = new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a'); link.href = url; link.download = 'screening-evidence.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <section className={`${panel} space-y-3`}><h3 className="font-semibold">Assumptions and evidence</h3>
    <p className="text-sm text-muted-foreground">Historical range, not a probability guarantee. Representative profiles support screening; measured site data and a project financial model are needed for investment appraisal. Dispatch uses historical perfect foresight. Wear is an economic allowance, not a cash expense.</p>
    <button className={secondary} onClick={download}>Download inputs, results and source record</button>
    <details className="text-sm"><summary className="cursor-pointer">Inspect study record</summary><pre className="mt-3 max-h-80 overflow-auto whitespace-pre-wrap text-xs text-muted-foreground">{JSON.stringify(result, null, 2)}</pre></details>
  </section>;
}
