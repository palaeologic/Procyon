/**
 * Messages for the operator, one JSON object per line. They say what happened to the
 * service. They never hold a search, a label, an identifier from the data or a person.
 */
export type Report = (event: string, detail?: string) => void;

export const report: Report = (event, detail) => {
  console.error(JSON.stringify({ time: new Date().toISOString(), event, ...(detail === undefined ? {} : { detail }) }));
};

/** Where an unexpected error happened, without its message, which could quote data. */
export function whereabouts(error: unknown): string {
  if (!(error instanceof Error)) return "Unknown error";
  const frames = (error.stack ?? "").split("\n").filter(line => /^\s+at /.test(line)).slice(0, 4);
  return [error.name, ...frames.map(line => line.trim().replace(/\(?(?:file:\/\/)?\/.*\/(?=[^/]+$)/, "("))].join(" ");
}
