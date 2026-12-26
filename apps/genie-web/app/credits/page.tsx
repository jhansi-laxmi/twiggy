import fs from "node:fs";
import path from "node:path";
import Link from "next/link";

interface AttributionEntry {
  baseName: string;
  localPath: string;
  source: string;
  title: string;
  author: string;
  license: string;
  licenseUrl?: string;
  sourcePageUrl?: string;
  webpBytes?: number;
}

export default function CreditsPage() {
  const attrPath = path.join(
    process.cwd(),
    "public",
    "images",
    "dishes",
    "attribution.json"
  );
  let entries: AttributionEntry[] = [];
  if (fs.existsSync(attrPath)) {
    const raw = JSON.parse(fs.readFileSync(attrPath, "utf8")) as Record<
      string,
      AttributionEntry
    >;
    entries = Object.values(raw).sort((a, b) =>
      a.baseName.localeCompare(b.baseName)
    );
  }

  return (
    <div className="mx-auto max-w-5xl px-4 py-12 sm:px-6 lg:px-8">
      <div className="border-b border-[#E7E2D8] pb-6">
        <p className="text-xs font-medium uppercase tracking-[0.2em] text-[#78716C]">
          Media Attribution
        </p>
        <h1 className="font-editorial mt-1 text-3xl font-medium text-[#1C1917] sm:text-4xl">
          Dish photograph credits
        </h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-[#57534E]">
          All {entries.length} base dish photographs on Twiggy are real, openly licensed
          photographs sourced from Wikimedia Commons and stored locally as optimized WebP files.
          Menu size and combo variants reuse the photograph for their base dish.
        </p>
      </div>

      <div className="mt-8 overflow-x-auto rounded-xl border border-[#E7E2D8] bg-white">
        <table className="min-w-full divide-y divide-[#ECE7DE] text-left text-xs">
          <thead className="bg-[#F3F0EA] text-[11px] uppercase tracking-wider text-[#57534E]">
            <tr>
              <th className="px-4 py-3 font-semibold">Dish</th>
              <th className="px-4 py-3 font-semibold">File</th>
              <th className="px-4 py-3 font-semibold">Author / Credit</th>
              <th className="px-4 py-3 font-semibold">License</th>
              <th className="px-4 py-3 font-semibold">Source</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#F0ECE4] text-[#57534E]">
            {entries.map((entry) => (
              <tr key={entry.baseName}>
                <td className="px-4 py-3 font-medium text-[#1C1917]">
                  {entry.baseName}
                </td>
                <td className="px-4 py-3 font-mono text-[11px]">
                  {path.basename(entry.localPath)}
                </td>
                <td className="max-w-xs truncate px-4 py-3">{entry.author}</td>
                <td className="px-4 py-3">
                  {entry.licenseUrl ? (
                    <a
                      href={entry.licenseUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[#C84B1F] hover:underline"
                    >
                      {entry.license}
                    </a>
                  ) : (
                    entry.license
                  )}
                </td>
                <td className="px-4 py-3">
                  {entry.sourcePageUrl ? (
                    <a
                      href={entry.sourcePageUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[#1C1917] underline underline-offset-2 hover:text-[#C84B1F]"
                    >
                      Wikimedia Commons
                    </a>
                  ) : (
                    entry.source
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="mt-6 text-xs text-[#78716C]">
        When no dish photograph is available, Twiggy displays a neutral local placeholder icon (
        <code className="font-mono">fallback-dish.svg</code>).{" "}
        <Link href="/restaurants" className="text-[#C84B1F] hover:underline">
          Back to restaurants
        </Link>
      </p>
    </div>
  );
}
